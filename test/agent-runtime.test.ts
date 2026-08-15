/**
 * PO: REF-S01-B-ACCEPTANCE, REF-S01-B-SEAM, REF-S01-B-ORACLE
 *
 * Unified formatting layer (S01-B-T01) — src/ui/agent-runtime.ts:
 * - formatAgentRuntimeModel(record): fallback chain runtime → invocation → "inherit"
 * - formatAgentRuntimeStats(record, activity, theme): turns/context%/tokens/duration,
 *   reusing usage.ts (getLifetimeTotal / getSessionContextPercent) and agent-widget.ts
 *   helpers (formatTurns / formatSessionTokens / formatDuration)
 *
 * REF-S05-A-SEAM: missing-field fallbacks are provided HERE (the single fallback
 * provider for all three UIs) — missing turns → "—", zero tokens → "—", tokens
 * present but context% missing → "(—%)". With full data the output is unchanged
 * from S01 (signature + existing output compatibility).
 * - buildAgentRuntimeTags(record, activity): background / inherit-context / worktree
 * - formatAgentRuntimeThinking(record): thinking fallback chain runtime → invocation → "inherit"
 *
 * Expected values are literals (oracle: PRD FR-006, contract-state-matrix §3,
 * AWI-002) — never computed by the implementation under test.
 */
import { describe, expect, it } from "vitest";
import type { AgentRecord } from "../src/types.js";
import type { AgentActivity, Theme } from "../src/ui/agent-widget.js";
import {
  buildAgentRuntimeTags,
  formatAgentRuntimeModel,
  formatAgentRuntimeStats,
  formatAgentRuntimeThinking,
} from "../src/ui/agent-runtime.js";

const theme: Theme = { fg: (c: string, s: string) => `<${c}>${s}</${c}>`, bold: (s: string) => s };

function makeRecord(overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: "agent-1",
    type: "general-purpose",
    description: "agent-1 description",
    status: "running",
    toolUses: 0,
    startedAt: 0,
    lifetimeUsage: { input: 0, output: 0, cacheWrite: 0 },
    compactionCount: 0,
    ...overrides,
  };
}

function makeActivity(overrides: Partial<AgentActivity> = {}): AgentActivity {
  return {
    activeTools: new Map(),
    toolUses: 0,
    responseText: "",
    turnCount: 1,
    lifetimeUsage: { input: 0, output: 0, cacheWrite: 0 },
    ...overrides,
  };
}

function makeSession(percent: number | null) {
  return {
    getSessionStats: () => ({
      tokens: { input: 10, output: 20, cacheWrite: 5 },
      contextUsage: { percent },
    }),
  };
}

describe("formatAgentRuntimeModel", () => {
  it("renders provider/modelId when runtime has both (oracle literal: opencode-go/deepseek-v4-pro)", () => {
    const record = makeRecord({
      runtime: { provider: "opencode-go", modelId: "deepseek-v4-pro" },
      invocation: { modelName: "haiku" },
    });
    expect(formatAgentRuntimeModel(record)).toBe("opencode-go/deepseek-v4-pro");
  });

  it("renders runtime.modelName when provider/modelId are not both present", () => {
    const record = makeRecord({
      runtime: { provider: "opencode-go", modelName: "deepseek-v4-pro" },
      invocation: { modelName: "haiku" },
    });
    expect(formatAgentRuntimeModel(record)).toBe("deepseek-v4-pro");
  });

  it("prefers runtime.modelName over invocation.modelName (chain order runtime → invocation)", () => {
    const record = makeRecord({
      runtime: { modelName: "deepseek-v4-pro" },
      invocation: { modelName: "haiku" },
    });
    expect(formatAgentRuntimeModel(record)).toBe("deepseek-v4-pro");
  });

  it("falls back to invocation.modelName when runtime is absent", () => {
    const record = makeRecord({ invocation: { modelName: "haiku" } });
    expect(formatAgentRuntimeModel(record)).toBe("haiku");
  });

  it("falls back to invocation.modelName when runtime is present but empty", () => {
    const record = makeRecord({ runtime: {}, invocation: { modelName: "haiku" } });
    expect(formatAgentRuntimeModel(record)).toBe("haiku");
  });

  it("returns 'inherit' when runtime has provider but no modelId/modelName and no invocation model", () => {
    const record = makeRecord({ runtime: { provider: "opencode-go" }, invocation: {} });
    expect(formatAgentRuntimeModel(record)).toBe("inherit");
  });

  it("returns 'inherit' when neither runtime nor invocation carries a model", () => {
    expect(formatAgentRuntimeModel(makeRecord())).toBe("inherit");
  });
});

describe("formatAgentRuntimeThinking", () => {
  it("renders runtime.thinking when present (wins over invocation.thinking)", () => {
    const record = makeRecord({
      runtime: { thinking: "high" },
      invocation: { thinking: "low" },
    });
    expect(formatAgentRuntimeThinking(record)).toBe("high");
  });

  it("falls back to invocation.thinking when runtime is absent", () => {
    const record = makeRecord({ invocation: { thinking: "low" } });
    expect(formatAgentRuntimeThinking(record)).toBe("low");
  });

  it("falls back to invocation.thinking when runtime is present but empty", () => {
    const record = makeRecord({ runtime: {}, invocation: { thinking: "low" } });
    expect(formatAgentRuntimeThinking(record)).toBe("low");
  });

  it("returns 'inherit' when neither runtime nor invocation carries thinking", () => {
    expect(formatAgentRuntimeThinking(makeRecord())).toBe("inherit");
  });
});

describe("formatAgentRuntimeStats", () => {
  it("renders turns · tokens(context%) · duration via the shared helpers (full data, S01 output unchanged)", () => {
    const record = makeRecord({ startedAt: 0, completedAt: 12_300 });
    const activity = makeActivity({
      turnCount: 5,
      maxTurns: 30,
      session: makeSession(45),
      lifetimeUsage: { input: 12_000, output: 300, cacheWrite: 100 },
    });
    expect(formatAgentRuntimeStats(record, activity, theme)).toBe(
      "↻5≤30 · 12.4k token (<dim>45%</dim>) · 12.3s",
    );
  });

  it("renders ↻5 without max-turn suffix and falls back to — for zero tokens (REF-S05-A-SEAM)", () => {
    const record = makeRecord({ startedAt: 0, completedAt: 12_300 });
    const activity = makeActivity({ turnCount: 5 });
    expect(formatAgentRuntimeStats(record, activity, theme)).toBe("↻5 · — · 12.3s");
  });

  it("falls back to (—%) when tokens exist but no session is available (REF-S05-A-SEAM)", () => {
    const record = makeRecord({ startedAt: 0, completedAt: 12_300 });
    const activity = makeActivity({
      turnCount: 5,
      maxTurns: 30,
      lifetimeUsage: { input: 12_000, output: 300, cacheWrite: 100 },
    });
    expect(formatAgentRuntimeStats(record, activity, theme)).toBe(
      "↻5≤30 · 12.4k token (<dim>—%</dim>) · 12.3s",
    );
  });

  it("falls back to (—%) when the session reports null percent (REF-S05-A-SEAM)", () => {
    const record = makeRecord({ startedAt: 0, completedAt: 12_300 });
    const activity = makeActivity({
      turnCount: 5,
      maxTurns: 30,
      session: makeSession(null),
      lifetimeUsage: { input: 12_000, output: 300, cacheWrite: 100 },
    });
    expect(formatAgentRuntimeStats(record, activity, theme)).toBe(
      "↻5≤30 · 12.4k token (<dim>—%</dim>) · 12.3s",
    );
  });

  it("falls back to record.lifetimeUsage and renders — for turns when no activity is available", () => {
    const record = makeRecord({
      startedAt: 0,
      completedAt: 12_300,
      lifetimeUsage: { input: 1_000, output: 0, cacheWrite: 0 },
    });
    expect(formatAgentRuntimeStats(record, undefined, theme)).toBe("— · 1.0k token (<dim>—%</dim>) · 12.3s");
  });

  it("renders — for turns when the activity exists but has no resolved turn count (never ↻undefined)", () => {
    const record = makeRecord({ startedAt: 0, completedAt: 12_300 });
    const activity = makeActivity({
      turnCount: undefined as unknown as number,
      maxTurns: undefined,
      session: makeSession(45),
      lifetimeUsage: { input: 12_000, output: 300, cacheWrite: 100 },
    });
    expect(formatAgentRuntimeStats(record, activity, theme)).toBe(
      "— · 12.4k token (<dim>45%</dim>) · 12.3s",
    );
  });

  it("uses record.session context% when activity is absent (ended agent, S01-B-F001)", () => {
    const record = makeRecord({
      startedAt: 0,
      completedAt: 12_300,
      session: makeSession(45) as unknown as AgentRecord["session"],
      lifetimeUsage: { input: 12_000, output: 300, cacheWrite: 100 },
    });
    expect(formatAgentRuntimeStats(record, undefined, theme)).toBe(
      "— · 12.4k token (<dim>45%</dim>) · 12.3s",
    );
  });

  it("prefers activity.session context% over record.session when both exist", () => {
    const record = makeRecord({
      startedAt: 0,
      completedAt: 12_300,
      session: makeSession(10) as unknown as AgentRecord["session"],
      lifetimeUsage: { input: 12_000, output: 300, cacheWrite: 100 },
    });
    const activity = makeActivity({
      turnCount: 5,
      maxTurns: 30,
      session: makeSession(45),
      lifetimeUsage: { input: 12_000, output: 300, cacheWrite: 100 },
    });
    expect(formatAgentRuntimeStats(record, activity, theme)).toBe(
      "↻5≤30 · 12.4k token (<dim>45%</dim>) · 12.3s",
    );
  });

  it("renders (—%) when neither activity.session nor record.session exists (REF-S05-A-SEAM)", () => {
    const record = makeRecord({
      startedAt: 0,
      completedAt: 12_300,
      lifetimeUsage: { input: 12_000, output: 300, cacheWrite: 100 },
    });
    expect(formatAgentRuntimeStats(record, undefined, theme)).toBe(
      "— · 12.4k token (<dim>—%</dim>) · 12.3s",
    );
  });

  it("keeps the (⇊N) compaction annotation and appends (—%) when context% is missing (S02-B compat)", () => {
    const record = makeRecord({ startedAt: 0, completedAt: 12_300, compactionCount: 2 });
    const activity = makeActivity({
      turnCount: 5,
      maxTurns: 30,
      session: makeSession(null),
      lifetimeUsage: { input: 12_000, output: 300, cacheWrite: 100 },
    });
    expect(formatAgentRuntimeStats(record, activity, theme)).toBe(
      "↻5≤30 · 12.4k token (<dim>⇊2</dim>) (<dim>—%</dim>) · 12.3s",
    );
  });

  it("annotates compaction count from the record (full data, S01 output unchanged)", () => {
    const record = makeRecord({ startedAt: 0, completedAt: 12_300, compactionCount: 2 });
    const activity = makeActivity({
      turnCount: 5,
      maxTurns: 30,
      session: makeSession(45),
      lifetimeUsage: { input: 12_000, output: 300, cacheWrite: 100 },
    });
    expect(formatAgentRuntimeStats(record, activity, theme)).toBe(
      "↻5≤30 · 12.4k token (<dim>45%</dim> · <dim>⇊2</dim>) · 12.3s",
    );
  });
});

describe("buildAgentRuntimeTags", () => {
  it("returns an empty array when no mode flags are set", () => {
    expect(buildAgentRuntimeTags(makeRecord())).toEqual([]);
  });

  it("tags background from record.isBackground", () => {
    expect(buildAgentRuntimeTags(makeRecord({ isBackground: true }))).toEqual(["background"]);
  });

  it("tags background from invocation.runInBackground when isBackground is unset", () => {
    expect(buildAgentRuntimeTags(makeRecord({ invocation: { runInBackground: true } }))).toEqual([
      "background",
    ]);
  });

  it("does not tag background when isBackground is explicitly false even if requested", () => {
    const record = makeRecord({ isBackground: false, invocation: { runInBackground: true } });
    expect(buildAgentRuntimeTags(record)).toEqual([]);
  });

  it("tags inherit-context from invocation.inheritContext", () => {
    expect(buildAgentRuntimeTags(makeRecord({ invocation: { inheritContext: true } }))).toEqual([
      "inherit-context",
    ]);
  });

  it("tags worktree from invocation.isolation", () => {
    expect(buildAgentRuntimeTags(makeRecord({ invocation: { isolation: "worktree" } }))).toEqual([
      "worktree",
    ]);
  });

  it("tags worktree from record.worktree", () => {
    const record = makeRecord({
      worktree: { path: "/tmp/wt", branch: "fix", baseSha: "abc123", workPath: "/tmp/wt/work" },
    });
    expect(buildAgentRuntimeTags(record)).toEqual(["worktree"]);
  });

  it("combines background / inherit-context / worktree in order", () => {
    const record = makeRecord({
      isBackground: true,
      invocation: { inheritContext: true, isolation: "worktree" },
    });
    expect(buildAgentRuntimeTags(record)).toEqual(["background", "inherit-context", "worktree"]);
  });
});
