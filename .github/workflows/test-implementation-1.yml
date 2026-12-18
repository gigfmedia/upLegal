name: Test Implementation 1

on:
  workflow_dispatch:
    inputs:
      migrate_up:
        description: 'Aplicar migración UP'
        description-is: 'Whether to apply the UP migration'
        default: 'true'
        type: boolean

jobs:
  test-implementation-1:
    name: Test Implementation 1
    runs-on: ubuntu-latest
    timeout-minutes: 30

    services:
      postgres:
        image: postgres:17
        env:
          POSTGRES_USER: postgres
          POSTGRES_PASSWORD: postgres
          POSTGRES_DB: legalup_test
        ports: ['5432:5432']
        options: >
          --health-cmd "pg_isready -U postgres"
          --health-retries 5

    steps:
      - name: Checkout main repository
        uses: actions/checkout@v4
        with:
          path: /workspace

      - name: Checkout security/profiles-phase-1 branch
        uses: actions/checkout@v4
        with:
          repository: gigfmedia/upLegal
          ref: security/profiles-phase-1
          path: /workspace/phase1_worktree

      - name: Set up Python
        uses: actions/setup-python@v5
        with:
          python-version: '3.11'

      - name: Install dependencies
        run: |
          pip install psycopg2-binary

      - name: Iniciar PostgreSQL y esperar healthcheck
        run: |
          # El servicio 'postgres' ya está corriendo en el paso anterior
          # pg_isready se hace automaticamente por la service definition

      - name: Crear roles base y esquema previo a Implementación 1
        run: |
          psql -U postgres -d legalup_test <<'EOSQL'
          -- Crear roles
          CREATE ROLE anon;
          CREATE ROLE authenticated;
          CREATE ROLE service_role;

          -- Crear tabla auth.users mínima
          CREATE TABLE auth.users (
            id UUID PRIMARY KEY,
            email TEXT UNIQUE,
            raw_user_meta_data JSONB,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT now()
          );

          -- Crear profiles table SIN las columnas de consentimiento (las añade la migración UP)
          -- Este es el esquema BASE previo a Implementación 1
          CREATE TABLE public.profiles (
            id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
            user_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
            first_name TEXT,
            last_name TEXT,
            display_name TEXT,
            avatar_url TEXT,
            specialties TEXT[],
            location TEXT,
            website TEXT,
            available_for_hire BOOLEAN,
            rating NUMERIC,
            review_count INTEGER,
            experience_years INTEGER,
            hourly_rate_clp NUMERIC,
            contact_fee_clp NUMERIC,
            role TEXT,
            blocked BOOLEAN DEFAULT FALSE,
            -- Columnas privadas (no forman parte del whitelist público)
            email TEXT,
            phone TEXT,
            rut TEXT,
            verification_message TEXT,
            verification_document TEXT,
            meet_link TEXT,
            -- Tokens de Mercado Pago (concesionadas pero sensibles)
            stripe_access_token TEXT,
            stripe_refresh_token TEXT,
            stripe_email TEXT,
            -- Metadatos internos
            profile_setup_completed BOOLEAN DEFAULT FALSE,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT now()
          );

          -- Crear función auth.uid() compatible con contexto de prueba
          -- Obtiene el UUID desde el claim JWT configurado via app.jwt_sub
          CREATE OR REPLACE FUNCTION auth.uid()
          RETURNS uuid AS $$
          BEGIN
            RETURN current_setting('app.jwt_sub', true);
          END;
          $$ LANGUAGE plpgsql;

          -- Otorgar permisos a service_role (sin modificar)
          GRANT ALL PRIVILEGES ON ALL TABLES IN public TO service_role;
          GRANT USAGE ON SCHEMA public TO service_role;
          GRANT SELECT ON auth.users TO service_role;

          -- Otorgar SELECT global inicial sobre profiles (será reemplazado por la migración UP)
          GRANT SELECT ON public.profiles TO anon;
          GRANT SELECT ON public.profiles TO authenticated;
        EOSQL

      - name: Aplicar migración UP (solo una vez)
        if: inputs.migrate_up == 'true'
        run: |
          cp /workspace/phase1_worktree/supabase/migrations/20261211120000_add_public_listing_consent_and_profiles_public.sql /tmp/migration_up.sql
          psql -U postgres -d legalup_test -f /tmp/migration_up.sql

      - name: Ejecutar test suite
        run: |
          python3 /workspace/test_implementation1.py

      - name: Upload test results
        uses: actions/upload-artifact@v4
        with:
          name: test-results
          path: /workspace/test_results.json

      - name: Limpiar entorno
        if: always()
        run: |
          psql -U postgres -d legalup_test -c "DROP SCHEMA public CASCADE;" 2>/dev/null || true
          psql -U postgres -d legalup_test <<'EOSQL'
          -- Limpiar configuración JWT entre jobs
          SELECT set_config('app.jwt_sub', NULL, false);
          EOSQL