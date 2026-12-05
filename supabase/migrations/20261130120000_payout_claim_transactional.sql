-- Transactional payout claims.
--
-- The Edge function must never treat a direct payments UPDATE as proof that it
-- owns a payout. This migration records the durable claim before any provider
-- call and keeps claim, payment and log transitions atomic.

CREATE TABLE IF NOT EXISTS public.payout_claims (
  execution_id UUID PRIMARY KEY,
  lawyer_id UUID NOT NULL REFERENCES auth.users(id),
  status TEXT NOT NULL DEFAULT 'claimed'
    CHECK (status IN ('claimed', 'provider_pending', 'completed', 'failed', 'reconciliation_required')),
  total_amount INTEGER NOT NULL CHECK (total_amount > 0 AND total_amount <= 2147483647),
  currency TEXT NOT NULL DEFAULT 'CLP',
  payment_ids UUID[] NOT NULL,
  idempotency_key TEXT,
  provider_reference TEXT,
  error_code TEXT,
  provider_pending_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payout_claims_lawyer_idx
  ON public.payout_claims(lawyer_id);
CREATE INDEX IF NOT EXISTS payout_claims_status_idx
  ON public.payout_claims(status);

ALTER TABLE public.payout_claims ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS payout_claim_id UUID
    REFERENCES public.payout_claims(execution_id) ON DELETE SET NULL
    DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX IF NOT EXISTS payments_payout_claim_id_idx
  ON public.payments(payout_claim_id);

ALTER TABLE public.payout_logs
  ADD COLUMN IF NOT EXISTS claim_execution_id UUID UNIQUE
    REFERENCES public.payout_claims(execution_id) ON DELETE SET NULL;

-- Claim a batch of eligible payments and persist the claim atomically.
-- The payment filters intentionally mirror Phase 2F. The update and the claim
-- insert either both commit or both roll back.
CREATE OR REPLACE FUNCTION public.claim_payout_batch(
  p_execution_id UUID,
  p_lawyer_id UUID,
  p_payment_ids UUID[]
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.payout_claims%ROWTYPE;
  v_count INTEGER;
  v_total BIGINT;
  v_currency TEXT;
  v_currency_max TEXT;
  v_valid_amounts BOOLEAN;
  v_ids UUID[];
  v_payments JSONB;
BEGIN
  IF p_execution_id IS NULL
     OR p_lawyer_id IS NULL
     OR p_payment_ids IS NULL
     OR cardinality(p_payment_ids) = 0 THEN
    RETURN jsonb_build_object('status', 'not_claimed', 'reason', 'INVALID_CLAIM_INPUT');
  END IF;

  -- Serialize retries of the same execution id before checking for an existing
  -- claim. Overlapping payment ids are still protected by row locks below.
  PERFORM pg_advisory_xact_lock(hashtext(p_execution_id::text)::bigint);

  SELECT * INTO v_existing
  FROM public.payout_claims
  WHERE execution_id = p_execution_id;

  IF FOUND THEN
    SELECT jsonb_agg(jsonb_build_object(
      'id', id,
      'lawyer_id', lawyer_id,
      'lawyer_amount', lawyer_amount,
      'currency', currency
    ) ORDER BY id)
    INTO v_payments
    FROM public.payments
    WHERE payout_claim_id = p_execution_id;

    RETURN jsonb_build_object(
      'status', CASE WHEN v_existing.status = 'claimed' THEN 'claimed' ELSE 'existing' END,
      'claim_status', v_existing.status,
      'execution_id', v_existing.execution_id,
      'payment_ids', to_jsonb(v_existing.payment_ids),
      'total_amount', v_existing.total_amount,
      'currency', v_existing.currency,
      'idempotency_key', v_existing.idempotency_key,
      'payments', COALESCE(v_payments, '[]'::jsonb)
    );
  END IF;

  WITH locked AS (
    SELECT id, lawyer_amount, currency
    FROM public.payments
    WHERE id = ANY(p_payment_ids)
      AND lawyer_id = p_lawyer_id
      AND status = 'succeeded'
      AND payout_status = 'pending'
      AND payout_eligible IS TRUE
      AND confirmation_source = 'mercadopago_webhook'
      AND confirmed_at IS NOT NULL
      AND payment_gateway_id IS NOT NULL
      AND payment_gateway_id <> ''
      AND currency = 'CLP'
    FOR UPDATE
  ),
  updated AS (
    UPDATE public.payments p
    SET payout_status = 'processing',
        payout_error = NULL,
        payout_claim_id = p_execution_id
    FROM locked l
    WHERE p.id = l.id
    RETURNING p.id, p.lawyer_id, p.lawyer_amount, p.currency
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
    FROM updated
  )
  SELECT count, total, currency, currency_max, valid_amounts, ids, payments
  INTO v_count, v_total, v_currency, v_currency_max, v_valid_amounts, v_ids, v_payments
  FROM aggregated;

  IF v_count = 0 THEN
    RETURN jsonb_build_object('status', 'not_claimed', 'reason', 'NO_ELIGIBLE_PAYMENTS');
  END IF;

  IF v_currency IS DISTINCT FROM v_currency_max THEN
    RAISE EXCEPTION 'CLAIM_INCONSISTENT_CURRENCY';
  END IF;

  IF NOT v_valid_amounts THEN
    RAISE EXCEPTION 'CLAIM_INVALID_AMOUNT';
  END IF;

  IF v_total > 2147483647 THEN
    RAISE EXCEPTION 'CLAIM_AMOUNT_RANGE';
  END IF;

  INSERT INTO public.payout_claims (
    execution_id,
    lawyer_id,
    status,
    total_amount,
    currency,
    payment_ids
  ) VALUES (
    p_execution_id,
    p_lawyer_id,
    'claimed',
    v_total::integer,
    v_currency,
    v_ids
  );

  RETURN jsonb_build_object(
    'status', 'claimed',
    'claim_status', 'claimed',
    'execution_id', p_execution_id,
    'payment_ids', to_jsonb(v_ids),
    'total_amount', v_total,
    'currency', v_currency,
    'payments', v_payments
  );
END;
$$;

-- Mark the claim as provider_pending before the HTTP request. A retry of the
-- same execution id must not send a second transfer.
CREATE OR REPLACE FUNCTION public.begin_payout_transfer(
  p_execution_id UUID,
  p_idempotency_key TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_claim public.payout_claims%ROWTYPE;
BEGIN
  SELECT * INTO v_claim
  FROM public.payout_claims
  WHERE execution_id = p_execution_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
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
    RETURN jsonb_build_object(
      'status', 'already_pending',
      'claim_status', v_claim.status,
      'execution_id', v_claim.execution_id,
      'total_amount', v_claim.total_amount,
      'currency', v_claim.currency,
      'payment_ids', to_jsonb(v_claim.payment_ids),
      'idempotency_key', v_claim.idempotency_key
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
      idempotency_key = COALESCE(p_idempotency_key, idempotency_key),
      provider_pending_at = now(),
      updated_at = now()
  WHERE execution_id = p_execution_id;

  RETURN jsonb_build_object(
    'status', 'provider_pending',
    'claim_status', 'provider_pending',
    'execution_id', p_execution_id,
    'total_amount', v_claim.total_amount,
    'currency', v_claim.currency,
    'payment_ids', to_jsonb(v_claim.payment_ids),
    'idempotency_key', COALESCE(p_idempotency_key, v_claim.idempotency_key)
  );
END;
$$;

-- Finalize claim, payments and payout log in one transaction. Repeating the
-- same final status is idempotent. A completed claim is never downgraded.
CREATE OR REPLACE FUNCTION public.finalize_payout_claim(
  p_execution_id UUID,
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
  v_updated INTEGER;
BEGIN
  SELECT * INTO v_claim
  FROM public.payout_claims
  WHERE execution_id = p_execution_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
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

  IF p_status NOT IN ('completed', 'reconciliation_required', 'failed') THEN
    RETURN jsonb_build_object(
      'status', 'not_finalized',
      'reason', 'INVALID_FINAL_STATUS',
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

  IF p_status = 'completed' THEN
    UPDATE public.payments
    SET payout_status = 'completed',
        payout_date = now(),
        payout_reference = p_provider_reference,
        payout_error = NULL
    WHERE payout_claim_id = p_execution_id
      AND payout_status = 'processing';

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> cardinality(v_claim.payment_ids) THEN
      RAISE EXCEPTION 'LOCAL_COMPLETION_FAILED';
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
      p_provider_reference,
      NULL,
      jsonb_build_object(
        'provider', 'mercadopago',
        'provider_reference', p_provider_reference,
        'idempotency_key', v_claim.idempotency_key
      ),
      p_execution_id
    )
    ON CONFLICT (claim_execution_id) DO NOTHING;

    UPDATE public.payout_claims
    SET status = 'completed',
        provider_reference = p_provider_reference,
        error_code = NULL,
        completed_at = now(),
        updated_at = now()
    WHERE execution_id = p_execution_id;

    RETURN jsonb_build_object(
      'status', 'completed',
      'claim_status', 'completed',
      'execution_id', p_execution_id,
      'provider_reference', p_provider_reference,
      'idempotency_key', v_claim.idempotency_key
    );
  END IF;

  IF p_status = 'reconciliation_required' THEN
    UPDATE public.payments
    SET payout_error = p_error_code,
        payout_reference = COALESCE(p_provider_reference, v_claim.idempotency_key)
    WHERE payout_claim_id = p_execution_id
      AND payout_status = 'processing';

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
      p_provider_reference,
      p_error_code,
      jsonb_build_object(
        'provider', 'mercadopago',
        'provider_reference', p_provider_reference,
        'idempotency_key', v_claim.idempotency_key
      ),
      p_execution_id
    )
    ON CONFLICT (claim_execution_id) DO NOTHING;

    UPDATE public.payout_claims
    SET status = 'reconciliation_required',
        provider_reference = p_provider_reference,
        error_code = p_error_code,
        updated_at = now()
    WHERE execution_id = p_execution_id;

    RETURN jsonb_build_object(
      'status', 'reconciliation_required',
      'claim_status', 'reconciliation_required',
      'execution_id', p_execution_id,
      'provider_reference', p_provider_reference,
      'error_code', p_error_code,
      'idempotency_key', v_claim.idempotency_key
    );
  END IF;

  UPDATE public.payments
  SET payout_status = 'error',
      payout_error = p_error_code,
      payout_reference = COALESCE(p_provider_reference, v_claim.idempotency_key)
  WHERE payout_claim_id = p_execution_id
    AND payout_status = 'processing';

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
    p_provider_reference,
    p_error_code,
    jsonb_build_object(
      'provider', 'mercadopago',
      'provider_reference', p_provider_reference,
      'idempotency_key', v_claim.idempotency_key
    ),
    p_execution_id
  )
  ON CONFLICT (claim_execution_id) DO NOTHING;

  UPDATE public.payout_claims
  SET status = 'failed',
      provider_reference = p_provider_reference,
      error_code = p_error_code,
      failed_at = now(),
      updated_at = now()
  WHERE execution_id = p_execution_id;

  RETURN jsonb_build_object(
    'status', 'failed',
    'claim_status', 'failed',
    'execution_id', p_execution_id,
    'provider_reference', p_provider_reference,
    'error_code', p_error_code,
    'idempotency_key', v_claim.idempotency_key
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_payout_batch(UUID, UUID, UUID[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.begin_payout_transfer(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finalize_payout_claim(UUID, TEXT, TEXT, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.claim_payout_batch(UUID, UUID, UUID[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_payout_transfer(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_payout_claim(UUID, TEXT, TEXT, TEXT) TO service_role;
