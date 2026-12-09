-- Bootstrap operativo de public.payment_events compatible con una FK válida
-- de appointment_id hacia public.appointments(id).
--
-- Este archivo NO modifica ni reescribe el bootstrap D-013
-- (20261125080000_payment_events_operational_bootstrap.sql). Es una variante
-- opt-in para bases existentes que ya tienen la FK de producción. D-013 sigue
-- siendo el bootstrap de referencia para esquemas sin FK.
--
-- Alcance:
--   - Recuperación operativa local sobre una base existente.
--   - NO es una migración de clean-install ni reconstruye DDL histórico.
--   - No crea, elimina ni altera FK, policies, índices secundarios ni grants.
--   - No inserta datos ni corrige tipos/restricciones existentes.
--
-- Si appointment_id no tiene FK, se comporta como D-013.
-- Si appointment_id tiene exactamente una FK validada, la tolera solo si:
--   - es single-column y referencia public.appointments(id);
--   - origen y destino son uuid;
--   - el destino tiene una clave única/PK;
--   - el match type es SIMPLE;
--   - las acciones ON DELETE/UPDATE son acciones FK estándar.
-- Ante cualquier otra definición aborta sin modificar el esquema.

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
  v_appointment_fk_count integer;
  v_fk record;
  v_source_attnum smallint;
  v_target_attnum smallint;
  v_target_column text;
  v_target_type text;
  v_target_unique boolean;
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

  SELECT count(*)
    INTO v_appointment_fk_count
  FROM pg_constraint con
  JOIN pg_attribute a
    ON a.attrelid = con.conrelid
   AND a.attnum = ANY (con.conkey)
  WHERE con.conrelid = 'public.payment_events'::regclass
    AND con.contype = 'f'
    AND a.attname = 'appointment_id';

  IF v_appointment_fk_count > 1 THEN
    RAISE EXCEPTION
      'payment_events bootstrap: appointment_id has multiple foreign keys; expected zero or one validated FK to public.appointments(id)';
  END IF;

  IF v_appointment_fk_count = 1 THEN
    SELECT con.oid, con.conname, con.convalidated, con.conkey, con.confkey,
           con.confrelid, con.confdeltype, con.confupdtype, con.confmatchtype
      INTO v_fk
    FROM pg_constraint con
    JOIN pg_attribute a
      ON a.attrelid = con.conrelid
     AND a.attnum = ANY (con.conkey)
    WHERE con.conrelid = 'public.payment_events'::regclass
      AND con.contype = 'f'
      AND a.attname = 'appointment_id';

    IF v_fk.convalidated IS NOT TRUE THEN
      RAISE EXCEPTION
        'payment_events bootstrap: appointment_id foreign key "%" must be validated',
        v_fk.conname;
    END IF;

    IF v_fk.confrelid IS DISTINCT FROM to_regclass('public.appointments') THEN
      RAISE EXCEPTION
        'payment_events bootstrap: appointment_id must reference public.appointments(id), found %',
        v_fk.confrelid::regclass;
    END IF;

    IF array_length(v_fk.conkey, 1) IS DISTINCT FROM 1
       OR array_length(v_fk.confkey, 1) IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION
        'payment_events bootstrap: appointment_id foreign key "%" must be single-column',
        v_fk.conname;
    END IF;

    v_source_attnum := v_fk.conkey[1];
    v_target_attnum := v_fk.confkey[1];

    IF v_source_attnum IS DISTINCT FROM (
      SELECT a.attnum
      FROM pg_attribute a
      WHERE a.attrelid = 'public.payment_events'::regclass
        AND a.attname = 'appointment_id'
        AND NOT a.attisdropped
    ) THEN
      RAISE EXCEPTION
        'payment_events bootstrap: appointment_id foreign key "%" must use only appointment_id as source column',
        v_fk.conname;
    END IF;

    SELECT a.attname, format_type(a.atttypid, a.atttypmod)
      INTO v_target_column, v_target_type
    FROM pg_attribute a
    WHERE a.attrelid = 'public.appointments'::regclass
      AND a.attnum = v_target_attnum
      AND NOT a.attisdropped;

    IF v_target_column IS DISTINCT FROM 'id' OR v_target_type IS DISTINCT FROM 'uuid' THEN
      RAISE EXCEPTION
        'payment_events bootstrap: appointment_id foreign key "%" must reference public.appointments(id) of type uuid',
        v_fk.conname;
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM pg_index i
      JOIN pg_attribute a
        ON a.attrelid = i.indrelid
       AND a.attnum = i.indkey[0]
      WHERE i.indrelid = 'public.appointments'::regclass
        AND i.indisunique
        AND i.indisvalid
        AND i.indnkeyatts = 1
        AND a.attname = 'id'
    ) INTO v_target_unique;

    IF v_target_unique IS NOT TRUE THEN
      RAISE EXCEPTION
        'payment_events bootstrap: public.appointments.id must have a unique or primary key index';
    END IF;

    IF v_fk.confmatchtype IS DISTINCT FROM 's' THEN
      RAISE EXCEPTION
        'payment_events bootstrap: appointment_id foreign key "%" must use MATCH SIMPLE',
        v_fk.conname;
    END IF;

    IF v_fk.confdeltype NOT IN ('a', 'r', 'c', 'n', 'd')
       OR v_fk.confupdtype NOT IN ('a', 'r', 'c', 'n', 'd') THEN
      RAISE EXCEPTION
        'payment_events bootstrap: appointment_id foreign key "%" has unsupported ON DELETE/UPDATE action',
        v_fk.conname;
    END IF;
  END IF;
END
$$;

ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;

COMMIT;
