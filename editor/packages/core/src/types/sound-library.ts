export type SoundCategory = "music" | "sfx" | "ambient" | "vocals" | "foley";

export type MusicGenre =
  | "electronic"
  | "cinematic"
  | "pop"
  | "rock"
  | "hip-hop"
  | "jazz"
  | "classical"
  | "ambient"
  | "lofi"
  | "corporate"
  | "upbeat"
  | "dramatic";

export type SFXCategory =
  | "transitions"
  | "whoosh"
  | "impacts"
  | "ui"
  | "nature"
  | "human"
  | "mechanical"
  | "musical"
  | "cartoon"
  | "horror"
  | "sci-fi";

export type MoodTag =
  | "happy"
  | "sad"
  | "energetic"
  | "calm"
  | "tense"
  | "romantic"
  | "inspiring"
  | "mysterious"
  | "playful"
  | "dark"
  | "bright"
  | "nostalgic";

export interface SoundItem {
  readonly id: string;
  readonly name: string;
  readonly category: SoundCategory;
  readonly subcategory: MusicGenre | SFXCategory;
  readonly duration: number;
  readonly bpm?: number;
  readonly key?: string;
  readonly tags: string[];
  readonly mood?: MoodTag[];
  readonly previewUrl: string;
  readonly downloadUrl: string;
  readonly waveformData?: number[];
  readonly isBuiltin: boolean;
  readonly license: "royalty-free" | "creative-commons" | "custom";
  readonly attribution?: string;
}

export interface SoundLibraryFilter {
  category?: SoundCategory;
  subcategory?: MusicGenre | SFXCategory;
  mood?: MoodTag[];
  minDuration?: number;
  maxDuration?: number;
  minBpm?: number;
  maxBpm?: number;
  searchQuery?: string;
}

export interface BeatMarker {
  readonly time: number;
  readonly strength: number;
  readonly type: "downbeat" | "beat" | "offbeat";
}

export interface SoundAnalysis {
  readonly bpm: number;
  readonly key: string;
  readonly beats: BeatMarker[];
  readonly waveform: number[];
}
