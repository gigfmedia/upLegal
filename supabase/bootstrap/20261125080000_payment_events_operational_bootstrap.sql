-- Bootstrap operativo de public.payment_events
--
-- Alcance:
--   - Recuperación operativa local sobre una base existente.
--   - NO es una migración de clean-install ni reconstruye DDL histórico.
--   - No crea policies, índices, FK ni grants.
--   - No inserta datos ni corrige tipos/restricciones existentes.
--
-- Orden operativo:
--   1. Este bootstrap.
--   2. 20261125090000_phase2f_payment_events_jwt_admin_policy.sql
--   3. 20261125100000_phase2f_payment_events_privilege_hotfix.sql
--   4. 2F-2a / backend RPC / 2F-2b.
--
-- Si la tabla ya existe, solo agrega columnas opcionales faltantes y valida
-- compatibilidad. Ante cualquier incompatibilidad aborta sin alterar tipos,
-- restricciones ni datos existentes.

BEGIN;

CREATE TABLE IF NOT EXISTS public.payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL,
  user_id uuid,
  payment_id text,
  appointment_id uuid,
  status text,
  amount numeric,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);

-- En una tabla existente se agregan únicamente columnas opcionales faltantes.
-- Sin DEFAULT para no escribir valores en filas históricas.
ALTER TABLE public.payment_events
  ADD COLUMN IF NOT EXISTS user_id uuid,
  ADD COLUMN IF NOT EXISTS payment_id text,
  ADD COLUMN IF NOT EXISTS appointment_id uuid,
  ADD COLUMN IF NOT EXISTS status text,
  ADD COLUMN IF NOT EXISTS amount numeric,
  ADD COLUMN IF NOT EXISTS metadata jsonb,
  ADD COLUMN IF NOT EXISTS created_at timestamptz;

DO $$
DECLARE
  v_expected record;
  v_data_type text;
  v_is_nullable text;
  v_id_has_default boolean;
  v_id_has_pk boolean;
  v_appointment_has_fk boolean;
BEGIN
  IF to_regclass('public.payment_events') IS NULL THEN
    RAISE EXCEPTION 'payment_events bootstrap: public.payment_events does not exist';
  END IF;

  FOR v_expected IN
    SELECT *
    FROM (VALUES
      ('id', 'uuid'),
      ('event_type', 'text'),
      ('user_id', 'uuid'),
      ('payment_id', 'text'),
      ('appointment_id', 'uuid'),
      ('status', 'text'),
      ('amount', 'numeric'),
      ('metadata', 'jsonb'),
      ('created_at', 'timestamp with time zone')
    ) AS expected(column_name, data_type)
  LOOP
    SELECT c.data_type, c.is_nullable
      INTO v_data_type, v_is_nullable
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = 'payment_events'
      AND c.column_name = v_expected.column_name;

    IF NOT FOUND THEN
      RAISE EXCEPTION
        'payment_events bootstrap: required column "%" is missing',
        v_expected.column_name;
    END IF;

    IF v_data_type IS DISTINCT FROM v_expected.data_type THEN
      RAISE EXCEPTION
        'payment_events bootstrap: column "%" must be %, found %',
        v_expected.column_name, v_expected.data_type, v_data_type;
    END IF;
  END LOOP;

  SELECT c.is_nullable
    INTO v_is_nullable
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'payment_events'
    AND c.column_name = 'id';

  IF v_is_nullable IS DISTINCT FROM 'NO' THEN
    RAISE EXCEPTION 'payment_events bootstrap: column "id" must be NOT NULL';
  END IF;

  SELECT c.is_nullable
    INTO v_is_nullable
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'payment_events'
    AND c.column_name = 'event_type';

  IF v_is_nullable IS DISTINCT FROM 'NO' THEN
    RAISE EXCEPTION 'payment_events bootstrap: column "event_type" must be NOT NULL';
  END IF;

  FOR v_expected IN
    SELECT column_name
    FROM (VALUES ('user_id'), ('appointment_id'), ('amount')) AS nullable(column_name)
  LOOP
    SELECT c.is_nullable
      INTO v_is_nullable
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = 'payment_events'
      AND c.column_name = v_expected.column_name;

    IF v_is_nullable IS DISTINCT FROM 'YES' THEN
      RAISE EXCEPTION
        'payment_events bootstrap: column "%" must allow NULL for the canonical RPC',
        v_expected.column_name;
    END IF;
  END LOOP;

  SELECT (a.attidentity <> '' OR ad.oid IS NOT NULL)
    INTO v_id_has_default
  FROM pg_attribute a
  LEFT JOIN pg_attrdef ad
    ON ad.adrelid = a.attrelid
   AND ad.adnum = a.attnum
  WHERE a.attrelid = 'public.payment_events'::regclass
    AND a.attname = 'id'
    AND NOT a.attisdropped;

  IF v_id_has_default IS NOT TRUE THEN
    RAISE EXCEPTION
      'payment_events bootstrap: column "id" must have a default or identity for the canonical RPC';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_attribute a
      ON a.attrelid = con.conrelid
     AND a.attnum = ANY (con.conkey)
    WHERE con.conrelid = 'public.payment_events'::regclass
      AND con.contype = 'p'
    GROUP BY con.oid
    HAVING array_agg(a.attname::text ORDER BY a.attname::text) = ARRAY['id']::text[]
  ) INTO v_id_has_pk;

  IF v_id_has_pk IS NOT TRUE THEN
    RAISE EXCEPTION
      'payment_events bootstrap: column "id" must be the single-column primary key';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_attribute a
      ON a.attrelid = con.conrelid
     AND a.attnum = ANY (con.conkey)
    WHERE con.conrelid = 'public.payment_events'::regclass
      AND con.contype = 'f'
      AND a.attname = 'appointment_id'
  ) INTO v_appointment_has_fk;

  IF v_appointment_has_fk IS TRUE THEN
    RAISE EXCEPTION
      'payment_events bootstrap: appointment_id must not have a foreign key';
  END IF;
END
$$;

ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;

COMMIT;
