import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const rpcState = vi.hoisted(() => ({
  result: { data: { success: true, data: { public_listing_enabled: false } }, error: null } as {
    data: unknown;
    error: Error | null;
  },
}));

vi.mock('@/lib/supabaseClient', () => ({
  supabase: {
    rpc: vi.fn(async () => rpcState.result),
  },
}));

const updatePublicListing = vi.hoisted(() => vi.fn());
vi.mock('@/lib/profileRoleApi', () => ({
  updatePublicListing,
}));

import { PublicListingCard } from './PublicListingCard';

beforeEach(() => {
  rpcState.result = { data: { success: true, data: { public_listing_enabled: false } }, error: null };
  updatePublicListing.mockReset();
});

describe('PublicListingCard — consentimiento de publicación', () => {
  it('no permite publicar sin marcar consentimiento explícito', async () => {
    render(<PublicListingCard />);
    expect(await screen.findByText('No publicado')).toBeInTheDocument();
    const publishButton = screen.getByRole('button', { name: 'Publicar mi perfil' });
    expect(publishButton).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox'));
    expect(publishButton).toBeEnabled();
    expect(updatePublicListing).not.toHaveBeenCalled();
  });

  it('publica enviando consentimiento true y refleja el estado confirmado', async () => {
    updatePublicListing.mockResolvedValue({ success: true, public_listing_enabled: true });
    render(<PublicListingCard />);
    await screen.findByText('No publicado');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Publicar mi perfil' }));

    await waitFor(() => expect(updatePublicListing).toHaveBeenCalledWith(true, true));
    expect(await screen.findByText('Publicado')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retirar de búsqueda pública' })).toBeInTheDocument();
  });

  it('si el servidor falla no cambia a publicado y muestra error', async () => {
    updatePublicListing.mockRejectedValue(new Error('No se pudo actualizar la publicación de tu perfil.'));
    render(<PublicListingCard />);
    await screen.findByText('No publicado');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Publicar mi perfil' }));

    expect(await screen.findByText('No se pudo actualizar la publicación de tu perfil.')).toBeInTheDocument();
    expect(screen.getByText('No publicado')).toBeInTheDocument();
  });

  it('perfil ya publicado permite retirar sin exigir nuevo consentimiento', async () => {
    rpcState.result = { data: { success: true, data: { public_listing_enabled: true } }, error: null };
    updatePublicListing.mockResolvedValue({ success: true, public_listing_enabled: false });
    render(<PublicListingCard />);
    expect(await screen.findByText('Publicado')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retirar de búsqueda pública' }));

    await waitFor(() => expect(updatePublicListing).toHaveBeenCalledWith(false, false));
    expect(await screen.findByText('No publicado')).toBeInTheDocument();
  });

  it('error al cargar estado muestra error y no habilita publicar por accidente', async () => {
    rpcState.result = { data: { success: false, error: 'PROFILE_NOT_FOUND' }, error: null };
    render(<PublicListingCard />);
    expect(await screen.findByText('PROFILE_NOT_FOUND')).toBeInTheDocument();
    expect(screen.getByText('No publicado')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publicar mi perfil' })).toBeDisabled();
  });
});
