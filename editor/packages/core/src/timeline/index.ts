export {
  createTrack,
} from "./track-manager";

export {
  ClipManager,
  createClip,
  type ClipManagerOptions,
  type AddClipParams,
  type MoveClipParams,
  type ClipOperationResult,
  type SnapResult,
} from "./clip-manager";

export {
  NestedSequenceEngine,
  getNestedSequenceEngine,
  type CompoundClip,
  type CompoundClipContent,
  type CompoundClipInstance,
  type CreateCompoundClipOptions,
  type FlattenResult,
} from "./nested-sequence-engine";

export { calculateProjectDuration } from "./project-duration";

export {
  UNIVERSAL_TRACKS_CAPABILITY,
  UNIVERSAL_TRACKS_MIN_READER_VERSION,
  getTimelineItems,
  getTrackItems,
  trackEditRestriction,
  hasAudioLink,
  validSourceRange,
  resolveTimelineItem,
  getTimelineItemCapabilities,
  getMediaItemCapabilities,
  getClipMediaCapabilities,
  getVisibleTrackRenderOrder,
  trackHasVisualItems,
  trackHasAudioItems,
  isStandardTrack,
  projectUsesUniversalTracks,
  withUniversalTracksCapability,
  type TimelineItemKind,
  type TimelineItemCapabilities,
  type ResolvedTimelineItem,
  type TimelineTrackRenderEntry,
} from "./timeline-items";

export {
  isTimelineIntervalClear,
  resolveTimelinePlacement,
  timelineIntervalsOverlap,
  type TimelinePlacementPolicy,
  type TimelinePlacementRequest,
  type TimelinePlacementResult,
} from "./timeline-placement";
