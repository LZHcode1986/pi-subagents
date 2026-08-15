/**
 * Mock model server (S06-A-T01 / AWI-007) — the ONLY mocked layer.
 *
 * Implements the OpenAI chat.completions subset (stream + non-stream) that
 * @earendil-works/pi-ai's openai-completions API speaks. pi-web's in-process pi
 * session is configured (models.json) to route every model it uses here, so no
 * real model API is ever called. The pi-subagents extension itself is loaded
 * and executed for real; this server only replaces the model layer
 * (REF-S06-A-SEAM: "mock 仅限模型层").
 *
 * Scripted behaviour (keyed off the LAST user message):
 *   - `E2E-SUBAGENT-TRIGGER` (and no tool history yet)  → emit an `Agent`
 *     tool call for a FAST subagent (completes immediately);
 *   - `E2E-SLOW-SUBAGENT-TRIGGER` (and no tool history)  → emit an `Agent`
 *     tool call for a BACKGROUND subagent whose prompt carries `E2E-SLOW-MODE`;
 *   - `E2E-SLOW-FG-TRIGGER` (and no tool history)        → emit an `Agent`
 *     tool call for a FOREGROUND subagent whose prompt carries `E2E-SLOW-MODE-FG`
 *     (foreground so the FleetList row stays visible + live-ticking for the
 *     whole 30s window instead of only the ~4s finished-linger);
 *   - last user message contains `E2E-SLOW-MODE`        → wait MOCK_SLOW_MS
 *     (default 30s), then answer plainly (keeps the record "running");
 *   - anything else                                      → plain "Mock OK."
 *     (includes subagent turns and the main agent's post-tool continuation).
 *
 * GET /__state returns { requests, toolCalls, slowResponses, slowFgResponses }
 * for diagnostics. slowResponses / slowFgResponses count slow responses only
 * once the response has actually been SENT — the counter is incremented in the
 * `res.end` callback (response finished being written to the socket), never on
 * request arrival nor when the 30s delay merely ends — so e2e matrix g can use
 * slowFgResponses as a strict subagent-completion precondition (S06-A-F001
 * FLEET_LIFECYCLE_ORACLE_GAP; S06-A-F002 FLEET_LIFECYCLE_RUNNING_WINDOW_GAP)
 * without background-slow noise.
 */
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const FAST_TRIGGER = "E2E-SUBAGENT-TRIGGER";
const SLOW_TRIGGER = "E2E-SLOW-SUBAGENT-TRIGGER";
const SLOW_FG_TRIGGER = "E2E-SLOW-FG-TRIGGER";
const SLOW_MARKER = "E2E-SLOW-MODE";
const SLOW_FG_MARKER = "E2E-SLOW-MODE-FG";
const SLOW_MS = Number(process.env.MOCK_SLOW_MS ?? 30000);
const PORT = Number(process.env.MOCK_PORT ?? 34149);

const state = { requests: 0, toolCalls: 0, slowResponses: 0, slowFgResponses: 0 };

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((b) => (typeof b === "string" ? b : b?.text ?? "")).join("");
  }
  return "";
}

function toolCallArgs(mode) {
  return JSON.stringify(
    mode === "slow"
      ? {
          prompt: "E2E-SLOW-MODE task: wait, then reply with the single word OK.",
          description: "e2e slow task",
          subagent_type: "general",
          run_in_background: true,
        }
      : mode === "slow-fg"
        ? {
            prompt: "E2E-SLOW-MODE-FG task: wait, then reply with the single word OK.",
            description: "e2e slow fg task",
            subagent_type: "general",
          }
        : {
            prompt: "E2E mock subagent task: reply with the single word OK.",
            description: "e2e mock task",
            subagent_type: "general",
          },
  );
}

function usage() {
  return { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === "GET" && url.pathname === "/__state") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(state));
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "mock-1", object: "model" }] }));
      return;
    }
    if (req.method !== "POST" || !url.pathname.endsWith("/chat/completions")) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = {};
    }
    state.requests++;
    const stream = parsed.stream === true;
    const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
    const lastUser = textOf(
      [...messages].reverse().find((m) => m.role === "user")?.content ?? "",
    );
    // A request whose LAST message is the tool result is a continuation after
    // our own tool call — never re-emit a tool call there. Earlier tool history
    // (e.g. a previous trigger in the same conversation) must NOT suppress a
    // new trigger: the last user message decides.
    const awaitingToolResult = messages.at(-1)?.role === "tool";
    const wantsFast = lastUser.includes(FAST_TRIGGER) && !awaitingToolResult;
    const wantsSlow = lastUser.includes(SLOW_TRIGGER) && !awaitingToolResult;
    const wantsSlowFg = lastUser.includes(SLOW_FG_TRIGGER) && !awaitingToolResult;
    const isSlowSubagent = lastUser.includes(SLOW_MARKER);
    const isSlowFgSubagent = lastUser.includes(SLOW_FG_MARKER);
    let respondToolCall = false;
    let slow = false;
    if (wantsFast) {
      respondToolCall = true;
      state.toolCalls++;
    } else if (wantsSlow) {
      respondToolCall = true;
      state.toolCalls++;
    } else if (wantsSlowFg) {
      respondToolCall = true;
      state.toolCalls++;
    } else if (isSlowSubagent) {
      slow = true;
    }
    console.log(
      `[mock] req=${state.requests} stream=${stream} fast=${wantsFast} slowSub=${isSlowSubagent} fg=${isSlowFgSubagent} awaitingToolResult=${awaitingToolResult} -> ${respondToolCall ? "TOOL_CALL" : slow ? "SLOW_PLAIN" : "PLAIN"} lastUser=${JSON.stringify(lastUser.slice(0, 60))} ts=${Date.now()}`,
    );
    if (slow && SLOW_MS > 0) await sleep(SLOW_MS);
    // Completion signal (S06-A-F002): count a slow response ONLY after the
    // response has actually been sent. The res.end callback fires once the
    // response stream is finished being written — strictly later than the
    // 30s delay ending and strictly after writeHead/write — so the counter
    // proves the final response left the server instead of merely that the
    // mock's sleep finished (previously the counter incremented before
    // writeHead/res.end, so matrix g's completion precondition could fire
    // while the subagent was still awaiting its final turn).
    const markSlowSent = () => {
      if (!slow) return;
      state.slowResponses++;
      if (isSlowFgSubagent) state.slowFgResponses++;
    };

    const plainText = "Mock OK.";
    const args = toolCallArgs(wantsSlow ? "slow" : wantsSlowFg ? "slow-fg" : "fast");
    const model = parsed.model ?? "mock-1";

    if (!stream) {
      res.writeHead(200, { "content-type": "application/json" });
      const payload = respondToolCall
        ? {
            id: "chatcmpl-1",
            object: "chat.completion",
            created: 1,
            model,
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    { id: "call_mock1", type: "function", function: { name: "Agent", arguments: args } },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
            usage: usage(),
          }
        : {
            id: "chatcmpl-1",
            object: "chat.completion",
            created: 1,
            model,
            choices: [{ index: 0, message: { role: "assistant", content: plainText }, finish_reason: "stop" }],
            usage: usage(),
          };
      res.end(JSON.stringify(payload), markSlowSent);
      return;
    }

    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const chunk = (delta, finish) =>
      `data: ${JSON.stringify({
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        created: 1,
        model,
        choices: [{ index: 0, delta, finish_reason: finish ?? null }],
      })}\n\n`;
    if (respondToolCall) {
      res.write(
        chunk({
          role: "assistant",
          content: "",
          tool_calls: [{ index: 0, id: "call_mock1", type: "function", function: { name: "Agent", arguments: "" } }],
        }),
      );
      for (let i = 0; i < args.length; i += 20) {
        res.write(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(i, i + 20) } }] }));
      }
      res.write(chunk({}, "tool_calls"));
    } else {
      res.write(chunk({ role: "assistant", content: plainText }));
      res.write(chunk({}, "stop"));
    }
    res.write("data: [DONE]\n\n");
    res.end(markSlowSent);
  });
});

server.listen(PORT, "127.0.0.1", () => console.log(`mock-openai listening on ${PORT}`));
