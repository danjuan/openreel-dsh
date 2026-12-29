/** The display label is independent of the original file name and media ID. */
export function validMediaLabel(value: string) {
  return !!value.trim() && !/\p{Cc}/u.test(value);
}

export function validCanvasColor(value: string | undefined): value is string {
  return !!value && /^#[0-9a-f]{6}$/i.test(value);
}
