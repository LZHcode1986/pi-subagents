// PO: REF-S01-A-ACCEPTANCE, REF-CONTRACT-RUNTIME
// Type-level tests for AgentRecord.runtime / AgentRuntimeInfo (S01-A-T01).
//
// The compile-time assertions (expectTypeOf, @ts-expect-error, satisfies) are
// enforced whenever this file is type-checked (tsc / vitest --typecheck); the
// runtime assertions exercise constructing AgentRecord with and without
// `runtime`. Literal expectations (provider/modelId/thinking values) come from
// the contract oracle
// (tech-spec/contract-state-matrix.md#/entities/AgentRecord-runtime), not from
// the implementation.
import { describe, expect, expectTypeOf, it } from "vitest";
import type { AgentRecord, AgentRuntimeInfo } from "../src/types.js";

function makeBaseRecord(): AgentRecord {
  return {
    id: "agent-1",
    type: "general-purpose",
    description: "Test agent",
    status: "running",
    toolUses: 0,
    startedAt: 1700000000000,
    lifetimeUsage: { input: 0, output: 0, cacheWrite: 0 },
    compactionCount: 0,
  };
}

describe("AgentRuntimeInfo / AgentRecord.runtime (type-level)", () => {
  it("AgentRuntimeInfo has the oracle-declared optional fields", () => {
    expectTypeOf<AgentRuntimeInfo>().toMatchTypeOf<{
      provider?: string;
      modelId?: string;
      modelName?: string;
      thinking?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
    }>();
    // Every field must be optional (each includes `undefined`).
    expectTypeOf<AgentRuntimeInfo["provider"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<AgentRuntimeInfo["modelId"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<AgentRuntimeInfo["modelName"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<AgentRuntimeInfo["thinking"]>().toEqualTypeOf<
      "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | undefined
    >();
  });

  it("AgentRecord exposes optional runtime and keeps invocation (semantics unchanged)", () => {
    expectTypeOf<AgentRecord>().toHaveProperty("runtime");
    expectTypeOf<AgentRecord["runtime"]>().toEqualTypeOf<AgentRuntimeInfo | undefined>();
    // invocation must remain untouched by this change.
    expectTypeOf<AgentRecord>().toHaveProperty("invocation");
  });

  it("constructing an AgentRecord with a full runtime object type-checks", () => {
    const record: AgentRecord = {
      ...makeBaseRecord(),
      // Literal values from the contract oracle (provider/modelId sample).
      runtime: {
        provider: "opencode-go",
        modelId: "deepseek-v4-pro",
        modelName: "DeepSeek V4 Pro",
        thinking: "high",
      },
    };
    expect(record.runtime?.provider).toBe("opencode-go");
    expect(record.runtime?.modelId).toBe("deepseek-v4-pro");
    expect(record.runtime?.modelName).toBe("DeepSeek V4 Pro");
    expect(record.runtime?.thinking).toBe("high");
    // invocation stays absent on a record that never declared one.
    expect(record.invocation).toBeUndefined();
  });

  it("constructing an AgentRecord without runtime is legal (field optional)", () => {
    const record: AgentRecord = makeBaseRecord();
    expect(record.runtime).toBeUndefined();
  });

  it("AgentRuntimeInfo rejects values outside the declared field types", () => {
    const invalidThinking = {
      // @ts-expect-error "ultra" is not a valid ThinkingLevel
      thinking: "ultra",
    } satisfies AgentRuntimeInfo;
    const unknownField = {
      // @ts-expect-error "modelProvider" is not part of AgentRuntimeInfo
      modelProvider: "x",
    } satisfies AgentRuntimeInfo;
    expect(invalidThinking).toBeDefined();
    expect(unknownField).toBeDefined();
  });
});
