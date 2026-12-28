import type { Effect } from "../types/timeline";

export type LayerType = "image" | "adjustment" | "text" | "shape" | "smart";

export type PhotoBlendMode =
  | "normal"
  | "multiply"
  | "screen"
  | "overlay"
  | "softLight"
  | "hardLight"
  | "colorDodge"
  | "colorBurn"
  | "difference"
  | "exclusion"
  | "hue"
  | "saturation"
  | "color"
  | "luminosity";

export interface PhotoLayer {
  readonly id: string;
  name: string;
  type: LayerType;
  content: ImageBitmap | null;
  opacity: number;
  blendMode: PhotoBlendMode;
  visible: boolean;
  locked: boolean;
  mask: ImageBitmap | null;
  adjustments: Effect[];
  transform: LayerTransform;
}

export interface LayerTransform {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  anchorX: number;
  anchorY: number;
}

export interface PhotoProject {
  readonly id: string;
  name: string;
  width: number;
  height: number;
  layers: PhotoLayer[];
  selectedLayerIndex: number;
  backgroundColor: string;
}

export interface CreateLayerOptions {
  name?: string;
  type?: LayerType;
  content?: ImageBitmap;
  opacity?: number;
  blendMode?: PhotoBlendMode;
  insertAt?: number;
}

export interface ReorderResult {
  success: boolean;
  layers: PhotoLayer[];
  error?: string;
}

export interface CompositeOptions {
  width?: number;
  height?: number;
  includeHidden?: boolean;
  backgroundColor?: string;
}

export const DEFAULT_LAYER_TRANSFORM: LayerTransform = {
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  anchorX: 0.5,
  anchorY: 0.5,
};

export const DEFAULT_BLEND_MODE: PhotoBlendMode = "normal";

export const DEFAULT_LAYER_OPACITY = 1;
