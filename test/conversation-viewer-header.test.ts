/**
 * PO: REF-S02-B-ACCEPTANCE, REF-S02-B-SEAM, REF-S02-B-ORACLE
 *
 * ConversationViewer Header enhancement (S02-B-T01):
 * - header shows status / real model (provider/model) / thinking / turns
 *   (used/max) / context% / tokens / duration / mode tags
 *   (background / inherit-context / worktree, only when set);
 * - unavailable fields fall back to "inherit"/"—" — never blank, never crash;
 * - existing structure preserved: statusIcon/name/description/tools/duration
 *   line + invocation line; interactions (↑↓ scroll, Enter steer, x stop,
 *   Esc close) and content rendering unchanged;
 * - usable at 92 columns (HP-001): long fields truncate, no line overflows.
 *
 * The seam (REF-S02-B-SEAM, REF-S03-A-SEAM, REF-S05-A-SEAM) is exercised for
 * REAL: agent-runtime.ts is spied (vi.mock spy:true) but never stubbed — its
 * real implementations run, so the literal assertions below prove the header
 * values are the actual outputs of formatAgentRuntimeModel /
 * formatAgentRuntimeStats / buildAgentRuntimeTags / formatAgentRuntimeThinking.
 * The missing-field fallbacks for unavailable fields ("—", "(—%)") are
 * provided by the seam itself (REF-S05-A-SEAM) — the viewer has NO fallback
 * branches (seam-proof: the raw activity is passed through and the seam's
 * real output is asserted verbatim). The thinking fallback chain (runtime →
 * invocation → inherit) routes through formatAgentRuntimeThinking
 * (REF-S03-A-SEAM) — the S02-B inline Seam Exception is resolved.
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type { AgentRecord } from "../src/types.js";
import type { AgentActivity } from "../src/ui/agent-widget.js";

// Spy (not stub) agent-runtime.ts so the viewer's seam routing is provable:
// real implementations still run; the call assertions below verify the viewer
// routes model/stats/tags through the seam instead of inlining them.
vi.mock("../src/ui/agent-runtime.js", { spy: true });

import {
  buildAgentRuntimeTags,
  formatAgentRuntimeModel,
  formatAgentRuntimeStats,
  formatAgentRuntimeThinking,
} from "../src/ui/agent-runtime.js";
import { ConversationViewer } from "../src/ui/conversation-viewer.js";

/** Panel width per HP-001: pi-web custom panel is a fixed 92 columns. */
const PANEL_WIDTH = 92;

function mockTui(rows = 40, columns = PANEL_WIDTH) {
  return {
    terminal: { rows, columns },
    requestRender: vi.fn(),
  } as any;
}

function mockSession(percent: number | null, messages: any[] = []) {
  return {
    messages,
    subscribe: vi.fn(() => vi.fn()),
    dispose: vi.fn(),
    getSessionStats: () => ({
      tokens: { input: 10, output: 20, cacheWrite: 5 },
      contextUsage: { percent },
    }),
  } as any;
}

/** Deterministic completed record: 33.8k lifetime tokens, 12.3s duration. */
function fixtureRecord(overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: "agent-1",
    type: "general-purpose",
    description: "Alpha agent",
    status: "completed",
    toolUses: 0,
    startedAt: 0,
    completedAt: 12300,
    session: mockSession(45),
    lifetimeUsage: { input: 20000, output: 13800, cacheWrite: 0 },
    compactionCount: 0,
    ...overrides,
  } as AgentRecord;
}

/** Live activity matching the record: 5/30 turns, 3 tools, same usage. */
function fixtureActivity(overrides: Partial<AgentActivity> = {}): AgentActivity {
  return {
    activeTools: new Map(),
    toolUses: 3,
    responseText: "",
    turnCount: 5,
    maxTurns: 30,
    session: mockSession(45),
    lifetimeUsage: { input: 20000, output: 13800, cacheWrite: 0 },
    ...overrides,
  } as AgentActivity;
}

/** Plain (ANSI-free) theme so header assertions are exact literals. */
function plainTheme() {
  return {
    fg: (_color: string, text: string) => text,
    bold: (text: string) => text,
  } as any;
}

function makeViewer(
  record: AgentRecord,
  activity?: AgentActivity,
  messages: any[] = [],
  extra: { onStop?: () => void; onSteer?: (m: string) => void; done?: () => void } = {},
) {
  const viewer = new ConversationViewer(
    mockTui(),
    mockSession(45, messages),
    record,
    activity,
    plainTheme(),
    extra.done ?? vi.fn(),
    extra.onStop,
    undefined,
    extra.onSteer,
  );
  return { viewer, lines: viewer.render(PANEL_WIDTH) };
}

describe("ConversationViewer header (S02-B-T01)", () => {
  it("shows status/name/description plus real model, thinking, turns, context%, tokens, duration and mode tags", () => {
    const record = fixtureRecord({
      runtime: { provider: "opencode-go", modelId: "deepseek-v4-pro", thinking: "high" },
      isBackground: true,
    });
    const { lines } = makeViewer(record, fixtureActivity());

    // Line 1 — existing structure preserved: statusIcon + name + description +
    // tools + stats (turns · tokens(context%) · duration via formatAgentRuntimeStats).
    const line1 = lines[1];
    expect(line1).toContain("✓ Agent"); // status + display name
    expect(line1).toContain("Alpha agent"); // description
    expect(line1).toContain("3 tools"); // existing tool-use count
    expect(line1).toContain("↻5≤30"); // turns used/max from activity
    expect(line1).toContain("33.8k token (45%)"); // tokens + context% (formatSessionTokens)
    expect(line1).toContain("12.3s"); // duration (formatDuration)

    // Line 2 — real model + thinking + mode tag, formatted via agent-runtime.ts.
    const line2 = lines[2];
    expect(line2).toContain("opencode-go/deepseek-v4-pro"); // formatAgentRuntimeModel: provider/modelId
    expect(line2).toContain("thinking: high"); // runtime.thinking
    expect(line2).toContain("background"); // buildAgentRuntimeTags: isBackground
  });

  it("falls back to inherit/— for unavailable runtime info without blanks or errors", () => {
    const record = fixtureRecord({
      runtime: undefined,
      invocation: undefined,
      lifetimeUsage: { input: 0, output: 0, cacheWrite: 0 },
    });
    // No activity (agent finished, activity removed), no usage → turns and
    // tokens unavailable; no runtime/invocation → model/thinking unknown.
    // The "—" fallbacks come from the seam (REF-S05-A-SEAM) — the viewer has
    // no fallback branch for them.
    const { viewer, lines } = makeViewer(record, undefined);
    expect(() => viewer.render(PANEL_WIDTH)).not.toThrow();

    const line1 = lines[1];
    expect(line1).toContain("— · —"); // turns AND tokens/context% both fall back (REF-S02-B-ACCEPTANCE)
    expect(line1).toContain("12.3s"); // duration always present
    expect(line1).not.toContain("token"); // zero usage → no blank token part

    const line2 = lines[2];
    expect(line2).toContain("inherit"); // formatAgentRuntimeModel fallback chain end
    expect(line2).toContain("thinking: inherit"); // runtime → invocation → inherit

    expect(lines.join("\n")).not.toContain("undefined");
    expect(lines.join("\n")).not.toContain("↻");
  });

  it("falls back to (—%) for context% when tokens exist but the session reports null percent (REF-S02-B-ACCEPTANCE)", () => {
    const record = fixtureRecord({
      runtime: { provider: "p", modelId: "m", thinking: "high" },
      session: mockSession(null),
    });
    const { lines } = makeViewer(record, fixtureActivity({ session: mockSession(null) }));

    const line1 = lines[1];
    // tokens are shown, but the missing context% renders an explicit "—"
    // annotation instead of being silently omitted — provided by the seam
    // (REF-S05-A-SEAM), not by a viewer fallback branch.
    expect(line1).toContain("33.8k token (—%)");
    expect(line1).toContain("↻5≤30");
    expect(line1).toContain("12.3s");
    expect(line1).not.toContain("33.8k token ·"); // percent never silently dropped
    expect(lines.join("\n")).not.toContain("undefined");
  });

  it("routes thinking through formatAgentRuntimeThinking (runtime → invocation → inherit); model/stats/tags still route through the seam", () => {
    vi.mocked(formatAgentRuntimeModel).mockClear();
    vi.mocked(formatAgentRuntimeStats).mockClear();
    vi.mocked(buildAgentRuntimeTags).mockClear();
    vi.mocked(formatAgentRuntimeThinking).mockClear();

    // 1. runtime.thinking wins.
    const runtimeRec = fixtureRecord({ runtime: { provider: "p", modelId: "m", thinking: "high" } });
    expect(makeViewer(runtimeRec, undefined).lines[2]).toContain("thinking: high");

    // 2. invocation.thinking fallback when runtime is absent.
    const invocationRec = fixtureRecord({ runtime: undefined, invocation: { thinking: "low" } });
    expect(makeViewer(invocationRec, undefined).lines[2]).toContain("thinking: low");

    // 3. "inherit" at the end of the chain.
    const bareRec = fixtureRecord({ runtime: undefined, invocation: undefined });
    expect(makeViewer(bareRec, undefined).lines[2]).toContain("thinking: inherit");

    // Model/stats/tags/thinking all go through the agent-runtime.ts seam on
    // every render (REF-S02-B-SEAM, REF-S03-A-SEAM) — nothing is inlined.
    expect(formatAgentRuntimeThinking).toHaveBeenCalledWith(runtimeRec);
    expect(formatAgentRuntimeThinking).toHaveBeenCalledWith(invocationRec);
    expect(formatAgentRuntimeThinking).toHaveBeenCalledWith(bareRec);
    expect(formatAgentRuntimeModel).toHaveBeenCalledWith(runtimeRec);
    expect(formatAgentRuntimeModel).toHaveBeenCalledWith(invocationRec);
    expect(formatAgentRuntimeModel).toHaveBeenCalledWith(bareRec);
    expect(formatAgentRuntimeStats).toHaveBeenCalled();
    expect(buildAgentRuntimeTags).toHaveBeenCalled();
  });

  it("shows all mode tags (background/inherit-context/worktree) when their flags are set", () => {
    const record = fixtureRecord({
      runtime: { provider: "p", modelId: "m", thinking: "high" },
      isBackground: true,
      invocation: { inheritContext: true, isolation: "worktree" },
    });
    const { lines } = makeViewer(record, undefined);
    const line2 = lines[2];
    expect(line2).toContain("p/m");
    expect(line2).toContain("background");
    expect(line2).toContain("inherit-context");
    expect(line2).toContain("worktree");
    expect(visibleWidth(line2)).toBeLessThanOrEqual(PANEL_WIDTH);
  });

  it("omits mode tags when no mode flag is set", () => {
    const record = fixtureRecord(); // no isBackground, no invocation flags
    const { lines } = makeViewer(record, undefined);
    const line2 = lines[2];
    expect(line2).not.toContain("background");
    expect(line2).not.toContain("inherit-context");
    expect(line2).not.toContain("worktree");
  });

  it("keeps the invocation line with the requested values", () => {
    const record = fixtureRecord({
      invocation: { modelName: "haiku", thinking: "low", maxTurns: 30 },
    });
    const { lines } = makeViewer(record, undefined);
    const invocationLine = lines[3];
    expect(invocationLine).toContain("↳");
    expect(invocationLine).toContain("haiku");
    expect(invocationLine).toContain("thinking: low");
    expect(invocationLine).toContain("max turns: 30");
  });

  it("keeps existing interactions (scroll/steer/stop/Esc) and content rendering unchanged", () => {
    const done = vi.fn();
    const onStop = vi.fn();
    const onSteer = vi.fn();
    const record = fixtureRecord({ status: "running" });
    const messages = [{ role: "user", content: "Hello" }];
    const viewer = new ConversationViewer(
      mockTui(),
      mockSession(45, messages),
      record,
      fixtureActivity(),
      plainTheme(),
      done,
      onStop,
      undefined,
      onSteer,
    );
    const lines = viewer.render(PANEL_WIDTH);
    const all = lines.join("\n");
    // Footer affordances unchanged.
    expect(all).toContain("↑↓ scroll");
    expect(all).toContain("Esc close");
    expect(all).toContain("Enter steer");
    expect(all).toContain("x stop");
    // Conversation content rendering unchanged.
    expect(all).toContain("[User]");
    expect(all).toContain("Hello");
    // Esc still closes the viewer.
    viewer.handleInput("\x1b");
    expect(done).toHaveBeenCalledWith(undefined);
  });

  it("never exceeds 92 columns with overlong description/model fields (HP-001)", () => {
    const longDesc = "D".repeat(200);
    const longModel = "M".repeat(150);
    const record = fixtureRecord({
      description: longDesc,
      runtime: { provider: "p", modelId: longModel, thinking: "high" },
    });
    const { lines } = makeViewer(record, fixtureActivity());

    for (const line of lines) {
      expect(
        visibleWidth(line),
        `line exceeds ${PANEL_WIDTH} cols: ${JSON.stringify(line)}`,
      ).toBeLessThanOrEqual(PANEL_WIDTH);
    }
    // Long fields truncate with the row() marker — never spliced in raw.
    expect(lines.join("\n")).not.toContain(longDesc);
    expect(lines.join("\n")).not.toContain(longModel);
    expect(lines[1]).toContain("...");
    expect(lines[2]).toContain("...");
  });

  it("falls back to — for turns when activity exists but has no turn count (no ↻undefined)", () => {
    vi.mocked(formatAgentRuntimeStats).mockClear();
    const record = fixtureRecord({
      runtime: { provider: "p", modelId: "m", thinking: "high" },
    });
    const malformedActivity = fixtureActivity({
      turnCount: undefined,
      maxTurns: undefined,
    });
    const { lines } = makeViewer(record, malformedActivity);
    const line1 = lines[1];
    expect(line1).toContain("—"); // turns unavailable → fallback
    expect(line1).toContain("33.8k token (45%)"); // record usage still shown
    expect(line1).not.toContain("↻undefined");
    // Seam proof (REF-S05-A-SEAM): the viewer passes the RAW malformed
    // activity straight to the seam — no turnCount guard, no "—" unshift.
    // The fallback text comes from the seam's real implementation.
    expect(formatAgentRuntimeStats).toHaveBeenCalledWith(record, malformedActivity, expect.anything());
  });
});
