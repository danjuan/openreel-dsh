import { TSCharacters, TSPhrases } from "./opencc-ts.json";
import { usesChinesePiEditorCopy } from "../pi/editor-copy-runtime";

// Offline OpenCC data. Match phrases before individual characters (乾隆 vs
// 乾杯), leaving punctuation, line endings and subtitle timing untouched.
const pairs = new Map((TSCharacters + "|" + TSPhrases).split("|").map(entry => {
  const [source, target] = entry.split(" ");
  return [source, target] as const;
}));
const phrases = TSPhrases.split("|").map(entry => entry.split(" ")[0]).sort((a,b) => b.length - a.length);
// The bundled phrase keys contain only Han characters.
const pattern = new RegExp(phrases.join("|") + "|\\p{Script=Han}", "gu");

export function captionText(language: string, srt: string) {
  // Automatic recognition does not return a language code. Skip mixed
  // Japanese and Korean transcripts, and preserve non-Chinese locales.
  const simplify = language === "zh" || (language === "auto" && usesChinesePiEditorCopy() &&
    !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(srt));
  return (text: string) => simplify ? text.replace(pattern, key => pairs.get(key) ?? key) : text;
}
