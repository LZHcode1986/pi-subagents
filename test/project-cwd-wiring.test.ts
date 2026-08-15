/**
 * Regression coverage for hosts such as pi-web whose backend process cwd is
 * the host package directory while the active pi session points at a different
 * project through ExtensionContext.cwd.
 *
 * Ported from the upstream 8024828 fix ("fix: resolve project resources from
 * session cwd") and adapted to the local codebase: reloadCustomAgents carries
 * a `strict` parameter locally, and the local settings/appliers structure is
 * kept as-is.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerAgents, setDefaultsDisabled, setFallbackSubagent } from "../src/agent-types.js";
import subagentsExtension from "../src/index.js";
import { setMaxSubagentDepth } from "../src/nested-tools.js";

function makePi() {
  const tools = new Map<string, any>();
  const lifecycle = new Map<string, any>();
  const commands = new Map<string, any>();
  const pi = {
    registerMessageRenderer: vi.fn(),
    registerTool: vi.fn((tool: any) => tools.set(tool.name, tool)),
    registerCommand: vi.fn((name: string, command: any) => commands.set(name, command)),
    on: vi.fn((event: string, handler: any) => lifecycle.set(event, handler)),
    events: { emit: vi.fn(), on: vi.fn(() => vi.fn()) },
    appendEntry: vi.fn(),
    sendMessage: vi.fn(),
  } as any;
  return { pi, tools, lifecycle, commands };
}

function makeCtx(projectDir: string, selectAnswers: string[] = [], inputAnswers: string[] = []) {
  return {
    hasUI: true,
    ui: {
      setStatus: vi.fn(),
      setWidget: vi.fn(),
      notify: vi.fn(),
      select: vi.fn(async () => selectAnswers.shift()),
      input: vi.fn(async () => inputAnswers.shift()),
      editor: vi.fn(async () => "Project-created prompt."),
    },
    cwd: projectDir,
    model: undefined,
    modelRegistry: { find: vi.fn(), getAvailable: vi.fn(() => []) },
    sessionManager: { getSessionId: vi.fn(() => "session-cwd"), getBranch: vi.fn(() => []) },
    getSystemPrompt: vi.fn(() => "parent"),
  } as any;
}

describe("session cwd project resolution", () => {
  let hostDir: string;
  let projectDir: string;
  let agentDir: string;
  let previousCwd: string;
  let previousAgentDir: string | undefined;
  let previousHome: string | undefined;
  let lifecycle: Map<string, any> | undefined;

  beforeEach(() => {
    hostDir = mkdtempSync(join(tmpdir(), "pi-host-cwd-"));
    projectDir = mkdtempSync(join(tmpdir(), "pi-session-cwd-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-agent-dir-"));
    previousCwd = process.cwd();
    previousAgentDir = process.env.PI_CODING_AGENT_DIR;
    previousHome = process.env.HOME;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.HOME = agentDir;

    mkdirSync(join(projectDir, ".pi", "agents"), { recursive: true });
    writeFileSync(
      join(projectDir, ".pi", "agents", "project-only.md"),
      "---\ndescription: Session project agent\ntools: read\n---\n\nUse the session project.\n",
    );
    writeFileSync(
      join(projectDir, ".pi", "subagents.json"),
      JSON.stringify({
        disableDefaultAgents: true,
        fallbackSubagent: "none",
        maxSubagentDepth: 1,
        schedulingEnabled: false,
        toolDescriptionMode: "custom",
      }),
    );
    writeFileSync(
      join(projectDir, ".pi", "agent-tool-description.md"),
      "SESSION PROJECT AGENTS:\n{{typeList}}",
    );
    process.chdir(hostDir);
  });

  afterEach(async () => {
    await lifecycle?.get("session_shutdown")?.({}, makeCtx(projectDir));
    lifecycle = undefined;
    delete (globalThis as any)[Symbol.for("pi-subagents:manager")];
    setDefaultsDisabled(false);
    setFallbackSubagent(undefined);
    setMaxSubagentDepth(2);
    registerAgents(new Map());
    process.chdir(previousCwd);
    if (previousAgentDir == null) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousHome == null) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(hostDir, { recursive: true, force: true });
    rmSync(projectDir, { recursive: true, force: true });
    rmSync(agentDir, { recursive: true, force: true });
  });

  it("reloads agents, settings, schema, and custom description from ctx.cwd", async () => {
    const runtime = makePi();
    lifecycle = runtime.lifecycle;
    subagentsExtension(runtime.pi);

    await runtime.lifecycle.get("session_start")({}, makeCtx(projectDir));

    const agentTool = runtime.tools.get("Agent");
    expect(agentTool.description).toContain("SESSION PROJECT AGENTS:");
    expect(agentTool.description).toContain("- project-only: Session project agent");
    expect(agentTool.description).not.toContain("- general-purpose:");
    expect(agentTool.parameters.properties.schedule).toBeUndefined();
    expect(agentTool.parameters.properties.subagent_type.description).toContain("project-only");

    const rejected = await agentTool.execute(
      "tc-project-cwd",
      { prompt: "do it", description: "strict project dispatch", subagent_type: "missing" },
      undefined,
      undefined,
      makeCtx(projectDir),
    );
    expect(rejected.content[0].text).toContain('Unknown or disabled agent type: "missing"');
    expect(rejected.content[0].text).toContain("project-only");
  });

  it("writes project agents through /agents into ctx.cwd, not process.cwd", async () => {
    const runtime = makePi();
    lifecycle = runtime.lifecycle;
    subagentsExtension(runtime.pi);
    const commandCtx = makeCtx(
      projectDir,
      ["Create new agent", "Project (.pi/agents/)", "Manual configuration", "none", "inherit (parent model)", "inherit"],
      ["created-in-session", "Created in the session project"],
    );

    await runtime.lifecycle.get("session_start")({}, commandCtx);
    await runtime.commands.get("agents").handler("", commandCtx);

    expect(existsSync(join(projectDir, ".pi", "agents", "created-in-session.md"))).toBe(true);
    expect(existsSync(join(hostDir, ".pi", "agents", "created-in-session.md"))).toBe(false);
  });
});
