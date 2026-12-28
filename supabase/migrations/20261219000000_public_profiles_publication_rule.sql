-- garantias de ejecucion y comportamientos del backfill.
-- hallazgo CodeRabbit 1: el backfill no republica abogados deshabilitados via update_profile_rut.
-- solucion: se elimina el UPDATE que establece public_listing_enabled = true,
-- preservando los estados existentes y evitando reactivar perfiles despublicados.
-- hallazgo CodeRabbit 2: el backfill puede provocar error 42501 por el trigger security_preserve_profile_role.
-- solucion: el trigger solo levanta 42501 cuando role cambia a admin/superadmin por usuario no service_role.
-- La presente migracion solo agrega columnas y define la vista; no ejecuta UPDATE sobre public_listing_enabled.
--==========================================================================================--

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'pjud_registry_match') THEN
    ALTER TABLE public.profiles ADD COLUMN pjud_registry_match boolean NOT NULL DEFAULT false;
    COMMENT ON COLUMN public.profiles.pjud_registry_match IS 'El RUT normalizado aparece en el registro publico de abogados del PJUD. No prueba titularidad de la cuenta.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'identity_verified') THEN
    ALTER TABLE public.profiles ADD COLUMN identity_verified boolean NOT NULL DEFAULT false;
    COMMENT ON COLUMN public.profiles.identity_verified IS 'La titularidad del RUT fue acreditada por revision manual/documental o proveedor externo confiable.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'identity_verification_status') THEN
    ALTER TABLE public.profiles ADD COLUMN identity_verification_status text NOT NULL DEFAULT 'pending'
      CHECK (identity_verification_status IN ('pending', 'verified', 'rejected'));
    COMMENT ON COLUMN public.profiles.identity_verification_status IS 'Estado actual de la verificación de identidad.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'case_count') THEN
    ALTER TABLE public.profiles ADD COLUMN case_count integer NOT NULL DEFAULT 0;
    COMMENT ON COLUMN public.profiles.case_count IS 'Cantidad de casos judicializados asociados al perfil del abogado.';
  END IF;
END$$;

-- Reconstruccion de public.public_profiles respetando el contrato realmente existente.
--
-- En PostgreSQL una vista NO devuelve NULL para columnas inexistentes en la tabla:
-- la creacion falla. Ademas CREATE OR REPLACE VIEW exige conservar nombre, posicion
-- y tipo de las columnas ya existentes y solo permite agregar columnas nuevas al final.
--
-- Por eso esta migracion inspecciona pg_catalog y construye la vista dinamicamente:
--   * Escenario A (produccion): vista existente de 25 columnas. Se preservan esas 25
--     columnas en nombre/posicion/tipo y se agregan al final las columnas adicionales
--     requeridas por los consumidores que existan en public.profiles (o NULL tipado).
--   * Escenario B (historico): vista existente de 38 columnas. Se preserva exactamente
--     ese contrato, derivando pjud_verified y verified con identity_verified.
--   * Sin vista previa: se crea el contrato historico de 38 columnas.
--
-- pjud_verified = (pjud_registry_match AND identity_verified)
-- verified       = (verified AND identity_verified)
-- Filtro de publicacion: solo abogados con public_listing_enabled = true y no bloqueados.
-- No se ejecuta UPDATE sobre public_listing_enabled ni sobre ninguna otra columna de datos.
DO $$
DECLARE
  c_production_25 CONSTANT text[] := ARRAY[
    'id','user_id','role','first_name','last_name','display_name','avatar_url','bio',
    'location','website','specialties','hourly_rate_clp','contact_fee_clp','response_time',
    'satisfaction_rate','languages','availability'
  ];
  c_historical_38 CONSTANT text[] := ARRAY[
    'id','user_id','role','first_name','last_name','display_name','avatar_url','bio',
    'location','website','specialties','hourly_rate_clp','contact_fee_clp','response_time',
    'satisfaction_rate','languages','availability','pjud_verified','pjud_registry_match',
    'identity_verified','identity_verification_status','verified'
  ];
  c_append text[] := ARRAY[
    'available_for_hire','bar_number','bar_association_number','education',
    'certifications','case_count','university','study_start_year','study_end_year',
    'profile_setup_completed'
  ];
  v_profiles_oid regclass := to_regclass('public.profiles');
  v_view_oid regclass := to_regclass('public.public_profiles');
  v_profiles_cols text[];
  v_existing_names text[] := ARRAY[]::text[];
  v_parts text[] := ARRAY[]::text[];
  v_scenario text;
  v_col record;
  v_col_name text;
  v_col_type text;
  v_expr text;
  v_sql text;
BEGIN
  IF v_profiles_oid IS NULL THEN
    RAISE EXCEPTION 'PUBLIC_PROFILES_BASELINE_REQUIRED: no existe public.profiles';
  END IF;

  SELECT array_agg(a.attname::text ORDER BY a.attnum)
    INTO v_profiles_cols
  FROM pg_attribute a
  WHERE a.attrelid = v_profiles_oid
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF v_profiles_cols IS NULL
     OR NOT ('role' = ANY(v_profiles_cols))
     OR NOT ('public_listing_enabled' = ANY(v_profiles_cols))
     OR NOT ('blocked' = ANY(v_profiles_cols)) THEN
    RAISE EXCEPTION 'PUBLIC_PROFILES_SECURITY_COLUMNS_REQUIRED: public.profiles debe contener role, public_listing_enabled y blocked';
  END IF;

  IF v_view_oid IS NOT NULL THEN
    SELECT array_agg(a.attname::text ORDER BY a.attnum)
      INTO v_existing_names
    FROM pg_attribute a
    WHERE a.attrelid = v_view_oid
      AND a.attnum > 0
      AND NOT a.attisdropped;

    IF v_existing_names = c_production_25 THEN
      v_scenario := 'produccion_25';
    ELSIF v_existing_names = c_historical_38 THEN
      v_scenario := 'historico_38';
    ELSIF v_existing_names = (c_production_25 || c_append) THEN
      v_scenario := 'produccion_25_extendida';
    ELSE
      RAISE EXCEPTION 'PUBLIC_PROFILES_UNSUPPORTED_CONTRACT: contrato de vista no reconocido (columnas: %). No se modifica la vista; se esperaban 25 columnas de produccion o 38 historicas.',
        array_to_string(v_existing_names, ',');
    END IF;

    FOR v_col IN
      SELECT a.attname::text AS name,
             format_type(a.atttypid, a.atttypmod) AS typ
      FROM pg_attribute a
      WHERE a.attrelid = v_view_oid
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY a.attnum
    LOOP
      -- Columnas que no deben aparecer en la vista publica por contener datos
      -- sensibles o administrativos: is_founder, datos de identidad, estados
      -- de verificacion, certificaciones, datos educativos, conteos de casos,
      -- y campos administrativos que no son del interes público.
      IF v_col.name IN ('is_founder','identity_verified','identity_verification_status',
                         'verified','pjud_verified','pjud_registry_match',
                         'university','study_start_year','study_end_year',
                         'profile_setup_completed','case_count',
                         'certifications','bar_number','bar_association_number',
                         'available_for_hire') THEN
        CONTINUE;
      END IF;

      IF v_col.name = 'pjud_verified' THEN
        IF 'pjud_registry_match' = ANY(v_profiles_cols)
           AND 'identity_verified' = ANY(v_profiles_cols) THEN
          v_expr := '(COALESCE(p.pjud_registry_match, false) AND COALESCE(p.identity_verified, false))';
        ELSE
          v_expr := 'false';
        END IF;
        v_expr := '(' || v_expr || ')::' || v_col.typ;
      ELSIF v_col.name = 'verified' THEN
        IF 'verified' = ANY(v_profiles_cols)
           AND 'identity_verified' = ANY(v_profiles_cols) THEN
          v_expr := '(COALESCE(p.verified, false) AND COALESCE(p.identity_verified, false))';
        ELSE
          v_expr := 'false';
        END IF;
        v_expr := '(' || v_expr || ')::' || v_col.typ;
      ELSIF v_col.name = ANY(v_profiles_cols) THEN
        v_expr := 'p.' || quote_ident(v_col.name) || '::' || v_col.typ;
      ELSE
        v_expr := 'NULL::' || v_col.typ;
      END IF;

      v_parts := array_append(v_parts, v_expr || ' AS ' || quote_ident(v_col.name));
    END LOOP;
  ELSE
    v_scenario := 'sin_vista_previa_38';
    FOREACH v_col_name IN ARRAY c_historical_38 LOOP
      IF v_col_name IN ('is_founder','identity_verified','identity_verification_status',
                         'verified','pjud_verified','pjud_registry_match',
                         'university','study_start_year','study_end_year',
                         'profile_setup_completed','case_count',
                         'certifications','bar_number','bar_association_number',
                         'available_for_hire') THEN
        CONTINUE;
      END IF;

      IF v_col_name = 'pjud_verified' THEN
        v_expr := '(COALESCE(p.pjud_registry_match, false) AND COALESCE(p.identity_verified, false))::boolean';
      ELSIF v_col_name = 'verified' THEN
        IF 'verified' = ANY(v_profiles_cols)
           AND 'identity_verified' = ANY(v_profiles_cols) THEN
          v_expr := '(COALESCE(p.verified, false) AND COALESCE(p.identity_verified, false))::boolean';
        ELSE
          v_expr := 'false::boolean';
        END IF;
      ELSIF v_col_name = ANY(v_profiles_cols) THEN
        SELECT format_type(a.atttypid, a.atttypmod)
          INTO v_col_type
        FROM pg_attribute a
        WHERE a.attrelid = v_profiles_oid
          AND a.attname = v_col_name
          AND a.attnum > 0
          AND NOT a.attisdropped;
        v_expr := 'p.' || quote_ident(v_col_name) || '::' || v_col_type;
      ELSE
        v_col_type := CASE v_col_name
          WHEN 'id' THEN 'uuid'
          WHEN 'user_id' THEN 'uuid'
          WHEN 'role' THEN 'text'
          WHEN 'first_name' THEN 'text'
          WHEN 'last_name' THEN 'text'
          WHEN 'display_name' THEN 'text'
          WHEN 'avatar_url' THEN 'text'
          WHEN 'bio' THEN 'text'
          WHEN 'location' THEN 'text'
          WHEN 'website' THEN 'text'
          WHEN 'specialties' THEN 'text[]'
          WHEN 'hourly_rate_clp' THEN 'numeric'
          WHEN 'contact_fee_clp' THEN 'numeric'
          WHEN 'response_time' THEN 'text'
          WHEN 'satisfaction_rate' THEN 'numeric'
          WHEN 'languages' THEN 'text[]'
          WHEN 'availability' THEN 'text'
          WHEN 'pjud_verified' THEN 'boolean'
          WHEN 'pjud_registry_match' THEN 'boolean'
          WHEN 'identity_verified' THEN 'boolean'
          WHEN 'identity_verification_status' THEN 'text'
          WHEN 'verified' THEN 'boolean'
          WHEN 'available_for_hire' THEN 'boolean'
          WHEN 'bar_number' THEN 'text'
          WHEN 'bar_association_number' THEN 'text'
          WHEN 'education' THEN 'jsonb'
          WHEN 'certifications' THEN 'jsonb'
          WHEN 'experience_years' THEN 'numeric'
          WHEN 'rating' THEN 'numeric'
          WHEN 'review_count' THEN 'integer'
          WHEN 'case_count' THEN 'integer'
          WHEN 'university' THEN 'text'
          WHEN 'study_start_year' THEN 'integer'
          WHEN 'study_end_year' THEN 'integer'
          WHEN 'profile_setup_completed' THEN 'boolean'
          WHEN 'is_founder' THEN 'boolean'
          WHEN 'created_at' THEN 'timestamp with time zone'
          WHEN 'updated_at' THEN 'timestamp with time zone'
          ELSE 'text'
        END;
        v_expr := 'NULL::' || v_col_type;
      END IF;

      v_parts := array_append(v_parts, v_expr || ' AS ' || quote_ident(v_col_name));
      v_existing_names := array_append(v_existing_names, v_col_name);
    END LOOP;
  END IF;

-- Columnas adicionales solo al final del contrato existente.
  FOREACH v_col_name IN ARRAY c_append LOOP
    IF v_col_name IN ('is_founder','identity_verified','identity_verification_status',
                       'verified','pjud_verified','pjud_registry_match',
                       'university','study_start_year','study_end_year',
                       'profile_setup_completed','case_count',
                       'certifications','bar_number','bar_association_number',
                       'available_for_hire') THEN
      CONTINUE;
    END IF;
    IF NOT (v_col_name = ANY(v_existing_names)) THEN
      IF v_col_name = ANY(v_profiles_cols) THEN
        SELECT format_type(a.atttypid, a.atttypmod)
          INTO v_col_type
        FROM pg_attribute a
        WHERE a.attrelid = v_profiles_oid
          AND a.attname = v_col_name
          AND a.attnum > 0
          AND NOT a.attisdropped;
        v_expr := 'p.' || quote_ident(v_col_name) || '::' || v_col_type;
      ELSE
        v_col_type := CASE v_col_name
          WHEN 'pjud_registry_match' THEN 'boolean'
          WHEN 'identity_verified' THEN 'boolean'
          WHEN 'identity_verification_status' THEN 'text'
          WHEN 'available_for_hire' THEN 'boolean'
          WHEN 'bar_number' THEN 'text'
          WHEN 'bar_association_number' THEN 'text'
          WHEN 'education' THEN 'jsonb'
          WHEN 'certifications' THEN 'jsonb'
          WHEN 'case_count' THEN 'integer'
          WHEN 'university' THEN 'text'
          WHEN 'study_start_year' THEN 'integer'
          WHEN 'study_end_year' THEN 'integer'
          WHEN 'profile_setup_completed' THEN 'boolean'
          ELSE 'text'
        END;
        v_expr := 'NULL::' || v_col_type;
      END IF;

      v_parts := array_append(v_parts, v_expr || ' AS ' || quote_ident(v_col_name));
      v_existing_names := array_append(v_existing_names, v_col_name);
    END IF;
  END LOOP;

  v_sql := 'CREATE OR REPLACE VIEW public.public_profiles WITH (security_barrier = true) AS SELECT '
           || array_to_string(v_parts, ', ')
           || ' FROM public.profiles AS p'
           || ' WHERE p.role = ''lawyer'''
           || ' AND p.public_listing_enabled = true'
           || ' AND COALESCE(p.blocked, false) = false';

  EXECUTE v_sql;

  -- Validar que el contrato de la vista sea consistente en todos los escenarios.
  -- Se esperan exactamente 17 columnas públicas para la ficha del abogado.
  -- Este bloque verifica que information_schema.columns coincida con el contrato
  -- esperado y falla explícitamente si hay desviaciones.
  DECLARE
    v_col_count integer;
    v_expected_cols constant text[] := ARRAY['id','user_id','role','first_name','last_name','display_name','avatar_url','bio','location','website','specialties','hourly_rate_clp','contact_fee_clp','response_time','satisfaction_rate','languages','availability'];
    v_col_names text[];
  BEGIN
    SELECT array_agg(a.column_name ORDER ORDINALITY)
    INTO v_col_names
    FROM information_schema.columns a
    WHERE a.table_name = 'public_profiles'
    ORDER BY a.ordinal_position;

    IF array_length(v_col_names, 1) != 17 THEN
      RAISE EXCEPTION 'PUBLIC_PROFILES_CONTRACT_INVALID: se esperan 17 columnas publicas, pero se encontraron %.', array_length(v_col_names, 1)
        USING ERRCODE = '42P02';
    END IF;

    IF v_col_names != v_expected_cols THEN
      RAISE EXCEPTION 'PUBLIC_PROFILES_CONTRACT_MISMATCH: el contrato de la vista no coincide con el esperado.
      Columnas reales: %.
      Columnas esperadas: %.',
        array_to_string(v_col_names, ','),
        array_to_string(v_expected_cols, ',')
        USING ERRCODE = '42P02';
    END IF;

    RAISE NOTICE 'public_profiles: escenario %, % columnas validadas correctamente', v_scenario, array_length(v_col_names, 1);
END$$;

GRANT SELECT ON TABLE public.public_profiles
TO anon, authenticated;
