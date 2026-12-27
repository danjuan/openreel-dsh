import test from "node:test";
import assert from "node:assert/strict";
import { apply } from "../src/host/index.js";
import { readScope, serveEditor } from "../src/client/connection.js";
import { planEdit } from "../src/edits/index.js";

test("chat edits round-trip across the host, panel connection and real OpenReel planner", async t => {
  // Replace only the DSH service boundary, physical storage and human input.
  let tool, endpoint, dispose;
  const session = { id: "conversation" };
  apply({
    tools: { register(value) { tool = value; } },
    workspaceRegistry: { resolveBySession: () => ({ id: "workspace" }) },
    connection: { rpc: { handle(channel, fn) { endpoint = { channel, fn }; } } },
    effect(setup) { dispose = setup(); },
    on() {},
  });
  const connection = {
    state: { getSnapshot: () => "connected" },
    rpc: {
      async call(channel, method, payload, signal) {
        assert.equal(channel, endpoint.channel);
        const response = await endpoint.fn(method, structuredClone(payload), signal, { principal: { kind: "owner" } });
        return structuredClone(response);
      },
    },
  };
  const lifetime = new AbortController();
  const scope = await readScope(connection, session.id, lifetime.signal);
  let saved = {
    id: "local", name: "Draft",
    mediaLibrary: { items: ["a", "b"].map(id => ({
      id, type: "video", name: id + ".mp4", metadata: { duration: 8 }, blob: new Blob(["private"]),
    })) },
    timeline: { tracks: [], duration: 0, subtitles: [], markers: [] },
  };
  let revision = 1;
  let review;
  let accept = false;
  const editor = {
    async execute(command, call) {
      const plan = planEdit(saved, revision, command);
      if (plan.review) {
        review = plan.review;
        if (!accept) throw new Error("User cancelled.");
      }
      if (plan.project && await call.isActive()) {
        saved = plan.project;
        revision = plan.result.revision;
      }
      return plan.result;
    },
  };
  const loop = serveEditor(connection, scope, editor, lifetime.signal);
  t.after(async () => {
    lifetime.abort();
    try {
      await loop;
    } catch (error) {
      assert.equal(error.name, "AbortError");
    } finally {
      dispose();
    }
  });

  async function run(command) {
    const result = await tool.execute(command, { agent: { session }, signal: lifetime.signal });
    const [message] = tool.output.render(command, result);
    assert.doesNotMatch(message.text, /private|blob/);
    return JSON.parse(message.text);
  }

  const initial = await run({ action: "read" });
  const first = await run({ action: "insert", mediaId: initial.media[0].id, expectedRevision: initial.revision });
  const both = await run({ action: "insert", mediaId: initial.media[1].id, expectedRevision: first.revision });
  const [a, b] = both.tracks[0].clips;
  assert.equal(b.startTime, 8);

  const trim = { action: "trim", clipId: b.id, duration: 5, expectedRevision: both.revision };
  const shorter = await run(trim);
  assert.equal(shorter.duration, 13);
  assert.equal(saved.timeline.duration, 13);
  await assert.rejects(run(trim), /draft changed/i);

  const remove = { action: "ripple_delete", clipId: a.id, expectedRevision: shorter.revision };
  await assert.rejects(run(remove), /User cancelled/);
  assert.equal(review.name, "a.mp4");
  assert.equal(review.shifted[0].name, "b.mp4");
  assert.equal((await run({ action: "read" })).duration, 13);
  accept = true;
  const final = await run(remove);
  assert.equal(final.duration, 5);
  assert.equal(final.revision, shorter.revision + 1);
  assert.equal(saved.timeline.tracks[0].clips[0].id, b.id);
  assert.equal(saved.timeline.tracks[0].clips[0].startTime, 0);
  assert.equal(saved.mediaLibrary.items.length, 2);
  await assert.rejects(run(remove), /draft changed/i);
});
