import { describe, it, expect } from "vitest";
import { HeadlessHost } from "./headless-host";
import { runTurn } from "./loop";
import { MockLLMClient } from "./llm";
import type { LLMClient, LLMResponse, LoopMessage } from "./llm";
import { toAnthropicTools } from "./registry";
import { makeProjectWithClip } from "./test-fixtures";
import type { AgentEvent } from "./types";

const tools = toAnthropicTools();
const userMsg = (content: string): LoopMessage[] => [{ role: "user", content }];

describe("runTurn", () => {
  it("executes a multi-tool turn and commits", async () => {
    const host = new HeadlessHost(makeProjectWithClip());
    const script: LLMResponse[] = [
      {
        text: "Adding a track and slowing the clip.",
        stopReason: "tool_use",
        toolUses: [
          { id: "t1", name: "add_track", input: { trackType: "text" } },
          { id: "t2", name: "set_clip_speed", input: { clipId: "c1", speed: 0.5 } },
        ],
      },
      { text: "Done.", stopReason: "end_turn", toolUses: [] },
    ];
    const events: AgentEvent[] = [];
    const result = await runTurn({
      host,
      llm: new MockLLMClient(script),
      tools,
      messages: userMsg("slow the clip and add a text track"),
      onEvent: (e) => events.push(e),
    });

    expect(result.stoppedReason).toBe("end_turn");
    expect(result.committed).toBe(true);
    expect(result.toolCalls).toBe(2);
    expect(host.getProject().timeline.tracks).toHaveLength(2);
    expect(host.getProject().timeline.tracks[0].clips[0].speed).toBe(0.5);
    expect(events.some((e) => e.type === "tool_result")).toBe(true);
    expect(events.at(-1)?.type).toBe("turn_complete");
  });

  it("dry-run does not mutate the project", async () => {
    const host = new HeadlessHost(makeProjectWithClip());
    const script: LLMResponse[] = [
      {
        text: "",
        stopReason: "tool_use",
        toolUses: [{ id: "t1", name: "set_clip_speed", input: { clipId: "c1", speed: 4 } }],
      },
      { text: "Planned.", stopReason: "end_turn", toolUses: [] },
    ];
    await runTurn({
      host,
      llm: new MockLLMClient(script),
      tools,
      messages: userMsg("4x speed"),
      dryRun: true,
    });
    expect(host.getProject().timeline.tracks[0].clips[0].speed ?? 1).toBe(1);
  });

  it("surfaces a provider output-limit stop as a budget stop", async () => {
    const host = new HeadlessHost(makeProjectWithClip());
    const result = await runTurn({
      host,
      llm: new MockLLMClient([
        { text: "A partial response", stopReason: "max_tokens", toolUses: [] },
      ]),
      tools,
      messages: userMsg("describe the project"),
    });

    expect(result.text).toBe("A partial response");
    expect(result.stoppedReason).toBe("budget");
    expect(result.committed).toBe(true);
  });

  it("performs >=5 cross-domain edits in one turn and reverts them atomically on error", async () => {
    const host = new HeadlessHost(makeProjectWithClip());
    let call = 0;
    const llm: LLMClient = {
      complete: async () => {
        call++;
        if (call === 1) {
          return {
            text: "Applying a batch of edits.",
            stopReason: "tool_use",
            toolUses: [
              { id: "t1", name: "add_track", input: { trackType: "text" } },
              { id: "t2", name: "set_clip_speed", input: { clipId: "c1", speed: 2 } },
              { id: "t3", name: "set_clip_reverse", input: { clipId: "c1", reversed: true } },
              { id: "t4", name: "set_clip_volume", input: { clipId: "c1", volume: 0.5 } },
              { id: "t5", name: "set_clip_blend_mode", input: { clipId: "c1", blendMode: "multiply" } },
              { id: "t6", name: "add_marker", input: { time: 1, label: "M", color: "#fff" } },
            ],
          };
        }
        throw new Error("provider exploded after edits applied");
      },
    };

    const result = await runTurn({ host, llm, tools, messages: userMsg("do a lot") });

    expect(result.toolCalls).toBe(6);
    expect(result.committed).toBe(false);
    // every edit reverted atomically
    const p = host.getProject();
    expect(p.timeline.tracks).toHaveLength(1);
    expect(p.timeline.tracks[0].clips[0].speed ?? 1).toBe(1);
    expect(p.timeline.tracks[0].clips[0].reversed ?? false).toBe(false);
    expect(p.timeline.tracks[0].clips[0].volume ?? 1).toBe(1);
    expect(p.timeline.tracks[0].clips[0].blendMode ?? "normal").toBe("normal");
    expect(p.timeline.markers ?? []).toHaveLength(0);
  });

  it("rolls back the whole turn on a fatal LLM error", async () => {
    const host = new HeadlessHost(makeProjectWithClip());
    // First completion applies an edit (tool), second throws.
    let call = 0;
    const llm: LLMClient = {
      complete: async () => {
        call++;
        if (call === 1) {
          return {
            text: "",
            stopReason: "tool_use",
            toolUses: [{ id: "t1", name: "set_clip_speed", input: { clipId: "c1", speed: 2 } }],
          };
        }
        throw new Error("provider exploded");
      },
    };
    const result = await runTurn({
      host,
      llm,
      tools,
      messages: userMsg("do stuff"),
    });
    expect(result.stoppedReason).toBe("error");
    expect(result.committed).toBe(false);
    // the tool edit applied mid-turn is rolled back
    expect(host.getProject().timeline.tracks[0].clips[0].speed ?? 1).toBe(1);
  });
});
