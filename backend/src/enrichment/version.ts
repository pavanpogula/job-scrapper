/**
 * @file Job Attribute Extractor Version
 * @summary Rules and model versions for job attributes; bump only the one that changed (BF-032)
 * @tags enrichment, version, job-attributes, ADR-0023, BF-032
 */

/**
 * Rules version stored in `attrsVersion`. Bump when the rules change: every job is re-processed by the
 * picker (attrsVersion < ATTRS_RULES_VERSION) and stored model answers are kept when their input is unchanged.
 */
// 4: clearance form answers ("Clearance: None") and mission-text "public trust" are not requirements (SA-13, BF-040)
export const ATTRS_RULES_VERSION = 4;

/**
 * Model prompt/validator version stored in `attrsModelVersion`. Bump only when the prompt or validator
 * changes: low rows whose model version is older are asked again when the model is enabled.
 */
export const ATTRS_MODEL_VERSION = 2;

/**
 * Backward-compatible alias for the rules version.
 */
export const ATTRS_VERSION = ATTRS_RULES_VERSION;

/**
 * US-eligibility prompt/validator version. It is part of `usInputHash`, so bumping it stops stored
 * model verdicts from being carried forward and the next pick asks the model again (BF-032).
 */
export const US_MODEL_VERSION = 1;
