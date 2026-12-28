// Keep small, rounded clip cards in separate compositor layers near the
// viewport. Bound both layer count and CSS pixel area for dense projects.
export function clipLayers(
  tracks: readonly { clips: readonly { id: string; startTime: number; duration: number }[] }[],
  scale: number, scroll: number, width: number,
) {
  const ids = new Set<string>();
  if (width <= 0 || scale <= 0) return ids;
  let remainingWidth = 16_384;
  for (const track of tracks) {
    for (const clip of track.clips) {
      const x = clip.startTime * scale;
      const size = clip.duration * scale;
      if (x + size < scroll - width || x > scroll + 5 * width) continue;
      if (size <= 0 || size > Math.min(width, remainingWidth)) continue;
      ids.add(clip.id);
      remainingWidth -= Math.ceil(size);
      if (ids.size === 128 || remainingWidth <= 0) return ids;
    }
  }
  return ids;
}
