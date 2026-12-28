/**
 * Local minimization before any external call.
 * Regex redaction is not a guarantee of de-identification.
 */

const PATTERNS = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ""],
  [/(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]\d{4}/g, ""],
  [/\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][ -]?\d[ABCEGHJ-NPRSTV-Z]\d\b/gi, ""],
  [/\b(?:lock\s?box|lockbox|access\s?code|door\s?code|combo\s?code|showing\s+instructions?)\b[^.\n]{0,80}/gi, ""],
  [/\b\d{1,6}\s+[A-Za-z0-9.'-]{2,}(?:\s+[A-Za-z0-9.'-]{2,}){0,3}\s+(?:street|st|avenue|ave|road|rd|boulevard|blvd|drive|dr|crescent|cres|court|ct|lane|ln|way|trail|trl|place|pl)\b\.?/gi, ""],
  [/\b(?:my name is|contact|call|text|email)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/g, ""],
];

export function redactListingText(input) {
  if (input == null) return { text: "", changed: false };
  const original = String(input);
  let text = original;
  for (const [pattern, replacement] of PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(/\s{2,}/g, " ").trim();
  const changed = text !== original.trim();
  return { text, changed };
}

export default redactListingText;
