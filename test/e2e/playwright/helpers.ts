/**
 * pi-web e2e lifecycle helpers (S06-A-T01 / AWI-007).
 *
 * Responsibilities:
 *  - spawn the mock model server and a REAL pi-web instance on an INDEPENDENT
 *    port (never 30141, which a user instance may occupy), with an isolated
 *    temp agent dir (PI_CODING_AGENT_DIR) so nothing user-global is touched
 *    and every run starts clean (repeatability);
 *  - write models.json (mock provider + the project agents' model overrides
 *    pointed at the mock server) and settings.json (default provider/model);
 *  - wait for pi-web readiness, and tear everything down afterwards
 *    (no stray processes / ports).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright/test";

/** Repo root = <repo>/pi-subagents/test/e2e/playwright -> up 4. */
export const REPO_ROOT = resolve(__dirname, "../../../../");
export const PI_SUBAGENTS_ROOT = join(REPO_ROOT, "pi-subagents");

/**
 * E2E fixture project (S06-A-T01 / AWI-007): a minimal pi project whose
 * `.pi/subagents.json` sets `fleetView: true` and whose `.pi/agents/general.md`
 * mirrors the repo's custom `general` agent (model override + tools) so agent
 * resolution and matrix assertions behave exactly like the repo project.
 *
 * The suite runs the session in THIS project (not the repo root) so the
 * FleetList below-editor widget is actually enabled and observable — the repo
 * root's own `.pi/subagents.json` sets `fleetView: false`, which would keep the
 * fleet panel invisible and make the matrix-g Fleet assertions vacuous.
 *
 * The fixture's `.pi/settings.json` points the `extensions` entry at the
 * pi-subagents package via a RELATIVE path (`../../../../..` — resolved by pi
 * against the PROJECT config dir `<project>/.pi` per package-manager
 * `getBaseDirForScope("project")`, i.e. `<repo>/pi-subagents`) so the fixture
 * carries no machine-specific absolute path and stays reproducible across
 * checkouts/CI (S06-A-F001 secondary fix).
 */
export const FLEET_PROJECT_DIR = join(PI_SUBAGENTS_ROOT, "test", "e2e", "fixtures", "fleet-project");

type BrowserTarget = { executablePath: string } | { channel: string };

/**
 * Resolve a usable Chromium for this environment (see playwright.config.ts).
 * 1. PI_WEB_E2E_BROWSER env var; 2. newest cached playwright headless shell;
 * 3. system Google Chrome via channel "chrome".
 */
export function resolveBrowserTarget(): BrowserTarget {
  const explicit = process.env.PI_WEB_E2E_BROWSER;
  if (explicit) return { executablePath: explicit };
  const cacheRoot = join(homedir(), ".cache", "ms-playwright");
  try {
    const shells = readdirSync(cacheRoot)
      .filter((d) => d.startsWith("chromium_headless_shell-"))
      .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()));
    for (const dir of shells) {
      const candidate = join(cacheRoot, dir, "chrome-headless-shell-linux64", "chrome-headless-shell");
      if (existsSync(candidate)) return { executablePath: candidate };
    }
  } catch {
    // no cache — fall through
  }
  return { channel: "chrome" };
}

export async function launchBrowser() {
  return chromium.launch({
    ...resolveBrowserTarget(),
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
}

export function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolvePort(port));
    });
  });
}

export async function waitForHttp(url: string, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return;
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error(`pi-web not ready at ${url} within ${timeoutMs}ms: ${String(lastErr)}`);
}

/** Spawn the mock model server; returns the port it listens on. */
export async function startMockServer(slowMs = 30000): Promise<{ port: number; proc: ChildProcess }> {
  const port = await getFreePort();
  const proc = spawnDetached(
    process.execPath,
    [join(PI_SUBAGENTS_ROOT, "test", "e2e", "playwright", "mock-openai-server.mjs")],
    {
      env: { ...process.env, MOCK_PORT: String(port), MOCK_SLOW_MS: String(slowMs) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  proc.stdout?.on("data", (d) => process.stdout.write(`[mock] ${d}`));
  proc.stderr?.on("data", (d) => process.stderr.write(`[mock:err] ${d}`));
  await waitForHttp(`http://127.0.0.1:${port}/__state`, 15_000);
  return { port, proc };
}

function writeModelsJson(agentDir: string, mockPort: number): void {
  const baseUrl = `http://127.0.0.1:${mockPort}/v1`;
  const model = {
    name: "Mock 1 (e2e)",
    api: "openai-completions",
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 16384,
  };
  // The project's .pi/agents/*.md carry model overrides (opencode-go/...,
  // openai-codex/...). Route those to the mock too — the model layer is the
  // only mocked layer; the extension itself runs for real.
  const routed = (reasoning: boolean) => ({ ...model, reasoning });
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify(
      {
        providers: {
          mock: { apiKey: "mock-key", models: [{ ...model, id: "mock-1" }] },
          "opencode-go": {
            apiKey: "mock-key",
            models: [{ ...routed(true), id: "deepseek-v4-flash", name: "DeepSeek V4 Flash (mocked)" }],
          },
          "openai-codex": {
            apiKey: "mock-key",
            models: [{ ...routed(true), id: "gpt-5.6-luna", name: "GPT 5.6 Luna (mocked)" }],
          },
        },
      },
      null,
      2,
    ),
  );
}

export interface PiWebHandle {
  port: number;
  baseUrl: string;
  proc: ChildProcess;
  agentDir: string;
}

/** Spawn a child in its own process group so the whole tree can be killed. */
function spawnDetached(command: string, args: string[], opts: Parameters<typeof spawn>[2]): ChildProcess {
  return spawn(command, args, { ...opts, detached: true });
}

/** Spawn a real pi-web instance on an independent port with an isolated agent dir. */
export async function startPiWeb(mockPort: number): Promise<PiWebHandle> {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-web-e2e-agent-"));
  writeModelsJson(agentDir, mockPort);
  // Default provider/model for the main session (avoids pi's built-in default
  // trying to reach a real provider with no auth).
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-1" }, null, 2),
  );
  const port = await getFreePort();
  // Pin the pi-web version: the suite's evidence baseline is 0.8.8, and an
  // unpinned `npx @agegr/pi-web` silently drifted to 0.8.9 (Next.js 16.3.1),
  // where extension belowEditor widgets did not reach the client. `npx pkg@ver`
  // resolves from the npx cache first (no network needed when cached).
  const proc = spawnDetached("npx", ["@agegr/pi-web@0.8.8", "-p", String(port), "--no-open"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: agentDir,
      PI_WEB_NO_OPEN: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout?.on("data", (d) => process.stdout.write(`[pi-web] ${d}`));
  proc.stderr?.on("data", (d) => process.stderr.write(`[pi-web:err] ${d}`));
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHttp(baseUrl);
  return { port, baseUrl, proc, agentDir };
}

/**
 * Terminate a detached process tree (SIGTERM → SIGKILL after 5s) and resolve
 * only once the process has actually exited. Callers MUST await this so the
 * test process never finishes while pi-web/mock children are still alive or
 * their ports not yet released (S06-A-F001 secondary fix: afterAll 异步清理
 * 未 await)。
 */
export async function stopProcess(proc: ChildProcess | undefined, label: string): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  // A process killed by a signal keeps `exitCode === null` (only `signalCode` is
  // set), so "exited" must accept either an exit code or a signal code.
  const exited = () => proc.exitCode !== null || proc.signalCode !== null;
  const killTree = (sig: NodeJS.Signals) => {
    try {
      // Negative pid = the whole process group (spawned detached).
      process.kill(-proc.pid, sig);
    } catch {
      try {
        proc.kill(sig);
      } catch {
        /* already gone */
      }
    }
  };
  // Poll until the child's exit state is observed (or the timeout elapses).
  const waitExit = (timeoutMs: number): Promise<boolean> =>
    new Promise((resolveExited) => {
      const deadline = Date.now() + timeoutMs;
      const timer = setInterval(() => {
        if (exited() || Date.now() >= deadline) {
          clearInterval(timer);
          resolveExited(exited());
        }
      }, 100);
    });
  killTree("SIGTERM");
  if (await waitExit(5000)) {
    console.log(`[e2e] ${label} exited (${proc.exitCode ?? proc.signalCode ?? "unknown"})`);
    return;
  }
  console.warn(`[e2e] ${label} did not exit within 5s of SIGTERM; sending SIGKILL`);
  killTree("SIGKILL");
  // S06-A-F002 secondary fix: the SIGKILL branch must ALSO confirm the exit
  // before returning (previously it resolved immediately after sending the
  // signal, so the caller could proceed while the child/its ports were still
  // alive). SIGKILL is uncatchable, so the process is guaranteed to die — we
  // just wait for the exit state to be observed before resolving.
  if (!(await waitExit(5000))) {
    console.warn(
      `[e2e] ${label} exit state still not observed 5s after SIGKILL (exitCode=${proc.exitCode ?? "null"}, signalCode=${proc.signalCode ?? "null"})`,
    );
  }
  console.log(`[e2e] ${label} exited (${proc.exitCode ?? proc.signalCode ?? "unknown"})`);
}

export const ARTIFACTS_DIR = join(PI_SUBAGENTS_ROOT, "test", "e2e", "playwright", "artifacts");

export function ensureArtifactsDir(): void {
  mkdirSync(ARTIFACTS_DIR, { recursive: true });
}

export function cleanupTempDir(agentDir: string | undefined): void {
  if (!agentDir) return;
  try {
    rmSync(agentDir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

export function dialogOf(page: Page) {
  return page.getByRole("dialog");
}

/** Dismiss any open extension select/menu panel via its Cancel button. */
export async function cancelPanel(page: Page): Promise<void> {
  const cancel = dialogOf(page).getByRole("button", { name: "Cancel", exact: true });
  if (await cancel.isVisible().catch(() => false)) {
    await cancel.click();
    await page.waitForTimeout(800);
  }
}

/**
 * Open /agent-view via the real web input and parse the `[id]` prefix of the
 * first record. Any open select panel is dismissed via Cancel first so
 * repeated invocations stay deterministic. Returns `empty: true` when the
 * command answers "No agents." (notify, no list panel).
 */
export async function openAgentView(
  page: Page,
): Promise<{ id: string | null; empty: boolean }> {
  await cancelPanel(page);
  await sendMessage(page, "/agent-view");
  const dialog = dialogOf(page);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await dialog.isVisible()) {
      const txt = await dialog.innerText();
      const m = txt.match(/\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{3,4})\]/);
      return m ? { id: m[1], empty: false } : { id: null, empty: false };
    }
    const body = await page.evaluate(() => document.body.innerText);
    if (body.includes("No agents.")) return { id: null, empty: true };
    await page.waitForTimeout(500);
  }
  throw new Error("/agent-view 未在超时内返回列表面板或 No agents. notify");
}

/** Id of the list line whose status is `running` (used by the Stop matrix). */
export async function openAgentViewRunning(page: Page): Promise<string | null> {
  const res = await openAgentView(page);
  if (!res.id) return null;
  const txt = await dialogOf(page).innerText();
  const line = txt.split("\n").find((l) => l.includes("running"));
  const m = line?.match(/\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{3,4})\]/);
  return m?.[1] ?? null;
}

/** Send a chat message through the real input and click Send. */
export async function sendMessage(page: Page, message: string): Promise<void> {
  const ta = page.locator('textarea[placeholder*="Message"]');
  await ta.fill(message);
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: "Send" }).click();
}

export const screenshot = (page: Page, name: string) =>
  page.screenshot({ path: join(ARTIFACTS_DIR, name), fullPage: false });

export function repoRootOf(): string {
  return REPO_ROOT;
}
