-- FASE 2F-2b — Enforcement de integridad y evidencia canónica
-- Aditiva e idempotente. Depende de:
--   20261125100000_phase2f_payment_events_privilege_hotfix.sql
--   20261125120000_phase2f_payout_eligibility.sql
--   20261127120000_phase2f_integrity_compatibility.sql
--
-- Aplicar SOLO después de desplegar el backend que usa
-- public.record_webhook_payment_event(). Esta fase bloquea inserciones
-- directas de success, incluido service_role, y vuelve inmutables los eventos
-- canónicos. No modifica datos históricos ni hace backfill.

BEGIN;

-- =============================================================================
-- 1. Privilegios efectivos en public.payment_events
-- =============================================================================
-- service_role conserva SELECT e INSERT para eventos no canónicos (started),
-- pero pierde UPDATE/DELETE/TRUNCATE. El guard de la sección 2 impide que ese
-- INSERT se use para fabricar success.

REVOKE ALL ON TABLE public.payment_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.payment_events TO authenticated;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.payment_events FROM service_role;
GRANT SELECT, INSERT ON TABLE public.payment_events TO service_role;

-- =============================================================================
-- 2. Guardia de integridad en payment_events
-- =============================================================================

ALTER TABLE public.payment_events
  DROP CONSTRAINT IF EXISTS payment_events_success_source_guard;

ALTER TABLE public.payment_events
  ADD CONSTRAINT payment_events_success_source_guard
  CHECK (
    event_type <> 'success'
    OR (
      status = 'completed'
      AND payment_id IS NOT NULL
      AND COALESCE(btrim(payment_id), '') <> ''
      AND COALESCE(metadata->>'source', '') = 'webhook'
    )
  ) NOT VALID;

COMMENT ON CONSTRAINT payment_events_success_source_guard ON public.payment_events IS
  'Los eventos success deben estar completed, tener payment_id no vacío y source=webhook.';

CREATE OR REPLACE FUNCTION public.zz_guard_payment_events_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_table_owner name;
BEGIN
  IF NEW.event_type = 'success' THEN
    SELECT pg_get_userbyid(c.relowner)
      INTO v_table_owner
    FROM pg_class c
    WHERE c.oid = TG_RELID;

    IF current_user IS DISTINCT FROM v_table_owner
       OR COALESCE(current_setting('uplegal.canonical_event_writer', true), '') <> 'record_webhook_payment_event' THEN
      RAISE EXCEPTION 'canonical success events require public.record_webhook_payment_event()'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.zz_guard_payment_events_insert() IS
  'Bloquea inserciones directas de eventos success (incluido service_role); exige ejecución vía record_webhook_payment_event().';

DROP TRIGGER IF EXISTS zz_guard_payment_events_insert ON public.payment_events;
CREATE TRIGGER zz_guard_payment_events_insert
  BEFORE INSERT ON public.payment_events
  FOR EACH ROW EXECUTE FUNCTION public.zz_guard_payment_events_insert();

CREATE OR REPLACE FUNCTION public.zz_protect_canonical_payment_events()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_table_owner name;
BEGIN
  IF OLD.event_type = 'success' THEN
    SELECT pg_get_userbyid(c.relowner)
      INTO v_table_owner
    FROM pg_class c
    WHERE c.oid = TG_RELID;

    IF TG_OP = 'UPDATE'
       AND current_user IS NOT DISTINCT FROM v_table_owner
       AND current_setting('uplegal.canonical_event_writer', true) = 'record_webhook_payment_event' THEN
      RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'canonical payment_events cannot be deleted'
        USING ERRCODE = '42501';
    ELSE
      RAISE EXCEPTION 'canonical payment_events are immutable and cannot be updated'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.zz_protect_canonical_payment_events() IS
  'Garantiza la inmutabilidad de eventos canónicos success en payment_events.';

DROP TRIGGER IF EXISTS zz_protect_canonical_payment_events ON public.payment_events;
CREATE TRIGGER zz_protect_canonical_payment_events
  BEFORE UPDATE OR DELETE ON public.payment_events
  FOR EACH ROW EXECUTE FUNCTION public.zz_protect_canonical_payment_events();

REVOKE ALL ON FUNCTION public.zz_guard_payment_events_insert()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.zz_protect_canonical_payment_events()
  FROM PUBLIC, anon, authenticated;

-- =============================================================================
-- 3. Guardia de elegibilidad en public.payments
-- =============================================================================
-- El CHECK valida columnas de la propia fila. El trigger transaccional valida
-- la evidencia canónica en payment_events.

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_payout_eligible_guard;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_payout_eligible_guard
  CHECK (
    NOT payout_eligible
    OR (
      COALESCE(status, '') = 'succeeded'
      AND confirmed_at IS NOT NULL
      AND COALESCE(confirmation_source, '') = 'mercadopago_webhook'
      AND payment_gateway_id IS NOT NULL
      AND COALESCE(btrim(payment_gateway_id), '') <> ''
      AND COALESCE(currency, '') = 'CLP'
      AND lawyer_id IS NOT NULL
      AND COALESCE(lawyer_amount, 0) > 0
      AND COALESCE(amount, 0) > 0
    )
  ) NOT VALID;

COMMENT ON CONSTRAINT payments_payout_eligible_guard ON public.payments IS
  'payout_eligible=true requiere campos de confirmación completos en payments; la evidencia en payment_events se valida por trigger transaccional.';

CREATE OR REPLACE FUNCTION public.zz_enforce_payment_canonical_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_has_canonical_event boolean;
BEGIN
  IF NEW.payout_eligible IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  IF COALESCE(btrim(NEW.payment_gateway_id), '') = '' THEN
    RAISE EXCEPTION 'payout_eligible=true requires non-empty payment_gateway_id'
      USING ERRCODE = '23514';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.payment_events e
    WHERE e.event_type = 'success'
      AND e.status = 'completed'
      AND btrim(e.payment_id) = btrim(NEW.payment_gateway_id)
      AND COALESCE(e.metadata->>'source', '') = 'webhook'
  )
  INTO v_has_canonical_event;

  IF NOT v_has_canonical_event THEN
    RAISE EXCEPTION 'payout_eligible=true requires a canonical webhook success event in payment_events for payment_gateway_id=%',
      NEW.payment_gateway_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.zz_enforce_payment_canonical_evidence() IS
  'Impide persistir payout_eligible=true sin un evento canónico success/webhook del mismo payment_id en payment_events.';

DROP TRIGGER IF EXISTS zz_enforce_payment_canonical_evidence ON public.payments;
CREATE TRIGGER zz_enforce_payment_canonical_evidence
  BEFORE INSERT OR UPDATE OF payout_eligible, payment_gateway_id, status, confirmed_at, confirmation_source
  ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.zz_enforce_payment_canonical_evidence();

REVOKE ALL ON FUNCTION public.zz_enforce_payment_canonical_evidence()
  FROM PUBLIC, anon, authenticated;

-- =============================================================================
-- 4. Índice para verificar evidencia canónica
-- =============================================================================

CREATE INDEX IF NOT EXISTS payment_events_success_webhook_idx
  ON public.payment_events (btrim(payment_id), event_type, status, (metadata->>'source'))
  WHERE event_type = 'success'
    AND status = 'completed'
    AND payment_id IS NOT NULL;

COMMENT ON INDEX payment_events_success_webhook_idx IS
  'Índice para verificar rápidamente la existencia de eventos success/webhook en payment_events.';

COMMIT;
