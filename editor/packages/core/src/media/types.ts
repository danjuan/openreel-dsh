export interface ProcessedMedia {
  id: string;
  name: string;
  type: "video" | "audio" | "image";
  blob: Blob;
  metadata: MediaTrackInfo;
  thumbnails: ThumbnailResult[];
  waveformData: WaveformData | null;
}

export interface MediaTrackInfo {
  duration: number;
  width: number;
  height: number;
  frameRate: number;
  codec: string;
  sampleRate: number;
  channels: number;
  fileSize: number;
  mimeType: string;
  hasVideo: boolean;
  hasAudio: boolean;
  rotation: number;
  canDecode: boolean;
  videoBitrate?: number;
  audioBitrate?: number;
  /** Number of audio tracks in the file (may be > 1 for multi-track video/audio files) */
  audioTrackCount?: number;
}

export interface ThumbnailResult {
  timestamp: number;
  canvas: OffscreenCanvas | HTMLCanvasElement;
  dataUrl?: string;
}

export interface VideoFrameResult {
  timestamp: number;
  duration: number;
  canvas: OffscreenCanvas | HTMLCanvasElement | ImageBitmap;
  width: number;
  height: number;
}

export interface WaveformData {
  peaks: Float32Array;
  rms: Float32Array;
  sampleRate: number;
  duration: number;
  samplesPerSecond: number;
}

export interface ExportSettings {
  format: "mp4" | "webm" | "mov" | "mp3" | "wav" | "aac";
  width?: number;
  height?: number;
  frameRate?: number;
  videoBitrate?: number;
  audioBitrate?: number;
  sampleRate?: number;
  channels?: number;
  videoCodec?: "avc" | "hevc" | "vp9" | "av1";
  audioCodec?: "aac" | "opus" | "mp3";
  quality?: "low" | "medium" | "high" | "very-high";
}

export interface ExportProgress {
  phase: "preparing" | "rendering" | "encoding" | "muxing" | "complete";
  progress: number;
  currentFrame: number;
  totalFrames: number;
  estimatedTimeRemaining: number;
}

export interface FrameCacheEntry {
  timestamp: number;
  image: ImageBitmap | OffscreenCanvas;
  width: number;
  height: number;
  lastAccessed: number;
}

export interface WaveformCacheEntry {
  mediaId: string;
  data: WaveformData;
  createdAt: number;
}

export interface MediaImportResult {
  success: boolean;
  media?: ProcessedMedia;
  error?: string;
  warnings?: string[];
}
