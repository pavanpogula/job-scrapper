#!/usr/bin/env python3
"""Export the latest matching jobs from the B.O.O.L.E.A.N Postgres to CSV and JSON.

@file export_jobs.py
@summary Read-only job export (US, last day, title/years/clearance filters) to CSV + JSON; the scheduled scrape runs it
         after enrichment and uploads the result as the `job-export` artifact (ADR-0025)
@tags job-export, read-only, psql, artifact, ADR-0025

Copied from the owner's Job-Search/job-export/export_jobs.py (same code and tests). In this repo it runs only in
`.github/workflows/scrape-daily.yml` ("Export jobs for the job search"), never with --hide-applied: the applied-jobs
tracker is private and stays on the owner's Mac, where the pull script hides applied jobs after downloading.

Read-only, standard library only (it shells out to `psql`, like boolean_batch.py needs no pip packages).

    DATABASE_URL=postgresql://... python3 -I export_jobs.py [options]
    python3 -I export_jobs.py --print-sql          # show the SQL, touch nothing

Safety:
- The connection string is read ONLY from the DATABASE_URL environment variable. This script never opens a
  .env file, never prints the URL, and hands the pieces to psql through PG* environment variables (not argv).
- Every statement runs inside `BEGIN READ ONLY`, so Postgres itself rejects any write.
- Every value that reaches the SQL text is validated or quoted (see sql_literal), including the role words.

Outputs (in --out, default ./out, git-ignored):
- jobs-<UTC stamp>.csv   flat rows, no description (open it in a spreadsheet)
- jobs-<UTC stamp>.json  same rows plus the job description text (input for the apply packet builder)
- jobs-latest.csv / jobs-latest.json  copies of the newest run, stable names
"""

import argparse
import csv
import io
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.parse
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
from html.parser import HTMLParser

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

SOURCE_ENUM = {"ashby": "ASHBY", "greenhouse": "GREENHOUSE", "lever": "LEVER"}

# Words people type -> regex fragment (Postgres ARE syntax). Anything else is escaped and matched as a phrase.
ROLE_ALIASES = {
    "frontend": r"front[- ]?end",
    "backend": r"back[- ]?end",
    "fullstack": r"full[- ]?stack",
}
# Owner's list (2026-12-07). Matched as whole words in the title, so "java" does not match "JavaScript" and
# "react" does not match "Reactive". Several entries are already covered by "engineer"/"developer"; they stay
# listed so the intent is visible and a narrower --roles list can reuse them.
DEFAULT_ROLES = [
    "sde", "swe", "software developer", "software engineer", "engineer", "frontend", "backend", "java", "react",
    "developer", "senior developer", "full stack developer", "fullstack",
]
# Clearly non-software "engineer" titles. Seniority is NOT filtered here: that is the apply fit rules' job.
DEFAULT_EXCLUDE = [
    "sales", "solutions", "solution", "support", "customer", "field", "mechanical", "electrical",
    "civil", "hardware", "manufacturing", "process", "chemical", "facilities", "recruiter",
]

CSV_FIELDS = [
    "id", "source", "externalId", "company", "companySlug", "title", "category", "location",
    "otherLocations", "country", "countrySource", "workplaceType", "isRemote", "employmentType",
    "freshAt", "publishedAt", "lastUpdatedAt", "experienceMinYears", "clearanceRequired",
    "salaryMin", "salaryMax", "salaryCurrency", "salaryInterval", "applyUrl", "inTracker",
]
JSON_EXTRA_FIELDS = ["descriptionSource", "description"]


@dataclass
class Options:
    """Validated command-line options."""

    roles: list = field(default_factory=lambda: list(DEFAULT_ROLES))
    exclude: list = field(default_factory=lambda: list(DEFAULT_EXCLUDE))
    within_hours: int = 24
    country: str = "US"  # ISO code, or "ANY"
    max_years: int = 5
    include_unspecified_years: bool = True
    include_clearance: bool = False
    sources: list = field(default_factory=lambda: ["ashby", "greenhouse"])
    limit: int = 3000
    with_description: bool = True
    new_only: bool = True  # window on first publish time (the site's "Posted" filter); False = posted or updated


# ---------------------------------------------------------------- SQL building (pure, unit-tested)

def sql_literal(value):
    """Quote a string as a standard SQL literal. Backslashes stay literal (standard_conforming_strings is on)."""
    if "\x00" in value:
        raise ValueError("NUL byte in value")
    return "'" + value.replace("'", "''") + "'"


def _phrase_regex(term):
    """One role term -> regex fragment. Aliases first, otherwise an escaped phrase with flexible spaces."""
    t = term.strip().lower()
    if not t:
        raise ValueError("empty role term")
    squashed = re.sub(r"[\s-]+", "", t)
    if squashed in ROLE_ALIASES:
        return ROLE_ALIASES[squashed]
    words = re.split(r"\s+", t)
    return r"\s+".join(re.sub(r"([\\^$.|?*+()\[\]{}])", r"\\\1", w) for w in words)


def build_title_regex(terms):
    """OR of whole-word phrases, for use with `~*` / `!~*`. Returns None for an empty list."""
    if not terms:
        return None
    return r"\m(?:" + "|".join(_phrase_regex(t) for t in terms) + r")\M"


def parse_within(text):
    """'1d' -> 24, '12h' -> 12, '2w' -> 336. Hours must be between 1 and 24*90."""
    m = re.fullmatch(r"(\d{1,4})([hdw])", text.strip().lower())
    if not m:
        raise ValueError("--within must look like 12h, 1d or 2w")
    hours = int(m.group(1)) * {"h": 1, "d": 24, "w": 168}[m.group(2)]
    if not 1 <= hours <= 24 * 90:
        raise ValueError("--within must be between 1 hour and 90 days")
    return hours


def parse_country(text):
    """@summary --country value -> two-letter ISO code or ANY. @tags cli, validation"""
    c = text.strip().upper()
    if c == "ANY" or re.fullmatch(r"[A-Z]{2}", c):
        return c
    raise ValueError("--country must be a two-letter ISO code or ANY")


def parse_sources(text):
    """@summary --sources comma list -> validated source names (ashby, greenhouse, lever). @tags cli, validation"""
    names = [s.strip().lower() for s in text.split(",") if s.strip()]
    if not names or any(n not in SOURCE_ENUM for n in names):
        raise ValueError("--sources must be a comma list of: " + ", ".join(SOURCE_ENUM))
    return names


# "Posted or updated" (--include-updated): lastUpdatedAt, else publishedAt, else createdAt.
FRESH_EXPR = 'COALESCE(j."lastUpdatedAt", j."publishedAt", j."createdAt")'
# Default, same as the site's "Posted" filter: first publish date, else when we first saw the job.
NEW_EXPR = 'COALESCE(j."publishedAt", j."createdAt")'
# Secondary locations joined with "; " (elements are {"location": ...} objects or plain strings).
OTHER_LOCATIONS_EXPR = (
    "(SELECT string_agg(COALESCE(e->>'location', CASE WHEN jsonb_typeof(e) = 'string' THEN e #>> '{}' END), '; ')"
    " FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j.\"metadata\"->'secondaryLocations') = 'array'"
    " THEN j.\"metadata\"->'secondaryLocations' ELSE '[]'::jsonb END) e)"
)


def build_query(opts):
    """The SELECT. Timestamps are Prisma `timestamp` (UTC, no zone), so compare against UTC now."""
    window = NEW_EXPR if opts.new_only else FRESH_EXPR
    where = [
        'j."active" IS TRUE',
        'j."isListed" IS TRUE',
        'j."source"::text IN (' + ", ".join(sql_literal(SOURCE_ENUM[s]) for s in opts.sources) + ")",
        'j."title" ~* ' + sql_literal(build_title_regex(opts.roles)),
        window + " >= ((now() AT TIME ZONE 'UTC') - make_interval(hours => %d))" % opts.within_hours,
    ]
    exclude = build_title_regex(opts.exclude)
    if exclude:
        where.append('j."title" !~* ' + sql_literal(exclude))
    if opts.country == "US":
        where.append(
            '(j."country" = \'US\' OR (j."country" IS NULL AND j."usEligible" IS TRUE AND j."usConfidence" = \'high\'))'
        )
    elif opts.country != "ANY":
        where.append('j."country" = ' + sql_literal(opts.country))
    years = 'j."experienceMinYears" <= %d' % opts.max_years
    where.append("(" + years + (' OR j."experienceMinYears" IS NULL' if opts.include_unspecified_years else "") + ")")
    if not opts.include_clearance:
        where.append('j."clearanceRequired" IS NOT TRUE')

    description = ""
    if opts.with_description:
        description = (
            ',\n  j."metadata"->>\'descriptionPlain\' AS "descriptionPlain"'
            ',\n  CASE WHEN COALESCE(btrim(j."metadata"->>\'descriptionPlain\'), \'\') = \'\' '
            'THEN j."metadata"->>\'descriptionHtml\' END AS "descriptionHtml"'
        )
    return (
        "SELECT\n"
        '  j."id" AS "id",\n'
        '  j."source"::text AS "source",\n'
        '  j."externalId" AS "externalId",\n'
        '  COALESCE(c."name", c."slug") AS "company",\n'
        '  j."companySlug" AS "companySlug",\n'
        '  j."title" AS "title",\n'
        '  l."name" AS "location",\n'
        "  " + OTHER_LOCATIONS_EXPR + ' AS "otherLocations",\n'
        "  CASE WHEN j.\"country\" IS NOT NULL THEN j.\"country\"\n"
        "       WHEN j.\"usEligible\" IS TRUE AND j.\"usConfidence\" = 'high' THEN 'US' END AS \"country\",\n"
        "  CASE WHEN j.\"country\" IS NOT NULL THEN 'parsed'\n"
        "       WHEN j.\"usEligible\" IS TRUE AND j.\"usConfidence\" = 'high' THEN 'inferred' END AS \"countrySource\",\n"
        '  j."workplaceType" AS "workplaceType",\n'
        "  CASE WHEN j.\"workplaceType\" IS NOT NULL THEN j.\"workplaceType\" = 'Remote' ELSE j.\"isRemote\" END AS \"isRemote\",\n"
        '  j."employmentType" AS "employmentType",\n'
        "  " + FRESH_EXPR + ' AS "freshAt",\n'
        '  j."publishedAt" AS "publishedAt",\n'
        '  j."lastUpdatedAt" AS "lastUpdatedAt",\n'
        '  j."experienceMinYears" AS "experienceMinYears",\n'
        '  j."clearanceRequired" AS "clearanceRequired",\n'
        '  j."salaryMin" AS "salaryMin",\n'
        '  j."salaryMax" AS "salaryMax",\n'
        '  j."salaryCurrency" AS "salaryCurrency",\n'
        '  j."salaryInterval" AS "salaryInterval",\n'
        '  j."applyUrl" AS "applyUrl"' + description + "\n"
        'FROM "Job" j\n'
        'JOIN "Company" c ON c."slug" = j."companySlug"\n'
        'LEFT JOIN "Location" l ON l."id" = j."locationId"\n'
        "WHERE " + "\n  AND ".join(where) + "\n"
        'ORDER BY ' + window + ' DESC, j."id" ASC\n'
        "LIMIT %d" % opts.limit
    )


def build_script(opts):
    """psql script: one read-only transaction that streams the query as CSV."""
    return (
        "BEGIN READ ONLY;\n"
        "SET LOCAL statement_timeout = '60s';\n"
        "COPY (\n" + build_query(opts) + "\n) TO STDOUT WITH (FORMAT csv, HEADER true);\n"
        "COMMIT;\n"
    )


# ---------------------------------------------------------------- connection and psql

def connection_env(database_url, base_env):
    """DATABASE_URL -> libpq PG* variables (so no secret is ever in argv). Prisma-only URL params are dropped."""
    u = urllib.parse.urlparse(database_url)
    if u.scheme not in ("postgres", "postgresql") or not u.hostname or not u.path.strip("/"):
        raise ValueError("DATABASE_URL is not a postgres:// connection string")
    query = dict(urllib.parse.parse_qsl(u.query))
    env = {k: v for k, v in base_env.items() if not k.startswith("PG") and k != "DATABASE_URL"}
    env["PGHOST"] = u.hostname
    env["PGPORT"] = str(u.port or 5432)
    env["PGDATABASE"] = urllib.parse.unquote(u.path.lstrip("/"))
    if u.username:
        env["PGUSER"] = urllib.parse.unquote(u.username)
    if u.password:
        env["PGPASSWORD"] = urllib.parse.unquote(u.password)
    local = u.hostname in ("localhost", "127.0.0.1", "::1") or u.hostname.startswith("/")
    env["PGSSLMODE"] = query.get("sslmode", "prefer" if local else "require")
    if "channel_binding" in query:
        env["PGCHANNELBINDING"] = query["channel_binding"]
    env["PGCONNECT_TIMEOUT"] = "30"
    env["PGAPPNAME"] = "job-export"
    return env


def find_psql(explicit=None):
    """@summary Path of the psql binary: --psql, $PSQL, PATH, then Homebrew. @tags psql"""
    for candidate in (explicit, os.environ.get("PSQL"), shutil.which("psql"), "/opt/homebrew/bin/psql"):
        if candidate and os.path.exists(candidate):
            return candidate
    raise FileNotFoundError("psql not found; install it (brew install postgresql@16) or pass --psql PATH")


def run_psql(script, env, psql_bin):
    """Runs the script; returns the CSV text. Error text is scrubbed of the password before it is shown."""
    proc = subprocess.run(
        [psql_bin, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"],
        input=script, env=env, capture_output=True, text=True, timeout=240,
    )
    if proc.returncode != 0:
        err = proc.stderr.strip()
        if env.get("PGPASSWORD"):
            err = err.replace(env["PGPASSWORD"], "***")
        raise RuntimeError("psql failed: " + err[:800])
    return proc.stdout


# ---------------------------------------------------------------- row transforms (pure, unit-tested)

class _TextExtractor(HTMLParser):
    """@summary HTML -> text parts with line breaks for block tags; skips script/style. @tags html"""

    BLOCK = {"p", "br", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "section"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.skip += 1
        elif tag in self.BLOCK:
            self.parts.append("\n- " if tag == "li" else "\n")

    def handle_endtag(self, tag):
        if tag in ("script", "style") and self.skip:
            self.skip -= 1
        elif tag in self.BLOCK:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def html_to_text(markup):
    """Description HTML -> readable plain text (used only when a posting has no plain description)."""
    parser = _TextExtractor()
    parser.feed(markup)
    text = "".join(parser.parts).replace("\xa0", " ")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" ?\n ?", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def classify(title):
    """Coarse role family from the title. Specific beats generic: 'Frontend Software Engineer' is frontend."""
    t = title.lower()
    if re.search(r"full[- ]?stack", t):
        return "fullstack"
    if re.search(r"front[- ]?end|\bui\b|\breact\b", t):
        return "frontend"
    if re.search(r"back[- ]?end|\bjava\b", t):
        return "backend"
    if re.search(r"software (development )?(engineer|developer)|\bsdet?\b|\bswe\b", t):
        return "software"
    return "other"


def to_iso(value):
    """psql timestamp text -> ISO 8601 UTC. Naive values are UTC (Prisma stores UTC without a zone)."""
    if not value:
        return ""
    try:
        dt = datetime.fromisoformat(value.replace(" ", "T"))
    except ValueError:
        return value
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (dt.microsecond // 1000)


def _bool(v):
    """@summary psql boolean text (t/f) -> True/False/None. @tags transform"""
    return {"t": True, "f": False}.get(v)


def _num(v, cast):
    """@summary Empty text -> None, else cast(v). @tags transform"""
    return cast(v) if v not in (None, "") else None


def tracker_key(row):
    """Same dedupe key boolean_batch.py uses: Ashby UUID from the apply URL, otherwise the ATS job id."""
    if row.get("source") == "ashby":
        m = re.search(r"[0-9a-f-]{36}", row.get("applyUrl") or "")
        if m:
            return m.group(0)
    return str(row.get("externalId") or "")


def in_tracker(key, tracker_text):
    """@summary True when the job key appears in the tracker as a whole token (letters/digits around it end the
    match), so 8386818 does not match inside 8386818002 (search audit SA-24). @tags tracker"""
    if not key or not tracker_text:
        return False
    return re.search(r"(?<![0-9A-Za-z])" + re.escape(key) + r"(?![0-9A-Za-z])", tracker_text) is not None


def transform_rows(csv_text, tracker_text=""):
    """psql CSV text -> list of dicts with typed values, ISO timestamps, category and inTracker."""
    csv.field_size_limit(2**31 - 1)
    rows = []
    for raw in csv.DictReader(io.StringIO(csv_text)):
        r = {k: (v if v != "" else None) for k, v in raw.items()}
        r["source"] = (r["source"] or "").lower()
        r["isRemote"] = _bool(r.get("isRemote"))
        r["clearanceRequired"] = _bool(r.get("clearanceRequired"))
        r["experienceMinYears"] = _num(r.get("experienceMinYears"), int)
        for k in ("salaryMin", "salaryMax"):
            r[k] = _num(r.get(k), float)
        for k in ("freshAt", "publishedAt", "lastUpdatedAt"):
            r[k] = to_iso(r.get(k)) or None
        r["category"] = classify(r["title"] or "")
        key = tracker_key(r)
        r["inTracker"] = in_tracker(key, tracker_text)
        plain, markup = r.pop("descriptionPlain", None), r.pop("descriptionHtml", None)
        if plain and plain.strip():
            r["descriptionSource"], r["description"] = "plain", plain.strip()
        elif markup and markup.strip():
            r["descriptionSource"], r["description"] = "html", html_to_text(markup)
        else:
            r["descriptionSource"], r["description"] = None, None
        rows.append(r)
    return rows


# ---------------------------------------------------------------- outputs

def write_outputs(rows, out_dir, stamp, with_description):
    """@summary Writes jobs-<stamp>.csv (+ .json) and atomic jobs-latest copies; returns the paths. @tags outputs"""
    os.makedirs(out_dir, exist_ok=True)
    paths = {}
    csv_path = os.path.join(out_dir, "jobs-%s.csv" % stamp)
    with open(csv_path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=CSV_FIELDS, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({k: ("" if r.get(k) is None else r.get(k)) for k in CSV_FIELDS})
    paths["csv"] = csv_path
    if with_description:
        json_path = os.path.join(out_dir, "jobs-%s.json" % stamp)
        with open(json_path, "w", encoding="utf-8") as f:
            json.dump([{k: r.get(k) for k in CSV_FIELDS + JSON_EXTRA_FIELDS} for r in rows], f, ensure_ascii=False, indent=1)
        paths["json"] = json_path
    for kind, path in list(paths.items()):
        latest = os.path.join(out_dir, "jobs-latest." + kind)
        shutil.copyfile(path, latest + ".tmp")
        os.replace(latest + ".tmp", latest)
    return paths


def summarize(rows, opts, hidden=0):
    """@summary Human summary: counts by source/category/workplace, window range, limit warning. @tags outputs"""
    by = lambda key: ", ".join("%s %d" % (k or "-", n) for k, n in Counter(r.get(key) for r in rows).most_common())
    lines = [
        "jobs exported: %d (limit %d)" % (len(rows), opts.limit),
        "by source:     " + (by("source") or "-"),
        "by category:   " + (by("category") or "-"),
        "by workplace:  " + (by("workplaceType") or "-"),
        "country source: " + (by("countrySource") or "-"),
        "already in tracker: %d in this list, %d hidden by --hide-applied" % (sum(1 for r in rows if r["inTracker"]), hidden),
    ]
    field = "publishedAt" if opts.new_only else "freshAt"
    stamps = [r.get(field) or r.get("freshAt") for r in rows]
    stamps = [t for t in stamps if t]
    if stamps:
        lines.append("newest: %s   oldest: %s" % (max(stamps), min(stamps)))
    if len(rows) + hidden >= opts.limit:
        lines.append("WARNING: limit reached, raise --limit or shorten --within to see everything")
    return "\n".join(lines)


# ---------------------------------------------------------------- CLI

def parse_args(argv):
    """@summary argparse definition of the CLI flags. @tags cli"""
    p = argparse.ArgumentParser(description="Export latest matching jobs to CSV/JSON (read-only).")
    p.add_argument("--roles", default=",".join(DEFAULT_ROLES), help="comma list of whole-word title words/phrases (default: sde, swe, software engineer/developer, engineer, developer, frontend, backend, java, react, fullstack, ...)")
    p.add_argument("--exclude", default=",".join(DEFAULT_EXCLUDE), help="title words to drop, or 'none'")
    p.add_argument("--within", default="1d", help="freshness window: 12h, 1d, 2w (default 1d)")
    p.add_argument("--new-only", action="store_true", help="window on first publish time (default; kept for old commands)")
    p.add_argument("--include-updated", action="store_true", help="also old postings edited inside the window (posted or updated)")
    p.add_argument("--country", default="US", help="ISO code or ANY (default US; US includes high-confidence inferred)")
    p.add_argument("--max-years", type=int, default=5, help="drop jobs asking more years (default 5)")
    p.add_argument("--exclude-unspecified", action="store_true", help="also drop jobs with no stated years")
    p.add_argument("--include-clearance", action="store_true", help="keep jobs that need a security clearance")
    p.add_argument("--sources", default="ashby,greenhouse", help="comma list of ashby,greenhouse,lever")
    p.add_argument("--limit", type=int, default=3000)
    p.add_argument("--no-description", action="store_true", help="CSV only, skip the JSON and description text")
    p.add_argument("--hide-applied", action="store_true", help="drop jobs found in applications/tracker.md")
    p.add_argument("--tracker", default=os.path.join(ROOT, "applications", "tracker.md"))
    p.add_argument("--out", default=os.path.join(HERE, "out"))
    p.add_argument("--psql", default=None)
    p.add_argument("--print-sql", action="store_true", help="print the SQL and exit without connecting")
    return p.parse_args(argv)


def options_from_args(a):
    """@summary Parsed flags -> validated Options (raises ValueError on bad input). @tags cli, validation"""
    if not 1 <= a.limit <= 20000:
        raise ValueError("--limit must be between 1 and 20000")
    if not 0 <= a.max_years <= 30:
        raise ValueError("--max-years must be between 0 and 30")
    roles = [t for t in a.roles.split(",") if t.strip()]
    if not roles:
        raise ValueError("--roles needs at least one word")
    exclude = [] if a.exclude.strip().lower() == "none" else [t for t in a.exclude.split(",") if t.strip()]
    return Options(
        roles=roles, exclude=exclude, within_hours=parse_within(a.within), country=parse_country(a.country),
        max_years=a.max_years, include_unspecified_years=not a.exclude_unspecified,
        include_clearance=a.include_clearance, sources=parse_sources(a.sources), limit=a.limit,
        with_description=not a.no_description, new_only=not a.include_updated,
    )


def read_tracker_text(path):
    """Tracker plus pending questions, only used for `key in text` checks. Never printed."""
    text = ""
    for p in (path, os.path.join(os.path.dirname(path), "pending-questions.md")):
        try:
            with open(p, encoding="utf-8") as f:
                text += f.read()
        except OSError:
            pass
    return text


def main(argv=None):
    """@summary CLI entry: build SQL, run it read-only, transform, write outputs, print summary. @tags cli"""
    args = parse_args(argv)
    try:
        opts = options_from_args(args)
        script = build_script(opts)
    except ValueError as e:
        print("error: %s" % e, file=sys.stderr)
        return 2
    if args.print_sql:
        print(script)
        return 0
    url = os.environ.get("DATABASE_URL")
    if not url:
        print("error: set DATABASE_URL in the environment (this script never reads .env files)", file=sys.stderr)
        return 2
    try:
        env = connection_env(url, os.environ)
        csv_text = run_psql(script, env, find_psql(args.psql))
    except (ValueError, RuntimeError, FileNotFoundError, subprocess.TimeoutExpired) as e:
        print("error: %s" % e, file=sys.stderr)
        return 1
    rows = transform_rows(csv_text, read_tracker_text(args.tracker))
    hidden = 0
    if args.hide_applied:
        hidden = sum(1 for r in rows if r["inTracker"])
        rows = [r for r in rows if not r["inTracker"]]
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    paths = write_outputs(rows, args.out, stamp, opts.with_description)
    print(summarize(rows, opts, hidden))
    for kind, path in paths.items():
        print("%s: %s" % (kind, path))
    return 0


if __name__ == "__main__":
    sys.exit(main())
