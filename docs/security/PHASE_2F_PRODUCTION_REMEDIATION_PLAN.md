# Phase 2F Production Remediation Plan

**Classification:** internal and confidential<br>
**Mode:** documentation only. This plan does not connect to Supabase or production, execute SQL, apply migrations, deploy Edge Functions, reactivate cron, transfer money, or modify data.<br>
**Scope:** reconcile the observed production state of `public.payments` and `public.payment_events` with the local Phase 2F and Payouts V2/V3/V4 migration chain, and define a controlled, forward-only remediation sequence.<br>
**Final verdict:** **REMEDIATION PLAN READY**<br>
**Production status:** **BLOCKED — NOT READY**<br>
**Authorization:** this document does **not** authorize production remediation, deployment, Edge changes, cron changes, or payouts.<br>
**Standing control:** `weekly-payouts` must remain suspended.

---

## 0. Hard constraints

1. No production connection, SQL, migration, Edge deployment, cron change, payout, commit, or push is authorized by this plan.
2. Do not apply the D-013 bootstrap to production. It is an operational local reference, not historical DDL, and it fails closed on the production `appointment_id` FK.
3. Do not “repair” production manually with ad-hoc DDL, data edits, backfills, `DROP INDEX`, `REINDEX`, policy grants, or direct table writes.
4. Do not claim production readiness, clean-install reproducibility, or D-012 closure from this plan.
5. Preserve all local changes in `/Users/juanguajardo/Desktop/upLegal/upLegal-payout-hotfix-v2`.
6. Every production step requires a separate written authorization, a maintenance window, retained evidence, dual review, and a rollback/abort decision.

---

## 1. Evidence baseline

The executed read-only preflight used project `lgxsfmvyjctxehwslvyw` (`upLegal`, org `hnwjnsrdrvhyslhtazti`, `us-west-1`, PostgreSQL 17.4.1) on `2026-12-04 13:45:13Z`–`13:46:41Z` as `postgres` with `transaction_read_only=on`. No writes were made.

Limitations of that evidence:

- the session used `postgres`, not a dedicated least-privilege audit role;
- the exact SQL text and outputs were not persisted with SHA-256;
- the first grouped G1 call returned only its last result set; G1 was re-run per query;
- G1.4 timed out once and was retried;
- G2/G3/G4 were executed only to the extent recorded below;
- production must be revalidated in a new read-only window before any remediation.

### 1.1 Gate result summary

| Gate | Result | Meaning |
|---|---|---|
| G1 — Phase 2F applied | **FAIL** | Missing eligibility columns, guard, triggers, functions, admin policy; excessive ACL; legacy policies |
| G2 — `payment_events` structure | **FAIL** | Missing success guard, webhook index, and enforcement triggers; unexpected FK; partial index state |
| G3 — historical gateway duplicates | **PASS, vacuous** | Zero duplicates; all five `payments` rows have null gateway IDs |
| G4 — gateway unique index pre-v4 | **PASS pre-v4** | No same-named relation in `public`; post-v4 verification not performed |
| Overall preflight | **NO ALL GATES PASS** | Production remediation is blocked |

### 1.2 G1 findings

- `payments` has only `payment_gateway_id text NULL` from the expected Phase 2F columns. `confirmed_at`, `confirmation_source`, and `payout_eligible` are absent.
- `payments_payout_eligible_guard` is absent.
- No non-internal triggers exist on `payments`.
- Only `security_platform_admin()` exists. `record_webhook_payment_event`, `enforce_payout_eligibility`, the reconciliation helpers, and the other Phase 2F functions are absent.
- `payment_events` has RLS enabled (`relrowsecurity=true`, `relforcerowsecurity=false`) but no `payment_events_admin_select` policy.
- `payment_events` ACL is excessive: `anon`, `authenticated`, and `service_role` hold `DELETE`, `INSERT`, `MAINTAIN`, `REFERENCES`, `SELECT`, `TRIGGER`, `TRUNCATE`, and `UPDATE`.
- `payments` grants `TRUNCATE` to `anon` and `authenticated`.

Legacy policies observed on `payment_events`:

| Policy | Command | Roles | Expected disposition |
|---|---|---|---|
| `Admins can view all payment events` | SELECT | `authenticated` | Remove; superseded by JWT admin policy |
| `Authenticated users can insert payment events` | INSERT | `PUBLIC` (`{}`) | Remove; no client write path |
| `Enable insert for admins` | INSERT | `authenticated` | Remove; no client write path |
| `Enable insert for authenticated users` | INSERT | `authenticated` | Remove; `WITH CHECK true` is unsafe |
| `Enable select for admins v2` | SELECT | `authenticated` | Remove; legacy `profiles` authority |
| `Service role can manage payment events` | ALL | `service_role` | Review; broad but role-scoped |
| `Users can view their own payment events` | SELECT | `PUBLIC` (`{}`) | Remove unless a separately approved self-read contract exists |

### 1.3 G2 findings

- All nine contract columns exist with compatible types:
  - `id uuid NOT NULL DEFAULT uuid_generate_v4()`
  - `event_type text NOT NULL`
  - `user_id uuid NULL`
  - `appointment_id uuid NULL`
  - `payment_id text NULL`
  - `status text NULL`
  - `amount numeric NULL`
  - `metadata jsonb DEFAULT '{}'::jsonb`
  - `created_at timestamptz NULL DEFAULT now()`
- Primary key is `id`; RLS is enabled.
- `payment_events_success_source_guard` is absent.
- Unexpected validated FK exists: `payment_events_appointment_id_fkey` → `appointments(id)`.
- `payment_events_success_payment_once` exists, is unique, valid, ready/live, and has the expected success/payment predicate.
- `payment_events_success_webhook_idx` is absent.
- No Phase 2F enforcement triggers exist on `payment_events`.
- Zero duplicate success `payment_id` rows were observed.

### 1.4 G3/G4 findings

- G3: zero duplicate normalized gateway IDs. `null_ids=5`, `blank_ids=0`, `nonempty_ids=0`. This PASS is vacuous because no payment currently carries a non-empty gateway ID.
- G4 pre-v4: no relation named `payments_payment_gateway_id_unique` exists in `public`. G4.2 was not executed because the relation is absent. Post-v4 verification is pending.

---

## 2. Repository mapping and gaps

### 2.1 Phase 2F files reviewed

| File | Observed effect | Gap against production |
|---|---|---|
| `supabase/migrations/20261124183450_phase2e_rpc_privilege_hardening.sql` | Revokes client EXECUTE on financial RPCs; preserves `service_role` | Does not remediate table ACL or `payment_events` policies |
| `supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql` | Creates/validates an operational `payment_events`; no policies, grants, secondary indexes, or FK | Aborts on production’s `appointment_id` FK (`lines 163-177`); not historical DDL |
| `supabase/migrations/20261125090000_phase2f_payment_events_jwt_admin_policy.sql` | Creates `payment_events_admin_select`; removes named/profile-based SELECT/ALL policies (`lines 40-80`) | Does not remove self-read or INSERT policies |
| `supabase/migrations/20261125100000_phase2f_payment_events_privilege_hotfix.sql` | Revokes `ALL` from PUBLIC/anon/authenticated on `payment_events`; grants SELECT to authenticated; revokes `payments` TRUNCATE (`lines 112-119`) | Requires the exact admin policy first; leaves `service_role` unchanged; does not remove legacy policies |
| `supabase/migrations/20261125110000_payments_payment_gateway_id.sql` | Adds `payment_gateway_id text` if missing | Production already has it; effectively additive/no-op |
| `supabase/migrations/20261125120000_phase2f_payout_eligibility.sql` | Adds eligibility columns, guard, triggers, reconciliation, queue index (`lines 18-299`) | Not applied in production |
| `supabase/migrations/20261127120000_phase2f_integrity_compatibility.sql` | 2F-2a: creates idempotency index, reconciliation helpers, canonical RPC, and grants (`lines 20-199`) | Production has the index but not the RPC/functions; state is partial |
| `supabase/migrations/20261128120000_phase2f_integrity_enforcement.sql` | 2F-2b: success guard, immutable events, canonical evidence, ACL hardening (`lines 21-222`) | Not applied; only partially removes `service_role` privileges |
| `supabase/migrations/20261130120000_payout_claim_transactional.sql` | V2: claim table, payment claim column, claim log column, RPCs | No explicit `BEGIN`/`COMMIT`; not applied; does not remediate Phase 2F |
| `supabase/migrations/20261201120000_payout_claim_recovery_exclusivity.sql` | V3: claim key, bridge, trigger, recovery/exclusivity RPCs | Not applied; does not remediate Phase 2F |
| `supabase/migrations/20261202120000_payout_gateway_uniqueness_and_immutability.sql` | V4: duplicate preflight, gateway unique index, claim immutability, least-privilege claim tables | Not applied; does not remediate Phase 2F |

### 2.2 Critical mismatches

1. **The JWT policy migration is necessary but not sufficient.**
   - It removes `Enable select for admins v2` and `Admins can view all payment events`, plus any SELECT/ALL policy whose expression contains `profiles`.
   - It does **not** remove `Users can view their own payment events`, because that policy does not reference `profiles` and is not in the name list.
   - The hotfix only validates the exact admin policy and rejects remaining `profiles`-based or duplicate `security_platform_admin()` policies. It does not reject the self-read policy.
   - After the hotfix, `authenticated` retains SELECT, so the legacy PUBLIC self-read policy remains effective. G1 would still fail the “single admin SELECT policy” requirement.
   - The legacy INSERT policies also remain in the catalog. They are inert only while client INSERT privileges are revoked, but they are a latent re-grant risk.

2. **2F-2b does not fully reduce `service_role` on `payment_events`.**
   - It revokes only `UPDATE`, `DELETE`, and `TRUNCATE` (`20261128120000...:23`).
   - Production also has `REFERENCES`, `TRIGGER`, and `MAINTAIN`. Those survive unless explicitly revoked.
   - A follow-up forward-only migration or an explicit accepted-risk decision is required.

3. **Production is in a partial 2F-2a state.**
   - `payment_events_success_payment_once` exists.
   - `record_webhook_payment_event` and the other expected functions do not.
   - Do not infer migration history from the ledger. Compare objects directly and apply the compatible migration only after exact index validation.

4. **The unexpected FK conflicts with the D-013 bootstrap.**
   - The bootstrap explicitly aborts when `appointment_id` has a foreign key (`lines 163-177`).
   - The generated types expect `payment_events_appointment_id_fkey` (`src/types/supabase.ts:2831-2835`).
   - Therefore the default decision should be to **preserve the FK** and not use the bootstrap, unless a separate architectural decision proves the FK is unwanted and authorizes a forward-only removal migration.

5. **V2/V3/V4 do not fix G1 or G2.**
   - They add claim and gateway controls only.
   - V2 has no explicit transaction boundary; V3 and V4 do. Verify the migration runner’s transaction semantics before relying on V2 atomicity.
   - V4’s bridge/claim preflights can only be meaningfully evaluated after V2/V3 create the bridge.
   - The Edge v3 must not be deployed before V4 and a controlled verification.

6. **D-012 remains open.**
   - Historical `payment_events` DDL is not recoverable.
   - The D-013 bootstrap is not historical DDL and is not applied to production.
   - This plan can remediate the observed production object; it cannot establish clean-install reproducibility.

---

## 3. Remediation work items

These are the required work items. Items marked “new migration” are **not created** by this task; they require separate review, tests, authorization, and scheduling.

| ID | Work item | Type | Why | Exit condition |
|---|---|---|---|---|
| R-01 | Re-run all gates with a least-privilege audit role and retain hashes | Evidence | Current evidence used `postgres` and lacks SHA-256 | New evidence reviewed by operator and reviewer |
| R-02 | Decide whether the `appointment_id` FK is required | Decision | Bootstrap forbids it; generated types expect it | Written keep/drop decision with dependency evidence |
| R-03 | Reconcile the partial 2F-2a object state | Decision/preflight | Index exists but RPC/functions do not | Exact index definition confirmed; safe application path chosen |
| R-04 | Add `payment_events` policy cleanup | New migration | Legacy self-read and INSERT policies remain | Admin SELECT is the only authenticated SELECT; no legacy INSERT/ALL policies remain |
| R-05 | Add `service_role` ACL cleanup | New migration | `REFERENCES`, `TRIGGER`, `MAINTAIN` survive 2F-2b | `service_role` has only SELECT/INSERT on `payment_events` |
| R-06 | Apply the existing Phase 2F chain in order | Existing migrations | Closes G1 and G2 | Post-2F G1/G2 pass |
| R-07 | Apply V2/V3/V4 in order | Existing migrations | Adds claim safety and gateway uniqueness | Post-v4 G3/G4 and claim checks pass |
| R-08 | Deploy Edge v3 and run a controlled test | Operations | Edge v3 depends on V4 and Phase 2F | Edge verified; cron still suspended |
| R-09 | Separate `payments` broad-grant hardening | New migration/decision | Hotfix only removes TRUNCATE; broad INSERT/UPDATE/DELETE remain | Explicit accepted risk or hardened grants |

---

## 4. Required sequence

The sequence below is the only acceptable order for a future authorized window. It does not authorize execution now.

### Phase 0 — Freeze and evidence

1. Confirm `weekly-payouts` is suspended and will not be reactivated during the window.
2. Record branch, HEAD, migration ledger, Edge version, and cron job state.
3. Preserve encrypted evidence for `payments`, `payment_events`, `payout_logs`, claims, bookings, `mercadopago_accounts` (redacted), cron metadata, and relevant logs.
4. Record SHA-256 of every export.
5. Confirm no legacy process writes directly to `payout_claims` or `payout_claim_payments`.

### Phase 1 — Read-only validation and decisions

1. Create/use a dedicated read-only audit role, not `service_role`, `anon`, or `authenticated`.
2. Re-run G1, G2, G3, and G4 with the preflight document’s read-only transaction template.
3. Re-run G1.1–G1.5 and G2.1–G2.6 independently; do not rely on a combined result set.
4. Confirm:
   - exact `payment_events_success_payment_once` definition;
   - absence or exact definition of `payment_events_success_webhook_idx`;
   - exact FK and dependency on `appointments`;
   - exact policy and ACL inventory;
   - `supabase_migrations.schema_migrations` state.
5. Record decisions:
   - **R-02:** keep the FK (default) or approve a separate removal migration;
   - **R-03:** apply 2F-2a only if the existing index matches; otherwise prepare a forward-only index reconciliation migration;
   - **R-04/R-05:** approve policy and ACL cleanup;
   - **R-09:** accept broad `payments` grants temporarily or schedule hardening.

**Abort if any gate is not revalidated or any decision is missing.**

### Phase 2 — Existing Phase 2F chain

Do not run the bootstrap.

1. Apply `20261125090000_phase2f_payment_events_jwt_admin_policy.sql`.
   - Requires `payment_events`, `security_platform_admin()`, and RLS.
   - Creates the JWT admin SELECT policy and removes named/profile-based SELECT/ALL policies.
2. Apply the approved policy cleanup (R-04).
   - Remove `Users can view their own payment events` unless a separately approved self-read contract exists.
   - Remove `Authenticated users can insert payment events`, `Enable insert for admins`, and `Enable insert for authenticated users`.
   - Review `Service role can manage payment events`; replace it with the least-privilege policy needed for `service_role` if required.
   - The cleanup may be ordered before or after the hotfix only with explicit approval; the final state must still satisfy G1.
3. Apply `20261125100000_phase2f_payment_events_privilege_hotfix.sql`.
   - It must find exactly one exact admin SELECT policy.
   - It revokes client access and `payments` TRUNCATE.
4. Apply `20261125110000_payments_payment_gateway_id.sql`.
   - Expected no-op because production already has the column; verify type.
5. Apply `20261125120000_phase2f_payout_eligibility.sql`.
6. Apply `20261127120000_phase2f_integrity_compatibility.sql` (2F-2a).
   - First prove `payment_events_success_payment_once` matches the expected unique predicate.
   - If it does not match, stop and prepare a new reconciliation migration; do not rely on `IF NOT EXISTS`.
7. Deploy/verify the backend that calls `record_webhook_payment_event(...)`.
   - This is an operational step, not authorized here.
   - Verify the RPC exists, is `SECURITY DEFINER`, has restricted `search_path`, and is executable only by `service_role`.
   - Verify the webhook treats a non-canonical `23505` as a failure, not a benign duplicate.
8. Apply `20261128120000_phase2f_integrity_enforcement.sql` (2F-2b) only after backend verification.
9. Apply the approved `service_role` ACL cleanup (R-05).
   - Revoke `REFERENCES`, `TRIGGER`, and `MAINTAIN` from `service_role` on `payment_events`.
   - Preserve `SELECT` and `INSERT` required by the canonical/legacy path.
10. Re-run the post-Phase-2F G1/G2 checks before proceeding.

### Phase 3 — Payouts V2/V3/V4

1. Re-run gateway duplicate preflight. Expected zero rows.
2. Apply `20261130120000_payout_claim_transactional.sql` (V2).
   - Confirm the runner’s transaction behavior because the file has no explicit `BEGIN`/`COMMIT`.
   - Abort on partial failure; do not patch manually.
3. Apply `20261201120000_payout_claim_recovery_exclusivity.sql` (V3).
4. Before V4, run the bridge/claim alignment preflights:
   - payments with claim but no bridge;
   - payment claim/bridge mismatch;
   - bridge set mismatch against `payout_claims.payment_ids`.
5. Apply `20261202120000_payout_gateway_uniqueness_and_immutability.sql` (V4).
   - It creates `payments_payment_gateway_id_unique` only if absent.
   - It fails closed on a weak/invalid homonym or historical duplicates.
6. Verify:
   - unique partial gateway index;
   - claim identity and bridge triggers;
   - `service_role` has only SELECT on claim tables and RPC EXECUTE;
   - no direct DML path to claim tables.

### Phase 4 — Deployment gate

1. Deploy Edge v3 only after V2/V3/V4 are verified.
2. Run a controlled, authorized test with traceability.
3. Keep `weekly-payouts` suspended.
4. Reactivate cron only under a separate explicit authorization with monitoring and limits.

---

## 5. Verification plan

No verification SQL is executed by this plan. The future window must use the preflight document’s read-only queries and retain complete output.

### 5.1 Post-Phase-2F G1

- `payments.payment_gateway_id`, `confirmed_at`, `confirmation_source`, and `payout_eligible` exist with compatible types.
- `payout_eligible` is `NOT NULL DEFAULT false`.
- `payments_payout_eligible_guard` exists and preserves every canonical condition.
- All five expected `payments` triggers exist and are enabled.
- All expected Phase 2F functions exist with the expected signatures, ownership, volatility, and restricted `search_path` for definer functions.
- `payment_events`:
  - RLS enabled;
  - `payment_events_admin_select` exists, is permissive, is `TO authenticated`, uses exactly `public.security_platform_admin()`, and has no `WITH CHECK`;
  - no other SELECT policy applies to authenticated users;
  - no legacy INSERT policies remain;
  - `authenticated` has SELECT only;
  - `anon` and PUBLIC have no table privileges;
  - `service_role` has only SELECT and INSERT;
- `payments` has no TRUNCATE for PUBLIC, `anon`, or `authenticated`.

### 5.2 Post-Phase-2F G2

- Contract columns and PK remain intact.
- `payment_events_success_source_guard` exists and preserves the success/webhook conditions.
- `payment_events_success_payment_once` is unique, valid, ready/live, with the exact predicate.
- `payment_events_success_webhook_idx` exists and is non-unique with the exact definition.
- All three `payment_events` triggers exist and are enabled.
- No duplicate success `payment_id`.
- The unexpected FK is either explicitly accepted in the decision record or removed by an approved forward-only migration.

### 5.3 Post-v4

- G3 returns zero rows.
- G4 returns exactly one valid unique index on `public.payments` over `btrim(payment_gateway_id)` with the non-null/non-blank predicate.
- Claim tables have RLS enabled.
- `service_role` has only SELECT on `payout_claims` and `payout_claim_payments`.
- Claim identity and bridge triggers are enabled.
- No direct DML path to claims exists for client roles or `service_role`.
- `payments_payout_queue_idx` exists and the eligible queue is zero.
- Historical payments remain non-eligible; no backfill was performed.

### 5.4 Evidence and review

- SQL text and output SHA-256 retained.
- Operator and reviewer identified.
- Deviations, timeouts, retries, and manual decisions recorded.
- No secrets, tokens, connection strings, PII, or full gateway/payment identifiers in general tickets or chat.

---

## 6. Risks and abort criteria

| Risk | Impact | Control |
|---|---|---|
| D-012 historical DDL not recoverable | Clean install remains blocked | Do not claim reproducibility; keep bootstrap out of production |
| Unexpected `appointment_id` FK | Bootstrap aborts; generated types depend on it | Default to preserving it; separate decision required to remove |
| Legacy self-read policy remains | Authenticated users may read their own events | R-04 cleanup before final G1 |
| Legacy INSERT policies remain | Latent write path if privileges are re-granted | R-04 cleanup |
| `service_role` retains `REFERENCES`/`TRIGGER`/`MAINTAIN` | Excess privilege on canonical evidence | R-05 cleanup and verification |
| Partial 2F-2a state | Applying blindly may leave functions/index inconsistent | Exact object reconciliation before 2F-2a |
| V2 has no explicit transaction | Partial migration state on failure | Verify runner semantics; abort and forward-fix |
| No staging | Migration behavior not proven against production copy | High-risk window, backups, dual review |
| `payments` broad grants remain | Client write risk outside this scope | R-09 separate decision/hardening |
| Model A trusts `service_role` | Fabricated canonical evidence via RPC | Accepted residual R-15; authenticate webhook before RPC |
| Forward-only migrations | No down/rollback path | Backup, abort before writes, corrective migration only |

**Global abort rule:** if any preflight, migration, ACL, policy, trigger, index, or function check differs from the expected state, stop. Keep `weekly-payouts` suspended. Do not “fix” the difference with ad-hoc SQL.

---

## 7. Exit criteria

Production remediation is complete only when all of the following are true in an authorized environment:

1. G1 and G2 pass after Phase 2F and the approved cleanup migrations.
2. G3 is zero and G4 passes post-v4.
3. `payment_events` has one authenticated admin SELECT policy and no legacy self-read/INSERT policies.
4. `service_role` on `payment_events` has only the approved SELECT/INSERT privileges.
5. All Phase 2F functions, triggers, indexes, guards, and columns are present and verified.
6. V2/V3/V4 are applied in order and claim/gateway invariants pass.
7. The Edge v3 is deployed and a controlled test is complete.
8. `weekly-payouts` remains suspended until a separate activation authorization.
9. Evidence is retained and reviewed by two people.
10. D-012 remains explicitly open; no clean-install claim is made.

**Verdict:** **REMEDIATION PLAN READY** for review and authorization, but **production remains BLOCKED** and `weekly-payouts` remains suspended.
