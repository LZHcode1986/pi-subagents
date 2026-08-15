/**
 * PO: REF-S02-A-ACCEPTANCE, REF-S02-A-SEAM, REF-S02-A-ORACLE,
 *      REF-S04-A-ACCEPTANCE, REF-S04-A-SEAM, REF-S04-A-ORACLE
 *
 * /agent-view command (S02-A-T01 + S04-A-T01) — registered entry + no-arg flow:
 * - `pi.registerCommand("agent-view")` exists with a handler (seam: REF-S02-A-SEAM);
 * - the no-arg handler lists TOP-LEVEL agents only (parentAgentId filtered out),
 *   one select option per agent carrying name/status/model/thinking/turns/tokens/
 *   duration — model + stats formatted via agent-runtime.ts
 *   (formatAgentRuntimeModel / formatAgentRuntimeStats), NOT inlined;
 * - empty state → `ctx.ui.notify` ("No agents."), no select;
 * - selecting an option now opens the S04-A ops menu FIRST (showAgentOpsMenu,
 *   user decision 2026-08-15 / ADR-003): View conversation / Steer / Stop /
 *   Show runtime / Back; View opens that agent's conversation viewer and back
 *   navigation re-shows the list (same pattern as showRunningAgents); Stop is
 *   only offered for queued/running agents — the only statuses where
 *   manager.abort returns true — and goes through manager.abort; Steer goes
 *   through ctx.ui.input + manager.steer; Show
 *   runtime renders the agent-runtime.ts-formatted panel (FR-006, not inlined);
 * - `/agent-view <id>` direct-open keeps opening the viewer WITHOUT the menu
 *   (S02-A-T02 accepted behavior unchanged).
 *
 * S05-A-T01 (AWI-006, REF-S05-A-SEAM/ORACLE): cross-interface consistency —
 * the list option's stats segment, the Viewer Header stats and the Show
 * runtime panel stats all consume `formatAgentRuntimeStats` output verbatim
 * (missing turns → "—", zero tokens → "—", missing context% → "(—%)" come
 * from the seam alone — index.ts has no UI-side fallback branch), and the
 * list option's thinking uses `formatAgentRuntimeThinking` (the inline
 * `runtime?.thinking ?? invocation?.thinking ?? "inherit"` chain is gone).
 *
 * Two fixture styles:
 * - REAL spawned background agent (live `agentActivity` ⇒ the turns part is
 *   present in the option; proves the activity→option wiring);
 * - fake-manager records via a hybrid AgentManager (exact literal expectations,
 *   incl. nested-agent filtering and the model/thinking fallback chain).
 * Expected values are literals — never recomputed by the code under test.
 * Steer/Stop assertions spy on the AgentManager prototype so the calls provably
 * go through manager methods and never touch the session directly (S04-A-SEAM).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/agent-runner.js", async () => {
  const actual = await vi.importActual<typeof import("../src/agent-runner.js")>("../src/agent-runner.js");
  return { ...actual, runAgent: vi.fn() };
});

// Capture every ConversationViewer construction so tests can assert WHICH agent
// record the no-arg flow opens.
const { viewerInstances } = vi.hoisted(() => ({ viewerInstances: [] as Array<Record<string, unknown>> }));

vi.mock("../src/ui/conversation-viewer.js", () => {
  class ConversationViewer {
    constructor(
      public tui: unknown,
      public session: unknown,
      public record: unknown,
      public activity: unknown,
      public theme: unknown,
      public done: unknown,
      public onStop: unknown,
      public keybindings: unknown,
      public onSteer: unknown,
    ) {
      viewerInstances.push({ tui, session, record, activity, theme, done, onStop, keybindings, onSteer });
    }
  }
  return { ConversationViewer, VIEWPORT_HEIGHT_PCT: 80 };
});

// Hybrid AgentManager: when fixture records are set, `listAgents()` serves them
// (deterministic unit assertions); otherwise it delegates to the REAL manager so
// the real spawn path (live activity) keeps working in the same file.
const { managerFixtures } = vi.hoisted(() => ({ managerFixtures: [] as Array<Record<string, unknown>> }));

vi.mock("../src/agent-manager.js", async () => {
  const actual = await vi.importActual<typeof import("../src/agent-manager.js")>("../src/agent-manager.js");
  return {
    ...actual,
    AgentManager: class extends actual.AgentManager {
      listAgents(): Array<Record<string, unknown>> {
        if (managerFixtures.length > 0) return managerFixtures;
        return super.listAgents();
      }
    },
  };
});

import { AgentManager } from "../src/agent-manager.js";
import { runAgent } from "../src/agent-runner.js";
import subagentsExtension from "../src/index.js";
import type { AgentRecord } from "../src/types.js";

function makePi() {
  const tools = new Map<string, any>();
  const commands = new Map<string, { description: string; handler: (args: string[], ctx: any) => Promise<void> }>();
  const pi = {
    registerMessageRenderer: vi.fn(),
    registerTool: vi.fn((t: any) => tools.set(t.name, t)),
    registerCommand: vi.fn((name: string, def: any) => commands.set(name, def)),
    on: vi.fn(),
    events: { emit: vi.fn(), on: vi.fn(() => vi.fn()) },
    appendEntry: vi.fn(),
    sendMessage: vi.fn(),
  } as any;
  return { pi, tools, commands };
}

function ui() {
  return {
    setStatus: vi.fn(),
    setWidget: vi.fn(),
    notify: vi.fn(),
    select: vi.fn().mockResolvedValue(undefined),
    custom: vi.fn((cb: any) => {
      cb(undefined, undefined, undefined, () => undefined);
      return Promise.resolve(undefined);
    }),
    input: vi.fn(),
    editor: vi.fn(),
    confirm: vi.fn(),
  };
}

function ctx(uiMock: ReturnType<typeof ui>) {
  return {
    hasUI: true,
    ui: uiMock,
    cwd: process.cwd(),
    model: undefined,
    modelRegistry: { find: vi.fn(), getAvailable: vi.fn(() => []) },
    sessionManager: { getSessionId: () => "s1", getBranch: () => [] },
    getSystemPrompt: () => "parent",
  } as any;
}

const textOf = (r: any): string => r.content[0].text;
const flush = async () => {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
};

/** Deterministic top-level record: 3.0k lifetime tokens, 5.0s duration. */
function fixtureRecord(overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: "agent-1",
    type: "general-purpose",
    description: "Alpha agent",
    status: "completed",
    toolUses: 3,
    startedAt: 0,
    completedAt: 5000,
    session: { dispose: vi.fn() } as any,
    lifetimeUsage: { input: 2000, output: 1000, cacheWrite: 0 },
    compactionCount: 0,
    ...overrides,
  };
}

describe("agent-view command — registration", () => {
  let tmpDir: string;
  let agentDir: string;
  let prevCwd: string;
  let prevAgentDir: string | undefined;
  let prevHome: string | undefined;

  beforeEach(() => {
    // Isolate from the host's GLOBAL ~/.pi/agent/subagents.json (e.g. a dev
    // machine may set disableDefaultAgents=true) — the extension applies global
    // settings at init, which would otherwise leak module-level state.
    viewerInstances.length = 0;
    managerFixtures.length = 0;
    tmpDir = mkdtempSync(join(tmpdir(), "pi-av-reg-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-av-reg-agentdir-"));
    prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    prevHome = process.env.HOME;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.HOME = agentDir;
    prevCwd = process.cwd();
    mkdirSync(join(tmpDir, ".pi"), { recursive: true });
    writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ schedulingEnabled: false }));
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(prevCwd);
    if (prevAgentDir == null) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevHome == null) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(agentDir, { recursive: true, force: true });
  });

  it("registers /agent-view with a handler", () => {
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const cmd = commands.get("agent-view");
    expect(cmd).toBeDefined();
    expect(cmd?.description).toBeTruthy();
    expect(typeof cmd?.handler).toBe("function");
  });
});

describe("agent-view command — no-arg flow (real extension)", () => {
  let tmpDir: string;
  let agentDir: string;
  let prevCwd: string;
  let prevAgentDir: string | undefined;
  let prevHome: string | undefined;

  beforeEach(() => {
    viewerInstances.length = 0;
    managerFixtures.length = 0;
    tmpDir = mkdtempSync(join(tmpdir(), "pi-av-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-av-agentdir-"));
    prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    prevHome = process.env.HOME;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.HOME = agentDir;
    prevCwd = process.cwd();
    mkdirSync(join(tmpDir, ".pi"), { recursive: true });
    writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ schedulingEnabled: false }));
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(prevCwd);
    if (prevAgentDir == null) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevHome == null) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(agentDir, { recursive: true, force: true });
  });

  it("notifies on the empty state without opening a select", async () => {
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const uiMock = ui();
    await commands.get("agent-view")!.handler([], ctx(uiMock));
    expect(uiMock.notify).toHaveBeenCalledWith("No agents.", "info");
    expect(uiMock.select).not.toHaveBeenCalled();
  });

  it("lists a spawned background agent with the runtime-formatted option, opens the ops menu on select, and re-lists on back", async () => {
    const { pi, commands, tools } = makePi();
    subagentsExtension(pi);
    vi.mocked(runAgent).mockResolvedValue({
      responseText: "THE-RESULT",
      session: { dispose: vi.fn() } as any,
      aborted: false,
      steered: false,
    });

    const uiMock = ui();
    const spawn = await tools.get("Agent").execute(
      "tc-spawn",
      { prompt: "go", description: "S02-A-T01 fixture", subagent_type: "general-purpose", run_in_background: true },
      undefined,
      undefined,
      ctx(uiMock),
    );
    const id = textOf(spawn).match(/Agent ID: (\S+)/)?.[1];
    expect(id).toBeTruthy();
    await flush();

    // First select → pick the (only) list option; second select → the ops
    // menu's View conversation; back-navigation select → cancel.
    const select = uiMock.select as ReturnType<typeof vi.fn>;
    let selectCalls = 0;
    select.mockImplementation((_title: string, options: string[]) => {
      selectCalls++;
      if (selectCalls === 1) return Promise.resolve(options[0]);
      if (selectCalls === 2) return Promise.resolve(options.find(o => o === "View conversation"));
      return Promise.resolve(undefined);
    });

    await commands.get("agent-view")!.handler([], ctx(uiMock));

    // List → ops menu → (View) viewer → re-list (back-navigation), then cancelled on the second list.
    expect(select).toHaveBeenCalledTimes(3);
    // The completed spawned agent's menu offers no Stop (state constraint).
    const menuOptions = select.mock.calls[1][1] as string[];
    expect(menuOptions).toEqual(["View conversation", "Steer", "Show runtime", "Back"]);
    const options = select.mock.calls[0][1] as string[];
    expect(options).toHaveLength(1);
    const opt = options[0];
    // name + description
    expect(opt).toContain("Agent (S02-A-T01 fixture)");
    // status
    expect(opt).toContain("completed");
    // model + thinking: no runtime resolved on the mocked run → "inherit" chain
    expect(opt).toContain("inherit");
    expect(opt).toContain("thinking: inherit");
    // turns come from the live activity (spawned path)
    expect(opt).toMatch(/↻1/);
    // duration suffix from formatAgentRuntimeStats
    expect(opt).toMatch(/· \d+\.\ds$/);

    // Viewer opened exactly once, with the spawned record (menu View → viewer).
    expect(uiMock.custom).toHaveBeenCalledTimes(1);
    expect(viewerInstances).toHaveLength(1);
    expect((viewerInstances[0].record as any).id).toBe(id);
  });
});

describe("agent-view command — list building (fixture records)", () => {
  let tmpDir: string;
  let agentDir: string;
  let prevCwd: string;
  let prevAgentDir: string | undefined;
  let prevHome: string | undefined;

  beforeEach(() => {
    viewerInstances.length = 0;
    managerFixtures.length = 0;
    tmpDir = mkdtempSync(join(tmpdir(), "pi-av-unit-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-av-unit-agentdir-"));
    prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    prevHome = process.env.HOME;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.HOME = agentDir;
    prevCwd = process.cwd();
    mkdirSync(join(tmpDir, ".pi"), { recursive: true });
    writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ schedulingEnabled: false }));
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(prevCwd);
    if (prevAgentDir == null) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevHome == null) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(agentDir, { recursive: true, force: true });
  });

  it("lists only top-level agents (parentAgentId filtered)", async () => {
    managerFixtures.push(
      fixtureRecord({ id: "top-1", description: "Alpha agent" }),
      fixtureRecord({ id: "nested-1", description: "Nested agent", parentAgentId: "top-1" }),
    );
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const uiMock = ui();
    await commands.get("agent-view")!.handler([], ctx(uiMock));

    const select = uiMock.select as ReturnType<typeof vi.fn>;
    expect(select).toHaveBeenCalledTimes(1);
    const options = select.mock.calls[0][1] as string[];
    expect(options).toHaveLength(1);
    expect(options[0]).toContain("Alpha agent");
    expect(options[0]).not.toContain("Nested agent");
  });

  it("formats each option with name/status/model/thinking/turns/token/duration via agent-runtime.ts", async () => {
    managerFixtures.push(
      fixtureRecord({
        id: "agent-1",
        description: "Alpha agent",
        runtime: { provider: "opencode-go", modelId: "deepseek-v4-pro", thinking: "high" },
      }),
    );
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const uiMock = ui();
    await commands.get("agent-view")!.handler([], ctx(uiMock));

    const select = uiMock.select as ReturnType<typeof vi.fn>;
    const options = select.mock.calls[0][1] as string[];
    expect(options).toHaveLength(1);
    // name · status · model (formatAgentRuntimeModel) · thinking ·
    // stats (formatAgentRuntimeStats verbatim: no activity ⇒ seam turns
    // fallback "—"; no session ⇒ seam context% fallback "(—%)"; duration)
    // (S02-A-F001: options carry a stable `[id]` identity prefix)
    expect(options[0]).toBe(
      "[agent-1] Agent (Alpha agent) · completed · opencode-go/deepseek-v4-pro · thinking: high · — · 3.0k token (—%) · 5.0s",
    );
    // The stats segment is the seam output verbatim (REF-S05-A-SEAM): no
    // activity ⇒ seam turns fallback "—"; no session ⇒ seam context% fallback
    // "(—%)" — index.ts builds no "—"/"(—%)" string itself.
  });

  it("falls back to invocation fields for model/thinking", async () => {
    managerFixtures.push(
      fixtureRecord({
        id: "agent-2",
        description: "Beta agent",
        runtime: undefined,
        invocation: { modelName: "haiku", thinking: "low" },
      }),
    );
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const uiMock = ui();
    await commands.get("agent-view")!.handler([], ctx(uiMock));

    const select = uiMock.select as ReturnType<typeof vi.fn>;
    const options = select.mock.calls[0][1] as string[];
    expect(options[0]).toContain("haiku");
    expect(options[0]).toContain("thinking: low");
  });

  it("falls back to inherit when model/thinking are unknown", async () => {
    managerFixtures.push(fixtureRecord({ id: "agent-3", description: "Gamma agent", runtime: undefined }));
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const uiMock = ui();
    await commands.get("agent-view")!.handler([], ctx(uiMock));

    const select = uiMock.select as ReturnType<typeof vi.fn>;
    const options = select.mock.calls[0][1] as string[];
    expect(options[0]).toContain("· inherit · thinking: inherit ·");
  });

  it("opens the ops menu for the selected agent, View opens the viewer, and re-lists on back", async () => {
    managerFixtures.push(
      fixtureRecord({ id: "top-1", description: "Alpha agent" }),
      fixtureRecord({ id: "top-2", description: "Beta agent", runtime: { provider: "p", modelId: "m" } }),
    );
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const uiMock = ui();
    const select = uiMock.select as ReturnType<typeof vi.fn>;
    let selectCalls = 0;
    select.mockImplementation((_title: string, options: string[]) => {
      selectCalls++;
      // 1st call: list → pick the SECOND agent; 2nd call: ops menu → View;
      // 3rd call: re-list → cancel.
      if (selectCalls === 1) return Promise.resolve(options[1]);
      if (selectCalls === 2) return Promise.resolve(options.find(o => o === "View conversation"));
      return Promise.resolve(undefined);
    });

    await commands.get("agent-view")!.handler([], ctx(uiMock));

    expect(select).toHaveBeenCalledTimes(3); // list → ops menu → viewer → re-list
    // The menu layer sits between the list and the viewer (S04-A-T01).
    const menuOptions = select.mock.calls[1][1] as string[];
    expect(menuOptions).toEqual(["View conversation", "Steer", "Show runtime", "Back"]);
    expect(uiMock.custom).toHaveBeenCalledTimes(1);
    expect(viewerInstances).toHaveLength(1);
    expect((viewerInstances[0].record as any).id).toBe("top-2");
  });
});

describe("agent-view command — S02-A-F001 repair (identity + truncation)", () => {
  let tmpDir: string;
  let agentDir: string;
  let prevCwd: string;
  let prevAgentDir: string | undefined;
  let prevHome: string | undefined;

  beforeEach(() => {
    viewerInstances.length = 0;
    managerFixtures.length = 0;
    tmpDir = mkdtempSync(join(tmpdir(), "pi-av-f001-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-av-f001-agentdir-"));
    prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    prevHome = process.env.HOME;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.HOME = agentDir;
    prevCwd = process.cwd();
    mkdirSync(join(tmpDir, ".pi"), { recursive: true });
    writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ schedulingEnabled: false }));
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(prevCwd);
    if (prevAgentDir == null) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevHome == null) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(agentDir, { recursive: true, force: true });
  });

  it("resolves the second of two identically-rendered options to the second agent (S02-A-F001)", async () => {
    // Two top-level agents whose full option text is byte-identical (same
    // display name, description, status, model, thinking, stats). Pre-fix,
    // options.indexOf(choice) returned 0 for BOTH rows, so clicking the second
    // row opened the FIRST agent (identity mapping not unique).
    managerFixtures.push(
      fixtureRecord({ id: "dup-1", description: "Same agent", runtime: { provider: "p", modelId: "m" } }),
      fixtureRecord({ id: "dup-2", description: "Same agent", runtime: { provider: "p", modelId: "m" } }),
    );
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const uiMock = ui();
    const select = uiMock.select as ReturnType<typeof vi.fn>;
    let selectCalls = 0;
    select.mockImplementation((_title: string, options: string[]) => {
      selectCalls++;
      // 1st call: list → pick the SECOND row; 2nd call: ops menu → View;
      // 3rd call: re-list → cancel.
      if (selectCalls === 1) return Promise.resolve(options[1]);
      if (selectCalls === 2) return Promise.resolve(options.find(o => o === "View conversation"));
      return Promise.resolve(undefined);
    });

    await commands.get("agent-view")!.handler([], ctx(uiMock));

    const options = select.mock.calls[0][1] as string[];
    // Both options carry the same VISIBLE text (after the identity prefix)...
    const visible = (o: string) => o.replace(/^\[[^\]]+\] /, "");
    expect(visible(options[0])).toBe(visible(options[1]));
    // ...but the options themselves are unique (stable `[id]` identity prefix).
    expect(options[0]).not.toBe(options[1]);

    // The second row resolves to dup-2 through the ops menu → viewer.
    expect(uiMock.custom).toHaveBeenCalledTimes(1);
    expect(viewerInstances).toHaveLength(1);
    // Selecting the SECOND row must open the SECOND agent — not the first
    // (pre-fix: options.indexOf(choice) === 0 → dup-1).
    expect((viewerInstances[0].record as any).id).toBe("dup-2");
  });

  it("truncates overlong description/model text and bounds the option width (S02-A-F001)", async () => {
    const longDesc = "D".repeat(200);
    const longModel = "M".repeat(150);
    managerFixtures.push(
      fixtureRecord({
        id: "long-1",
        description: longDesc,
        runtime: { provider: "p", modelId: longModel },
      }),
    );
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const uiMock = ui();
    const select = uiMock.select as ReturnType<typeof vi.fn>;
    select.mockResolvedValue(undefined); // no selection; only option text matters

    await commands.get("agent-view")!.handler([], ctx(uiMock));

    const options = select.mock.calls[0][1] as string[];
    const opt = options[0];
    // Raw long text is never spliced in verbatim (pre-fix: it was).
    expect(opt).not.toContain(longDesc);
    expect(opt).not.toContain(longModel);
    // Truncation marker present.
    expect(opt).toContain("…");
    // Total option width bounded (AGENT_OPTION_MAX_WIDTH = 120; HP-001:
    // options short and clear, fixed select layout must not break).
    expect(opt.length).toBeLessThanOrEqual(120);
    // Identity prefix survives truncation (selection resolution stays intact).
    expect(opt).toMatch(/^\[long-1\] /);
    // Structure intact: single line, field separators preserved.
    expect(opt).toContain("·");
    expect(opt).not.toContain("\n");
  });
});

describe("agent-view command — ops menu (S04-A-T01)", () => {
  let tmpDir: string;
  let agentDir: string;
  let prevCwd: string;
  let prevAgentDir: string | undefined;
  let prevHome: string | undefined;

  beforeEach(() => {
    viewerInstances.length = 0;
    managerFixtures.length = 0;
    tmpDir = mkdtempSync(join(tmpdir(), "pi-av-menu-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-av-menu-agentdir-"));
    prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    prevHome = process.env.HOME;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.HOME = agentDir;
    prevCwd = process.cwd();
    mkdirSync(join(tmpDir, ".pi"), { recursive: true });
    writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ schedulingEnabled: false }));
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(prevCwd);
    if (prevAgentDir == null) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevHome == null) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(agentDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** Run the no-arg /agent-view flow with a scripted select sequence. */
  const runFlow = async (uiMock: ReturnType<typeof ui>, picks: Array<(options: string[]) => string | undefined>) => {
    const select = uiMock.select as ReturnType<typeof vi.fn>;
    let calls = 0;
    select.mockImplementation((_title: string, options: string[]) => {
      const pick = picks[Math.min(calls, picks.length - 1)];
      calls++;
      return Promise.resolve(pick ? pick(options) : undefined);
    });
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    await commands.get("agent-view")!.handler([], ctx(uiMock));
    return select;
  };

  it("offers Stop only for queued/running agents and omits it for stopped/aborted/steered/completed/error agents", async () => {
    // running → Stop offered (manager.abort returns true for running).
    managerFixtures.push(fixtureRecord({ id: "run-1", description: "Running agent", status: "running" }));
    let uiMock = ui();
    let select = await runFlow(uiMock, [o => o[0], () => undefined]);
    expect(select.mock.calls[1][1]).toEqual(["View conversation", "Steer", "Stop", "Show runtime", "Back"]);
    expect(uiMock.notify).not.toHaveBeenCalled();
    expect(uiMock.custom).not.toHaveBeenCalled();

    // queued → Stop offered (manager.abort removes it from the queue and returns true).
    managerFixtures.length = 0;
    managerFixtures.push(fixtureRecord({ id: "queued-1", description: "Queued agent", status: "queued" }));
    uiMock = ui();
    select = await runFlow(uiMock, [o => o[0], () => undefined]);
    expect(select.mock.calls[1][1]).toEqual(["View conversation", "Steer", "Stop", "Show runtime", "Back"]);

    // stopped → no Stop (abort() returns false for settled statuses; CV
    // counterexample: reopening the menu after Stop must not offer Stop again).
    managerFixtures.length = 0;
    managerFixtures.push(fixtureRecord({ id: "stop-1", description: "Stopped agent", status: "stopped" }));
    uiMock = ui();
    select = await runFlow(uiMock, [o => o[0], () => undefined]);
    expect(select.mock.calls[1][1]).toEqual(["View conversation", "Steer", "Show runtime", "Back"]);

    // aborted → no Stop (same settled-status rule).
    managerFixtures.length = 0;
    managerFixtures.push(fixtureRecord({ id: "abort-1", description: "Aborted agent", status: "aborted" }));
    uiMock = ui();
    select = await runFlow(uiMock, [o => o[0], () => undefined]);
    expect(select.mock.calls[1][1]).toEqual(["View conversation", "Steer", "Show runtime", "Back"]);

    // steered → no Stop (same settled-status rule).
    managerFixtures.length = 0;
    managerFixtures.push(fixtureRecord({ id: "steer-1", description: "Steered agent", status: "steered" }));
    uiMock = ui();
    select = await runFlow(uiMock, [o => o[0], () => undefined]);
    expect(select.mock.calls[1][1]).toEqual(["View conversation", "Steer", "Show runtime", "Back"]);

    // completed → no Stop.
    managerFixtures.length = 0;
    managerFixtures.push(fixtureRecord({ id: "done-1", description: "Done agent", status: "completed" }));
    uiMock = ui();
    select = await runFlow(uiMock, [o => o[0], () => undefined]);
    expect(select.mock.calls[1][1]).toEqual(["View conversation", "Steer", "Show runtime", "Back"]);

    // error → no Stop.
    managerFixtures.length = 0;
    managerFixtures.push(fixtureRecord({ id: "err-1", description: "Failed agent", status: "error" }));
    uiMock = ui();
    select = await runFlow(uiMock, [o => o[0], () => undefined]);
    expect(select.mock.calls[1][1]).toEqual(["View conversation", "Steer", "Show runtime", "Back"]);
    expect(uiMock.notify).not.toHaveBeenCalled();
  });

  it("Steer prompts via ctx.ui.input and sends through manager.steer, never touching the session", async () => {
    const session = { dispose: vi.fn(), steer: vi.fn() } as any;
    managerFixtures.push(fixtureRecord({ id: "agent-1", description: "Alpha agent", status: "running", session }));
    const steerSpy = vi.spyOn(AgentManager.prototype, "steer").mockReturnValue(true);
    const uiMock = ui();
    (uiMock.input as ReturnType<typeof vi.fn>).mockResolvedValue("hello");
    const select = await runFlow(uiMock, [o => o[0], o => o.find(x => x === "Steer"), () => undefined]);

    expect(uiMock.input).toHaveBeenCalledWith("Steer message");
    expect(steerSpy).toHaveBeenCalledWith("agent-1", "hello");
    expect(session.steer).not.toHaveBeenCalled();
    // Back-navigation re-list after the menu action.
    expect(select).toHaveBeenCalledTimes(3);
    expect(uiMock.custom).not.toHaveBeenCalled();
  });

  it("does not steer on empty input", async () => {
    managerFixtures.push(fixtureRecord({ id: "agent-1", description: "Alpha agent", status: "running" }));
    const steerSpy = vi.spyOn(AgentManager.prototype, "steer").mockReturnValue(true);
    const uiMock = ui();
    (uiMock.input as ReturnType<typeof vi.fn>).mockResolvedValue("   ");
    await runFlow(uiMock, [o => o[0], o => o.find(x => x === "Steer"), () => undefined]);

    expect(uiMock.input).toHaveBeenCalledTimes(1);
    expect(steerSpy).not.toHaveBeenCalled();
  });

  it("Stop calls manager.abort and notifies the success feedback", async () => {
    managerFixtures.push(fixtureRecord({ id: "agent-1", description: "Alpha agent", status: "running" }));
    const abortSpy = vi.spyOn(AgentManager.prototype, "abort").mockReturnValue(true);
    const uiMock = ui();
    await runFlow(uiMock, [o => o[0], o => o.find(x => x === "Stop"), () => undefined]);

    expect(abortSpy).toHaveBeenCalledWith("agent-1");
    expect(uiMock.notify).toHaveBeenCalledWith('Stopped "Alpha agent".', "info");
  });

  it("Stop notifies a failure feedback when manager.abort returns false (never crashes)", async () => {
    managerFixtures.push(fixtureRecord({ id: "agent-1", description: "Alpha agent", status: "running" }));
    const abortSpy = vi.spyOn(AgentManager.prototype, "abort").mockReturnValue(false);
    const uiMock = ui();
    await runFlow(uiMock, [o => o[0], o => o.find(x => x === "Stop"), () => undefined]);

    expect(abortSpy).toHaveBeenCalledWith("agent-1");
    expect(uiMock.notify).toHaveBeenCalledWith('Could not stop "Alpha agent" (status: running).', "warning");
  });

  it("Show runtime renders the agent-runtime.ts-formatted panel within 92 columns", async () => {
    managerFixtures.push(
      fixtureRecord({
        id: "agent-1",
        description: "Alpha agent",
        status: "running",
        runtime: { provider: "opencode-go", modelId: "deepseek-v4-pro", thinking: "high" },
      }),
    );
    const uiMock = ui();
    let panelView: { render: (w: number) => string[] } | undefined;
    (uiMock.custom as ReturnType<typeof vi.fn>).mockImplementation((cb: any) => {
      panelView = cb(undefined, undefined, undefined, () => undefined);
      return Promise.resolve(undefined);
    });
    await runFlow(uiMock, [o => o[0], o => o.find(x => x === "Show runtime"), () => undefined]);

    // The panel is a custom view (not the conversation viewer).
    expect(uiMock.custom).toHaveBeenCalledTimes(1);
    expect(viewerInstances).toHaveLength(0);
    const lines = panelView!.render(120);
    const text = lines.join("\n");
    // id / type / status / provider / model / thinking / stats(turns·token·context·duration)
    expect(text).toContain("id: agent-1");
    expect(text).toContain("type: Agent");
    expect(text).toContain("status: running");
    expect(text).toContain("provider: opencode-go");
    expect(text).toContain("model: opencode-go/deepseek-v4-pro");
    expect(text).toContain("thinking: high");
    expect(text).toContain("stats: — · 3.0k token (—%) · 5.0s");
    // HP-001: the panel stays usable within 92 columns.
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(92);
  });

  it("Back returns to the caller, which re-lists the agents", async () => {
    managerFixtures.push(fixtureRecord({ id: "agent-1", description: "Alpha agent", status: "running" }));
    const uiMock = ui();
    const select = await runFlow(uiMock, [o => o[0], o => o.find(x => x === "Back"), () => undefined]);

    expect(select).toHaveBeenCalledTimes(3); // list → menu → re-list
    const relisted = select.mock.calls[2][1] as string[];
    // The third select is the re-listed LIST (stable [id] options), not a menu.
    expect(relisted.some(o => o.startsWith("[agent-1]"))).toBe(true);
    expect(uiMock.custom).not.toHaveBeenCalled();
    expect(uiMock.notify).not.toHaveBeenCalled();
  });
});

describe("agent-view command — id direct-open flow (S02-A-T02)", () => {
  let tmpDir: string;
  let agentDir: string;
  let prevCwd: string;
  let prevAgentDir: string | undefined;
  let prevHome: string | undefined;

  beforeEach(() => {
    viewerInstances.length = 0;
    managerFixtures.length = 0;
    tmpDir = mkdtempSync(join(tmpdir(), "pi-av-id-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-av-id-agentdir-"));
    prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    prevHome = process.env.HOME;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.HOME = agentDir;
    prevCwd = process.cwd();
    mkdirSync(join(tmpDir, ".pi"), { recursive: true });
    writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ schedulingEnabled: false }));
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(prevCwd);
    if (prevAgentDir == null) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevHome == null) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(agentDir, { recursive: true, force: true });
  });

  it("routes no-arg to the list and an existing id to the direct open (parameter dispatch)", async () => {
    managerFixtures.push(fixtureRecord({ id: "agent-1", description: "Alpha agent" }));
    const { pi, commands } = makePi();
    subagentsExtension(pi);

    // No-arg → list flow (T01), no viewer.
    const uiList = ui();
    await commands.get("agent-view")!.handler([], ctx(uiList));
    expect(uiList.select).toHaveBeenCalledTimes(1);
    expect(uiList.custom).not.toHaveBeenCalled();

    // Existing id → direct open, no list.
    viewerInstances.length = 0;
    const uiDirect = ui();
    await commands.get("agent-view")!.handler(["agent-1"], ctx(uiDirect));
    expect(uiDirect.select).not.toHaveBeenCalled();
    expect(uiDirect.custom).toHaveBeenCalledTimes(1);
    expect(viewerInstances).toHaveLength(1);
    expect((viewerInstances[0].record as any).id).toBe("agent-1");
  });

  it("opens the viewer for the requested id even when it is not the first in the list", async () => {
    managerFixtures.push(
      fixtureRecord({ id: "agent-1", description: "Alpha agent" }),
      fixtureRecord({ id: "agent-2", description: "Beta agent" }),
    );
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const uiMock = ui();

    await commands.get("agent-view")!.handler(["agent-2"], ctx(uiMock));

    expect(uiMock.select).not.toHaveBeenCalled();
    expect(uiMock.custom).toHaveBeenCalledTimes(1);
    expect(viewerInstances).toHaveLength(1);
    expect((viewerInstances[0].record as any).id).toBe("agent-2");
  });

  it("notifies \"Agent <id> not found\" for an unknown id without crashing", async () => {
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const uiMock = ui();

    await commands.get("agent-view")!.handler(["missing-1"], ctx(uiMock));

    expect(uiMock.notify).toHaveBeenCalledWith("Agent missing-1 not found", "warning");
    expect(uiMock.select).not.toHaveBeenCalled();
    expect(uiMock.custom).not.toHaveBeenCalled();
    expect(uiMock.notify).toHaveBeenCalledTimes(1);
  });

  it("treats a nested agent id as not found (top-level boundary)", async () => {
    managerFixtures.push(
      fixtureRecord({ id: "top-1", description: "Alpha agent" }),
      fixtureRecord({ id: "nested-1", description: "Nested agent", parentAgentId: "top-1" }),
    );
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    const uiMock = ui();

    await commands.get("agent-view")!.handler(["nested-1"], ctx(uiMock));

    expect(uiMock.notify).toHaveBeenCalledWith("Agent nested-1 not found", "warning");
    expect(uiMock.custom).not.toHaveBeenCalled();
  });
});


describe("agent-view — cross-interface consistency + seam proof (S05-A-T01, AWI-006)", () => {
  let tmpDir: string;
  let agentDir: string;
  let prevCwd: string;
  let prevAgentDir: string | undefined;
  let prevHome: string | undefined;

  beforeEach(() => {
    viewerInstances.length = 0;
    managerFixtures.length = 0;
    tmpDir = mkdtempSync(join(tmpdir(), "pi-av-cons-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-av-cons-agentdir-"));
    prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    prevHome = process.env.HOME;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.HOME = agentDir;
    prevCwd = process.cwd();
    mkdirSync(join(tmpDir, ".pi"), { recursive: true });
    writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ schedulingEnabled: false }));
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(prevCwd);
    if (prevAgentDir == null) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevHome == null) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(agentDir, { recursive: true, force: true });
  });

  /** Plain (ANSI-free) theme so rendered strings are exact literals. */
  const plainTheme = { fg: (_c: string, t: string) => t, bold: (t: string) => t };

  /** Rich session with a configurable context% (percent null → missing). */
  const sessionOf = (percent: number | null) => ({
    messages: [] as any[],
    subscribe: vi.fn(() => vi.fn()),
    dispose: vi.fn(),
    getSessionStats: () => ({
      tokens: { input: 20000, output: 13800, cacheWrite: 0 },
      contextUsage: { percent },
    }),
  });

  /** The same record fed to all three UIs: 33.8k lifetime tokens, 12.3s. */
  function consistencyRecord(overrides: Partial<AgentRecord> = {}): AgentRecord {
    return fixtureRecord({
      id: "cons-1",
      description: "Consistency agent",
      runtime: { provider: "p", modelId: "m", thinking: "high" },
      session: sessionOf(45) as any,
      lifetimeUsage: { input: 20000, output: 13800, cacheWrite: 0 },
      completedAt: 12300,
      ...overrides,
    });
  }

  /** Live activity matching the record: 5/30 turns, same session/usage. */
  function consistencyActivity(session: any): any {
    return {
      activeTools: new Map(),
      toolUses: 3,
      responseText: "",
      turnCount: 5,
      maxTurns: 30,
      session,
      lifetimeUsage: { input: 20000, output: 13800, cacheWrite: 0 },
    };
  }

  /**
   * REAL ConversationViewer header line 1 (bypasses the file-level module
   * mock). In production the viewer receives the same activity the list/panel
   * read from the agentActivity map; in the fixture path that map is empty, so
   * callers pass `activity` explicitly (undefined → no-activity input, the
   * byte-identical comparison case).
   */
  async function realViewerLine1(record: AgentRecord, activity?: any): Promise<string> {
    const { ConversationViewer: RealViewer } =
      await vi.importActual<typeof import("../src/ui/conversation-viewer.js")>("../src/ui/conversation-viewer.js");
    const tui = { terminal: { rows: 40, columns: 92 }, requestRender: vi.fn() } as any;
    // The viewer session stub only feeds content lines; the header stats come
    // from record/activity via the seam, so a bare record (no session) still
    // renders its header correctly.
    const session = (record.session ?? sessionOf(45)) as any;
    const viewer = new RealViewer(tui, session, record, activity, plainTheme, vi.fn());
    return viewer.render(92)[1];
  }

  /** Run the list flow and return the option text for the first agent. */
  async function listOptionText(): Promise<string> {
    const uiMock = ui();
    (uiMock.select as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    await commands.get("agent-view")!.handler([], ctx(uiMock));
    return (uiMock.select.mock.calls[0][1] as string[])[0];
  }

  /** Run the ops menu → Show runtime and return the rendered panel text. */
  async function panelText(uiMock: ReturnType<typeof ui>): Promise<string> {
    let panelView: { render: (w: number) => string[] } | undefined;
    (uiMock.custom as ReturnType<typeof vi.fn>).mockImplementation((cb: any) => {
      panelView = cb(undefined, undefined, undefined, () => undefined);
      return Promise.resolve(undefined);
    });
    const select = uiMock.select as ReturnType<typeof vi.fn>;
    let calls = 0;
    select.mockImplementation((_title: string, options: string[]) => {
      calls++;
      if (calls === 1) return Promise.resolve(options[0]);
      if (calls === 2) return Promise.resolve(options.find(o => o === "Show runtime"));
      return Promise.resolve(undefined);
    });
    const { pi, commands } = makePi();
    subagentsExtension(pi);
    await commands.get("agent-view")!.handler([], ctx(uiMock));
    return panelView!.render(120).join("\n");
  }

  it("renders identical stats for the same record across list option, viewer header and runtime panel (full data)", async () => {
    const record = consistencyRecord();
    managerFixtures.push(record);

    // REF-S05-A-ORACLE: the same record/activity input → byte-identical stats
    // field in all three UIs. In the fixture path all three receive the same
    // input — no live activity (the agentActivity map is empty for fixture
    // records), session 45% present → the seam renders "—" for turns.
    const statsLiteral = "— · 33.8k token (45%) · 12.3s";

    const option = await listOptionText();
    expect(option.endsWith(`· ${statsLiteral}`)).toBe(true);

    const panel = await panelText(ui());
    expect(panel).toContain(`stats: ${statsLiteral}`);

    const viewerLine1 = await realViewerLine1(record, undefined);
    expect(viewerLine1).toContain(`3 tools · ${statsLiteral}`);

    // With the LIVE activity as input (the same activity the production
    // list/panel read from the agentActivity map), the viewer consumes the
    // seam's turns part verbatim — no viewer-side formatting.
    const liveLine1 = await realViewerLine1(record, consistencyActivity(record.session));
    expect(liveLine1).toContain("3 tools · ↻5≤30 · 33.8k token (45%) · 12.3s");

    // Same model/thinking across the list option and the panel (FR-006).
    expect(option).toContain("p/m · thinking: high");
    expect(panel).toContain("model: p/m");
    expect(panel).toContain("thinking: high");
  });

  it("renders the SAME seam fallbacks across all three UIs when turns/tokens/context% are missing (seam proof)", async () => {
    // No activity, zero usage, no session → the seam renders "— · — · 12.3s".
    const bare = consistencyRecord({
      runtime: undefined,
      lifetimeUsage: { input: 0, output: 0, cacheWrite: 0 },
      session: undefined,
      toolUses: 0,
    });
    managerFixtures.push(bare);
    const statsLiteral = "— · — · 12.3s";

    const option = await listOptionText();
    expect(option.endsWith(`· ${statsLiteral}`)).toBe(true);
    expect(option).toContain("· inherit · thinking: inherit ·"); // model/thinking chain too

    const panel = await panelText(ui());
    expect(panel).toContain(`stats: ${statsLiteral}`);

    const viewerLine1 = await realViewerLine1(bare, undefined);
    expect(viewerLine1).toContain(`· ${statsLiteral}`);

    // Seam proof (REF-S05-A-SEAM): the fallback markers appear in the UIs ONLY
    // because the seam produced them — index.ts / conversation-viewer.ts build
    // no "—"/"(—%)" string themselves (verified by grep: no such literals in
    // src/index.ts or src/ui/conversation-viewer.ts outside comments).
    expect(option).toContain("—");
    expect(panel).toContain("—");
    expect(viewerLine1).toContain("—");
    expect(viewerLine1).not.toContain("undefined");
    expect(viewerLine1).not.toContain("↻");
  });

  it("renders the same (—%) context% fallback across all three UIs when tokens exist but context% is missing", async () => {
    // Tokens present, session context% null, no live activity → the seam
    // renders "— · 3.0k token (—%) · 12.3s".
    const record = consistencyRecord({
      session: sessionOf(null) as any,
      lifetimeUsage: { input: 2000, output: 1000, cacheWrite: 0 },
    });
    managerFixtures.push(record);
    const statsLiteral = "— · 3.0k token (—%) · 12.3s";

    const option = await listOptionText();
    expect(option.endsWith(`· ${statsLiteral}`)).toBe(true);

    const panel = await panelText(ui());
    expect(panel).toContain(`stats: ${statsLiteral}`);

    const viewerLine1 = await realViewerLine1(record, undefined);
    expect(viewerLine1).toContain(statsLiteral);
    expect(viewerLine1).not.toContain("3.0k token ·"); // percent never silently dropped
    expect(viewerLine1).not.toContain("undefined");
  });
});
