-- ==================== Down migration (separate document) ====================
-- This script reverses the changes made by 20261211120000_add_public_listing_consent_and_profiles_public.sql.
-- It is provided for documentation and manual review; do not execute automatically in production.

-- 1. Remove the column‑level SELECT grants for anon andAuthenticated.
REVOKE SELECT (role, blocked, public_listing_consent)
      ON public.profiles FROM anon;
REVOKE SELECT (role, blocked, public_listing_consent)
      ON public.profiles FROM authenticated;

-- 2. Re‑grant the historic column‑level SELECT that were in place before this
--    migration (for reversibility awareness).  El patrón es el mismo que el
--    revocado en el punto 2 de la UP; sirve como referencia y no se ejecuta
--    automáticamente.
REVOKE SELECT (id, first_name, last_name, display_name, avatar_url, specialties,
               location, website, available_for_hire, rating, review_count,
               experience_years, hourly_rate_clp, contact_fee_clp)
      ON public.profiles FROM anon;
REVOKE SELECT (id, first_name, last_name, display_name, avatar_url, specialties,
               location, website, available_for_hire, rating, review_count,
               experience_years, hourly_rate_clp, contact_fee_clp)
      ON public.profiles FROM authenticated;

-- 3. Quitar los grants de SELECT a nivel de columna añadidos en up (puntos 3 y 3b).
--    Nota: los revokes de los puntos 1 y 2 ya han eliminado esos privilegios;
--    estos REVOKE son idempotentes y se incluyen solo para documentación.
REVOKE SELECT (role, blocked, public_listing_consent)
      ON public.profiles FROM anon;
REVOKE SELECT (role, blocked, public_listing_consent)
      ON public.profiles FROM authenticated;
REVOKE SELECT (id)
      ON public.profiles FROM anon;
REVOKE SELECT (id)
      ON public.profiles FROM authenticated;

-- 3. Eliminar el trigger y la función de registro de consentimiento.
DROP TRIGGER IF EXISTS trg_public_listing_consent ON public.profiles;
DROP FUNCTION IF EXISTS handle_public_listing_consent();

-- 4. Eliminar las políticas RLS creadas en up.
DROP POLICY IF EXISTS "Public read with consent" ON public.profiles;
DROP POLICY IF EXISTS "Own profile read" ON public.profiles;
DROP POLICY IF EXISTS "Own profile update" ON public.profiles;

-- 5. Eliminar la vista pública.
DROP VIEW IF EXISTS public.profiles_public;

-- 5. Advertencia: al borrar las columnas de consentimiento se perderán los valores
--    de public_listing_consent, public_listing_consent_at y public_listing_consent_version
--    que hubieran sido registrados anteriormente.
-- 6. Borrar las columnas de consentimiento añadidas en up.
ALTER TABLE public.profiles
DROP COLUMN IF EXISTS public_listing_consent,
DROP COLUMN IF EXISTS public_listing_consent_at,
DROP COLUMN IF EXISTS public_listing_consent_version;