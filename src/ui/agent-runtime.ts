/**
 * agent-runtime.ts — Unified formatting entry for agent runtime info.
 *
 * Single formatting seam (REF-S01-B-SEAM) for the three UIs
 * (/agent-view list, ConversationViewer Header, detail menu).
 * UIs must import from this module instead of inlining their own
 * formatting (FR-006, AWI-002).
 */

import type { AgentRecord } from "../types.js";
import { getLifetimeTotal, getSessionContextPercent } from "../usage.js";
import type { AgentActivity, Theme } from "./agent-widget.js";
import { formatDuration, formatSessionTokens, formatTurns } from "./agent-widget.js";

/**
 * Format the effective model of an agent record.
 *
 * Fallback chain (oracle: PRD FR-006, contract-state-matrix §3):
 * 1. runtime.provider + runtime.modelId both present → `provider/modelId`
 *    (e.g. `opencode-go/deepseek-v4-pro`);
 * 2. runtime.modelName present → `modelName`;
 * 3. invocation.modelName present → `modelName`;
 * 4. otherwise → `"inherit"`.
 */
export function formatAgentRuntimeModel(record: AgentRecord): string {
  const runtime = record.runtime;
  if (runtime?.provider && runtime?.modelId) {
    return `${runtime.provider}/${runtime.modelId}`;
  }
  if (runtime?.modelName) {
    return runtime.modelName;
  }
  if (record.invocation?.modelName) {
    return record.invocation.modelName;
  }
  return "inherit";
}

/**
 * Format the effective thinking level of an agent record.
 *
 * Fallback chain (oracle: PRD FR-006, REF-S03-A-ORACLE):
 * 1. runtime.thinking present → `runtime.thinking`;
 * 2. invocation.thinking present → `invocation.thinking`;
 * 3. otherwise → `"inherit"`.
 *
 * Migrated verbatim from the ConversationViewer Header inline fallback chain
 * (S02-B Seam Exception) so the chain lives in exactly one place
 * (REF-S03-A-SEAM); consumers call this function instead of inlining.
 */
export function formatAgentRuntimeThinking(record: AgentRecord): string {
  return record.runtime?.thinking ?? record.invocation?.thinking ?? "inherit";
}

/**
 * Format the runtime stats line: `turns · tokens(context%) · duration`,
 * joined with ` · ` like the agent widget. Reuses the existing helpers:
 * usage.ts `getLifetimeTotal` / `getSessionContextPercent` and agent-widget.ts
 * `formatTurns` / `formatSessionTokens` / `formatDuration`.
 *
 * Missing-field fallbacks live HERE — the single fallback provider for all
 * three UIs (REF-S05-A-SEAM); consumers must not re-implement them:
 * - turns: no live activity, or an activity without a resolved turn count →
 *   `—` (also prevents `↻undefined`);
 * - tokens: zero lifetime total → `—`;
 * - context%: tokens present but no session context% → `(—%)` annotation
 *   appended to the tokens part (kept after any `⇊N` compaction annotation,
 *   S02-B output compatible).
 *
 * With full data the output is unchanged from S01 (signature + existing
 * output compatibility; S02-A/B depend on it):
 * - turns come from the live `activity`;
 * - tokens come from `activity.lifetimeUsage`, falling back to the record's;
 * - context% comes from `activity.session`, falling back to `record.session`
 *   (kept on the record after the agent ends and `activity` is gone), so ended
 *   agents still render their context% annotation;
 * - duration comes from record timestamps and is always present.
 */
export function formatAgentRuntimeStats(
  record: AgentRecord,
  activity: AgentActivity | undefined,
  theme: Theme,
): string {
  const parts: string[] = [];
  if (activity?.turnCount != null) {
    parts.push(formatTurns(activity.turnCount, activity.maxTurns));
  } else {
    parts.push("—");
  }
  const tokens = getLifetimeTotal(activity?.lifetimeUsage ?? record.lifetimeUsage);
  if (tokens > 0) {
    const contextPercent = getSessionContextPercent(activity?.session ?? record.session);
    const tokensPart = formatSessionTokens(tokens, contextPercent, theme, record.compactionCount);
    parts.push(contextPercent === null ? `${tokensPart} (${theme.fg("dim", "—%")})` : tokensPart);
  } else {
    parts.push("—");
  }
  parts.push(formatDuration(record.startedAt, record.completedAt));
  return parts.join(" · ");
}

/**
 * Build mode tags for an agent record: `background` / `inherit-context` /
 * `worktree`, only when the corresponding flag is set; empty array otherwise.
 *
 * - `background`: actual mode from `record.isBackground` (reliable across all
 *   spawn paths); falls back to the requested `invocation.runInBackground`
 *   only when `isBackground` is unset. An explicit `false` wins.
 * - `inherit-context`: from `invocation.inheritContext`.
 * - `worktree`: from `invocation.isolation === "worktree"` or `record.worktree`.
 *
 * `activity` is accepted for signature parity with `formatAgentRuntimeStats`;
 * tags derive from the record (invocation + runtime) only.
 */
export function buildAgentRuntimeTags(record: AgentRecord, _activity?: AgentActivity): string[] {
  const tags: string[] = [];
  if (
    record.isBackground === true ||
    (record.isBackground == null && record.invocation?.runInBackground === true)
  ) {
    tags.push("background");
  }
  if (record.invocation?.inheritContext === true) {
    tags.push("inherit-context");
  }
  if (record.invocation?.isolation === "worktree" || record.worktree != null) {
    tags.push("worktree");
  }
  return tags;
}
