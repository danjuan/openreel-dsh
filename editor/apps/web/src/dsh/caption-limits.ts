export const captionBatchLimit = 300;
export const captionOverlap = 2;

// Subtracting fractional clip endpoints can make exactly 300 seconds appear
// to be 300.00000000000006. Ignore sub-nanosecond noise at whole seconds.
export function normalizeCaptionDuration(seconds: number): number {
  const whole = Math.round(seconds);
  return Math.abs(seconds - whole) < 1e-9 ? whole : seconds;
}

/** First request can cover 300 seconds, each later one adds at most 298. */
export function captionBatchCount(sourceDuration: number): number {
  const duration = normalizeCaptionDuration(sourceDuration);
  return Math.max(1, Math.ceil((duration - captionOverlap) / (captionBatchLimit - captionOverlap)));
}
