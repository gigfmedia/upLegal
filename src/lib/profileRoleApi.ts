import { supabase } from '@/lib/supabaseClient';

function resolveApiBaseUrl() {
  const envBase = import.meta.env.VITE_API_BASE_URL?.trim();
  if (envBase) {
    return envBase.replace(/\/$/, '');
  }
  if (typeof window !== 'undefined') {
    if (window.location.hostname === 'localhost') {
      return 'http://localhost:3001';
    }
    return window.location.origin.replace(/\/$/, '');
  }
  return '';
}

async function getAuthHeaders() {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session?.access_token) {
    throw new Error('Debes iniciar sesión para continuar');
  }
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${session.access_token}`,
  };
}

export async function persistProfileRole(role: 'client' | 'lawyer'): Promise<{
  success?: boolean;
  already?: boolean;
  role?: string;
  error?: string;
}> {
  const headers = await getAuthHeaders();
  const response = await fetch(`${resolveApiBaseUrl()}/api/profile/role`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ role }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || 'No se pudo guardar tu rol.');
  }
  return body;
}

export async function updatePublicListing(
  enabled: boolean,
  consent: boolean,
): Promise<{ success?: boolean; public_listing_enabled: boolean; error?: string }> {
  const headers = await getAuthHeaders();
  const response = await fetch(`${resolveApiBaseUrl()}/api/profile/public-listing`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ enabled, consent }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || 'No se pudo actualizar la publicación de tu perfil.');
  }
  if (typeof body.public_listing_enabled !== 'boolean') {
    throw new Error('Respuesta inesperada del servidor.');
  }
  return body;
}

export async function persistCompanyProfileRole(input: {
  first_name: string;
  last_name: string;
  display_name: string;
}): Promise<{ success?: boolean; already?: boolean; role?: string; error?: string }> {
  const headers = await getAuthHeaders();
  const response = await fetch(`${resolveApiBaseUrl()}/api/profile/company-role`, {
    method: 'POST',
    headers,
    body: JSON.stringify(input),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || 'No se pudo actualizar tu perfil de empresa.');
  }
  return body;
}
