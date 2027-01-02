import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { supabase } from '@/lib/supabaseClient';
import { updatePublicListing } from '@/lib/profileRoleApi';

export function PublicListingCard() {
  const [enabled, setEnabled] = useState(false);
  const [consent, setConsent] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    if (!supabase || typeof supabase.rpc !== 'function') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { data, error: rpcError } = await supabase.rpc('get_my_private_profile');
      if (rpcError) throw rpcError;
      const payload = data as {
        success?: boolean;
        error?: string;
        data?: { public_listing_enabled?: boolean } | null;
      } | null;
      if (!payload?.success) {
        throw new Error(payload?.error || 'No se pudo cargar tu perfil.');
      }
      setEnabled(payload.data?.public_listing_enabled === true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar tu perfil.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const handleToggle = async (nextEnabled: boolean) => {
    if (nextEnabled && !consent) return;
    setSaving(true);
    setError(null);
    try {
      const result = await updatePublicListing(nextEnabled, nextEnabled ? consent : false);
      setEnabled(result.public_listing_enabled);
      if (result.public_listing_enabled) {
        setConsent(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar la publicación.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-lg border bg-white p-4 sm:p-6" aria-labelledby="public-listing-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="public-listing-title" className="text-base font-semibold text-gray-900">
            Perfil público
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Controla si tu perfil y tu disponibilidad aparecen en el buscador público de UpLegal.
          </p>
        </div>
        <span
          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
            enabled ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-700'
          }`}
        >
          {enabled ? 'Publicado' : 'No publicado'}
        </span>
      </div>

      {loading ? (
        <p className="mt-4 text-sm text-muted-foreground">Cargando estado de tu perfil…</p>
      ) : (
        <div className="mt-4 space-y-4">
          {enabled ? (
            <>
              <p className="text-sm text-gray-700">
                Tu perfil está visible públicamente. Puedes retirar la publicación en cualquier momento.
              </p>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => handleToggle(false)}
              >
                {saving ? 'Actualizando…' : 'Retirar de búsqueda pública'}
              </Button>
            </>
          ) : (
            <>
              <label className="flex items-start gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4"
                  checked={consent}
                  disabled={saving}
                  onChange={(event) => setConsent(event.target.checked)}
                />
                <span>
                  Autorizo que mi perfil profesional y disponibilidad sean visibles públicamente en UpLegal.
                </span>
              </label>
              <Button
                type="button"
                disabled={saving || !consent}
                onClick={() => handleToggle(true)}
              >
                {saving ? 'Actualizando…' : 'Publicar mi perfil'}
              </Button>
            </>
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
      )}
    </section>
  );
}
