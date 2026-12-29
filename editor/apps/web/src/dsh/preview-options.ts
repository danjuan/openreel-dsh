import { create } from "zustand";
import { useCallback, type SetStateAction } from "react";

// Ephemeral per workbench. Both the preview controls and the tool use this store.
export const usePreviewOptions = create(() => ({
  zoomLevel: 1, showCompositionGrid: false, showSafeMargins: false,
  isMuted: false, canvasSnappingEnabled: true,
}));

export function usePreviewOption<K extends keyof ReturnType<typeof usePreviewOptions.getState>>(key: K) {
  type Value = ReturnType<typeof usePreviewOptions.getState>[K];
  const value = usePreviewOptions(state => state[key]);
  const set = useCallback((next: SetStateAction<Value>) => usePreviewOptions.setState(state =>
    ({ [key]: typeof next === "function" ? next(state[key]) : next })), [key]);
  return [value, set] as const;
}
