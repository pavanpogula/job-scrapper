/**
 * @file US-eligibility model answer validator
 * @summary Validates verbatim evidence substrings and verdict cues from US-eligibility Gemini responses, downgrading invalid answers to unclear (L4)
 * @tags enrichment, us-eligibility, validation, location, L4
 */

import { parsePlace } from '../../lib/ats/place';
import { normalizeForMatch } from '../model/validate';
import { extractUsEligibility } from './rules';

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
const GENERIC_LOCATION_RE =
  /^(?:remote|hybrid|worldwide|anywhere(?:\s+in\s+the\s+world)?|distributed|flexible)$/i;
const BOILERPLATE_EVIDENCE_RE =
  /\b(?:e-?verify|equal(?:\s+employment)?\s+opportunity|eeo|benefits|stipends?|401\s*(?:\(k\)|k)|health\s+insurance|headquartered\s+in|offices\s+in)(?!\w)/i;

/**
 * Labels `buildUsUserPrompt` puts before the title and location lines. `Workplace:` is not stripped:
 * the workplace value is not part of the validation haystack, so a bare value would match unrelated text.
 */
const PROMPT_LABEL_RE = /^\s*(?:job\s+title|location)\s*:\s*/i;

const TZ_ZONE = '(?:eastern|central|mountain|pacific)';
const TZ_US = '(?:U\\.S\\.?|USA?|United\\s+States)';
const TIME_ZONE_RES: RegExp[] = [
  // "U.S. Eastern time zone(s)", "Pacific Standard Time", "Central time": a working-hours rule, not a location
  new RegExp(`(?:${TZ_US}\\s+)?${TZ_ZONE}(?:\\s+(?:standard|daylight))?\\s+time(?:\\s*zones?)?`, 'gi'),
  // "US time zone(s)", "U.S. business/working hours"
  new RegExp(`${TZ_US}\\s+(?:time\\s*zones?|business\\s+hours|working\\s+hours)`, 'gi'),
  // EST / EDT / CST / CDT / MST / MDT / PST / PDT (upper case only)
  /\b[ECMP][SD]T\b/g,
  // ET / CT / MT / PT (upper case) only directly before "time"/"hours" or right after a clock time,
  // so state codes such as "Stamford, CT" or "Helena, MT" are kept
  /\b[ECMP]T(?=\s+(?:time|hours)\b)/g,
  /(?<=\d\s?(?:am|pm|AM|PM)?\s)[ECMP]T\b/g,
];

/**
 * @summary Removes a leading prompt label (`Job title:`, `Location:`) the model may copy into its quote (FP4)
 * @tags enrichment, us-eligibility, validator, FP4
 */
export function stripPromptLabel(evidence: string): string {
  return evidence.replace(PROMPT_LABEL_RE, '');
}

/**
 * @summary Removes US time-zone phrases so a working-hours requirement is not read as a US location cue (FP4)
 * @tags enrichment, us-eligibility, validator, FP4
 */
export function stripTimeZonePhrases(text: string): string {
  let out = text;
  for (const re of TIME_ZONE_RES) {
    out = out.replace(re, ' ');
  }
  return out === text ? text : out.replace(/\s+/g, ' ').trim();
}

/**
 * @summary Returns true when locationName is missing or a generic non-geographic label such as Remote or Hybrid
 */
export function isGenericLocation(locationName?: string | null): boolean {
  if (!locationName || locationName.trim().length === 0) {
    return true;
  }
  return GENERIC_LOCATION_RE.test(locationName.trim());
}

/**
 * @summary Checks whether parsePlace resolves the text to the US with an explicit US state or city
 */
function hasUsStateOrCity(text: string): boolean {
  const parsed = parsePlace(text);
  return parsed.country === 'US' && (parsed.region !== null || parsed.city !== null);
}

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
 * @summary Checks verdict-specific cue requirements on the candidate evidence quote and posting location; for `us`, time-zone phrases are removed first (FP4)
 */
function satisfiesVerdictCue(
  verdict: Exclude<UsVerdict, 'unclear'>,
  trimmedEvidence: string,
  locationName?: string | null
): boolean {
  if (verdict === 'us') {
    trimmedEvidence = stripTimeZonePhrases(trimmedEvidence);
    if (!isGenericLocation(locationName) && parsePlace(locationName).country !== 'US') {
      return (
        extractUsEligibility({ descriptionPlain: trimmedEvidence }) !== null ||
        hasUsStateOrCity(trimmedEvidence)
      );
    }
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
  rawAnswer: UsModelAnswer
): UsValidatedVerdict {
  const answer: UsModelAnswer =
    rawAnswer.evidence === null ? rawAnswer : { ...rawAnswer, evidence: stripPromptLabel(rawAnswer.evidence) };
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
  if (BOILERPLATE_EVIDENCE_RE.test(trimmedEvidence)) {
    return unclearResult(true);
  }
  if (!satisfiesVerdictCue(answer.verdict, trimmedEvidence, input.locationName)) {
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
