import { useProjectStore } from "../../../stores/project-store";
import { useTimelineStore } from "../../../stores/timeline-store";

// Match the agent's seconds schema and the actual authored duration. The
// ruler shows a full minute even for an empty or much shorter draft.
export function loopLimit() {
  return Math.min(86_400, useProjectStore.getState().getTimelineDuration());
}

export function setTimelineLoop(enabled: boolean, start: number, end: number) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > 86_400) return "bounds";
  if (start >= end) return "order";
  const current = useTimelineStore.getState();
  // A trim may leave the old range outside the new duration. Turning that
  // loop off must still work, without accepting a new out-of-bounds range.
  const disabling = !enabled && start === current.loopStart && end === current.loopEnd;
  if (!disabling && end > loopLimit()) return "bounds";
  useTimelineStore.setState({ loopEnabled: enabled, loopStart: start, loopEnd: end });
}
