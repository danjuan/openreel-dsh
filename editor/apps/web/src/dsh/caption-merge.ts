import { exportSRT } from "@openreel/core";
import type { Cue } from "./caption-batches";

type Batch = { start: number; end: number; cues: readonly Cue[] };

const byTime = (a: Cue, b: Cue) => a.startTime - b.startTime || a.endTime - b.endTime;

// The same speech may be returned as individual sentences or a paragraph.
// Split only when each internal sentence break has a corresponding pause.
// Keep the original words, punctuation and outer timestamps. Never guess
// missing words or distribute sentences evenly across the time range.
export function splitAtPauses(cue: Cue, pauses: readonly { start: number; end: number }[]): Cue[] {
  const gaps = pauses.filter(p => p.start > cue.startTime && p.end < cue.endTime);
  if (!gaps.length) return [cue];
  const sentences = cue.text.split(/(?<=[。！？!?])\s*(?=[\p{L}\p{N}])|(?<=\.)\s+(?=[\p{L}\p{N}])/u);
  if (sentences.length !== gaps.length + 1 || sentences.some(s => !/[\p{L}\p{N}]/u.test(s))) return [cue];
  const result = sentences.map((text, i) => ({
    text: text.trim(),
    startTime: i === 0 ? cue.startTime : gaps[i - 1].end - 0.1,
    endTime: i === gaps.length ? cue.endTime : gaps[i].start + 0.1,
  }));
  return result.every(c => c.endTime - c.startTime >= 0.5) ? result : [cue];
}

// Touching cues and small timing errors between successive repetitions are
// not enough evidence that both requests transcribed the same utterance.
function coincides(a: Cue, b: Cue) {
  const common = Math.min(a.endTime, b.endTime) - Math.max(a.startTime, b.startTime);
  const shorter = Math.min(a.endTime - a.startTime, b.endTime - b.startTime);
  if (common >= shorter / 3) return true;
  // A quarter second can still link fragments of a longer sentence. For
  // identical words require the relative overlap before grouping neighbors.
  return common >= 0.25 && key(tokens(a.text)) !== key(tokens(b.text));
}

// Ignore punctuation, case and line wrapping for comparison only. Keep Latin
// words intact ("the" is not a prefix of "there") and match Chinese by glyph.
function tokens(text: string) {
  return Array.from(text.matchAll(/[\p{Script=Latin}\p{N}\p{M}]+|[^\s\p{P}]/gu), match => ({
    key: match[0].normalize("NFKC").toLowerCase(),
    offset: match.index!,
  }));
}

const key = (parts: ReturnType<typeof tokens>) => "\0" + parts.map(part => part.key).join("\0") + "\0";

function reconcile(left: Cue[], right: Cue[]): Cue[] {
  const first = Math.min(left[0].startTime, right[0].startTime);
  const last = Math.max(...left.map(cue => cue.endTime), ...right.map(cue => cue.endTime));
  const a = left.map(cue => cue.text).join("\n");
  const b = right.map(cue => cue.text).join("\n");
  // Apply the service's per-cue bound before tokenizing a group of lines.
  if (a.length > 4096 || b.length > 4096) return [...left, ...right];
  const prefix = tokens(a);
  const suffix = tokens(b);
  if (!prefix.length || !suffix.length) return [...left, ...right];

  // A sentence may be split into two cues by one request and returned as
  // one by the other. Preserve the finer timing when the words are identical.
  const x = key(prefix);
  const y = key(suffix);
  const keepLeft = x === y ? left.length >= right.length : x.includes(y);
  if (keepLeft || y.includes(x)) {
    const keep = keepLeft ? left : right;
    keep[0].startTime = first;
    keep[keep.length - 1].endTime = last;
    return keep;
  }

  // Both cuts fell inside a sentence. Splice the original strings at the
  // longest common phrase. A lone shared character is too ambiguous.
  for (let n = Math.min(prefix.length, suffix.length); n > 0; n--) {
    const start = prefix.length - n;
    if (n === 1 && suffix[0].key.length < 3) break;
    let i = 0;
    while (i < n && suffix[i].key === prefix[start + i].key) i++;
    if (i < n) continue;
    const text = a.slice(0, prefix[start].offset) + b;
    if (text.length <= 4096) return [{ text, startTime: first, endTime: last }];
    break;
  }
  // When there is no reliable match, prefer keeping both lines to dropping
  // speech that only one request picked up.
  return [...left, ...right];
}

// Only compare cues from opposite sides of a shared audio window. Group
// simultaneous lines before comparing their words to handle different breaks.
function stitch(left: Cue[], right: Cue[]) {
  const result: Cue[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (!coincides(left[i], right[j])) {
      result.push(left[i].endTime < right[j].endTime ? left[i++] : right[j++]);
      continue;
    }
    const a = i++;
    const b = j++;
    while (true) {
      if (i < left.length && coincides(left[i], right[j - 1])) i++;
      else if (j < right.length && coincides(left[i - 1], right[j])) j++;
      else break;
    }
    result.push(...reconcile(left.slice(a, i), right.slice(b, j)));
  }
  return result.concat(left.slice(i), right.slice(j)).sort(byTime);
}

/** Return trimmed-source time. Timeline placement and speed belong to the editor. */
export function mergeCaptionBatches(batches: readonly Batch[]) {
  const cues: Cue[] = [];
  let pending: Cue[] = [];
  for (const [i, batch] of batches.entries()) {
    const current = batch.cues.map(cue => ({
      text: cue.text,
      startTime: batch.start + cue.startTime,
      endTime: Math.min(batch.end, batch.start + cue.endTime),
    })).sort(byTime);
    const edge = batches[i - 1]?.end ?? 0;
    const next = batches[i + 1]?.start ?? Infinity;
    const shared = current.filter(cue => cue.startTime < edge);
    const joined = stitch(pending, shared).concat(current.filter(cue => cue.startTime >= edge));
    pending = [];
    for (const cue of joined) {
      if (cue.endTime > next) pending.push(cue);
      else cues.push(cue);
    }
  }
  cues.sort(byTime);
  const srt = exportSRT(cues.map((cue, index) => ({ ...cue, id: String(index) })));
  return { cues, srt };
}
