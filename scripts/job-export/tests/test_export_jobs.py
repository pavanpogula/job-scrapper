"""Tests for export_jobs.py. Run from scripts/job-export/:  python3 -I -B -m unittest discover -s tests -v
(scripts/repo-tests/job-export.test.mjs runs them in scripts/check-all.sh and Repo CI.)

@file test_export_jobs.py
@summary Unit tests for the read-only job export: SQL building, quoting, connection env, row transforms, and SQL
         filters against a throwaway local Postgres (ADR-0025)
@tags job-export, tests, ADR-0025

Pure-function tests always run. The SQL tests start a throwaway Postgres in a temp folder (unix socket only, no
network, removed afterwards) and are skipped when initdb/pg_ctl/psql are not installed. Nothing here ever touches
the production database.
"""

import contextlib
import io
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import export_jobs as ex  # noqa: E402


class PureFunctionTests(unittest.TestCase):
    def test_sql_literal_doubles_quotes_and_rejects_nul(self):
        self.assertEqual(ex.sql_literal("it's"), "'it''s'")
        with self.assertRaises(ValueError):
            ex.sql_literal("a\x00b")

    def test_role_aliases_and_phrases(self):
        self.assertEqual(ex.build_title_regex(["frontend"]), r"\m(?:front[- ]?end)\M")
        self.assertEqual(ex.build_title_regex(["Front-End"]), r"\m(?:front[- ]?end)\M")
        self.assertEqual(ex.build_title_regex(["full stack"]), r"\m(?:full[- ]?stack)\M")
        self.assertEqual(ex.build_title_regex(["software engineer"]), r"\m(?:software\s+engineer)\M")
        self.assertEqual(ex.build_title_regex(["c++"]), r"\m(?:c\+\+)\M")
        self.assertIsNone(ex.build_title_regex([]))

    def test_parse_within(self):
        self.assertEqual(ex.parse_within("1d"), 24)
        self.assertEqual(ex.parse_within("12h"), 12)
        self.assertEqual(ex.parse_within("2w"), 336)
        for bad in ("", "d", "1y", "0h", "999d", "1 d x"):
            with self.assertRaises(ValueError):
                ex.parse_within(bad)

    def test_parse_country_and_sources(self):
        self.assertEqual(ex.parse_country("us"), "US")
        self.assertEqual(ex.parse_country("any"), "ANY")
        with self.assertRaises(ValueError):
            ex.parse_country("USA")
        with self.assertRaises(ValueError):
            ex.parse_country("U'; --")
        self.assertEqual(ex.parse_sources("Ashby, greenhouse"), ["ashby", "greenhouse"])
        with self.assertRaises(ValueError):
            ex.parse_sources("ashby,workday")

    def test_default_script_is_one_read_only_transaction(self):
        script = ex.build_script(ex.Options())
        self.assertTrue(script.startswith("BEGIN READ ONLY;"))
        self.assertTrue(script.rstrip().endswith("COMMIT;"))
        self.assertIsNone(re.search(r"\b(insert|update|delete|drop|alter|truncate|create|grant|revoke)\b", script, re.I))
        self.assertIn("COPY (", script)

    def test_hostile_role_text_stays_inside_one_literal(self):
        evil = "x'; DROP TABLE \"Job\"; --"
        script = ex.build_script(ex.Options(roles=[evil]))
        # Role words are lower-cased and spaces become \s+, so the text is data inside one regex literal;
        # the single quote was doubled, so it cannot close the literal.
        self.assertIn("x'';\\s+drop\\s+table", script)
        self.assertNotIn("DROP TABLE", script)

    def test_connection_env_drops_prisma_params_and_secrets_from_argv(self):
        url = "postgresql://us%40er:p%40ss%2Fword@ep-x-pooler.c-6.us-east-2.aws.neon.tech/neondb?sslmode=require&pgbouncer=true&connect_timeout=15"
        base = {"PATH": "/usr/bin", "DATABASE_URL": "secret", "PGPASSWORD": "old", "HOME": "/h"}
        env = ex.connection_env(url, base)
        self.assertEqual(env["PGUSER"], "us@er")
        self.assertEqual(env["PGPASSWORD"], "p@ss/word")
        self.assertEqual(env["PGHOST"], "ep-x-pooler.c-6.us-east-2.aws.neon.tech")
        self.assertEqual(env["PGDATABASE"], "neondb")
        self.assertEqual(env["PGSSLMODE"], "require")
        self.assertEqual(env["PATH"], "/usr/bin")
        self.assertNotIn("DATABASE_URL", env)
        self.assertNotIn("PGBOUNCER", env)
        self.assertNotIn("pgbouncer", " ".join(env))
        with self.assertRaises(ValueError):
            ex.connection_env("mysql://u:p@h/db", {})

    def test_connection_env_local_defaults_to_prefer(self):
        self.assertEqual(ex.connection_env("postgresql://u@localhost/db", {})["PGSSLMODE"], "prefer")

    def test_default_roles_are_the_owners_list(self):
        self.assertEqual(
            ex.DEFAULT_ROLES,
            ["sde", "swe", "software developer", "software engineer", "engineer", "frontend", "backend", "java", "react",
             "developer", "senior developer", "full stack developer", "fullstack"],
        )
        regex = ex.build_title_regex(ex.DEFAULT_ROLES)
        self.assertIn("front[- ]?end", regex)
        self.assertIn(r"full\s+stack\s+developer", regex)

    def test_classify_prefers_specific_over_generic(self):
        self.assertEqual(ex.classify("Frontend Software Engineer"), "frontend")
        self.assertEqual(ex.classify("Senior Full-Stack Developer"), "fullstack")
        self.assertEqual(ex.classify("Back End Engineer"), "backend")
        self.assertEqual(ex.classify("Software Engineer II"), "software")
        self.assertEqual(ex.classify("Java Developer"), "backend")
        self.assertEqual(ex.classify("React Native Engineer"), "frontend")
        self.assertEqual(ex.classify("SDE II"), "software")
        self.assertEqual(ex.classify("Software Development Engineer II, Infrastructure"), "software")
        self.assertEqual(ex.classify("Staff Software Development Engineer in Test (SDET)"), "software")
        self.assertEqual(ex.classify("Forward Deployed Engineer"), "other")
        self.assertEqual(ex.classify("Data Engineer"), "other")

    def test_to_iso(self):
        self.assertEqual(ex.to_iso("2026-12-07 19:02:11.123"), "2026-12-07T19:02:11.123Z")
        self.assertEqual(ex.to_iso("2026-12-07 19:02:11+00"), "2026-12-07T19:02:11.000Z")
        self.assertEqual(ex.to_iso(""), "")
        self.assertEqual(ex.to_iso("not a date"), "not a date")

    def test_html_to_text(self):
        text = ex.html_to_text("<h2>Role</h2><p>Build &amp; ship</p><ul><li>React</li><li>Java</li></ul><script>x()</script>")
        self.assertIn("Build & ship", text)
        self.assertIn("- React", text)
        self.assertIn("- Java", text)
        self.assertNotIn("x()", text)

    def test_summary_reports_how_many_applied_jobs_were_hidden(self):
        rows = [{"source": "ashby", "category": "software", "workplaceType": None, "countrySource": "parsed",
                 "inTracker": False, "freshAt": "2026-12-07T10:00:00.000Z"}]
        text = ex.summarize(rows, ex.Options(), hidden=7)
        self.assertIn("0 in this list, 7 hidden by --hide-applied", text)

    def test_tracker_key(self):
        ashby = {"source": "ashby", "applyUrl": "https://jobs.ashbyhq.com/acme/123e4567-e89b-12d3-a456-426614174000/application", "externalId": "zzz"}
        self.assertEqual(ex.tracker_key(ashby), "123e4567-e89b-12d3-a456-426614174000")
        self.assertEqual(ex.tracker_key({"source": "greenhouse", "applyUrl": "https://x", "externalId": 4242}), "4242")

    def test_in_tracker_matches_whole_tokens_only(self):
        csv_text = ("id,source,externalId,title,applyUrl\n"
                    "a,GREENHOUSE,8386818,Software Engineer,https://x/8386818\n"
                    "b,GREENHOUSE,4012345,Software Engineer,https://x/4012345\n")
        rows = {r["id"]: r["inTracker"] for r in ex.transform_rows(
            csv_text, tracker_text="https://boards.greenhouse.io/acme/jobs/8386818002 and /jobs/4012345-senior-engineer")}
        self.assertEqual(rows, {"a": False, "b": True})

    def test_summary_newest_and_oldest_use_the_window_field(self):
        rows = [
            {"source": "ashby", "category": "software", "workplaceType": None, "countrySource": "parsed", "inTracker": False,
             "publishedAt": "2026-12-09T10:00:00.000Z", "freshAt": "2026-12-09T10:00:00.000Z"},
            {"source": "ashby", "category": "software", "workplaceType": None, "countrySource": "parsed", "inTracker": False,
             "publishedAt": "2026-12-08T12:00:00.000Z", "freshAt": "2026-12-09T11:55:00.000Z"},
        ]
        text = ex.summarize(rows, ex.Options())
        self.assertIn("newest: 2026-12-09T10:00:00.000Z   oldest: 2026-12-08T12:00:00.000Z", text)

    def test_cli_print_sql_and_missing_database_url(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(ex.main(["--print-sql", "--roles", "frontend,backend"]), 0)
        self.assertIn("BEGIN READ ONLY", out.getvalue())
        err = io.StringIO()
        with mock.patch.dict(os.environ, {}, clear=True), contextlib.redirect_stderr(err):
            self.assertEqual(ex.main([]), 2)
        self.assertIn("DATABASE_URL", err.getvalue())
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(ex.main(["--within", "forever"]), 2)

    def test_transform_rows_types_and_description_fallback(self):
        csv_text = (
            "id,source,externalId,company,companySlug,title,location,country,countrySource,workplaceType,isRemote,"
            "employmentType,freshAt,publishedAt,lastUpdatedAt,experienceMinYears,clearanceRequired,salaryMin,salaryMax,"
            "salaryCurrency,salaryInterval,applyUrl,descriptionPlain,descriptionHtml\n"
            "a1,ASHBY,e1,Acme,acme,Frontend Engineer,Remote,US,inferred,Remote,t,FullTime,2026-12-07 10:00:00,,"
            "2026-12-07 10:00:00,3,f,100000,150000,USD,1 YEAR,https://jobs.ashbyhq.com/acme/123e4567-e89b-12d3-a456-426614174000/application,,"
            "<p>Hello <b>world</b></p>\n"
        )
        rows = ex.transform_rows(csv_text, tracker_text="seen 123e4567-e89b-12d3-a456-426614174000 earlier")
        r = rows[0]
        self.assertEqual((r["source"], r["isRemote"], r["clearanceRequired"], r["experienceMinYears"]), ("ashby", True, False, 3))
        self.assertEqual(r["salaryMin"], 100000.0)
        self.assertEqual(r["freshAt"], "2026-12-07T10:00:00.000Z")
        self.assertIsNone(r["publishedAt"])
        self.assertEqual((r["descriptionSource"], r["description"]), ("html", "Hello world"))
        self.assertTrue(r["inTracker"])
        self.assertEqual(r["category"], "frontend")


# ---------------------------------------------------------------- real SQL against a throwaway local Postgres

def _find_bin(name):
    return shutil.which(name) or next(
        (p for p in ("/opt/homebrew/opt/postgresql@16/bin/" + name, "/opt/homebrew/bin/" + name) if os.path.exists(p)), None
    )


SCHEMA = """
CREATE TYPE "Ats" AS ENUM ('ASHBY','GREENHOUSE','LEVER');
CREATE TABLE "Company"(id text PRIMARY KEY, slug text UNIQUE NOT NULL, name text, source "Ats" NOT NULL DEFAULT 'ASHBY');
CREATE TABLE "Location"(id text PRIMARY KEY, name text UNIQUE NOT NULL);
CREATE TABLE "Job"(
  id text PRIMARY KEY, "ashbyId" text, source "Ats" NOT NULL, "externalId" text, title text NOT NULL, "applyUrl" text NOT NULL,
  "companySlug" text NOT NULL REFERENCES "Company"(slug), "locationId" text REFERENCES "Location"(id),
  "salaryMin" double precision, "salaryMax" double precision, "salaryCurrency" text, "salaryInterval" text,
  "isRemote" boolean NOT NULL DEFAULT false, "workplaceType" text, "employmentType" text,
  "publishedAt" timestamp(3), "isListed" boolean NOT NULL DEFAULT true, country text,
  metadata jsonb NOT NULL DEFAULT '{}', active boolean NOT NULL DEFAULT true,
  "lastUpdatedAt" timestamp(3), "createdAt" timestamp(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  "experienceMinYears" integer, "clearanceRequired" boolean, "usEligible" boolean, "usConfidence" text
);
INSERT INTO "Company"(id, slug, name) VALUES ('c1','acme','Acme Inc'), ('c2','globex',NULL);
INSERT INTO "Location"(id, name) VALUES ('l1','Remote'), ('l2','Austin, TX');
"""


def _job(id_, title, *, source="ASHBY", country="US", age_h=2, years=3, clearance=False, us=None, conf=None,
         active=True, listed=True, wt=None, remote=False, meta="{}", slug="acme", ext=None, loc="l1", pub_age_h=None):
    ext = ext or "ext-" + id_
    cols = (
        '(id,"ashbyId",source,"externalId",title,"applyUrl","companySlug","locationId",country,"isRemote","workplaceType",'
        '"lastUpdatedAt","publishedAt","experienceMinYears","clearanceRequired","usEligible","usConfidence",active,"isListed",metadata)'
    )
    q = lambda v: "NULL" if v is None else "'" + str(v).replace("'", "''") + "'"
    b = lambda v: "NULL" if v is None else ("true" if v else "false")
    ts = "((now() AT TIME ZONE 'UTC') - interval '%d minutes')" % int(age_h * 60)
    pub = ts if pub_age_h is None else "((now() AT TIME ZONE 'UTC') - interval '%d minutes')" % int(pub_age_h * 60)
    return (
        "INSERT INTO \"Job\" %s VALUES (%s,%s,'%s',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb);"
        % (cols, q(id_), q(ext), source, q(ext), q(title), q("https://example.com/apply/" + id_), q(slug), q(loc), q(country),
           b(remote), q(wt), ts, pub, "NULL" if years is None else years, b(clearance), b(us), q(conf), b(active), b(listed), q(meta))
    )


FIXTURE_JOBS = [
    _job("j01", "Frontend Engineer", age_h=1, years=3, meta='{"descriptionPlain": "We use React and TypeScript."}'),
    _job("j02", "Senior Software Engineer", source="GREENHOUSE", country=None, us=True, conf="high", age_h=3, years=4, slug="globex"),
    _job("j03", "Software Engineer", country=None, us=True, conf="low", age_h=2),          # low confidence: not US
    _job("j04", "Backend Developer", country="DE", age_h=2),                                # wrong country
    _job("j05", "Sales Engineer", age_h=2),                                                 # default exclude
    _job("j06", "Software Engineer", age_h=2, years=8),                                     # too many years
    _job("j07", "Software Engineer", age_h=2, clearance=True),                              # clearance
    _job("j08", "Software Engineer", source="LEVER", age_h=2),                              # source not default
    _job("j09", "Software Engineer", age_h=72),                                             # 3 days old
    _job("j10", "Software Engineer", age_h=2, active=False),                                # inactive
    _job("j11", "Full Stack Developer", age_h=5, years=None, meta='{"descriptionHtml": "<p>Build <b>APIs</b></p><ul><li>Java</li></ul>"}'),
    _job("j12", "Product Manager", age_h=2),                                                # role not matched
    _job("j13", "Software Engineer", age_h=2, listed=False),                                # not listed
    _job("j14", "Engineer", age_h=4, years=2, wt="Hybrid", remote=True),                    # Hybrid is not remote
    _job("j15", "Engineering Manager", age_h=2),                                            # 'Engineering' is not the word 'engineer'
    _job("j16", "Software Engineer", country=None, age_h=2, us=None),                       # unknown country
    _job("j17", "SDE II", age_h=6),                                                         # owner's word: sde
    _job("j18", "Java Lead", age_h=7),                                                      # owner's word: java
    _job("j19", "SWE III", age_h=8),                                                        # owner's word: swe
    _job("j20", "JavaScript Specialist", age_h=2),                                          # 'java' must not match JavaScript
    _job("j21", "Reactive Systems Manager", age_h=2),                                       # 'react' must not match Reactive
    _job("j22", "Data Scientist", age_h=1, pub_age_h=240,                                   # edited today, first published 10 days ago
         meta='{"secondaryLocations": [{"location": "New York, NY"}, "Austin, TX"]}'),
]


class LocalPostgresSqlTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.initdb, cls.pg_ctl, cls.psql = _find_bin("initdb"), _find_bin("pg_ctl"), _find_bin("psql")
        if not (cls.initdb and cls.pg_ctl and cls.psql):
            raise unittest.SkipTest("postgres tools not installed")
        cls.dir = tempfile.mkdtemp(prefix="jx")
        data = os.path.join(cls.dir, "d")
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        cls.env = {"PATH": os.environ.get("PATH", ""), "PGHOST": cls.dir, "PGPORT": str(port), "PGUSER": "tester", "PGDATABASE": "postgres"}
        try:
            subprocess.run([cls.initdb, "-D", data, "-U", "tester", "-A", "trust", "-E", "UTF8", "--no-locale"], check=True, capture_output=True)
            subprocess.run(
                [cls.pg_ctl, "-D", data, "-w", "-l", os.path.join(cls.dir, "log"), "-o",
                 "-c listen_addresses='' -c unix_socket_directories='%s' -c port=%d -c fsync=off" % (cls.dir, port), "start"],
                check=True, capture_output=True,
            )
            cls.data = data
            ex.run_psql(SCHEMA + "\n".join(FIXTURE_JOBS), cls.env, cls.psql)
        except Exception:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        if getattr(cls, "data", None):
            subprocess.run([cls.pg_ctl, "-D", cls.data, "-m", "immediate", "stop"], capture_output=True)
        shutil.rmtree(getattr(cls, "dir", ""), ignore_errors=True)

    def export(self, **kw):
        opts = ex.Options(**kw)
        return ex.transform_rows(ex.run_psql(ex.build_script(opts), self.env, self.psql))

    def ids(self, **kw):
        return [r["id"] for r in self.export(**kw)]

    def test_default_filters_and_order(self):
        # newest first: j01 (1h), j02 (3h), j14 (4h), j11 (5h), j17 (6h), j18 (7h), j19 (8h)
        self.assertEqual(self.ids(), ["j01", "j02", "j14", "j11", "j17", "j18", "j19"])

    def test_owner_role_words_match_whole_words_only(self):
        ids = self.ids()
        for wanted in ("j17", "j18", "j19"):   # SDE II, Java Lead, SWE III
            self.assertIn(wanted, ids)
        for unwanted in ("j20", "j21", "j15", "j12"):  # JavaScript, Reactive, Engineering Manager, Product Manager
            self.assertNotIn(unwanted, ids)
        self.assertEqual(self.ids(roles=["java"]), ["j18"])
        self.assertEqual(self.ids(roles=["sde", "swe"]), ["j17", "j19"])

    def test_inferred_us_is_flagged_and_low_confidence_is_not_us(self):
        by_id = {r["id"]: r for r in self.export()}
        self.assertEqual((by_id["j02"]["country"], by_id["j02"]["countrySource"]), ("US", "inferred"))
        self.assertEqual((by_id["j01"]["country"], by_id["j01"]["countrySource"]), ("US", "parsed"))
        self.assertNotIn("j03", by_id)
        self.assertNotIn("j16", by_id)

    def test_effective_remote_matches_the_site(self):
        by_id = {r["id"]: r for r in self.export()}
        self.assertIs(by_id["j14"]["isRemote"], False)   # Hybrid wins over the stored isRemote flag
        self.assertIs(by_id["j01"]["isRemote"], False)

    def test_company_name_falls_back_to_slug_and_location_joins(self):
        by_id = {r["id"]: r for r in self.export()}
        self.assertEqual(by_id["j01"]["company"], "Acme Inc")
        self.assertEqual(by_id["j02"]["company"], "globex")
        self.assertEqual(by_id["j01"]["location"], "Remote")

    def test_description_plain_and_html_fallback(self):
        by_id = {r["id"]: r for r in self.export()}
        self.assertEqual((by_id["j01"]["descriptionSource"], by_id["j01"]["description"]), ("plain", "We use React and TypeScript."))
        self.assertEqual(by_id["j11"]["descriptionSource"], "html")
        self.assertIn("- Java", by_id["j11"]["description"])

    def test_options_change_the_result(self):
        self.assertIn("j09", self.ids(within_hours=24 * 7))
        self.assertNotIn("j09", self.ids())
        self.assertIn("j04", self.ids(country="ANY"))
        self.assertIn("j07", self.ids(include_clearance=True))
        self.assertIn("j06", self.ids(max_years=10))
        self.assertNotIn("j11", self.ids(include_unspecified_years=False))
        self.assertEqual(self.ids(sources=["lever"]), ["j08"])
        self.assertIn("j05", self.ids(exclude=[]))
        self.assertEqual(self.ids(roles=["frontend"]), ["j01"])
        self.assertEqual(self.ids(limit=2), ["j01", "j02"])

    def test_new_only_windows_on_publish_time(self):
        self.assertEqual(self.ids(roles=["scientist"]), [])                    # default = publish date
        self.assertEqual(self.ids(roles=["scientist"], new_only=False), ["j22"])  # --include-updated
        self.assertIn("j01", self.ids())

    def test_other_locations_column(self):
        by_id = {r["id"]: r for r in self.export(roles=["scientist", "frontend"], new_only=False)}
        self.assertEqual(by_id["j22"]["otherLocations"], "New York, NY; Austin, TX")
        self.assertIsNone(by_id["j01"]["otherLocations"])

    def test_engineering_manager_is_not_matched_by_engineer(self):
        self.assertNotIn("j15", self.ids())

    def test_no_description_variant_runs(self):
        rows = self.export(with_description=False)
        self.assertEqual(len(rows), 7)
        self.assertIsNone(rows[0]["description"])

    def test_hostile_role_text_returns_nothing_and_drops_nothing(self):
        self.assertEqual(self.ids(roles=["x'; DROP TABLE \"Job\"; --"]), [])
        self.assertEqual(len(self.ids()), 7)  # table still there

    def test_transaction_is_read_only(self):
        with self.assertRaises(RuntimeError) as cm:
            ex.run_psql("BEGIN READ ONLY;\nDELETE FROM \"Job\";\nCOMMIT;\n", self.env, self.psql)
        self.assertIn("read-only", str(cm.exception).lower())
        # DELETE was rejected, so every fixture row is still there. With every filter relaxed, 12 rows match:
        # j01 j02 j03 j04 j06 j07 j11 j14 j16 j17 j18 j19 (j05 excluded title, j08 lever, j09 old, j10 inactive, j12/j20/j21 role,
        # j13 unlisted, j15 manager).
        self.assertEqual(len(self.ids(country="ANY", include_clearance=True, max_years=30)), 12)

    def test_write_outputs_files_and_latest_copies(self):
        rows = ex.transform_rows(ex.run_psql(ex.build_script(ex.Options()), self.env, self.psql))
        out = tempfile.mkdtemp(prefix="jxo")
        try:
            paths = ex.write_outputs(rows, out, "20261207-120000", True)
            self.assertTrue(os.path.exists(paths["csv"]) and os.path.exists(paths["json"]))
            for name in ("jobs-latest.csv", "jobs-latest.json"):
                self.assertTrue(os.path.exists(os.path.join(out, name)))
            with open(paths["csv"], encoding="utf-8") as f:
                header = f.readline().strip().split(",")
            self.assertEqual(header, ex.CSV_FIELDS)
            self.assertNotIn("description", header)
        finally:
            shutil.rmtree(out, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
