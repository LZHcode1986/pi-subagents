/**
 * PO: REF-S01-A-ACCEPTANCE, REF-S01-A-SEAM, REF-CONTRACT-RUNTIME
 *
 * AgentRecord.runtime write-back chain (S01-A-T02):
 * - agent-runner.ts `resolveRuntimeInfo(session)` — session.model
 *   (provider/id/name) + thinkingLevel → AgentRuntimeInfo | undefined
 * - agent-manager.ts onSessionCreated — writes the resolved info to
 *   record.runtime; when session.model is undefined before the first turn,
 *   leaves runtime empty (no crash) and backfills later (session event or
 *   post-run capture).
 *
 * Expected values are literals (oracle: contract-state-matrix
 * `AgentRecord-runtime`, hard-parts-register HP-002) — never computed by the
 * implementation under test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({
  createAgentSession: vi.fn(),
  // The real runAgent path constructs a DefaultResourceLoader and awaits
  // loader.reload() before creating the session — the stub needs those to
  // exist so the true seam (onSessionCreated forwarding) can be exercised.
  DefaultResourceLoader: class {
    reload = vi.fn(async () => {});
    getExtensions = vi.fn(() => ({ extensions: [] }));
  },
  getAgentDir: vi.fn(() => "/mock/agent-dir"),
  SessionManager: { inMemory: vi.fn(), create: vi.fn() },
  SettingsManager: { create: vi.fn() },
}));

vi.mock("../src/agent-types.js", () => ({
  BUILTIN_TOOL_NAMES: ["read", "bash", "edit", "write", "grep", "find", "ls"],
  getConfig: vi.fn(() => ({
    displayName: "Explore",
    description: "Explore",
    builtinToolNames: ["read"],
    extensions: false,
    skills: false,
    promptMode: "replace",
  })),
  getAgentConfig: vi.fn(() => ({
    name: "Explore",
    description: "Explore",
    builtinToolNames: ["read"],
    extensions: false,
    skills: false,
    systemPrompt: "You are Explore.",
    promptMode: "replace",
    inheritContext: false,
    runInBackground: false,
    isolated: false,
  })),
  getMemoryToolNames: vi.fn(() => []),
  getReadOnlyMemoryToolNames: vi.fn(() => []),
  getToolNamesForType: vi.fn(() => ["read"]),
}));

vi.mock("../src/env.js", () => ({
  detectEnv: vi.fn(async () => ({ isGitRepo: false, branch: "", platform: "linux" })),
}));

vi.mock("../src/prompts.js", () => ({
  buildAgentPrompt: vi.fn(() => "system prompt"),
}));

vi.mock("../src/memory.js", () => ({
  buildMemoryBlock: vi.fn(() => ""),
  buildReadOnlyMemoryBlock: vi.fn(() => ""),
}));

vi.mock("../src/skill-loader.js", () => ({
  preloadSkills: vi.fn(() => []),
}));

vi.mock("../src/nested-tools.js", () => ({
  getMaxSubagentDepth: vi.fn(() => 2),
  createNestedSubagentTools: vi.fn(() => []),
}));

// Keep the real agent-runner module (resolveRuntimeInfo under test) but stub
// runAgent so the manager wiring can be driven with fake sessions.
vi.mock("../src/agent-runner.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/agent-runner.js")>();
  return { ...actual, runAgent: vi.fn() };
});

vi.mock("../src/worktree.js", () => ({
  createWorktree: vi.fn(),
  cleanupWorktree: vi.fn(() => ({ hasChanges: false })),
  pruneWorktrees: vi.fn(),
}));

import {
  createAgentSession,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { AgentManager } from "../src/agent-manager.js";
import { resolveRuntimeInfo, runAgent } from "../src/agent-runner.js";

const mockPi = {} as any;
const mockCtx = { cwd: "/tmp" } as any;

/** Literal resolved-model fixture (oracle shape: provider/modelId/modelName/thinking). */
const RESOLVED = {
  provider: "opencode-go",
  modelId: "deepseek-v4-pro",
  modelName: "DeepSeek V4 Pro",
  thinking: "high",
} as const;

interface FakeModel {
  provider: string;
  id: string;
  name: string;
}

/**
 * Duck-typed AgentSession with a stateful `model` getter (undefined before the
 * first turn selects a model, like the real session) and a captured listener
 * list so tests can drive the event-based backfill.
 */
function createFakeSession(
  initialModel: FakeModel | undefined,
  thinkingLevel = "high",
) {
  let model: FakeModel | undefined = initialModel;
  const listeners: Array<(event: unknown) => void> = [];
  const session = {
    thinkingLevel,
    get model() {
      return model;
    },
    steer: vi.fn(() => Promise.resolve()),
    dispose: vi.fn(),
    // Members the REAL runAgent touches between session creation and the
    // onSessionCreated seam (and afterwards, to complete the run): naming,
    // extension binding, message history and the final prompt. Present on the
    // shared fake so the real-chain seam test can drive the actual runAgent.
    setSessionName: vi.fn(),
    bindExtensions: vi.fn(async () => {}),
    prompt: vi.fn(async () => {}),
    messages: [],
    subscribe: vi.fn((listener: (event: unknown) => void) => {
      listeners.push(listener);
      return () => {
        const i = listeners.indexOf(listener);
        if (i >= 0) listeners.splice(i, 1);
      };
    }),
    /** Test driver: fire a session event, optionally with the model now selected. */
    emit(event: unknown, nextModel?: FakeModel) {
      if (nextModel) model = nextModel;
      for (const listener of [...listeners]) listener(event);
    },
    /** Test driver: make the model available without firing any event. */
    setModel(nextModel: FakeModel) {
      model = nextModel;
    },
    get listenerCount() {
      return listeners.length;
    },
  };
  return session;
}

describe("resolveRuntimeInfo — session → AgentRuntimeInfo (agent-runner.ts)", () => {
  it("maps session.model provider/id/name and thinkingLevel", () => {
    const session = createFakeSession(
      { provider: RESOLVED.provider, id: RESOLVED.modelId, name: RESOLVED.modelName },
      RESOLVED.thinking,
    );
    expect(resolveRuntimeInfo(session as any)).toEqual(RESOLVED);
  });

  it("returns undefined when session.model is not selected yet (no crash)", () => {
    const session = createFakeSession(undefined);
    expect(resolveRuntimeInfo(session as any)).toBeUndefined();
  });

  it("omits thinking when the session level is 'off' (not representable in AgentRuntimeInfo)", () => {
    const session = createFakeSession(
      { provider: RESOLVED.provider, id: RESOLVED.modelId, name: RESOLVED.modelName },
      "off",
    );
    expect(resolveRuntimeInfo(session as any)).toEqual({
      provider: RESOLVED.provider,
      modelId: RESOLVED.modelId,
      modelName: RESOLVED.modelName,
    });
  });
});

describe("AgentRecord.runtime — manager write-back chain (agent-manager.ts onSessionCreated)", () => {
  let manager: AgentManager;

  afterEach(() => {
    manager?.dispose();
  });

  it("A: fills record.runtime with the resolved model at session creation", async () => {
    manager = new AgentManager();
    vi.mocked(runAgent).mockImplementation(async (_ctx, _type, _prompt, opts: any) => {
      const session = createFakeSession(
        { provider: RESOLVED.provider, id: RESOLVED.modelId, name: RESOLVED.modelName },
        RESOLVED.thinking,
      );
      // Yield one microtask to mirror real behavior: onSessionCreated fires
      // async (after session setup); spawn() bookkeeping finishes first.
      await Promise.resolve();
      opts.onSessionCreated?.(session, resolveRuntimeInfo);
      return { responseText: "done", session, aborted: false, steered: false };
    });

    const { record } = await manager.spawnAndWait(mockPi, mockCtx, "general-purpose", "test", {
      description: "test",
    });

    expect(record.runtime).toEqual(RESOLVED);
  });

  it("B: leaves runtime empty and does not crash when session.model is undefined", async () => {
    manager = new AgentManager();
    vi.mocked(runAgent).mockImplementation(async (_ctx, _type, _prompt, opts: any) => {
      const session = createFakeSession(undefined);
      await Promise.resolve();
      expect(() => opts.onSessionCreated?.(session, resolveRuntimeInfo)).not.toThrow();
      return { responseText: "done", session, aborted: false, steered: false };
    });

    const { record } = await manager.spawnAndWait(mockPi, mockCtx, "general-purpose", "test", {
      description: "test",
    });

    expect(record.runtime).toBeUndefined();
    expect(record.status).toBe("completed");
  });

  it("C: backfills record.runtime via session event once the model is selected", async () => {
    manager = new AgentManager();
    let session: ReturnType<typeof createFakeSession> | undefined;
    vi.mocked(runAgent).mockImplementation(async (_ctx, _type, _prompt, opts: any) => {
      session = createFakeSession(undefined);
      await Promise.resolve();
      opts.onSessionCreated?.(session, resolveRuntimeInfo);
      // The model becomes available before the first turn actually runs; pi
      // has no `model_select` event, so the backfill watches session events.
      session.emit({ type: "turn_start" }, {
        provider: RESOLVED.provider,
        id: RESOLVED.modelId,
        name: RESOLVED.modelName,
      });
      return { responseText: "done", session, aborted: false, steered: false };
    });

    const { record } = await manager.spawnAndWait(mockPi, mockCtx, "general-purpose", "test", {
      description: "test",
    });

    expect(record.runtime).toEqual(RESOLVED);
    // Backfill listener unsubscribes itself once resolved — no leak.
    expect(session!.listenerCount).toBe(0);
  });

  it("C2: backfills record.runtime at run completion when no event carried the model", async () => {
    manager = new AgentManager();
    vi.mocked(runAgent).mockImplementation(async (_ctx, _type, _prompt, opts: any) => {
      const session = createFakeSession(undefined);
      await Promise.resolve();
      opts.onSessionCreated?.(session, resolveRuntimeInfo);
      // Model resolved only after the last turn — no event was observed.
      session.setModel({ provider: RESOLVED.provider, id: RESOLVED.modelId, name: RESOLVED.modelName });
      return { responseText: "done", session, aborted: false, steered: false };
    });

    const { record } = await manager.spawnAndWait(mockPi, mockCtx, "general-purpose", "test", {
      description: "test",
    });

    expect(record.runtime).toEqual(RESOLVED);
  });

  it("D: runtime is independent of invocation — invocation semantics unchanged", async () => {
    manager = new AgentManager();
    vi.mocked(runAgent).mockImplementation(async (_ctx, _type, _prompt, opts: any) => {
      const session = createFakeSession(
        { provider: RESOLVED.provider, id: RESOLVED.modelId, name: RESOLVED.modelName },
        RESOLVED.thinking,
      );
      await Promise.resolve();
      opts.onSessionCreated?.(session, resolveRuntimeInfo);
      return { responseText: "done", session, aborted: false, steered: false };
    });

    const invocation = {
      modelName: "haiku",
      thinking: "medium" as const,
      maxTurns: 3,
      isolated: false,
      inheritContext: false,
      runInBackground: false,
    };
    const { record } = await manager.spawnAndWait(mockPi, mockCtx, "general-purpose", "test", {
      description: "test",
      invocation,
    });

    // Request parameters stay exactly as spawned…
    expect(record.invocation).toEqual(invocation);
    // …while runtime carries the actual resolved model.
    expect(record.runtime).toEqual(RESOLVED);
  });
});

describe("real agent-runner seam — onSessionCreated forwards resolveRuntimeInfo (REF-S01-A-SEAM)", () => {
  let manager: AgentManager | undefined;

  afterEach(() => {
    manager?.dispose();
  });

  it("E: real runAgent passes the created session AND its resolver to onSessionCreated", async () => {
    // Load the REAL runAgent (the partial module mock above only replaces
    // runAgent with a vi.fn for the manager-wiring tests). This test drives the
    // true agent-runner path so the seam at agent-runner.ts:946 —
    // `options.onSessionCreated?.(session, resolveRuntimeInfo)` — is actually
    // exercised: if that line ever dropped the resolver (the CV counterexample
    // `INVALID_SEAM_TEST_RUNAGENT_MOCK_BYPASSES_RESOLVER_FORWARDING`), the
    // assertions below fail even though the mocked-runAgent tests would not.
    const realRunner = await vi.importActual<typeof import("../src/agent-runner.js")>(
      "../src/agent-runner.js",
    );

    const session = createFakeSession(
      { provider: RESOLVED.provider, id: RESOLVED.modelId, name: RESOLVED.modelName },
      RESOLVED.thinking,
    );
    // Stub only the session factory and settings lookup — everything else the
    // real runAgent needs (config, env, prompt, loader, session manager) is
    // already stubbed by the module mocks above. createAgentSession resolves
    // to its real result shape: { session, extensionsResult, … }.
    vi.mocked(createAgentSession).mockResolvedValue({
      session,
      extensionsResult: { extensions: [] },
    } as any);
    vi.mocked(SettingsManager.create).mockReturnValue({
      getSessionDir: () => undefined,
    } as any);

    let capturedSession: unknown;
    let capturedResolver: ((s: unknown) => unknown) | undefined;
    const result = await realRunner.runAgent(
      {
        cwd: "/tmp",
        getSystemPrompt: () => "parent system prompt",
        modelRegistry: {},
      } as any,
      "general-purpose",
      "test prompt",
      {
        pi: mockPi,
        onSessionCreated: (created: any, resolveRuntime: any) => {
          capturedSession = created;
          capturedResolver = resolveRuntime;
        },
      },
    );

    // The seam: the second argument is the runner's OWN resolver — the exact
    // function exported by the module (identity, not an equivalent) — and the
    // first argument is the session the runner created.
    expect(capturedSession).toBe(session);
    expect(typeof capturedResolver).toBe("function");
    expect(capturedResolver).toBe(resolveRuntimeInfo);

    // The forwarded resolver is genuinely usable: model present → literal
    // AgentRuntimeInfo (oracle shape); model absent → undefined (no crash).
    expect((capturedResolver as any)(session)).toEqual(RESOLVED);
    expect((capturedResolver as any)(createFakeSession(undefined))).toBeUndefined();

    // The whole real chain completed — session created, onSessionCreated
    // fired, prompt ran, result returned with the same session.
    expect(result.session).toBe(session);
    expect(result.aborted).toBe(false);
  });

  it("F: real chain — manager-mounted callback writes record.runtime via the runner event", async () => {
    // The seam's Required combination test: the MANAGER's mounted
    // onSessionCreated callback driven by the REAL runner event — not the
    // mocked-runAgent wiring of tests A–D, and not the inline callback of
    // test E. The module-level runAgent mock delegates to the true
    // implementation, so the manager calls the actual runAgent; only the
    // session object itself is faked (external input — mocking the session
    // does not violate the combination boundary). If the runner ever stopped
    // forwarding the resolver (the CV counterexample
    // `INVALID_SEAM_TEST_RUNAGENT_MOCK_BYPASSES_RESOLVER_FORWARDING`),
    // record.runtime would stay undefined here even though the mocked-runAgent
    // tests would still pass.
    const realRunner = await vi.importActual<typeof import("../src/agent-runner.js")>(
      "../src/agent-runner.js",
    );
    vi.mocked(runAgent).mockImplementation(realRunner.runAgent);

    const session = createFakeSession(
      { provider: RESOLVED.provider, id: RESOLVED.modelId, name: RESOLVED.modelName },
      RESOLVED.thinking,
    );
    vi.mocked(createAgentSession).mockResolvedValue({
      session,
      extensionsResult: { extensions: [] },
    } as any);
    vi.mocked(SettingsManager.create).mockReturnValue({
      getSessionDir: () => undefined,
    } as any);

    manager = new AgentManager();
    const { record } = await manager.spawnAndWait(mockPi, {
      cwd: "/tmp",
      getSystemPrompt: () => "parent system prompt",
      modelRegistry: {},
    } as any, "general-purpose", "test", {
      description: "test",
    });

    // The manager-mounted callback received the resolver through the REAL
    // runner seam and wrote the actual resolved model into record.runtime.
    expect(record.runtime).toEqual(RESOLVED);
    expect(record.status).toBe("completed");
  });

  it("G: real chain — undefined model stays empty, backfilled via session event once selected", async () => {
    // Combination coverage for the second acceptance bullet: model undefined
    // at session creation (runtime empty, no crash) → model becomes available
    // before the first turn → the manager's event-based backfill observes it
    // THROUGH the real runner chain and writes record.runtime.
    const realRunner = await vi.importActual<typeof import("../src/agent-runner.js")>(
      "../src/agent-runner.js",
    );
    vi.mocked(runAgent).mockImplementation(realRunner.runAgent);

    const session = createFakeSession(undefined);
    // The model is selected when the first turn starts — emit the event from
    // inside the (faked) prompt so it lands after the manager's backfill
    // listener is mounted by the real runner's onSessionCreated call.
    session.prompt = vi.fn(async () => {
      session.emit({ type: "turn_start" }, {
        provider: RESOLVED.provider,
        id: RESOLVED.modelId,
        name: RESOLVED.modelName,
      });
    });
    vi.mocked(createAgentSession).mockResolvedValue({
      session,
      extensionsResult: { extensions: [] },
    } as any);
    vi.mocked(SettingsManager.create).mockReturnValue({
      getSessionDir: () => undefined,
    } as any);

    manager = new AgentManager();
    const { record } = await manager.spawnAndWait(mockPi, {
      cwd: "/tmp",
      getSystemPrompt: () => "parent system prompt",
      modelRegistry: {},
    } as any, "general-purpose", "test", {
      description: "test",
    });

    expect(record.runtime).toEqual(RESOLVED);
    expect(record.status).toBe("completed");
    // The backfill listener unsubscribed itself once resolved — no leak.
    expect(session.listenerCount).toBe(0);
  });
});
