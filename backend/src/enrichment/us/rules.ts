/**
 * @file Pure US-Eligibility Rules Extractor
 * @summary Sentence-level regex extractor identifying explicit US-eligible postings with verbatim sentence evidence (L4)
 * @tags enrichment, us-eligibility, rules, location, L4
 */

export interface UsRuleInput {
  title?: string;
  location?: string | null;
  descriptionPlain?: string;
}

export interface UsRuleMatch {
  verdict: 'us';
  evidence: string;
}

const MAX_EVIDENCE_CHARS = 200;

const US_ENTITY = String.raw`(?:(?-i:U\.S\.(?:A\.?)?|USA|US)|United States(?: of America)?)`;
const NEGATION_RE = /\b(?:not|cannot|can't|unable|outside|excluding|except|ineligible|no longer)\b/i;

const US_PATTERNS: ReadonlyArray<RegExp> = [
  new RegExp(
    String.raw`\b(?:must|need to|required to|should)\s+(?:currently\s+)?(?:be\s+)?(?:located|based|reside|residing|live|living)\s+(?:in|within)\s+(?:the\s+)?(?:continental\s+)?${US_ENTITY}(?![\w-])`,
    'i'
  ),
  new RegExp(
    String.raw`\bremote\s*(?:\(\s*${US_ENTITY}\s*\)|[-–—,:]\s*${US_ENTITY}(?=\s*(?:$|[).,;:|/]|\s(?:only|or|and|based|candidates|residents)\b)))`,
    'i'
  ),
  new RegExp(
    String.raw`\b(?:remote|work(?:ing)?\s+remotely|work\s+from\s+home)\s+(?:from\s+)?(?:anywhere\s+)?(?:in|within|across)\s+(?:the\s+)?(?:continental\s+)?${US_ENTITY}(?![\w-])`,
    'i'
  ),
  new RegExp(
    String.raw`\b(?:open|available)\s+to\s+(?:candidates|applicants|residents)\s+(?:located\s+)?(?:in|across|throughout)\s+(?:the\s+)?${US_ENTITY}(?![\w-])`,
    'i'
  ),
];

/**
 * @summary Splits posting text into trimmed non-empty sentences matching the L4 rule prototype
 */
function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * @summary Evaluates title, location, and plain description for explicit US-eligibility rules; returns null when the model should decide
 */
export function extractUsEligibility(input: UsRuleInput): UsRuleMatch | null {
  const combined = `${input.title ?? ''}\n${input.location ?? ''}\n${input.descriptionPlain ?? ''}`;
  for (const sentence of splitSentences(combined)) {
    if (NEGATION_RE.test(sentence)) {
      continue;
    }
    for (const pattern of US_PATTERNS) {
      if (pattern.test(sentence)) {
        return {
          verdict: 'us',
          evidence: sentence.slice(0, MAX_EVIDENCE_CHARS),
        };
      }
    }
  }
  return null;
}
