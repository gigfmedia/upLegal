-- FASE 2F-2a — Compatibilidad del contrato de integridad
-- Aditiva e idempotente. Depende de:
--   20261125100000_phase2f_payment_events_privilege_hotfix.sql
--   20261125120000_phase2f_payout_eligibility.sql
--
-- Esta fase NO bloquea el webhook legacy. Su objetivo es desplegar el RPC
-- canónico, los helpers y el índice de idempotencia mientras el backend aún
-- puede insertar success directamente con service_role.
--
-- El enforcement (guard de success, inmutabilidad, revocaciones definitivas y
-- evidencia canónica en payments) vive en 2F-2b. No aplicar 2F-2b hasta que el
-- backend nuevo invoque public.record_webhook_payment_event().

BEGIN;

-- =============================================================================
-- 1. Idempotencia canónica por payment_id
-- =============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS payment_events_success_payment_once
  ON public.payment_events (payment_id)
  WHERE event_type = 'success'
    AND payment_id IS NOT NULL;

-- =============================================================================
-- 2. Reconciliación serializada
-- =============================================================================
-- FOR UPDATE evita que dos reconciliaciones concurrentes calculen el mismo
-- payout_eligible sobre una fila de payments.

CREATE OR REPLACE FUNCTION public.zz_reconcile_payment_confirmation(p_payment_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event_at timestamptz;
BEGIN
  PERFORM 1
  FROM public.payments p
  WHERE p.id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT e.created_at
    INTO v_event_at
  FROM public.payment_events e
  JOIN public.payments p ON btrim(p.payment_gateway_id) = btrim(e.payment_id)
  WHERE p.id = p_payment_id
    AND e.event_type = 'success'
    AND e.status = 'completed'
    AND COALESCE(e.metadata->>'source', '') = 'webhook'
  ORDER BY e.created_at
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.payments p
  SET confirmed_at = COALESCE(p.confirmed_at, v_event_at, now()),
      confirmation_source = 'mercadopago_webhook',
      payout_eligible = (
        p.status = 'succeeded'
        AND COALESCE(p.currency, '') = 'CLP'
        AND p.lawyer_id IS NOT NULL
        AND COALESCE(p.lawyer_amount, 0) > 0
        AND COALESCE(p.amount, 0) > 0
        AND p.payment_gateway_id IS NOT NULL
        AND COALESCE(btrim(p.payment_gateway_id), '') <> ''
      )
  WHERE p.id = p_payment_id
    AND p.confirmed_at IS NULL;
END;
$function$;

COMMENT ON FUNCTION public.zz_reconcile_payment_confirmation(uuid) IS
  'Confirma un pago solo con evidencia success/webhook ya persistida y serializa la fila de payments.';

REVOKE ALL ON FUNCTION public.zz_reconcile_payment_confirmation(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.zz_reconcile_payment_confirmation(uuid)
  TO service_role;

-- =============================================================================
-- 3. RPC canónico del webhook
-- =============================================================================
-- Compatible con el webhook legacy: en esta fase service_role aún puede
-- insertar success directamente. 2F-2b cerrará esa vía.

CREATE OR REPLACE FUNCTION public.record_webhook_payment_event(
  p_payment_id text,
  p_amount numeric DEFAULT NULL,
  p_user_id uuid DEFAULT NULL,
  p_appointment_id uuid DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event_id uuid;
  v_clean_payment_id text;
  v_metadata jsonb;
  v_existing_metadata jsonb;
  v_existing_status text;
  v_existing_source text;
  v_payment_uuid uuid;
BEGIN
  v_clean_payment_id := NULLIF(btrim(COALESCE(p_payment_id, '')), '');
  IF v_clean_payment_id IS NULL THEN
    RAISE EXCEPTION 'p_payment_id is required for canonical webhook event'
      USING ERRCODE = '22023';
  END IF;

  v_metadata := COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
    'payment_id', v_clean_payment_id,
    'source', 'webhook',
    'canonical_rpc', 'record_webhook_payment_event'
  );

  PERFORM set_config('uplegal.canonical_event_writer', 'record_webhook_payment_event', true);

  BEGIN
    INSERT INTO public.payment_events (
      event_type,
      payment_id,
      amount,
      status,
      metadata,
      user_id,
      appointment_id
    )
    VALUES (
      'success',
      v_clean_payment_id,
      p_amount,
      'completed',
      v_metadata,
      p_user_id,
      p_appointment_id
    )
    RETURNING id INTO v_event_id;
  EXCEPTION
    WHEN unique_violation THEN
      SELECT id, metadata, status
        INTO v_event_id, v_existing_metadata, v_existing_status
      FROM public.payment_events
      WHERE event_type = 'success'
        AND btrim(payment_id) = v_clean_payment_id
      FOR UPDATE;

      IF NOT FOUND THEN
        PERFORM set_config('uplegal.canonical_event_writer', '', true);
        RAISE;
      END IF;

      v_existing_source := COALESCE(v_existing_metadata->>'source', '');

      IF v_existing_source = 'migration' THEN
        PERFORM set_config('uplegal.canonical_event_writer', '', true);
        RAISE EXCEPTION 'cannot promote migration payment event for payment_id=%', v_clean_payment_id
          USING ERRCODE = '22023';
      END IF;

      IF v_existing_source <> 'webhook'
         AND NOT EXISTS (
           SELECT 1
           FROM public.payments p
           WHERE btrim(p.payment_gateway_id) = v_clean_payment_id
         ) THEN
        PERFORM set_config('uplegal.canonical_event_writer', '', true);
        RAISE EXCEPTION 'cannot promote payment event without canonical payment evidence for payment_id=%', v_clean_payment_id
          USING ERRCODE = '22023';
      END IF;

      IF v_existing_source <> 'webhook'
         OR COALESCE(v_existing_status, '') <> 'completed' THEN
        UPDATE public.payment_events
        SET amount = COALESCE(p_amount, amount),
            status = 'completed',
            metadata = COALESCE(v_existing_metadata, '{}'::jsonb) || v_metadata,
            user_id = COALESCE(p_user_id, user_id),
            appointment_id = COALESCE(p_appointment_id, appointment_id)
        WHERE id = v_event_id;
      END IF;

      FOR v_payment_uuid IN
        SELECT p.id
        FROM public.payments p
        WHERE btrim(p.payment_gateway_id) = v_clean_payment_id
      LOOP
        PERFORM public.zz_reconcile_payment_confirmation(v_payment_uuid);
      END LOOP;
    WHEN OTHERS THEN
      PERFORM set_config('uplegal.canonical_event_writer', '', true);
      RAISE;
  END;

  PERFORM set_config('uplegal.canonical_event_writer', '', true);
  RETURN v_event_id;
END;
$function$;

COMMENT ON FUNCTION public.record_webhook_payment_event(text, numeric, uuid, uuid, jsonb) IS
  'Único punto autorizado para insertar eventos canónicos success en payment_events desde el webhook.';

REVOKE ALL ON FUNCTION public.record_webhook_payment_event(text, numeric, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_webhook_payment_event(text, numeric, uuid, uuid, jsonb)
  TO service_role;

COMMIT;
