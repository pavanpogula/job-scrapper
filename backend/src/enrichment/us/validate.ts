/**
 * @file US-eligibility model answer validator
 * @summary Validates verbatim evidence substrings and verdict cues from US-eligibility Gemini responses, downgrading invalid answers to unclear (L4)
 * @tags enrichment, us-eligibility, validation, location, L4
 */

import { foreignCountryForCity } from '../../lib/ats/nonUsCities';
import { parsePlace, US_STATE_CODE_SET } from '../../lib/ats/place';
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

const US_STATE_NAMES_ORDERED: ReadonlyArray<string> = [
  'District of Columbia',
  'North Carolina',
  'South Carolina',
  'North Dakota',
  'South Dakota',
  'New Hampshire',
  'West Virginia',
  'Massachusetts',
  'Pennsylvania',
  'Rhode Island',
  'Connecticut',
  'Mississippi',
  'New Jersey',
  'New Mexico',
  'California',
  'Washington',
  'Louisiana',
  'Minnesota',
  'Tennessee',
  'Wisconsin',
  'Colorado',
  'Delaware',
  'Illinois',
  'Kentucky',
  'Maryland',
  'Michigan',
  'Missouri',
  'Nebraska',
  'New York',
  'Oklahoma',
  'Virginia',
  'Arkansas',
  'Alabama',
  'Arizona',
  'Florida',
  'Georgia',
  'Indiana',
  'Montana',
  'Vermont',
  'Wyoming',
  'Alaska',
  'Hawaii',
  'Kansas',
  'Nevada',
  'Oregon',
  'Idaho',
  'Maine',
  'Texas',
  'Iowa',
  'Ohio',
  'Utah',
];

const NON_CITY_PREFIX_WORDS = new Set([
  'The', 'And', 'For', 'From', 'With', 'Into', 'Onto', 'Over', 'Near', 'About',
  'After', 'Before', 'Across', 'Within', 'Through', 'Throughout', 'Between',
  'Under', 'Around', 'Along', 'Upon', 'Like', 'Than', 'Then', 'That', 'This',
  'These', 'Those', 'Here', 'There', 'Where', 'When', 'While', 'Which', 'Who',
  'What', 'Our', 'Your', 'Their', 'His', 'Her', 'Its', 'All', 'Any', 'Each',
  'Every', 'Some', 'Many', 'Most', 'More', 'Other', 'Such', 'Both', 'Only',
  'Also', 'Just', 'Even', 'Still', 'Very', 'Not', 'But', 'Yet', 'Nor', 'Yes',
  'May', 'Can', 'Will', 'Shall', 'Join', 'Build', 'Work', 'Working', 'Partner',
  'Visit', 'Serving', 'Serve', 'Love', 'Meet', 'Hiring', 'Based', 'Located',
  'Remote', 'Hybrid', 'Onsite', 'Office', 'Offices', 'Team', 'Teams', 'Company',
  'Client', 'Clients', 'Customer', 'Customers', 'Role', 'Position', 'Job',
  'Candidate', 'Candidates', 'Applicant', 'Applicants', 'Must', 'Should', 'Need',
  'Required', 'Open', 'Available', 'Apply', 'Please', 'Note', 'State',
  'University', 'College', 'Bank', 'First', 'National', 'American', 'United',
  'North', 'South', 'East', 'West', 'New', 'Rhode', 'User', 'Photo', 'Tax',
  'Employee', 'Government', 'Valid', 'Account', 'Student', 'Driver', 'Federal',
  'Unique', 'Vendor', 'Order', 'Ticket', 'Member', 'Patient', 'Product',
  'Project', 'Session', 'Device', 'Machine', 'System', 'Service', 'Bachelor',
  'Master', 'Degree', 'Doctor', 'Executive', 'Senior', 'Junior', 'Staff',
  'Principal', 'Lead', 'Manager', 'Director', 'Engineer', 'Developer',
  'Designer', 'Analyst', 'Specialist', 'Coordinator', 'Assistant', 'Associate',
  'Consultant', 'Architect', 'Scientist', 'Researcher', 'Intern', 'Contractor',
]);

const COMPANY_SUFFIX_AFTER_STATE_RE =
  /^\s+(?:Instruments|Tech|University|College|Bank|Times|Post|Journal|Health|Clinic|Partners|Capital|Group|Corp|Inc|LLC|Systems|Solutions|Holdings|Financial|Insurance|Airlines|Railroad|Roadhouse|Mutual|National)\b/;

const CITY_PHRASE_SRC = String.raw`(?:[A-Z][a-z]{1,2}\.?\s+)?[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,}){0,2}?`;
const US_CITY_STATE_NAME_RE = new RegExp(
  String.raw`\b(${CITY_PHRASE_SRC})(,\s*|\s+)(${US_STATE_NAMES_ORDERED.join('|')})(?=$|[\s.,;:)/|!?-])`,
  'g'
);
const US_CITY_STATE_CODE_RE = new RegExp(
  String.raw`\b(${CITY_PHRASE_SRC})(,\s*|\s+)(${[...US_STATE_CODE_SET].join('|')})(?=$|[\s.,;:)/|!?-])`,
  'g'
);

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
 * @summary Checks whether a capitalised city-like token accompanies a US state name or two-letter state code without matching foreign pairs or company/brand phrases
 */
function hasUsCityStateCue(text: string): boolean {
  for (const match of text.matchAll(US_CITY_STATE_NAME_RE)) {
    const [, cityPhrase, sep, stateName] = match;
    const words = cityPhrase.split(/\s+/);
    const lastWord = words[words.length - 1];
    if (NON_CITY_PREFIX_WORDS.has(lastWord)) {
      continue;
    }
    if (
      foreignCountryForCity(cityPhrase, stateName) !== null ||
      foreignCountryForCity(lastWord, stateName) !== null
    ) {
      continue;
    }
    const after = text.slice((match.index ?? 0) + match[0].length);
    if (!sep.includes(',') && COMPANY_SUFFIX_AFTER_STATE_RE.test(after)) {
      continue;
    }
    return true;
  }

  for (const match of text.matchAll(US_CITY_STATE_CODE_RE)) {
    const [, cityPhrase, sep, stateCode] = match;
    const words = cityPhrase.split(/\s+/);
    const lastWord = words[words.length - 1];
    if (NON_CITY_PREFIX_WORDS.has(lastWord)) {
      continue;
    }
    if (
      foreignCountryForCity(cityPhrase, stateCode) !== null ||
      foreignCountryForCity(lastWord, stateCode) !== null ||
      (words.length >= 2 && foreignCountryForCity(words.slice(-2).join(' '), stateCode) !== null)
    ) {
      continue;
    }
    const after = text.slice((match.index ?? 0) + match[0].length);
    if (!sep.includes(',') && (stateCode === 'OR' || stateCode === 'IN') && /^\s+[A-Z]/.test(after)) {
      continue;
    }
    return true;
  }

  return false;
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
 * @summary Checks verdict-specific cue requirements on the candidate evidence quote and posting location
 */
function satisfiesVerdictCue(
  verdict: Exclude<UsVerdict, 'unclear'>,
  trimmedEvidence: string,
  locationName?: string | null
): boolean {
  if (verdict === 'us') {
    if (!isGenericLocation(locationName) && parsePlace(locationName).country !== 'US') {
      return (
        extractUsEligibility({ descriptionPlain: trimmedEvidence }) !== null ||
        hasUsStateOrCity(trimmedEvidence)
      );
    }
    return (
      parsePlace(trimmedEvidence).country === 'US' ||
      US_ABBREV_CUE_RE.test(trimmedEvidence) ||
      US_NAME_CUE_RE.test(trimmedEvidence) ||
      hasUsCityStateCue(trimmedEvidence)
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
