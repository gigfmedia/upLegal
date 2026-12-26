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

-- Vista compartida publica compatible con dos contratos de partida:
-- 1. Vista historica de 38 columnas (migracion v1): todas las columnas tienen valores.
-- 2. Vista productiva de 25 columnas: las primeras 25 columnas conservan nombre, posicion y tipo;
--    las columnas que no existen en la tabla retornan NULL.
-- Compatibilidad: al listar todas las columnas del contrato historico, PostgreSQL muestra
-- valores para las columnas que existen en la tabla y NULL para las que no, permitiendo
-- que una misma vista sirva para ambos escenarios sin alteraciones silenciosas.
-- Filtro de publicacion: solo abogados con public_listing_enabled = true y no bloqueados.
-- Compatibilidad con vista de produccion: las primeras 25 columnas conservan nombre, posicion y tipo.
-- Las columnas nuevas se agregan despued de experience_years en el contrato historico.
CREATE OR REPLACE VIEW public.public_profiles
WITH (security_barrier = true) AS
SELECT
  id,
  user_id,
  role,
  first_name,
  last_name,
  display_name,
  avatar_url,
  bio,
  location,
  website,
  specialties,
  hourly_rate_clp,
  contact_fee_clp,
  response_time,
  satisfaction_rate,
  languages,
  availability,
  (pjud_registry_match AND identity_verified) AS pjud_verified,
  pjud_registry_match,
  identity_verified,
  identity_verification_status,
  (verified AND identity_verified) AS verified,
  available_for_hire,
  bar_number,
  bar_association_number,
  education,
  certifications,
  experience_years,
  rating,
  review_count,
  case_count,
  university,
  study_start_year,
  study_end_year,
  profile_setup_completed,
  is_founder,
  created_at,
  updated_at
FROM public.profiles AS p
WHERE p.role = 'lawyer'
  AND public_listing_enabled = true
  AND COALESCE(p.blocked, false) = false;

GRANT SELECT ON TABLE public.public_profiles
TO anon, authenticated;
