-- Payouts v3.1: external payment identity uniqueness and claim immutability.
--
-- Scope:
--   1. A non-empty Mercado Pago payment id identifies at most one payments row.
--   2. Existing duplicates fail the migration safely; history is never deleted,
--      merged or rewritten automatically.
--   3. The claim -> payment bridge and the claim identity are immutable except
--      through the controlled SECURITY DEFINER RPCs.
--   4. service_role keeps SELECT and RPC EXECUTE, but loses direct DML on the
--      claim tables. The RPCs run as their owner, not as service_role.
--
-- The database is environment-scoped and this application currently stores a
-- single external provider in payment_gateway_id (Mercado Pago payment id).
-- If a second provider or account scope is introduced, replace this index with
-- a UNIQUE (provider, account_scope, external_id) design instead of weakening
-- this constraint.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Preflight: reject historical duplicates without changing any row.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_duplicate TEXT;
  v_rows INTEGER;
BEGIN
  SELECT btrim(payment_gateway_id)
  INTO v_duplicate
  FROM public.payments
  WHERE payment_gateway_id IS NOT NULL
    AND btrim(payment_gateway_id) <> ''
  GROUP BY btrim(payment_gateway_id)
  HAVING count(*) > 1
  ORDER BY count(*) DESC, btrim(payment_gateway_id)
  LIMIT 1;

  IF v_duplicate IS NOT NULL THEN
    SELECT count(*)
    INTO v_rows
    FROM public.payments
    WHERE btrim(payment_gateway_id) = v_duplicate;

    RAISE EXCEPTION 'PAYMENT_GATEWAY_ID_DUPLICATE % rows=%', v_duplicate, v_rows
      USING HINT = 'Reconcile duplicate payment rows manually; this migration never deletes or merges history.';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS payments_payment_gateway_id_unique
  ON public.payments (btrim(payment_gateway_id))
  WHERE payment_gateway_id IS NOT NULL
    AND btrim(payment_gateway_id) <> '';

-- IF NOT EXISTS alone is not an integrity check: a same-named index with a
-- weaker definition would be silently reused. Fail closed instead.
DO $$
DECLARE
  v_index_oid OID;
  v_table_oid OID;
  v_is_unique BOOLEAN;
  v_is_valid BOOLEAN;
  v_is_ready BOOLEAN;
  v_is_live BOOLEAN;
  v_indnkeyatts SMALLINT;
  v_indnatts SMALLINT;
  v_keydef TEXT;
  v_predicate TEXT;
  v_normalized_key TEXT;
  v_normalized_predicate TEXT;
  c_expected_key CONSTANT TEXT := 'btrimpayment_gateway_id';
  c_expected_predicate CONSTANT TEXT := 'payment_gateway_idisnotnullandbtrimpayment_gateway_id<>''''';
BEGIN
  SELECT
    i.oid,
    x.indrelid,
    x.indisunique,
    x.indisvalid,
    x.indisready,
    x.indislive,
    x.indnkeyatts,
    x.indnatts,
    pg_get_indexdef(i.oid, 1, true),
    pg_get_expr(x.indpred, x.indrelid)
  INTO
    v_index_oid,
    v_table_oid,
    v_is_unique,
    v_is_valid,
    v_is_ready,
    v_is_live,
    v_indnkeyatts,
    v_indnatts,
    v_keydef,
    v_predicate
  FROM pg_class i
  JOIN pg_namespace n ON n.oid = i.relnamespace
  JOIN pg_index x ON x.indexrelid = i.oid
  WHERE n.nspname = 'public'
    AND i.relname = 'payments_payment_gateway_id_unique';

  IF v_index_oid IS NULL THEN
    RAISE EXCEPTION 'PAYMENTS_GATEWAY_UNIQUE_INDEX_INVALID'
      USING HINT = 'The unique gateway index was not created; rerun v4 after resolving the conflicting definition.';
  END IF;

  v_normalized_key := lower(regexp_replace(replace(replace(COALESCE(v_keydef, ''), '::text', ''), '"', ''), '[()]', '', 'g'));
  v_normalized_key := regexp_replace(v_normalized_key, '[[:space:]]+', '', 'g');
  v_normalized_predicate := lower(regexp_replace(replace(replace(COALESCE(v_predicate, ''), '::text', ''), '"', ''), '[()]', '', 'g'));
  v_normalized_predicate := regexp_replace(v_normalized_predicate, '[[:space:]]+', '', 'g');

  IF v_table_oid IS DISTINCT FROM 'public.payments'::regclass
     OR NOT COALESCE(v_is_unique, false)
     OR NOT COALESCE(v_is_valid, false)
     OR NOT COALESCE(v_is_ready, false)
     OR NOT COALESCE(v_is_live, false)
     OR COALESCE(v_indnkeyatts, 0) <> 1
     OR COALESCE(v_indnatts, 0) <> 1
     OR v_normalized_key IS DISTINCT FROM c_expected_key
     OR v_normalized_predicate IS DISTINCT FROM c_expected_predicate THEN
    RAISE EXCEPTION 'PAYMENTS_GATEWAY_UNIQUE_INDEX_INVALID'
      USING HINT = 'Drop or rename the conflicting index and rerun v4; the migration never weakens external identity uniqueness.';
  END IF;
END;
$$;

COMMENT ON INDEX public.payments_payment_gateway_id_unique IS
  'One non-empty Mercado Pago payment id per payments row; null/blank ids remain allowed for legacy rows.';

-- ---------------------------------------------------------------------------
-- 2. Preflight: bridge and claim identity must already be aligned.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_bad_payment UUID;
  v_bad_claim UUID;
BEGIN
  SELECT p.id
  INTO v_bad_payment
  FROM public.payments p
  LEFT JOIN public.payout_claim_payments b ON b.payment_id = p.id
  WHERE p.payout_claim_id IS NOT NULL
    AND b.payment_id IS NULL
  LIMIT 1;

  IF v_bad_payment IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_PAYMENT_WITHOUT_BRIDGE %', v_bad_payment;
  END IF;

  SELECT p.id
  INTO v_bad_payment
  FROM public.payments p
  JOIN public.payout_claim_payments b ON b.payment_id = p.id
  WHERE p.payout_claim_id IS DISTINCT FROM b.payout_claim_id
  LIMIT 1;

  IF v_bad_payment IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_PAYMENT_CLAIM_MISMATCH %', v_bad_payment;
  END IF;

  SELECT c.execution_id
  INTO v_bad_claim
  FROM public.payout_claims c
  WHERE (
    SELECT array_agg(b.payment_id ORDER BY b.payment_id)
    FROM public.payout_claim_payments b
    WHERE b.payout_claim_id = c.execution_id
  ) IS DISTINCT FROM (
    SELECT array_agg(pid ORDER BY pid)
    FROM unnest(c.payment_ids) AS pid
  )
  LIMIT 1;

  IF v_bad_claim IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_CLAIM_BRIDGE_SET_MISMATCH %', v_bad_claim;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Immutable bridge. Insert is allowed only for an unlinked payment; updates
--    and deletes are rejected. Corrective work must use a controlled migration
--    that temporarily disables the trigger.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.zz_protect_payout_claim_payment_bridge()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_payment_claim_id UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PAYOUT_CLAIM_BRIDGE_DELETE_FORBIDDEN';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'PAYOUT_CLAIM_BRIDGE_UPDATE_FORBIDDEN';
  END IF;

  SELECT p.payout_claim_id
  INTO v_payment_claim_id
  FROM public.payments p
  WHERE p.id = NEW.payment_id;

  IF v_payment_claim_id IS NOT NULL
     AND v_payment_claim_id <> NEW.payout_claim_id THEN
    RAISE EXCEPTION 'PAYOUT_PAYMENT_ALREADY_LINKED';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.zz_protect_payout_claim_payment_bridge() IS
  'Keeps payout_claim_payments append-only; corrective changes require a controlled migration.';

DROP TRIGGER IF EXISTS zz_protect_payout_claim_payment_bridge ON public.payout_claim_payments;
CREATE TRIGGER zz_protect_payout_claim_payment_bridge
  BEFORE INSERT OR UPDATE OR DELETE ON public.payout_claim_payments
  FOR EACH ROW EXECUTE FUNCTION public.zz_protect_payout_claim_payment_bridge();

-- ---------------------------------------------------------------------------
-- 4. Immutable claim identity. Lifecycle columns remain writable by the RPCs.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.zz_protect_payout_claim_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PAYOUT_CLAIM_DELETE_FORBIDDEN';
  END IF;

  IF NEW.execution_id IS DISTINCT FROM OLD.execution_id
     OR NEW.claim_key IS DISTINCT FROM OLD.claim_key
     OR NEW.lawyer_id IS DISTINCT FROM OLD.lawyer_id
     OR NEW.payment_ids IS DISTINCT FROM OLD.payment_ids
     OR NEW.total_amount IS DISTINCT FROM OLD.total_amount
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'PAYOUT_CLAIM_IDENTITY_IMMUTABLE';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.zz_protect_payout_claim_identity() IS
  'Claim identity is immutable; status/provider lifecycle fields remain RPC-controlled.';

DROP TRIGGER IF EXISTS zz_protect_payout_claim_identity ON public.payout_claims;
CREATE TRIGGER zz_protect_payout_claim_identity
  BEFORE UPDATE OR DELETE ON public.payout_claims
  FOR EACH ROW EXECUTE FUNCTION public.zz_protect_payout_claim_identity();

-- ---------------------------------------------------------------------------
-- 5. Least privilege. service_role can read and execute RPCs, but cannot write
--    the claim tables directly. SECURITY DEFINER RPCs keep working as owner.
-- ---------------------------------------------------------------------------

GRANT USAGE ON SCHEMA public TO service_role;

REVOKE ALL ON TABLE public.payout_claims
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.payout_claims TO service_role;

REVOKE ALL ON TABLE public.payout_claim_payments
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.payout_claim_payments TO service_role;

COMMIT;
