DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'public_listing_enabled'
  ) THEN
    ALTER TABLE public.profiles ADD COLUMN public_listing_enabled boolean DEFAULT false;
    COMMENT ON COLUMN public.profiles.public_listing_enabled IS 'Controla la visibilidad pública del perfil del abogado. Determina si el abogado aparece en el escaparate público. Visto por la vista public.public_profiles.';
  END IF;
END$$;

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
    pjud_verified,
    created_at,
    updated_at,
    rating,
    review_count,
    verified,
    is_founder,
    experience_years
FROM public.profiles
WHERE role = 'lawyer'
  AND COALESCE(blocked, false) = false
  AND public_listing_enabled = true;

GRANT SELECT ON TABLE public.public_profiles
TO anon, authenticated;