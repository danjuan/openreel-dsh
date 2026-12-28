// All positions are in track coordinates. The fixed track headers are
// outside the scrolling viewport and must not count towards its width.
export function followPlayhead(position: number, left: number, width: number, extent: number) {
  if (width <= 0) return left;
  const margin = Math.min(Math.max(width * 0.12, 60), 220, width / 4);
  if (position >= left && position <= left + width - margin) return left;
  return Math.max(0, Math.min(Math.round(position - margin), Math.round(extent - width)));
}
