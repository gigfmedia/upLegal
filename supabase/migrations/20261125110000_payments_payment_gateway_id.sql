-- FASE 2F — Versionado de public.payments.payment_gateway_id
-- Forward-only, aditiva e idempotente.
--
-- Contexto:
--   El esquema remoto conocido ya tiene payments.payment_gateway_id, pero la
--   cadena de migraciones versionada no la crea. Esta migración cierra esa
--   diferencia para instalaciones limpias sin alterar una columna compatible
--   existente.
--
-- No impone NOT NULL, no hace backfill y no crea índices de unicidad.
-- La unicidad de gateway se define en la migración v4 de payouts.

BEGIN;

DO $$
DECLARE
  v_data_type text;
BEGIN
  SELECT c.data_type
    INTO v_data_type
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'payments'
    AND c.column_name = 'payment_gateway_id';

  IF v_data_type IS NULL THEN
    ALTER TABLE public.payments
      ADD COLUMN payment_gateway_id text;
  ELSIF v_data_type NOT IN ('text', 'character varying') THEN
    RAISE EXCEPTION
      'public.payments.payment_gateway_id exists with incompatible type %, expected text or character varying',
      v_data_type
      USING ERRCODE = '42804';
  END IF;
END
$$;

COMMENT ON COLUMN public.payments.payment_gateway_id IS
  'Identificador externo del pago en el proveedor (Mercado Pago). Versionado por Phase 2F; la unicidad se define en v4.';

COMMIT;
