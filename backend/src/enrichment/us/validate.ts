/**
 * @file US-eligibility model answer validator
 * @summary Validates verbatim evidence substrings and verdict cues from US-eligibility Gemini responses, downgrading invalid answers to unclear (L4)
 * @tags enrichment, us-eligibility, validation, location, L4
 */

import { parsePlace } from '../../lib/ats/place';
import { normalizeForMatch } from '../model/validate';

export const US_VERDICTS = ['us', 'worldwide', 'not_us', 'unclear'] as const;
export type UsVerdict = (typeof US_VERDICTS)[number];
export type UsConfidence = 'high' | 'low';

export interface UsModelAnswer {
  verdict: UsVerdict;
  evidence: string | null;
}

export interface UsValidationInput {
  title: string;
  locationName?: string | null;
  descriptionPlain: string;
}

export interface UsValidatedVerdict {
  verdict: UsVerdict;
  eligible: boolean | null;
  confidence: UsConfidence;
  evidence: string | null;
  downgraded: boolean;
}

const MIN_EVIDENCE_CHARS = 6;
const MAX_MATCH_EVIDENCE_CHARS = 300;
const MAX_STORED_EVIDENCE_CHARS = 200;

const US_ABBREV_CUE_RE = /\b(?:U\.S\.(?:A\.?)?|USA|US)(?![\w-])/;
const US_NAME_CUE_RE = /\bUnited States(?![\w-])/i;
const WORLDWIDE_EVIDENCE_CUE_RE =
  /\b(?:anywhere|worldwide|world-wide|globally|any country|all countries)\b/i;
const NOT_US_RESTRICTION_RE =
  /\b(?:only|outside|not (?:open|available)|must (?:be )?(?:located|based|reside))\b/i;

/**
 * @summary Builds an unclear fallback verdict marking whether the model output was downgraded
 */
function unclearResult(downgraded: boolean, evidence: string | null = null): UsValidatedVerdict {
  return {
    verdict: 'unclear',
    eligible: null,
    confidence: 'low',
    evidence,
    downgraded,
  };
}

/**
 * @summary Checks whether normalized evidence length is 6-300 chars and appears verbatim in normalized title + location + description
 */
function matchesNormalizedPosting(haystack: string, rawEvidence: string): boolean {
  const normalized = normalizeForMatch(rawEvidence);
  if (normalized.length < MIN_EVIDENCE_CHARS || normalized.length > MAX_MATCH_EVIDENCE_CHARS) {
    return false;
  }
  return haystack.includes(normalized);
}

/**
 * @summary Checks verdict-specific cue requirements on the candidate evidence quote
 */
function satisfiesVerdictCue(verdict: Exclude<UsVerdict, 'unclear'>, trimmedEvidence: string): boolean {
  if (verdict === 'us') {
    return (
      parsePlace(trimmedEvidence).country === 'US' ||
      US_ABBREV_CUE_RE.test(trimmedEvidence) ||
      US_NAME_CUE_RE.test(trimmedEvidence)
    );
  }
  if (verdict === 'worldwide') {
    return WORLDWIDE_EVIDENCE_CUE_RE.test(trimmedEvidence);
  }
  const parsedCountry = parsePlace(trimmedEvidence).country;
  return (parsedCountry !== null && parsedCountry !== 'US') || NOT_US_RESTRICTION_RE.test(trimmedEvidence);
}

/**
 * @summary Validates a raw US-eligibility model answer against the posting text and always returns a valid storage verdict
 */
export function validateUsAnswer(
  input: UsValidationInput,
  answer: UsModelAnswer
): UsValidatedVerdict {
  const fullText = `${input.title}\n${input.locationName ?? ''}\n${input.descriptionPlain}`;
  const haystack = normalizeForMatch(fullText);

  if (answer.verdict === 'unclear') {
    if (answer.evidence === null || answer.evidence.trim().length === 0) {
      return unclearResult(false, null);
    }
    const stored = matchesNormalizedPosting(haystack, answer.evidence)
      ? answer.evidence.trim().slice(0, MAX_STORED_EVIDENCE_CHARS)
      : null;
    return unclearResult(false, stored);
  }

  if (answer.evidence === null || answer.evidence.trim().length === 0) {
    return unclearResult(true);
  }

  if (!matchesNormalizedPosting(haystack, answer.evidence)) {
    return unclearResult(true);
  }

  const trimmedEvidence = answer.evidence.trim();
  if (!satisfiesVerdictCue(answer.verdict, trimmedEvidence)) {
    return unclearResult(true);
  }

  const storedEvidence = trimmedEvidence.slice(0, MAX_STORED_EVIDENCE_CHARS);
  if (answer.verdict === 'us') {
    return {
      verdict: 'us',
      eligible: true,
      confidence: 'high',
      evidence: storedEvidence,
      downgraded: false,
    };
  }
  if (answer.verdict === 'worldwide') {
    return {
      verdict: 'worldwide',
      eligible: true,
      confidence: 'low',
      evidence: storedEvidence,
      downgraded: false,
    };
  }
  return {
    verdict: 'not_us',
    eligible: false,
    confidence: 'high',
    evidence: storedEvidence,
    downgraded: false,
  };
}
