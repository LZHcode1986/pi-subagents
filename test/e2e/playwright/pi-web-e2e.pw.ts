/**
 * S06-A-T01 / AWI-007 — pi-web 端到端验证矩阵（Playwright）。
 *
 * 在真实 pi-web（本地独立实例 + mock 模型）中完整跑通：
 *   a. /agent-view 无参列表（[id] 前缀 / model / thinking / stats）
 *   b. 选择 → 详情菜单（completed：View conversation/Steer/Show runtime/Back，
 *      Stop 按状态约束不出现；running：5 选项含 Stop）
 *   c. View conversation → ConversationViewer（92 列）→ Esc 规范关闭
 *   d. /agent-view <id> 直达查看器（不经菜单）
 *   e. 无效 id → notify "Agent <id> not found"，不崩溃
 *   f. running 代理的 5 选项菜单 + Stop 操作闭环
 *   g. FleetList 回归（真实渲染：代理行 + hint + main 行 + 运行中 elapsed tick
 *      （秒数绑定慢子代理行）+ 运行窗口内 widget 持续存在（全 30s 窗口轮询至
 *      完成信号）+ 完成信号前置 + 完成后 widget 清除；聊天区正常渲染/可继续对话，
 *      无未捕获异常）
 *
 * 契约要点（REF-S06-A-SEAM / REF-S06-A-ACCEPTANCE / REF-S06-A-ORACLE）：
 *  - 扩展（pi-subagents）真实加载、真实执行；仅模型层被 mock；
 *  - 测试不修改扩展代码（pi-subagents/src/ 零改动）；
 *  - 独立端口 + 隔离 agent dir + afterAll 清理（HP-001 environment /
 *    cross_process_behavior / concurrency 风险）；
 *  - 会话项目目录使用 fixtures/fleet-project（.pi/subagents.json 设
 *    `fleetView: true`，并镜像仓库的 .pi/agents/general.md）——仓库根项目
 *    的 .pi/subagents.json 设 `fleetView: false`，FleetList 面板不会渲染，
 *    矩阵 g 的 Fleet 断言将无法观察真实行为（CV S06-A-FLEET-ORACLE-AND-EVIDENCE-GAP）；
 *  - HP-001 已知限制规避路径：Close 按钮灰色 → Esc 为规范关闭路径；
 *  - 可重复执行：每次运行全新临时 agent dir + 全新浏览器上下文。
 *
 * 测试宿主级准备（不属于被测行为）：
 *  - POST /api/cwd/validate 设置项目目录（等效于 UI 目录选择）；
 *  - POST /api/project-trust 授予项目信任（等效于 UI "Restricted mode" 批准）；
 *  - 拦截 ensure_session 请求把扩展注册的 `Agent` 工具加入会话工具集
 *    （pi-web 预设只含 read/bash/edit/write；不加则 LLM 无法调用扩展工具——
 *    这是宿主会话配置，不是 mock 扩展）。
 */

import type { ChildProcess } from "node:child_process";
import { type Browser, type BrowserContext, expect, type Page, test } from "playwright/test";
import {
  cancelPanel,
  cleanupTempDir,
  dialogOf,
  ensureArtifactsDir,
  FLEET_PROJECT_DIR,
  launchBrowser,
  openAgentView,
  openAgentViewRunning,
  type PiWebHandle,
  screenshot,
  sendMessage,
  startMockServer,
  startPiWeb,
  stopProcess,
} from "./helpers";

test.describe.configure({ mode: "serial" });

const TRIGGER_FAST = "E2E-SUBAGENT-TRIGGER please run a subagent now";
const TRIGGER_SLOW = "E2E-SLOW-SUBAGENT-TRIGGER please run a slow subagent now";
const TRIGGER_SLOW_FG = "E2E-SLOW-FG-TRIGGER please run a slow subagent now";
const INVALID_ID = "nonexistent-id";

let browser: Browser;
let context: BrowserContext;
let page: Page;
let piWeb: PiWebHandle | undefined;
let mockProc: ChildProcess | undefined;
const pageErrors: string[] = [];
const consoleErrors: string[] = [];

let agentId = "";
let mockStateUrl = "";

const openAgentViewSafe = async (): Promise<{ id: string | null; empty: boolean }> => {
  try {
    return await openAgentView(page);
  } catch {
    return { id: null, empty: false };
  }
};

test.beforeAll(async () => {
  ensureArtifactsDir();
  const mock = await startMockServer(30_000);
  mockProc = mock.proc;
  mockStateUrl = `http://127.0.0.1:${mock.port}/__state`;
  piWeb = await startPiWeb(mock.port);

  browser = await launchBrowser();
  context = await browser.newContext();
  page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text().slice(0, 300));
  });
  // Host-level session config: enable the extension's real `Agent` tool.
  await page.route("**/api/agent/new", async (route) => {
    const req = route.request();
    let body: { type?: string; toolNames?: string[] } = {};
    try {
      body = req.postDataJSON();
    } catch {
      /* non-JSON */
    }
    if (body?.type === "ensure_session" && Array.isArray(body.toolNames)) {
      await route.continue({
        postData: JSON.stringify({
          ...body,
          toolNames: [...new Set([...body.toolNames, "Agent"])],
        }),
      });
    } else {
      await route.continue();
    }
  });
});

test.afterAll(async () => {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  // S06-A-F001 secondary fix: stopProcess 是异步清理（含退出确认），必须 await，
  // 否则测试进程可能在 pi-web/mock 子进程尚未退出时结束（残留进程/端口）。
  await stopProcess(piWeb?.proc, "pi-web");
  await stopProcess(mockProc, "mock");
  cleanupTempDir(piWeb?.agentDir);
});

test("setup: 打开项目、信任、创建子代理记录（mock 模型）", async () => {
  test.setTimeout(240_000);
  // 1) 项目目录（真实 UI 路径：Select project… → Custom path… → 目录 → Select this folder）
  //    会话项目 = fixtures/fleet-project（fleetView: true + general 自定义代理镜像），
  //    而非仓库根（其 .pi/subagents.json 设 fleetView: false，FleetList 不可观察）。
  await page.goto(piWeb!.baseUrl, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(2000);
  const selBtn = page.getByRole("button", { name: "Select project…" });
  if (await selBtn.count() > 0) {
    await selBtn.click();
    await page.waitForTimeout(700);
    await page.getByText("Custom path…").click();
    await page.waitForTimeout(700);
    await page.locator("input.directory-picker-path").fill(FLEET_PROJECT_DIR);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1500);
    await page.getByRole("button", { name: "Select this folder" }).click();
    await page.waitForTimeout(2500);
  }
  await page.locator('textarea[placeholder*="Message"]').waitFor({ timeout: 30_000 });

  // 2) 信任（等效 UI "Restricted mode" 批准；幂等）
  const trustRes = await page.request.post(`${piWeb!.baseUrl}/api/project-trust`, {
    data: { cwd: FLEET_PROJECT_DIR },
  });
  expect([200, 409]).toContain(trustRes.status());

  // 3) 触发主代理 → 调用扩展的 Agent 工具 → mock 子代理完成 → 记录生成
  await sendMessage(page, TRIGGER_FAST);
  // 主代理一轮 + 子代理一轮 + 主代理收尾 ≈ 10–20s；先固定等待再轮询
  await page.waitForTimeout(25_000);

  let found: string | null = null;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const res = await openAgentViewSafe();
    if (res?.id) {
      found = res.id;
      break;
    }
    await cancelPanel(page);
    await page.waitForTimeout(5_000);
  }
  expect(found, "子代理记录应出现在 /agent-view 列表").toBeTruthy();
  agentId = found!;
  await screenshot(page, "01-setup-list.png");
});

test("矩阵 a: /agent-view 无参列表 — [id] 前缀/model/thinking/stats", async () => {
  const res = await openAgentView(page);
  expect(res?.id).toBe(agentId);  const txt = await dialogOf(page).innerText();
  const option = txt.split("\n").find((l) => l.includes(`[${agentId}]`));
  expect(option, "列表应包含 [id] 前缀行").toBeTruthy();
  expect(option!).toContain("completed");
  expect(option!).toContain("opencode-go/deepseek-v4-flash"); // model 字段
  expect(option!).toContain("thinking:"); // thinking 字段
  expect(option!).toMatch(/·\s*—?\s*·\s*—?\s*·\s*\d+\.\d+s/); // stats（turns/tokens/时长）
  await screenshot(page, "02-list-assert.png");
});

test("矩阵 b: 选择列表项 → 详情菜单（completed：4 选项，无 Stop）", async () => {
  await dialogOf(page).getByRole("button", { name: agentId }).click();
  const menu = dialogOf(page);
  await menu.getByText("View conversation", { exact: true }).waitFor({ timeout: 15_000 });
  for (const label of ["View conversation", "Steer", "Show runtime", "Back"]) {
    expect(await menu.getByRole("button", { name: label, exact: true }).count(), label).toBeGreaterThan(0);
  }
  // HP-001/S04 契约：已完成代理不提供 Stop
  expect(await menu.getByRole("button", { name: "Stop", exact: true }).count()).toBe(0);
  await screenshot(page, "03-menu-completed.png");
});

test("矩阵 c: View conversation → 查看器 → Esc 关闭返回列表", async () => {
  await dialogOf(page).getByRole("button", { name: "View conversation", exact: true }).click();
  const viewer = dialogOf(page);
  await viewer.getByText("Esc close", { exact: false }).waitFor({ timeout: 20_000 });
  const txt = await viewer.innerText();
  expect(txt).toContain("[User]");
  expect(txt).toContain("[Assistant]");
  expect(txt).toContain("Mock OK.");
  await screenshot(page, "04-viewer.png");
  // HP-001 规避路径：Close 按钮灰色 → Esc 为规范关闭
  await page.keyboard.press("Escape");
  await dialogOf(page).getByRole("button", { name: agentId }).waitFor({ timeout: 15_000 });
  await screenshot(page, "05-after-esc-list.png");
});

test("矩阵 d: /agent-view <id> 直达查看器（不经菜单）+ Esc 关闭", async () => {
  await cancelPanel(page);
  await sendMessage(page, `/agent-view ${agentId}`);
  const viewer = dialogOf(page);
  await viewer.getByText("Esc close", { exact: false }).waitFor({ timeout: 20_000 });
  const txt = await viewer.innerText();
  expect(txt).toContain("[User]");
  expect(txt).toContain("Mock OK.");
  // 直达路径不应出现操作菜单
  expect(await viewer.getByRole("button", { name: "Steer", exact: true }).count()).toBe(0);
  await screenshot(page, "06-direct-viewer.png");
  await page.keyboard.press("Escape");
  await expect(dialogOf(page)).toBeHidden({ timeout: 15_000 });
});

test('矩阵 e: 无效 id → notify "Agent <id> not found"，不崩溃', async () => {
  await sendMessage(page, `/agent-view ${INVALID_ID}`);
  const deadline = Date.now() + 20_000;
  let notified = false;
  while (Date.now() < deadline) {
    const body = await page.evaluate(() => document.body.innerText);
    if (body.includes(`Agent ${INVALID_ID} not found`)) {
      notified = true;
      break;
    }
    await page.waitForTimeout(500);
  }
  expect(notified, "应出现 not found 提示").toBeTruthy();
  await screenshot(page, "07-invalid-id.png");
  // 不崩溃：输入框仍可用
  expect(await page.locator('textarea[placeholder*="Message"]').isEnabled()).toBeTruthy();
});

test("矩阵 f: running 代理详情菜单（5 选项含 Stop）+ Stop 闭环", async () => {
  test.setTimeout(240_000);
  await sendMessage(page, TRIGGER_SLOW);
  await page.waitForTimeout(14_000);
  const slowId = await openAgentViewRunning(page);
  expect(slowId, "慢子代理应出现在列表（running）").toBeTruthy();
  const txt = await dialogOf(page).innerText();
  const runningLine = txt.split("\n").find((l) => l.includes(`[${slowId}]`));
  expect(runningLine, "列表应包含 running 记录").toBeTruthy();
  expect(runningLine!).toContain("running");
  await screenshot(page, "08-running-list.png");

  await dialogOf(page).getByRole("button", { name: slowId! }).click();
  const menu = dialogOf(page);
  await menu.getByRole("button", { name: "View conversation", exact: true }).waitFor({ timeout: 15_000 });
  for (const label of ["View conversation", "Steer", "Stop", "Show runtime", "Back"]) {
    expect(await menu.getByRole("button", { name: label, exact: true }).count(), label).toBeGreaterThan(0);
  }
  await screenshot(page, "09-running-menu-5opts.png");

  // Stop 闭环：点击 Stop → 列表重新出现且记录变为 stopped
  await menu.getByRole("button", { name: "Stop", exact: true }).click();
  const deadline = Date.now() + 20_000;
  let stopped = false;
  while (Date.now() < deadline) {
    const dlg = dialogOf(page);
    if (await dlg.isVisible()) {
      const t = await dlg.innerText();
      const line = t.split("\n").find((l) => l.includes(`[${slowId}]`));
      if (line?.includes("stopped")) {
        stopped = true;
        break;
      }
    }
    await page.waitForTimeout(500);
  }
  expect(stopped, "Stop 后记录状态应为 stopped").toBeTruthy();
  await screenshot(page, "10-after-stop-list.png");
  await cancelPanel(page);
});

test("矩阵 g: FleetList 真实渲染 — 代理行 + hint + main + 运行中 tick + 持续存在 + 完成后清除 + 聊天回归", async () => {
  test.setTimeout(240_000);
  await cancelPanel(page);
  // 主会话历史仍在渲染（含子代理完成通知）
  const body = await page.evaluate(() => document.body.innerText);
  expect(body).toContain("Mock OK.");
  expect(body).toContain("E2E-SUBAGENT-TRIGGER");

  // 触发前台慢子代理（mock 延迟 30s，record 全程 running）——FleetList 的
  // belowEditor widget 应在子代理会话创建后注册并渲染出代理行。pi-web 0.8.8
  // 客户端把扩展 widget 渲染为可折叠 trigger chip（仅 2–3 行的 widget 自动
  // 展开；fleet 至少 4 行 → 折叠 chip），因此先等 chip、点击展开面板再断言。
  // S06-A-F001（FLEET_LIFECYCLE_ORACLE_GAP）修复①：Fleet 断言限定在 fleet
  // widget 自己的 DOM 子树内——trigger 按 `span.extension-widget-key` 定位，
  // 内容按 trigger id → panel aria-labelledby 关联定位，不再依赖页面级全局
  // 文本匹配（可能匹配到非 Fleet 元素/其他 widget）。
  //
  // 清除前置条件（S06-A-F001 修复③的后半）：先确认慢子代理【确实完成】。
  // 完成信号取 mock 模型服务器的权威计数 `slowFgResponses`（仅本次前台慢
  // 子代理的最终模型响应发出时自增，不受矩阵 f 后台慢子代理残留影响）——
  // 基线在触发【之前】采集，保证基线必然早于 ~30s 后的完成时刻（无竞态；
  // 聊天区"完成消息"计数不可靠：pi-web 聊天区折叠/视口外消息不贡献到
  // document.body.innerText，完成消息可能在 DOM 但不在 innerText 中）。
  // 只有完成信号到达后才断言 widget 清除（30s 运行窗口内的持续存在已由下方
  // 全窗口轮询保证——S06-A-F002 修复①：观测覆盖整个 30s 直到完成信号到达，
  // 不再只采样窗口前 ~18s）。
  const readSlowFgResponses = async (): Promise<number> => {
    const res = await fetch(mockStateUrl);
    const st = (await res.json()) as { slowFgResponses?: number };
    return st.slowFgResponses ?? 0;
  };
  const slowFgBase = await readSlowFgResponses();
  await sendMessage(page, TRIGGER_SLOW_FG);
  const fleetTrigger = page
    .locator("button.extension-widget-trigger")
    .filter({ has: page.locator("span.extension-widget-key", { hasText: "fleet" }) });
  const appearDeadline = Date.now() + 90_000;
  while (Date.now() < appearDeadline) {
    if ((await fleetTrigger.count()) > 0) break;
    await page.waitForTimeout(1_000);
  }
  expect(
    await fleetTrigger.count(),
    "FleetList widget 应渲染（fixture 项目 fleetView: true，扩展真实注册 belowEditor widget）",
  ).toBeGreaterThan(0);

  const triggerId = await fleetTrigger.getAttribute("id");
  expect(triggerId, "fleet trigger 应带 id（供 aria-labelledby 关联 panel）").toBeTruthy();
  await fleetTrigger.click();
  const fleetPre = page
    .locator(`section.extension-widget-panel[aria-labelledby="${triggerId}"]`)
    .locator("pre.extension-widget-content");
  await fleetPre.waitFor({ timeout: 10_000 });
  await screenshot(page, "11-fleet-list-running.png");

  // 行内容断言（fleet widget 子树内）：hint（inactive）/ main 行（选中态 ●）/ 代理行（description）/ 右侧统计
  const fleetText = (await fleetPre.textContent()) ?? "";
  expect(fleetText, "FleetList hint 行").toContain("← for agents");
  expect(fleetText, "FleetList main 行").toContain("● main");
  expect(fleetText, "代理行应含子代理 description").toContain("e2e slow fg task");
  expect(fleetText, "代理行右侧应有 tokens 统计").toMatch(/↓\s*[\d.]+k?\s*tokens/);

  // 运行中 tick：elapsed 秒数【绑定到慢子代理自己的行】——按 description 定位行、
  // 只读该行右侧的秒数（"Ns · ↓ tokens"），不再取全局首个秒数（S06-A-F001
  // 修复②：全局首个秒数可能来自其他代理行/旧内容）。
  const SLOW_ROW_MARKER = "e2e slow fg task";
  const slowRowElapsed = (text: string): number => {
    const line = text.split("\n").find((l) => l.includes(SLOW_ROW_MARKER));
    const m = line?.match(/(\d+)s\s*·\s*↓/);
    return m ? Number(m[1]) : -1;
  };
  expect(slowRowElapsed(fleetText), "慢子代理行应有运行秒数").toBeGreaterThanOrEqual(0);
  let ticked = false;
  let tickPair = "";
  for (let attempt = 0; attempt < 2 && !ticked; attempt++) {
    const e1 = slowRowElapsed((await fleetPre.textContent()) ?? "");
    await page.waitForTimeout(3_000);
    const e2 = slowRowElapsed((await fleetPre.textContent()) ?? "");
    tickPair = `${e1}s → ${e2}s`;
    ticked = e2 > e1 && e1 >= 0;
  }
  expect(ticked, `慢子代理行 elapsed 应递增（${tickPair}）`).toBeTruthy();

  // S06-A-F002 修复①（FLEET_LIFECYCLE_RUNNING_WINDOW_GAP）：运行窗口全覆盖 +
  // 完成信号前置合并为单一轮询。mock 慢响应 30s，而旧实现只在窗口前 ~18s 采样
  // （2×3s tick + 3×4s 采样）——若 Fleet 在 15s 后、30s 完成信号前提前消失，
  // 后续"完成后 widget 清除"断言仍会通过（假绿）。现在从 tick 检查后起每
  // ~1.5s 采样一次，每个采样点都先断言 Fleet trigger 与慢子代理行【持续存在】，
  // 再轮询 mock 完成信号（slowFgResponses，响应真正发送后计数，见
  // mock-openai-server.mjs）——直到 30s 完成信号到达才允许 trigger 消失：
  // 整段运行窗口（含 15s→30s 段）均被观测覆盖，提前注销必使存在性断言失败。
  // 采样顺序保证无竞态：先断言存在再读完成计数；完成信号到达时 widget 仍在
  // finished linger（~4s）内，故完成瞬间的采样不会因正常清除流程而误报。
  const slowFgDeadline = Date.now() + 90_000;
  let completed = false;
  let maxObserved = slowFgBase;
  let windowSamples = 0;
  while (Date.now() < slowFgDeadline) {
    windowSamples++;
    expect(
      await fleetTrigger.count(),
      `运行窗口采样 ${windowSamples}（完成信号前）：FleetList trigger 应持续存在`,
    ).toBeGreaterThan(0);
    expect(
      (await fleetPre.textContent()) ?? "",
      `运行窗口采样 ${windowSamples}（完成信号前）：慢子代理行应仍在`,
    ).toContain(SLOW_ROW_MARKER);
    const n = await readSlowFgResponses();
    maxObserved = Math.max(maxObserved, n);
    if (n > slowFgBase) {
      completed = true;
      break;
    }
    await page.waitForTimeout(1_500);
  }
  expect(
    completed,
    `慢子代理完成信号（mock slowFgResponses 应超过触发前基线 ${slowFgBase}）应到达（观察峰值 ${maxObserved}，窗口采样 ${windowSamples} 次）`,
  ).toBeTruthy();

  // 输入区可用（交互表面不崩溃，F001 语义）：pi-web 在代理回合运行期间把标准
  // 输入框替换为 "Steer now / queue follow-up..." 输入框（textarea 不在 DOM），
  // 回合结束（含主代理收尾轮）后标准输入框才回归。该检查必须放在完成信号之后：
  // 若像初版 F002 修复那样提前到 tick 检查后执行，会等待整个 ~30s 回合结束而
  // 撞上 25s actionTimeout（复跑实证）。
  expect(await page.locator('textarea[placeholder*="Message"]').isEnabled()).toBeTruthy();

  // 完成后 FleetList 才清除（finished linger ~4s 后 widget 移除，客户端 chip 消失）
  const clearDeadline = Date.now() + 60_000;
  while (Date.now() < clearDeadline) {
    if ((await fleetTrigger.count()) === 0) break;
    await page.waitForTimeout(1_000);
  }
  expect(await fleetTrigger.count(), "慢子代理完成后 FleetList 才清除（linger 后 drop out）").toBe(0);

  // 普通对话仍可往返（mock 模型 → 明文回复）
  const before = (await page.evaluate(() => document.body.innerText)).split("Mock OK.").length - 1;
  await sendMessage(page, "ping");
  const deadline = Date.now() + 40_000;
  let answered = false;
  while (Date.now() < deadline) {
    const count = (await page.evaluate(() => document.body.innerText)).split("Mock OK.").length - 1;
    if (count > before) {
      answered = true;
      break;
    }
    await page.waitForTimeout(1_000);
  }
  expect(answered, "Fleet 输入应得到模型回复（不退化）").toBeTruthy();
  await screenshot(page, "12-fleet-chat-regression.png");
  expect(pageErrors, `无未捕获页面异常: ${pageErrors.join(" | ")}`).toEqual([]);
  // 记录（不失败）：浏览器 console 错误仅作诊断
  test.info().annotations.push({ type: "console-errors", description: JSON.stringify(consoleErrors) });
});
