import type { Track } from "../types";

export function createTrack(
  type: "video" | "audio" | "image",
  name?: string,
): Track {
  return {
    id: `track-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
    type,
    name: name || `${type.charAt(0).toUpperCase() + type.slice(1)} Track`,
    clips: [],
    transitions: [],
    locked: false,
    hidden: false,
    muted: false,
    solo: false,
  };
}
