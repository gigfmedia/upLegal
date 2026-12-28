import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { usePageTracking } from '@/hooks/usePageTracking';

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  from: vi.fn(),
  getUser: vi.fn(),
  getStoredConsent: vi.fn(),
  subscribeConsent: vi.fn(),
}));

vi.mock('@/lib/supabaseClient', () => ({
  supabase: {
    from: (...args: unknown[]) => mocks.from(...args),
    auth: { getUser: () => mocks.getUser() },
  },
}));

vi.mock('@/lib/cookieConsent', () => ({
  getStoredConsent: () => mocks.getStoredConsent(),
  subscribeConsent: (listener: unknown) => mocks.subscribeConsent(listener),
}));

function Probe() {
  usePageTracking();
  return null;
}

function renderAt(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Probe />
    </MemoryRouter>
  );
}

function setWindowLocation(value: { hostname: string; pathname: string; search: string }) {
  Object.defineProperty(window, 'location', {
    value,
    writable: true,
    configurable: true,
  });
}

function setDocumentReferrer(value: string) {
  Object.defineProperty(document, 'referrer', {
    value,
    configurable: true,
  });
}

function insertedRow(): Record<string, unknown> {
  return mocks.insert.mock.calls[0][0][0] as Record<string, unknown>;
}

describe('usePageTracking', () => {
  beforeEach(() => {
    mocks.insert.mockReset().mockResolvedValue({ error: null });
    mocks.from.mockReset().mockImplementation(() => ({ insert: mocks.insert }));
    mocks.getUser.mockReset().mockResolvedValue({ data: { user: { id: 'user-1' } } });
    mocks.getStoredConsent.mockReset().mockReturnValue({ analytics: true });
    mocks.subscribeConsent.mockReset().mockImplementation(() => () => {});
    localStorage.clear();
    (window as Window & { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback = (cb) => {
      cb();
      return 1;
    };
  });

  afterEach(() => {
    cleanup();
    setDocumentReferrer('');
  });

  it('registra page_path sin query ni fragmento en page_views', async () => {
    setWindowLocation({
      hostname: 'legalup.cl',
      pathname: '/abogado',
      search: '?rut=12345678-9&email=test@example.com',
    });

    renderAt('/abogado?rut=12345678-9&email=test@example.com#token=secreto');

    await waitFor(() => expect(mocks.insert).toHaveBeenCalledTimes(1));
    expect(mocks.from).toHaveBeenCalledWith('page_views');
    const row = insertedRow();
    expect(row).toMatchObject({ page_path: '/abogado', user_id: 'user-1' });
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain('12345678-9');
    expect(serialized).not.toContain('test@example.com');
    expect(serialized).not.toContain('token=secreto');
    expect(row.page_path).not.toContain('?');
    expect(row.page_path).not.toContain('#');
  });

  it('registra page_path sin query ni fragmento al otorgar consentimiento tardío', async () => {
    let consentListener: ((stored: { analytics: boolean }) => void) | undefined;
    mocks.getStoredConsent.mockReturnValue(null);
    mocks.subscribeConsent.mockImplementation((listener: (stored: { analytics: boolean }) => void) => {
      consentListener = listener;
      return () => {};
    });
    setWindowLocation({
      hostname: 'legalup.cl',
      pathname: '/reset-password',
      search: '?token_hash=secreto&type=recovery&email=test@example.com',
    });

    renderAt('/reset-password?token_hash=secreto&type=recovery&email=test@example.com');
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(consentListener).toBeDefined();

    act(() => {
      consentListener?.({ analytics: true });
    });

    await waitFor(() => expect(mocks.insert).toHaveBeenCalledTimes(1));
    const row = insertedRow();
    expect(row).toMatchObject({ page_path: '/reset-password' });
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain('token_hash');
    expect(serialized).not.toContain('test@example.com');
    expect(row.page_path).not.toContain('?');
  });

  it('registra referrer solo con origen y pathname en el insert normal', async () => {
    setDocumentReferrer('https://legalup.cl/mensajes?email=test%40example.com#token=secreto');
    setWindowLocation({
      hostname: 'legalup.cl',
      pathname: '/abogado',
      search: '?rut=12345678-9',
    });

    renderAt('/abogado?rut=12345678-9');

    await waitFor(() => expect(mocks.insert).toHaveBeenCalledTimes(1));
    const row = insertedRow();
    expect(row.referrer).toBe('https://legalup.cl/mensajes');
    expect(JSON.stringify(row)).not.toContain('test%40example.com');
    expect(JSON.stringify(row)).not.toContain('token=secreto');
  });

  it('registra referrer saneado o null al otorgar consentimiento tardío', async () => {
    let consentListener: ((stored: { analytics: boolean }) => void) | undefined;
    mocks.getStoredConsent.mockReturnValue(null);
    mocks.subscribeConsent.mockImplementation((listener: (stored: { analytics: boolean }) => void) => {
      consentListener = listener;
      return () => {};
    });
    setDocumentReferrer('https://legalup.cl/reset-password?token_hash=secreto#fragmento');
    setWindowLocation({
      hostname: 'legalup.cl',
      pathname: '/reset-password',
      search: '',
    });

    renderAt('/reset-password');
    act(() => {
      consentListener?.({ analytics: true });
    });

    await waitFor(() => expect(mocks.insert).toHaveBeenCalledTimes(1));
    expect(insertedRow().referrer).toBe('https://legalup.cl/reset-password');
  });

  it('descarta referrer vacío o inválido', async () => {
    setDocumentReferrer('no-es-una-url');
    setWindowLocation({
      hostname: 'legalup.cl',
      pathname: '/blog/guia-arriendo/',
      search: '',
    });

    renderAt('/blog/guia-arriendo/');

    await waitFor(() => expect(mocks.insert).toHaveBeenCalledTimes(1));
    expect(insertedRow().referrer).toBeNull();
  });

  it('conserva el pathname legítimo sin alterar la ruta', async () => {
    setWindowLocation({
      hostname: 'legalup.cl',
      pathname: '/blog/guia-arriendo/',
      search: '',
    });

    renderAt('/blog/guia-arriendo/');

    await waitFor(() => expect(mocks.insert).toHaveBeenCalledTimes(1));
    expect(insertedRow().page_path).toBe('/blog/guia-arriendo/');
  });
});
