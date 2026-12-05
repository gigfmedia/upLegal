-- Payout claim recovery and payment exclusivity.
--
-- Corrects the v2 claim design:
--   1. A deterministic claim_key identifies the exact payout request.
--   2. payout_claim_payments makes a payment belong to at most one claim in DB.
--   3. Claimed and stale provider_pending claims are recoverable.
--   4. begin/finalize require claim ownership, not only execution_id.
--   5. finalize rejects NULL statuses, missing provider references and partial
--      payment updates.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Durable claim identity and provider ownership.
-- ---------------------------------------------------------------------------

ALTER TABLE public.payout_claims
  ADD COLUMN IF NOT EXISTS claim_key TEXT,
  ADD COLUMN IF NOT EXISTS provider_owner UUID;

UPDATE public.payout_claims
SET claim_key = 'legacy:' || execution_id::text
WHERE claim_key IS NULL;

DO $$
DECLARE
  v_orphan UUID;
BEGIN
  SELECT pid
  INTO v_orphan
  FROM public.payout_claims c
  CROSS JOIN LATERAL unnest(c.payment_ids) AS pid
  LEFT JOIN public.payments p ON p.id = pid
  WHERE p.id IS NULL
  LIMIT 1;

  IF v_orphan IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_CLAIM_ORPHAN_PAYMENT %', v_orphan;
  END IF;
END;
$$;

ALTER TABLE public.payout_claims
  ALTER COLUMN claim_key SET NOT NULL;

ALTER TABLE public.payout_claims
  DROP CONSTRAINT IF EXISTS payout_claims_claim_key_key;

ALTER TABLE public.payout_claims
  ADD CONSTRAINT payout_claims_claim_key_key UNIQUE (claim_key);

-- ---------------------------------------------------------------------------
-- 2. Payment-to-claim bridge. UNIQUE(payment_id) is the database-level
--    exclusivity guarantee; a payment can never be claimed twice.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.payout_claim_payments (
  payout_claim_id UUID NOT NULL
    REFERENCES public.payout_claims(execution_id) ON DELETE RESTRICT,
  payment_id UUID NOT NULL
    REFERENCES public.payments(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (payout_claim_id, payment_id),
  UNIQUE (payment_id)
);

ALTER TABLE public.payout_claim_payments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.payout_claim_payments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.payout_claim_payments TO service_role;

-- Backfill the bridge from the v2 payment_ids array. The unique payment_id
-- constraint intentionally fails if legacy data already double-claimed a row.
INSERT INTO public.payout_claim_payments (payout_claim_id, payment_id)
SELECT c.execution_id, pid
FROM public.payout_claims c
CROSS JOIN LATERAL unnest(c.payment_ids) AS pid
ON CONFLICT (payout_claim_id, payment_id) DO NOTHING;

DO $$
DECLARE
  v_bad_payment UUID;
  v_bad_claim UUID;
BEGIN
  SELECT p.id
  INTO v_bad_payment
  FROM public.payments p
  JOIN public.payout_claim_payments b ON b.payment_id = p.id
  WHERE p.payout_claim_id IS NOT NULL
    AND p.payout_claim_id <> b.payout_claim_id
  LIMIT 1;

  IF v_bad_payment IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_PAYMENT_CLAIM_MISMATCH %', v_bad_payment;
  END IF;

  SELECT c.execution_id
  INTO v_bad_claim
  FROM public.payout_claims c
  WHERE (
    SELECT count(*)
    FROM public.payout_claim_payments b
    WHERE b.payout_claim_id = c.execution_id
  ) <> cardinality(c.payment_ids)
  LIMIT 1;

  IF v_bad_claim IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_CLAIM_BRIDGE_BACKFILL_MISMATCH %', v_bad_claim;
  END IF;
END;
$$;

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_payout_claim_id_fkey;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_payout_claim_id_fkey
    FOREIGN KEY (payout_claim_id)
    REFERENCES public.payout_claims(execution_id)
    ON DELETE RESTRICT
    DEFERRABLE INITIALLY DEFERRED;

-- A claimed payment may move forward through its lifecycle, but it can never be
-- unlinked or returned to pending. That prevents a second payout from reusing it.
CREATE OR REPLACE FUNCTION public.zz_protect_payout_claim_payment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.payout_claim_id IS NOT NULL THEN
    IF NEW.payout_claim_id IS DISTINCT FROM OLD.payout_claim_id THEN
      RAISE EXCEPTION 'PAYOUT_CLAIM_PAYMENT_ASSOCIATION_IMMUTABLE';
    END IF;

    IF NEW.payout_status = 'pending' AND OLD.payout_status <> 'pending' THEN
      RAISE EXCEPTION 'PAYOUT_CLAIM_PAYMENT_CANNOT_RETURN_TO_PENDING';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.zz_protect_payout_claim_payment() IS
  'Keeps payout_claim_payments and payments.payout_claim_id permanently aligned.';

DROP TRIGGER IF EXISTS zz_protect_payout_claim_payment ON public.payments;
CREATE TRIGGER zz_protect_payout_claim_payment
  BEFORE UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.zz_protect_payout_claim_payment();

-- Link legacy payments only after the FK and trigger exist. This keeps the
-- migration transactional without a later ALTER TABLE blocked by pending
-- trigger events from this UPDATE.
UPDATE public.payments p
SET payout_claim_id = b.payout_claim_id
FROM public.payout_claim_payments b
WHERE b.payment_id = p.id
  AND p.payout_claim_id IS NULL;

-- ---------------------------------------------------------------------------
-- 3. Canonical claim key. The Edge computes the same string before the RPC.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.build_payout_claim_key(
  p_lawyer_id UUID,
  p_currency TEXT,
  p_payment_ids UUID[],
  p_payment_amounts BIGINT[]
) RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT
    'v1|lawyer=' || lower(p_lawyer_id::text) ||
    '|currency=' || upper(p_currency) ||
    '|payments=' || COALESCE(
      string_agg(
        lower(p_payment_ids[i]::text) || ':' || p_payment_amounts[i]::text,
        ',' ORDER BY lower(p_payment_ids[i]::text)
      ),
      ''
    )
  FROM generate_subscripts(p_payment_ids, 1) AS i;
$$;

REVOKE ALL ON FUNCTION public.build_payout_claim_key(UUID, TEXT, UUID[], BIGINT[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.build_payout_claim_key(UUID, TEXT, UUID[], BIGINT[])
  TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Replace v2 RPCs. Dropping the old signatures prevents bypassing the new
--    ownership and exclusivity checks.
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.claim_payout_batch(UUID, UUID, UUID[]);
DROP FUNCTION IF EXISTS public.begin_payout_transfer(UUID, TEXT);
DROP FUNCTION IF EXISTS public.finalize_payout_claim(UUID, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.claim_payout_batch(
  p_claim_key TEXT,
  p_execution_id UUID,
  p_lawyer_id UUID,
  p_payment_ids UUID[],
  p_payment_amounts BIGINT[],
  p_currency TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.payout_claims%ROWTYPE;
  v_expected_key TEXT;
  v_count INTEGER;
  v_total BIGINT;
  v_currency TEXT;
  v_currency_max TEXT;
  v_valid_amounts BOOLEAN;
  v_ids UUID[];
  v_payments JSONB;
  v_updated INTEGER;
BEGIN
  IF p_claim_key IS NULL
     OR p_claim_key = ''
     OR p_execution_id IS NULL
     OR p_lawyer_id IS NULL
     OR p_payment_ids IS NULL
     OR p_payment_amounts IS NULL
     OR p_currency IS NULL
     OR p_currency = ''
     OR cardinality(p_payment_ids) = 0
     OR cardinality(p_payment_ids) <> cardinality(p_payment_amounts) THEN
    RETURN jsonb_build_object('status', 'not_claimed', 'reason', 'INVALID_CLAIM_INPUT');
  END IF;

  IF EXISTS (SELECT 1 FROM unnest(p_payment_ids) AS id WHERE id IS NULL)
     OR EXISTS (
       SELECT 1
       FROM unnest(p_payment_amounts) AS amount
       WHERE amount IS NULL OR amount <= 0 OR amount > 2147483647
     ) THEN
    RETURN jsonb_build_object('status', 'not_claimed', 'reason', 'INVALID_CLAIM_INPUT');
  END IF;

  IF (SELECT count(*) FROM unnest(p_payment_ids) AS id)
     <> (SELECT count(DISTINCT id) FROM unnest(p_payment_ids) AS id) THEN
    RETURN jsonb_build_object('status', 'not_claimed', 'reason', 'DUPLICATE_PAYMENT');
  END IF;

  v_expected_key := public.build_payout_claim_key(
    p_lawyer_id,
    p_currency,
    p_payment_ids,
    p_payment_amounts
  );

  IF v_expected_key IS DISTINCT FROM p_claim_key THEN
    RETURN jsonb_build_object('status', 'not_claimed', 'reason', 'CLAIM_KEY_MISMATCH');
  END IF;

  -- Serialize the same identity and overlapping payment sets before locking rows.
  PERFORM pg_advisory_xact_lock(hashtext('payout_claim:' || p_claim_key)::bigint);
  PERFORM pg_advisory_xact_lock(hashtext('payout_execution:' || p_execution_id::text)::bigint);
  PERFORM pg_advisory_xact_lock(hashtext('payout_payment:' || id::text)::bigint)
  FROM (SELECT DISTINCT id FROM unnest(p_payment_ids) AS id ORDER BY id) AS locked_ids;

  SELECT * INTO v_existing
  FROM public.payout_claims
  WHERE claim_key = p_claim_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.lawyer_id <> p_lawyer_id
       OR v_existing.currency <> p_currency THEN
      RETURN jsonb_build_object('status', 'not_claimed', 'reason', 'CLAIM_KEY_CONFLICT');
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'lawyer_id', p.lawyer_id,
      'lawyer_amount', p.lawyer_amount,
      'currency', p.currency
    ) ORDER BY p.id), '[]'::jsonb)
    INTO v_payments
    FROM public.payout_claim_payments b
    JOIN public.payments p ON p.id = b.payment_id
    WHERE b.payout_claim_id = v_existing.execution_id;

    RETURN jsonb_build_object(
      'status', CASE WHEN v_existing.status = 'claimed' THEN 'claimed' ELSE 'existing' END,
      'claim_status', v_existing.status,
      'claim_key', v_existing.claim_key,
      'execution_id', v_existing.execution_id,
      'payment_ids', to_jsonb(v_existing.payment_ids),
      'total_amount', v_existing.total_amount,
      'currency', v_existing.currency,
      'idempotency_key', v_existing.idempotency_key,
      'provider_reference', v_existing.provider_reference,
      'error_code', v_existing.error_code,
      'payments', v_payments
    );
  END IF;

  SELECT * INTO v_existing
  FROM public.payout_claims
  WHERE execution_id = p_execution_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.claim_key IS DISTINCT FROM p_claim_key THEN
      RETURN jsonb_build_object('status', 'not_claimed', 'reason', 'EXECUTION_ID_CONFLICT');
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'lawyer_id', p.lawyer_id,
      'lawyer_amount', p.lawyer_amount,
      'currency', p.currency
    ) ORDER BY p.id), '[]'::jsonb)
    INTO v_payments
    FROM public.payout_claim_payments b
    JOIN public.payments p ON p.id = b.payment_id
    WHERE b.payout_claim_id = v_existing.execution_id;

    RETURN jsonb_build_object(
      'status', CASE WHEN v_existing.status = 'claimed' THEN 'claimed' ELSE 'existing' END,
      'claim_status', v_existing.status,
      'claim_key', v_existing.claim_key,
      'execution_id', v_existing.execution_id,
      'payment_ids', to_jsonb(v_existing.payment_ids),
      'total_amount', v_existing.total_amount,
      'currency', v_existing.currency,
      'idempotency_key', v_existing.idempotency_key,
      'provider_reference', v_existing.provider_reference,
      'error_code', v_existing.error_code,
      'payments', v_payments
    );
  END IF;

  WITH requested AS (
    SELECT id, amount
    FROM unnest(p_payment_ids, p_payment_amounts) AS t(id, amount)
  ),
  locked AS (
    SELECT p.id, p.lawyer_id, p.lawyer_amount, p.currency
    FROM public.payments p
    JOIN requested r ON r.id = p.id
    WHERE p.lawyer_id = p_lawyer_id
      AND p.status = 'succeeded'
      AND p.payout_status = 'pending'
      AND p.payout_claim_id IS NULL
      AND p.payout_eligible IS TRUE
      AND p.confirmation_source = 'mercadopago_webhook'
      AND p.confirmed_at IS NOT NULL
      AND p.payment_gateway_id IS NOT NULL
      AND p.payment_gateway_id <> ''
      AND p.currency = p_currency
      AND p.lawyer_amount = r.amount
      AND NOT EXISTS (
        SELECT 1
        FROM public.payout_claim_payments b
        WHERE b.payment_id = p.id
      )
    ORDER BY p.id
    FOR UPDATE OF p
  ),
  aggregated AS (
    SELECT
      count(*)::integer AS count,
      COALESCE(sum(lawyer_amount), 0)::bigint AS total,
      min(currency) AS currency,
      max(currency) AS currency_max,
      COALESCE(bool_and(lawyer_amount IS NOT NULL AND lawyer_amount > 0), false) AS valid_amounts,
      array_agg(id ORDER BY id) AS ids,
      jsonb_agg(jsonb_build_object(
        'id', id,
        'lawyer_id', lawyer_id,
        'lawyer_amount', lawyer_amount,
        'currency', currency
      ) ORDER BY id) AS payments
    FROM locked
  )
  SELECT count, total, currency, currency_max, valid_amounts, ids, payments
  INTO v_count, v_total, v_currency, v_currency_max, v_valid_amounts, v_ids, v_payments
  FROM aggregated;

  IF v_count = 0 THEN
    RETURN jsonb_build_object('status', 'not_claimed', 'reason', 'NO_ELIGIBLE_PAYMENTS');
  END IF;

  IF v_count <> cardinality(p_payment_ids) THEN
    RETURN jsonb_build_object('status', 'not_claimed', 'reason', 'PAYMENTS_NOT_CLAIMABLE');
  END IF;

  IF v_currency IS DISTINCT FROM v_currency_max OR v_currency IS DISTINCT FROM p_currency THEN
    RAISE EXCEPTION 'CLAIM_INCONSISTENT_CURRENCY';
  END IF;

  IF NOT v_valid_amounts THEN
    RAISE EXCEPTION 'CLAIM_INVALID_AMOUNT';
  END IF;

  IF v_total <= 0 OR v_total > 2147483647 THEN
    RAISE EXCEPTION 'CLAIM_AMOUNT_RANGE';
  END IF;

  INSERT INTO public.payout_claims (
    execution_id,
    claim_key,
    lawyer_id,
    status,
    total_amount,
    currency,
    payment_ids
  ) VALUES (
    p_execution_id,
    p_claim_key,
    p_lawyer_id,
    'claimed',
    v_total::integer,
    v_currency,
    v_ids
  );

  INSERT INTO public.payout_claim_payments (payout_claim_id, payment_id)
  SELECT p_execution_id, id
  FROM unnest(v_ids) AS id;

  UPDATE public.payments
  SET payout_status = 'processing',
      payout_error = NULL,
      payout_claim_id = p_execution_id
  WHERE id = ANY(v_ids)
    AND payout_status = 'pending'
    AND payout_claim_id IS NULL;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'CLAIM_UPDATE_COUNT_MISMATCH';
  END IF;

  RETURN jsonb_build_object(
    'status', 'claimed',
    'claim_status', 'claimed',
    'claim_key', p_claim_key,
    'execution_id', p_execution_id,
    'payment_ids', to_jsonb(v_ids),
    'total_amount', v_total,
    'currency', v_currency,
    'payments', v_payments
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.begin_payout_transfer(
  p_execution_id UUID,
  p_claim_key TEXT,
  p_lawyer_id UUID,
  p_worker_id UUID,
  p_idempotency_key TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_claim public.payout_claims%ROWTYPE;
BEGIN
  IF p_execution_id IS NULL
     OR p_claim_key IS NULL
     OR p_claim_key = ''
     OR p_lawyer_id IS NULL
     OR p_worker_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_claimed', 'reason', 'INVALID_BEGIN_INPUT');
  END IF;

  SELECT * INTO v_claim
  FROM public.payout_claims
  WHERE execution_id = p_execution_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_claim.claim_key <> p_claim_key
     OR v_claim.lawyer_id <> p_lawyer_id THEN
    RETURN jsonb_build_object(
      'status', 'not_authorized',
      'reason', 'CLAIM_OWNERSHIP_MISMATCH',
      'execution_id', v_claim.execution_id
    );
  END IF;

  IF v_claim.status = 'completed' THEN
    RETURN jsonb_build_object(
      'status', 'completed',
      'claim_status', v_claim.status,
      'execution_id', v_claim.execution_id,
      'provider_reference', v_claim.provider_reference
    );
  END IF;

  IF v_claim.status = 'reconciliation_required' THEN
    RETURN jsonb_build_object(
      'status', 'reconciliation_required',
      'claim_status', v_claim.status,
      'execution_id', v_claim.execution_id,
      'provider_reference', v_claim.provider_reference,
      'error_code', v_claim.error_code
    );
  END IF;

  IF v_claim.status = 'failed' THEN
    RETURN jsonb_build_object(
      'status', 'failed',
      'claim_status', v_claim.status,
      'execution_id', v_claim.execution_id,
      'error_code', v_claim.error_code
    );
  END IF;

  IF v_claim.status = 'provider_pending' THEN
    IF v_claim.provider_owner = p_worker_id THEN
      RETURN jsonb_build_object(
        'status', 'already_pending',
        'claim_status', v_claim.status,
        'execution_id', v_claim.execution_id,
        'owned_by_caller', true,
        'total_amount', v_claim.total_amount,
        'currency', v_claim.currency,
        'payment_ids', to_jsonb(v_claim.payment_ids),
        'idempotency_key', v_claim.idempotency_key
      );
    END IF;

    RETURN jsonb_build_object(
      'status', 'locked',
      'claim_status', v_claim.status,
      'execution_id', v_claim.execution_id,
      'owned_by_caller', false
    );
  END IF;

  IF v_claim.status <> 'claimed' THEN
    RETURN jsonb_build_object(
      'status', 'not_claimed',
      'claim_status', v_claim.status,
      'execution_id', v_claim.execution_id
    );
  END IF;

  UPDATE public.payout_claims
  SET status = 'provider_pending',
      provider_owner = p_worker_id,
      idempotency_key = COALESCE(p_idempotency_key, idempotency_key),
      provider_pending_at = now(),
      updated_at = now()
  WHERE execution_id = p_execution_id;

  RETURN jsonb_build_object(
    'status', 'provider_pending',
    'claim_status', 'provider_pending',
    'execution_id', p_execution_id,
    'owned_by_caller', true,
    'total_amount', v_claim.total_amount,
    'currency', v_claim.currency,
    'payment_ids', to_jsonb(v_claim.payment_ids),
    'idempotency_key', COALESCE(p_idempotency_key, v_claim.idempotency_key)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_payout_claim(
  p_execution_id UUID,
  p_claim_key TEXT,
  p_lawyer_id UUID,
  p_status TEXT,
  p_provider_reference TEXT,
  p_error_code TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_claim public.payout_claims%ROWTYPE;
  v_expected INTEGER;
  v_updated INTEGER;
  v_provider_reference TEXT;
BEGIN
  IF p_execution_id IS NULL
     OR p_claim_key IS NULL
     OR p_claim_key = ''
     OR p_lawyer_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_finalized', 'reason', 'INVALID_FINALIZE_INPUT');
  END IF;

  SELECT * INTO v_claim
  FROM public.payout_claims
  WHERE execution_id = p_execution_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_claim.claim_key <> p_claim_key
     OR v_claim.lawyer_id <> p_lawyer_id THEN
    RETURN jsonb_build_object(
      'status', 'not_authorized',
      'reason', 'CLAIM_OWNERSHIP_MISMATCH',
      'execution_id', v_claim.execution_id
    );
  END IF;

  IF p_status IS NULL OR p_status NOT IN ('completed', 'reconciliation_required', 'failed') THEN
    RETURN jsonb_build_object(
      'status', 'not_finalized',
      'reason', 'INVALID_FINAL_STATUS',
      'execution_id', v_claim.execution_id
    );
  END IF;

  IF v_claim.status = 'completed' THEN
    RETURN jsonb_build_object(
      'status', 'completed',
      'claim_status', v_claim.status,
      'execution_id', v_claim.execution_id,
      'provider_reference', v_claim.provider_reference
    );
  END IF;

  IF v_claim.status = 'reconciliation_required' THEN
    RETURN jsonb_build_object(
      'status', 'reconciliation_required',
      'claim_status', v_claim.status,
      'execution_id', v_claim.execution_id,
      'provider_reference', v_claim.provider_reference,
      'error_code', v_claim.error_code
    );
  END IF;

  IF v_claim.status = 'failed' THEN
    RETURN jsonb_build_object(
      'status', 'failed',
      'claim_status', v_claim.status,
      'execution_id', v_claim.execution_id,
      'error_code', v_claim.error_code
    );
  END IF;

  v_provider_reference := NULLIF(trim(p_provider_reference), '');

  IF p_status = 'completed' AND v_provider_reference IS NULL THEN
    RETURN jsonb_build_object(
      'status', 'not_finalized',
      'reason', 'MISSING_PROVIDER_REFERENCE',
      'execution_id', v_claim.execution_id
    );
  END IF;

  IF p_status = 'completed' AND v_claim.status <> 'provider_pending' THEN
    RETURN jsonb_build_object(
      'status', 'not_finalized',
      'reason', 'INVALID_TRANSITION',
      'execution_id', v_claim.execution_id
    );
  END IF;

  SELECT count(*)::integer
  INTO v_expected
  FROM public.payout_claim_payments
  WHERE payout_claim_id = p_execution_id;

  IF v_expected = 0 OR v_expected <> cardinality(v_claim.payment_ids) THEN
    RAISE EXCEPTION 'PAYOUT_CLAIM_BRIDGE_MISMATCH';
  END IF;

  IF p_status = 'completed' THEN
    UPDATE public.payments p
    SET payout_status = 'completed',
        payout_date = now(),
        payout_reference = v_provider_reference,
        payout_error = NULL
    FROM public.payout_claim_payments b
    WHERE b.payout_claim_id = p_execution_id
      AND b.payment_id = p.id
      AND p.lawyer_id = v_claim.lawyer_id
      AND p.payout_status = 'processing';

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> v_expected THEN
      RAISE EXCEPTION 'PAYOUT_CLAIM_COUNT_MISMATCH';
    END IF;

    INSERT INTO public.payout_logs (
      lawyer_user_id,
      total_amount,
      payment_ids,
      status,
      reference,
      error,
      metadata,
      claim_execution_id
    ) VALUES (
      v_claim.lawyer_id,
      v_claim.total_amount,
      v_claim.payment_ids::text[],
      'completed',
      v_provider_reference,
      NULL,
      jsonb_build_object(
        'provider', 'mercadopago',
        'provider_reference', v_provider_reference,
        'idempotency_key', v_claim.idempotency_key
      ),
      p_execution_id
    )
    ON CONFLICT (claim_execution_id) DO NOTHING;

    UPDATE public.payout_claims
    SET status = 'completed',
        provider_reference = v_provider_reference,
        error_code = NULL,
        completed_at = now(),
        updated_at = now()
    WHERE execution_id = p_execution_id;

    RETURN jsonb_build_object(
      'status', 'completed',
      'claim_status', 'completed',
      'execution_id', p_execution_id,
      'provider_reference', v_provider_reference,
      'idempotency_key', v_claim.idempotency_key
    );
  END IF;

  IF p_status = 'reconciliation_required' THEN
    UPDATE public.payments p
    SET payout_error = p_error_code,
        payout_reference = COALESCE(v_provider_reference, v_claim.idempotency_key)
    FROM public.payout_claim_payments b
    WHERE b.payout_claim_id = p_execution_id
      AND b.payment_id = p.id
      AND p.lawyer_id = v_claim.lawyer_id
      AND p.payout_status = 'processing';

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> v_expected THEN
      RAISE EXCEPTION 'PAYOUT_CLAIM_COUNT_MISMATCH';
    END IF;

    INSERT INTO public.payout_logs (
      lawyer_user_id,
      total_amount,
      payment_ids,
      status,
      reference,
      error,
      metadata,
      claim_execution_id
    ) VALUES (
      v_claim.lawyer_id,
      v_claim.total_amount,
      v_claim.payment_ids::text[],
      'reconciliation_required',
      v_provider_reference,
      p_error_code,
      jsonb_build_object(
        'provider', 'mercadopago',
        'provider_reference', v_provider_reference,
        'idempotency_key', v_claim.idempotency_key
      ),
      p_execution_id
    )
    ON CONFLICT (claim_execution_id) DO NOTHING;

    UPDATE public.payout_claims
    SET status = 'reconciliation_required',
        provider_reference = v_provider_reference,
        error_code = p_error_code,
        updated_at = now()
    WHERE execution_id = p_execution_id;

    RETURN jsonb_build_object(
      'status', 'reconciliation_required',
      'claim_status', 'reconciliation_required',
      'execution_id', p_execution_id,
      'provider_reference', v_provider_reference,
      'error_code', p_error_code,
      'idempotency_key', v_claim.idempotency_key
    );
  END IF;

  UPDATE public.payments p
  SET payout_status = 'error',
      payout_error = p_error_code,
      payout_reference = COALESCE(v_provider_reference, v_claim.idempotency_key)
  FROM public.payout_claim_payments b
  WHERE b.payout_claim_id = p_execution_id
    AND b.payment_id = p.id
    AND p.lawyer_id = v_claim.lawyer_id
    AND p.payout_status = 'processing';

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated <> v_expected THEN
    RAISE EXCEPTION 'PAYOUT_CLAIM_COUNT_MISMATCH';
  END IF;

  INSERT INTO public.payout_logs (
    lawyer_user_id,
    total_amount,
    payment_ids,
    status,
    reference,
    error,
    metadata,
    claim_execution_id
  ) VALUES (
    v_claim.lawyer_id,
    v_claim.total_amount,
    v_claim.payment_ids::text[],
    'failed',
    v_provider_reference,
    p_error_code,
    jsonb_build_object(
      'provider', 'mercadopago',
      'provider_reference', v_provider_reference,
      'idempotency_key', v_claim.idempotency_key
    ),
    p_execution_id
  )
  ON CONFLICT (claim_execution_id) DO NOTHING;

  UPDATE public.payout_claims
  SET status = 'failed',
      provider_reference = v_provider_reference,
      error_code = p_error_code,
      failed_at = now(),
      updated_at = now()
  WHERE execution_id = p_execution_id;

  RETURN jsonb_build_object(
    'status', 'failed',
    'claim_status', 'failed',
    'execution_id', p_execution_id,
    'provider_reference', v_provider_reference,
    'error_code', p_error_code,
    'idempotency_key', v_claim.idempotency_key
  );
END;
$$;

-- Recover lost claim responses and stale provider_pending claims. Stale provider
-- attempts are moved to reconciliation_required without calling the provider.
CREATE OR REPLACE FUNCTION public.recover_payout_claims(
  p_worker_id UUID
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_claim public.payout_claims%ROWTYPE;
  v_claims JSONB := '[]'::jsonb;
  v_payments JSONB;
  v_expected INTEGER;
  v_updated INTEGER;
BEGIN
  IF p_worker_id IS NULL THEN
    RETURN jsonb_build_object('claims', '[]'::jsonb);
  END IF;

  FOR v_claim IN
    SELECT *
    FROM public.payout_claims
    WHERE status IN ('claimed', 'provider_pending')
    ORDER BY created_at, execution_id
    FOR UPDATE SKIP LOCKED
  LOOP
    IF v_claim.status = 'provider_pending'
       AND COALESCE(v_claim.provider_pending_at, v_claim.updated_at)
           < now() - interval '5 minutes' THEN
      SELECT count(*)::integer
      INTO v_expected
      FROM public.payout_claim_payments
      WHERE payout_claim_id = v_claim.execution_id;

      IF v_expected = 0 OR v_expected <> cardinality(v_claim.payment_ids) THEN
        RAISE EXCEPTION 'PAYOUT_CLAIM_BRIDGE_MISMATCH';
      END IF;

      UPDATE public.payments p
      SET payout_error = 'PROVIDER_PENDING_STALE',
          payout_reference = COALESCE(v_claim.provider_reference, v_claim.idempotency_key)
      FROM public.payout_claim_payments b
      WHERE b.payout_claim_id = v_claim.execution_id
        AND b.payment_id = p.id
        AND p.lawyer_id = v_claim.lawyer_id
        AND p.payout_status = 'processing';

      GET DIAGNOSTICS v_updated = ROW_COUNT;

      IF v_updated <> v_expected THEN
        RAISE EXCEPTION 'PAYOUT_CLAIM_COUNT_MISMATCH';
      END IF;

      INSERT INTO public.payout_logs (
        lawyer_user_id,
        total_amount,
        payment_ids,
        status,
        reference,
        error,
        metadata,
        claim_execution_id
      ) VALUES (
        v_claim.lawyer_id,
        v_claim.total_amount,
        v_claim.payment_ids::text[],
        'reconciliation_required',
        v_claim.provider_reference,
        'PROVIDER_PENDING_STALE',
        jsonb_build_object(
          'provider', 'mercadopago',
          'provider_reference', v_claim.provider_reference,
          'idempotency_key', v_claim.idempotency_key,
          'recovered_by', p_worker_id
        ),
        v_claim.execution_id
      )
      ON CONFLICT (claim_execution_id) DO NOTHING;

      UPDATE public.payout_claims
      SET status = 'reconciliation_required',
          error_code = 'PROVIDER_PENDING_STALE',
          updated_at = now()
      WHERE execution_id = v_claim.execution_id;

      v_claim.status := 'reconciliation_required';
      v_claim.error_code := 'PROVIDER_PENDING_STALE';
    END IF;

    IF v_claim.status = 'provider_pending' THEN
      CONTINUE;
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'lawyer_id', p.lawyer_id,
      'lawyer_amount', p.lawyer_amount,
      'currency', p.currency
    ) ORDER BY p.id), '[]'::jsonb)
    INTO v_payments
    FROM public.payout_claim_payments b
    JOIN public.payments p ON p.id = b.payment_id
    WHERE b.payout_claim_id = v_claim.execution_id;

    v_claims := v_claims || jsonb_build_array(jsonb_build_object(
      'execution_id', v_claim.execution_id,
      'claim_key', v_claim.claim_key,
      'lawyer_id', v_claim.lawyer_id,
      'status', v_claim.status,
      'total_amount', v_claim.total_amount,
      'currency', v_claim.currency,
      'payment_ids', to_jsonb(v_claim.payment_ids),
      'payments', v_payments,
      'provider_reference', v_claim.provider_reference,
      'error_code', v_claim.error_code
    ));
  END LOOP;

  RETURN jsonb_build_object('claims', v_claims);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_payout_batch(TEXT, UUID, UUID, UUID[], BIGINT[], TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_payout_transfer(UUID, TEXT, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_payout_claim(UUID, TEXT, UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.recover_payout_claims(UUID)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_payout_batch(TEXT, UUID, UUID, UUID[], BIGINT[], TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_payout_transfer(UUID, TEXT, UUID, UUID, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_payout_claim(UUID, TEXT, UUID, TEXT, TEXT, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.recover_payout_claims(UUID)
  TO service_role;

COMMIT;
