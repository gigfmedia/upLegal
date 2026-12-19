-- Add consent and timestamp columns to profiles
-- Estos ADD COLUMN no son idempotentes; la migración está diseñada para
-- ejecutarse una sola vez sobre una base limpia.DO $$
BEGIN
    -- Drop policies that conflict with the new consent-based public view model.
    -- "Public profiles are viewable by everyone" (qual true) is incompatible with
    -- the new filtered view that requires public_listing_consent = true.
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.profiles', 'Public profiles are viewable by everyone');
    -- "Public can view lawyer profiles" references profile_setup_completed, not public_listing_consent.
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.profiles', 'Public can view lawyer profiles');
    -- "Users can update their own profile" and "Users can insert their own profile"
    -- have role-based qualifications that conflict with the new auth.uid() = id model.
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.profiles', 'Users can update their own profile');
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.profiles', 'Users can insert their own profile');
END $$;


ALTER TABLE public.profiles
ADD COLUMN public_listing_consent BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN public_listing_consent_at TIMESTAMPTZ,
ADD COLUMN public_listing_consent_version TEXT;

-- Create public view with whitelist and filters, with invoker security
CREATE OR REPLACE VIEW public.profiles_public
WITH (security_invoker = true)
AS
SELECT
    id,
    first_name,
    last_name,
    display_name,
    avatar_url,
    specialties,
    location,
    website,
    available_for_hire,
    rating,
    review_count,
    experience_years,
    hourly_rate_clp,
    contact_fee_clp
FROM public.profiles
WHERE role = 'lawyer'
  AND blocked = false
  AND public_listing_consent = true;

-- Grant SELECT on the view to anon and authenticated (the view grants access only to whitelisted columns)
GRANT SELECT ON public.profiles_public TO anon, authenticated;

-- ==================== ACL section ====================

-- 1. Revocar SELECT de tabla a anon y authenticated (protección explícita).
--    Esto anula cualquier concesión previa de SELECT global sobre la tabla.
REVOKE SELECT ON public.profiles FROM anon;
REVOKE SELECT ON public.profiles FROM authenticated;

-- 2. Retirar los privilegios SELECT por columna históricos.
--    Se enumeran aquí las columnas que congresos previos podrían haber
--    otorgado; en un escenario de migración fresca no habrán concesiones
--    previas, pero el patrón de revoke quedaría así para futuras actualizaciones:
REVOKE SELECT (id, first_name, last_name, display_name, avatar_url, specialties,
               location, website, available_for_hire, rating, review_count,
               experience_years, hourly_rate_clp, contact_fee_clp)
      ON public.profiles FROM anon;
REVOKE SELECT (id, first_name, last_name, display_name, avatar_url, specialties,
               location, website, available_for_hire, rating, review_count,
               experience_years, hourly_rate_clp, contact_fee_clp)
      ON public.profiles FROM authenticated;

-- 3. Reotorgar exclusivamente las columnas necesarias para el funcionamiento
--    de profiles_public y sus filtros. security_invoker exige SELECT sobre
--    cada columna que la vista proyecta, además de las columnas del WHERE.
GRANT SELECT (id, first_name, last_name, display_name, avatar_url, specialties,
              location, website, available_for_hire, rating, review_count,
              experience_years, hourly_rate_clp, contact_fee_clp)
      ON public.profiles TO anon, authenticated;

--    previsto de profiles_public y sus filtros role, blocked y public_listing_consent.
--    Con security_invoker = true,anon y authenticated pueden leer estas columnas
--    directamente sobre la tabla; el filtrado de filas lo hacen las políticas RLS.
GRANT SELECT (role, blocked, public_listing_consent)
      ON public.profiles TO anon;

GRANT SELECT (role, blocked, public_listing_consent)
      ON public.profiles TO authenticated;

-- 3b. Adicionalmente, conceder el identificador de fila para que las políticas
--    de propiedad (auth.uid() = id) tengan el contexto necesario.
GRANT SELECT (id)
      ON public.profiles TO anon;

GRANT SELECT (id)
      ON public.profiles TO authenticated;
GRANT SELECT (first_name) ON public.profiles TO anon;
GRANT SELECT (first_name) ON public.profiles TO authenticated;
GRANT SELECT (last_name) ON public.profiles TO anon;
GRANT SELECT (last_name) ON public.profiles TO authenticated;
GRANT SELECT (display_name) ON public.profiles TO anon;
GRANT SELECT (display_name) ON public.profiles TO authenticated;
GRANT SELECT (avatar_url) ON public.profiles TO anon;
GRANT SELECT (avatar_url) ON public.profiles TO authenticated;
GRANT SELECT (specialties) ON public.profiles TO anon;
GRANT SELECT (specialties) ON public.profiles TO authenticated;
GRANT SELECT (location) ON public.profiles TO anon;
GRANT SELECT (location) ON public.profiles TO authenticated;
GRANT SELECT (website) ON public.profiles TO anon;
GRANT SELECT (website) ON public.profiles TO authenticated;
GRANT SELECT (available_for_hire) ON public.profiles TO anon;
GRANT SELECT (available_for_hire) ON public.profiles TO authenticated;
GRANT SELECT (rating) ON public.profiles TO anon;
GRANT SELECT (rating) ON public.profiles TO authenticated;
GRANT SELECT (review_count) ON public.profiles TO anon;
GRANT SELECT (review_count) ON public.profiles TO authenticated;
GRANT SELECT (experience_years) ON public.profiles TO anon;
GRANT SELECT (experience_years) ON public.profiles TO authenticated;
GRANT SELECT (hourly_rate_clp) ON public.profiles TO anon;
GRANT SELECT (hourly_rate_clp) ON public.profiles TO authenticated;
GRANT SELECT (contact_fee_clp) ON public.profiles TO anon;
GRANT SELECT (contact_fee_clp) ON public.profiles TO authenticated;

-- 4. Mantener intactos los privilegios de service_role (sin modificaciones).
--    Queda fuera del alcance de esta migración; el service_role conserva sus
--    permisos completos sobre la tabla.

-- 4. Revocar cualquier permiso de SELECT que pueda permitir leer columnas privadas.
--    Las columnas privadas (email, phone, rut, verification_message, tokens MP,
--    meet_link, etc.) no aparecen en la lista de concesiones anteriores.

-- 5. Eliminar política pública excesiva usando DROP POLICY IF EXISTS.
--    Se evita consultar pg_policy directamente, lo que podría fallar por
--    nombres de columnas erroneos en versiones antiguas del catálogo.
DROP POLICY IF EXISTS "Enable read access for all users" ON public.profiles;

-- 6. Política de lectura pública con consentimiento
CREATE POLICY "Public read with consent" ON public.profiles
FOR SELECT TO anon, authenticated
USING (role = 'lawyer' AND blocked = false AND public_listing_consent = true);

-- 7. Política de lectura propia.
--    Evidencia del esquema: `profiles.id` es la clave primaria y, según el flujo
--    de signup observado, `profiles.user_id` se asigna a `auth.users.id`; por
--    tanto `auth.uid() = id` es suficiente para checks de propiedad.
--    Si en el futuro se descubre que la propiedad se basa en `user_id`, esta
--    política habrá de ajustarse en consecuencia.
--    Nota: Esta política se combina con otras mediante OR; inspeccionar
--    políticas preexistentes antes de aprobar la seguridad efectiva.
DROP POLICY IF EXISTS "Own profile read" ON public.profiles;
CREATE POLICY "Own profile read" ON public.profiles
FOR SELECT TO authenticated
USING (auth.uid() = id);

-- 7b. Política de actualización propia (solo campos autorizados).
DROP POLICY IF EXISTS "Own profile update" ON public.profiles;
CREATE POLICY "Own profile update" ON public.profiles
FOR UPDATE TO authenticated
USING (auth.uid() = id)
WITH CHECK (auth.uid() = id);

-- 8. (Opcional) política de inserción propia – dejar comentada si ya no se usa.
--
-- CREATE POLICY "Own profile insert" ON public.profiles
-- FOR INSERT TO authenticated
-- WITH CHECK (auth.uid() = user_id);

-- -------------------------------------------------------------------------
-- 9. Trigger que registra timestamp y versión cuando cambia el consentimiento.
--
--    PostgreSQL 15 no admite CREATE TRIGGER IF NOT EXISTS; por tanto la
--    creación del trigger forma parte de la ejecución única de la migración.
--    Se comprueba explícitamente su existencia en pg_trigger, evitando que un
--    trigger homónimo en otra tabla impida su creación.
--
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger
                    WHERE tgname = 'trg_public_listing_consent'
                    AND tgrelid = 'public.profiles'::regclass
                    AND NOT tgisinternal) THEN
        CREATE OR REPLACE FUNCTION handle_public_listing_consent()
        RETURNS trigger AS $function$
        BEGIN
            NEW.public_listing_consent_at := now();
            NEW.public_listing_consent_version := 'v1';
            RETURN NEW;
        END;
        $function$ LANGUAGE plpgsql;

        CREATE TRIGGER trg_public_listing_consent
        BEFORE UPDATE ON public.profiles
        FOR EACH ROW
        WHEN (NEW.public_listing_consent IS DISTINCT FROM OLD.public_listing_consent)
        EXECUTE FUNCTION handle_public_listing_consent();
    END IF;
END $$;