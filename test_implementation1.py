#!/usr/bin/env python3
"""Runtime security regression tests for Implementation 1 (PostgreSQL 17)."""
import json
import os
import sys
import traceback
from datetime import datetime, timezone
from uuid import UUID

import psycopg2
from psycopg2 import errors

PG = {
    "host": os.environ.get("PGHOST", "localhost"),
    "port": int(os.environ.get("PGPORT", "5432")),
    "user": os.environ.get("PGUSER", "postgres"),
    "password": os.environ.get("PGPASSWORD", "postgres"),
    "dbname": os.environ.get("PGDATABASE", "legalup_test"),
}
U1 = UUID("6f8a1e7e-1234-5678-90ab-cdef01234567")
U2 = UUID("a1b2c3d4-e5f6-7890-abcd-ef1234567890")
BLOCKED = UUID("b2c3d4e5-f678-4901-abcd-ef1234567890")
NO_CONSENT = UUID("c3d4e5f6-7890-4a12-bcde-f12345678901")


def connect():
    return psycopg2.connect(**PG)


def prepare_fixtures():
    """Seed consent after the migration; run as database owner."""
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE public.profiles SET public_listing_consent = true "
                "WHERE id IN (%s, %s, %s)",
                (str(U1), str(U2), str(BLOCKED)),
            )
            cur.execute(
                "UPDATE public.profiles SET public_listing_consent = false "
                "WHERE id = %s",
                (str(NO_CONSENT),),
            )


def isolated(name, fn):
    """Each test gets a fresh transaction/connection; expected SQL errors roll back locally."""
    conn = connect()
    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            result = fn(cur)
        conn.rollback()
        if result is not True:
            raise AssertionError("assertion returned false")
        return {"name": name, "status": "PASS"}
    except Exception as exc:
        conn.rollback()
        return {
            "name": name,
            "status": "FAIL",
            "error": f"{type(exc).__name__}: {exc}",
        }
    finally:
        conn.close()


def role(cur, name, user_id=None):
    cur.execute("SET LOCAL ROLE " + name)
    if user_id is not None:
        cur.execute("SELECT set_config('app.jwt_sub', %s, true)", (str(user_id),))


def expect_denied(cur, sql, params=None):
    try:
        cur.execute(sql, params or ())
    except errors.InsufficientPrivilege:
        cur.connection.rollback()
        return True
    return False


def test_anon_public_view(cur):
    role(cur, "anon")
    cur.execute("SELECT count(*) FROM public.profiles_public")
    return cur.fetchone()[0] == 2


def test_anon_cannot_read_private_email(cur):
    role(cur, "anon")
    return expect_denied(cur, "SELECT email FROM public.profiles")


def test_anon_view_does_not_expose_private_columns(cur):
    role(cur, "anon")
    cur.execute("""
        SELECT column_name FROM information_schema.columns
        WHERE table_schema='public' AND table_name='profiles_public'
    """)
    names = {row[0] for row in cur.fetchall()}
    return "email" not in names and "phone" not in names and "rut" not in names


def test_blocked_lawyer_filtered(cur):
    role(cur, "anon")
    cur.execute("SELECT count(*) FROM public.profiles_public WHERE id=%s", (str(BLOCKED),))
    return cur.fetchone()[0] == 0


def test_no_consent_lawyer_filtered(cur):
    role(cur, "anon")
    cur.execute("SELECT count(*) FROM public.profiles_public WHERE id=%s", (str(NO_CONSENT),))
    return cur.fetchone()[0] == 0


def test_authenticated_reads_own_profile(cur):
    role(cur, "authenticated", U1)
    cur.execute("SELECT id FROM public.profiles WHERE id=%s", (str(U1),))
    return cur.fetchone() is not None


def test_authenticated_can_read_public_fields_but_not_private_other_profile(cur):
    role(cur, "authenticated", U1)
    cur.execute("SELECT id FROM public.profiles WHERE id=%s", (str(U2),))
    public_row_visible = cur.fetchone() is not None
    private_data_denied = expect_denied(
        cur, "SELECT email FROM public.profiles WHERE id=%s", (str(U2),)
    )
    return public_row_visible and private_data_denied


def test_authenticated_can_update_own_allowed_field(cur):
    role(cur, "authenticated", U1)
    cur.execute("UPDATE public.profiles SET first_name='Test Updated' WHERE id=%s", (str(U1),))
    return cur.rowcount == 1


def test_authenticated_cannot_update_role(cur):
    role(cur, "authenticated", U1)
    return expect_denied(
        cur, "UPDATE public.profiles SET role='admin' WHERE id=%s", (str(U1),)
    )


def test_authenticated_cannot_update_private_email(cur):
    role(cur, "authenticated", U1)
    return expect_denied(
        cur, "UPDATE public.profiles SET email='attacker@example.test' WHERE id=%s",
        (str(U1),),
    )


def test_consent_withdrawal_removes_public_listing(cur):
    role(cur, "authenticated", U1)
    cur.execute("SELECT count(*) FROM public.profiles_public WHERE id=%s", (str(U1),))
    before = cur.fetchone()[0]
    cur.execute(
        "UPDATE public.profiles SET public_listing_consent=false WHERE id=%s", (str(U1),)
    )
    cur.execute("SELECT count(*) FROM public.profiles_public WHERE id=%s", (str(U1),))
    after = cur.fetchone()[0]
    return before == 1 and after == 0


def test_consent_trigger_sets_timestamp_and_version(cur):
    role(cur, "service_role")
    cur.execute(
        "SELECT public_listing_consent_at, public_listing_consent_version "
        "FROM public.profiles WHERE id=%s", (str(U1),)
    )
    before = cur.fetchone()
    cur.execute(
        "UPDATE public.profiles SET public_listing_consent=false WHERE id=%s", (str(U1),)
    )
    cur.execute(
        "SELECT public_listing_consent_at, public_listing_consent_version "
        "FROM public.profiles WHERE id=%s", (str(U1),)
    )
    after = cur.fetchone()
    return after[0] is not None and after[1] == "v1" and after != before


def test_service_role_can_read_profiles(cur):
    role(cur, "service_role")
    cur.execute("SELECT count(*) FROM public.profiles")
    return cur.fetchone()[0] == 4


TESTS = [
    ("anon_public_view", test_anon_public_view),
    ("anon_cannot_read_private_email", test_anon_cannot_read_private_email),
    ("anon_view_excludes_private_columns", test_anon_view_does_not_expose_private_columns),
    ("blocked_lawyer_filtered", test_blocked_lawyer_filtered),
    ("no_consent_lawyer_filtered", test_no_consent_lawyer_filtered),
    ("authenticated_reads_own_profile", test_authenticated_reads_own_profile),
    ("authenticated_public_fields_private_other_profile_denied", test_authenticated_can_read_public_fields_but_not_private_other_profile),
    ("authenticated_updates_allowed_field", test_authenticated_can_update_own_allowed_field),
    ("authenticated_cannot_update_role", test_authenticated_cannot_update_role),
    ("authenticated_cannot_update_private_email", test_authenticated_cannot_update_private_email),
    ("consent_withdrawal_removes_listing", test_consent_withdrawal_removes_public_listing),
    ("consent_trigger_timestamp_and_version", test_consent_trigger_sets_timestamp_and_version),
    ("service_role_can_read_profiles", test_service_role_can_read_profiles),
]


def main():
    results = {"overall": "ERROR", "total": len(TESTS), "executed": 0,
               "passed": 0, "failed": 0, "errors": 0, "individual": []}
    try:
        prepare_fixtures()
        for name, fn in TESTS:
            result = isolated(name, fn)
            results["individual"].append(result)
            results["executed"] += 1
            if result["status"] == "PASS":
                results["passed"] += 1
            else:
                results["failed"] += 1
                results["errors"] += 1
        results["overall"] = "PASS" if results["passed"] == results["total"] else "FAIL"
    except Exception as exc:
        results["errors"] += 1
        results["error"] = f"{type(exc).__name__}: {exc}"
        traceback.print_exc()
    path = os.environ.get("RESULTS_PATH", "test_results.json")
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(results, handle, indent=2)
    print(json.dumps(results, indent=2))
    return 0 if results["overall"] == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
