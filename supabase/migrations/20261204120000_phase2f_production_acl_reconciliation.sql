-- FASE 2F — Reconciliación de ACL y policy legacy en producción
-- Aditiva e idempotente. Depende de:
--   20261125100000_phase2f_payment_events_privilege_hotfix.sql
--   20261128120000_phase2f_integrity_enforcement.sql
--
-- Objetivo:
--   1) Eliminar por nombre exacto la policy SELECT legacy de auto-lectura.
--   2) Revocar REFERENCES, TRIGGER y MAINTAIN de service_role, además de
--      cualquier DML residual, conservando SELECT/INSERT para el webhook.
--   3) Dejar el ACL cliente exactamente en authenticated SELECT.
--
-- No modifica datos, funciones, triggers, RLS, la FK appointment_id ni el
-- contrato de record_webhook_payment_event().

BEGIN;

-- =============================================================================
-- 1. Policy legacy exacta
-- =============================================================================
-- Producción aún conserva esta policy creada fuera de las migraciones. Se
-- elimina solo por nombre exacto; no se tocan policies con nombres similares.

DROP POLICY IF EXISTS "Users can view their own payment events"
  ON public.payment_events;

-- =============================================================================
-- 2. ACL de payment_events
-- =============================================================================
-- Modelo autorizado:
--   PUBLIC: sin privilegios
--   anon: sin privilegios
--   authenticated: SELECT (sujeto a RLS)
--   service_role: SELECT, INSERT (webhook/RPC)

REVOKE ALL ON TABLE public.payment_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.payment_events TO authenticated;

REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON TABLE public.payment_events FROM service_role;
GRANT SELECT, INSERT ON TABLE public.payment_events TO service_role;

COMMIT;
