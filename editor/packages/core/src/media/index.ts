// Engine
export {
  MediaBunnyEngine,
  getMediaEngine,
  SUPPORTED_VIDEO_FORMATS,
  SUPPORTED_AUDIO_FORMATS,
  SUPPORTED_IMAGE_FORMATS,
  isSupportedFormat,
  inferMediaType,
} from "./mediabunny-engine";

export { extractAudioWav } from "./extract-audio";

// Media Import Service
export {
  MediaImportService,
  getMediaImportService,
  initializeMediaImportService,
} from "./media-import-service";
export type { MediaImportOptions } from "./media-import-service";

// Waveform Generator
export {
  WaveformGenerator,
  getWaveformGenerator,
  WAVEFORM_RESOLUTIONS,
} from "./waveform-generator";
export type {
  WaveformGeneratorOptions,
  MultiResolutionWaveform,
} from "./waveform-generator";

export type {
  ProcessedMedia,
  MediaTrackInfo,
  ThumbnailResult,
  VideoFrameResult,
  WaveformData,
  ExportSettings,
  ExportProgress,
  FrameCacheEntry,
  WaveformCacheEntry,
  MediaImportResult,
} from "./types";

export {
  createGifFrameCache,
  getGifFrameAtTime,
  isAnimatedGif,
} from "./gif-decoder";
export type { GifFrameCache } from "./gif-decoder";
