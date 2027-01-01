// A deterministic DeepSeek Messages peer for an isolated DSH test profile.
// It never forwards traffic or stores prompts, media, credentials or tool output.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { createChatScenario, injectedEditingSkill } from "./chat-workflow.mjs";

function answer(response, block) {
  const stop = block.type === "tool_use" ? "tool_use" : "end_turn";
  const events = [
    { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ];
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
  response.end(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""));
}

const text = value => ({ type: "text", text: value });
function blocks(content) {
  return typeof content === "string" ? [text(content)] : Array.isArray(content) ? content : [];
}

function reply(request, calls, fail, scenario, skillChecks) {
  const turns = (request.messages ?? []).filter(message => message.role === "user")
    .flatMap(message => blocks(message.content));
  const tagged = turns.some(block => block.type === "text" && block.text.includes("OpenReel E2E"));
  if (turns.some(block => block.type === "text" && block.text.startsWith("Generate the session title"))) {
    return text("Test session");
  }
  const workflow = scenario(request, turns, fail);
  if (workflow) return workflow;
  if (!tagged) return text("Test session");
  if (!request.tools?.some(tool => tool.name === "openreel")) {
    return fail("No openreel tool in the tagged request. Check the active preset and plugin.");
  }
  const command = (action, args = {}) => {
    calls.push(action);
    return { type: "tool_use", name: "openreel", id: "tool_" + action, input: { action, ...args } };
  };
  const last = calls.at(-1);
  if (!last) {
    injectedEditingSkill(turns, "OpenReel E2E");
    skillChecks.push("timeline");
    return command("read");
  }
  if (last === "done") return text("OpenReel OK");
  const result = turns.findLast(block => block.type === "tool_result" && block.tool_use_id === "tool_" + last);
  if (!result) return fail("Missing tool result after " + last);
  if (result.is_error) return fail("OpenReel returned a tool error during " + last);
  let snapshot;
  try {
    snapshot = JSON.parse(blocks(result.content).filter(b => b.type === "text").map(b => b.text).join(""));
  } catch {
    return fail("Malformed tool result after " + last);
  }
  const expectedRevision = snapshot?.revision;
  if (!Number.isSafeInteger(expectedRevision)) return fail("Missing revision after " + last);
  const media = snapshot.media?.[1];
  if (!media?.id || media.name !== "two.mp4") return fail("Expected two.mp4 as the second asset after " + last);
  if (last === "read") return command("insert", { expectedRevision, mediaId: media.id });
  const clip = snapshot.tracks.flatMap(track => track.clips).findLast(item => item.mediaId === media.id);
  if (!clip?.id) return fail("Inserted clip missing after " + last);
  if (last === "insert") return command("trim", { expectedRevision, clipId: clip.id, duration: 5 });
  if (clip.duration !== 5) return fail("Trimmed clip did not reach five seconds.");
  calls.push("done");
  return text("OpenReel OK");
}

export async function startModel(desktopFile, customScenario) {
  const apiKey = "sk-" + randomUUID().replaceAll("-", "");
  const calls = [];
  const skillChecks = [];
  const scenario = customScenario ?? createChatScenario(desktopFile, stage => skillChecks.push(stage));
  let error;
  function fail(message) {
    error ??= message;
    return text("OpenReel E2E failed: " + message);
  }
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/messages") return res.writeHead(404).end();
    if (req.headers["x-api-key"] !== apiKey) return res.writeHead(401).end();
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 8 * 1024 * 1024) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const block = reply(JSON.parse(Buffer.concat(chunks).toString()), calls, fail, scenario, skillChecks);
      // Poll at human-scale intervals while the detached job is transcribing.
      if (block.input?.action === "job" && block.input.operation === "status") await delay(desktopFile ? 1500 : 250);
      answer(res, block);
    } catch {
      if (!res.destroyed && !res.headersSent) answer(res, fail("Unexpected Messages payload."));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseURL = "http://127.0.0.1:" + server.address().port;
  return {
    env: { DEEPSEEK_BASE_URL: baseURL, DEEPSEEK_SEARCH_BASE_URL: baseURL, DEEPSEEK_API_KEY: apiKey },
    calls,
    skillChecks,
    get error() { return error; },
    async close() {
      if (!server.listening) return;
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
