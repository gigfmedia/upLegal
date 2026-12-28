import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { captureMock, isOwnerActiveMock } = vi.hoisted(() => ({
  captureMock: vi.fn(),
  isOwnerActiveMock: vi.fn(() => false),
}));

vi.mock('./posthogLoader', () => ({
  posthog: { capture: captureMock },
}));

vi.mock('./owner', () => ({
  isOwnerActive: isOwnerActiveMock,
}));

import { trackEvent, track } from './track';

const gtagMock = vi.fn();

function setUrl(path: string) {
  window.history.replaceState({}, '', path);
}

describe('trackEvent page_path privacy', () => {
  beforeEach(() => {
    captureMock.mockClear();
    gtagMock.mockClear();
    isOwnerActiveMock.mockReturnValue(false);
    (window as any).gtag = gtagMock;
    setUrl('/');
  });

  afterEach(() => {
    try {
      setUrl('/');
    } catch {}
  });

  it('no envía query string ni fragmento con datos sensibles en page_path', () => {
    setUrl('/abogado?rut=12345678-9&email=test@example.com#fragmento-sensible');

    trackEvent('lawyer_profile_viewed', { lawyer_id: 'L1' });

    expect(captureMock).toHaveBeenCalledTimes(1);
    const [eventName, props] = captureMock.mock.calls[0];
    expect(eventName).toBe('lawyer_profile_viewed');
    expect(props.page_path).toBe('/abogado');

    const serialized = JSON.stringify(props);
    expect(serialized).not.toContain('12345678-9');
    expect(serialized).not.toContain('test@example.com');
    expect(serialized).not.toContain('rut=');
    expect(serialized).not.toContain('email=');
    expect(serialized).not.toContain('fragmento-sensible');
    expect(serialized).not.toContain('?');

    expect(gtagMock).toHaveBeenCalledTimes(1);
    expect(gtagMock).toHaveBeenCalledWith(
      'event',
      'lawyer_profile_viewed',
      expect.objectContaining({ page_path: '/abogado', lawyer_id: 'L1' })
    );
  });

  it('descarta parámetros arbitrarios y sanea el page_path provisto por el caller', () => {
    setUrl('/blog/articulo?token=secreto&utm_source=newsletter#seccion');

    trackEvent('commercial_cta_clicked', {
      page_path: '/blog/articulo?token=secreto&utm_source=newsletter&utm_medium=email&foo=bar#seccion',
      legal_category: 'civil',
    });

    const props = captureMock.mock.calls[0][1];
    expect(props.page_path).toBe('/blog/articulo');

    const serialized = JSON.stringify(props);
    expect(serialized).not.toContain('token=secreto');
    expect(serialized).not.toContain('utm_source');
    expect(serialized).not.toContain('utm_medium');
    expect(serialized).not.toContain('foo=bar');
    expect(serialized).not.toContain('seccion');

    expect(gtagMock.mock.calls[0][2]).toEqual(expect.objectContaining({ page_path: '/blog/articulo' }));
  });

  it('conserva correctamente el pathname', () => {
    setUrl('/blog/guia-arriendo/?x=1#frag');

    trackEvent('page_test', {});

    expect(captureMock.mock.calls[0][1].page_path).toBe('/blog/guia-arriendo/');
  });

  it('conserva atribución comercial y propiedades de negocio sin tocar utm_* explícitos', () => {
    setUrl('/checkout?utm_source=email&utm_campaign=pro#frag');

    trackEvent('booking_paid', {
      booking_id: 'B-1',
      payment_id: 'P-1',
      lawyer_id: 'L1',
      value: 55000,
      currency: 'CLP',
      utm_source: 'email',
      utm_medium: 'outbound',
      utm_campaign: 'pro_validation_oct_2026',
      article_slug: 'art-1',
      source: 'booking_page',
    });

    expect(captureMock.mock.calls[0][1]).toMatchObject({
      booking_id: 'B-1',
      payment_id: 'P-1',
      lawyer_id: 'L1',
      value: 55000,
      currency: 'CLP',
      utm_source: 'email',
      utm_medium: 'outbound',
      utm_campaign: 'pro_validation_oct_2026',
      article_slug: 'art-1',
      source: 'booking_page',
      page_path: '/checkout',
    });
  });

  it('stripPII sigue filtrando datos personales y descripciones del problema', () => {
    setUrl('/problema?rut=12345678-9');

    trackEvent('problem_started', {
      email: 'a@b.com',
      user_email: 'x@y.com',
      phone: '+56912345678',
      user_phone: '+56812345678',
      rut: '12345678-9',
      address: 'Calle 1',
      description: 'mi caso',
      problem_description: 'detalle del problema',
      legal_category: 'laboral',
      article_slug: 'art-1',
    });

    const props = captureMock.mock.calls[0][1];
    expect(props.legal_category).toBe('laboral');
    expect(props.article_slug).toBe('art-1');
    for (const key of [
      'email',
      'user_email',
      'phone',
      'user_phone',
      'rut',
      'address',
      'description',
      'problem_description',
    ]) {
      expect(props).not.toHaveProperty(key);
    }
    const serialized = JSON.stringify(props);
    expect(serialized).not.toContain('a@b.com');
    expect(serialized).not.toContain('12345678-9');
    expect(serialized).not.toContain('Calle 1');
    expect(serialized).not.toContain('mi caso');
  });

  it('mantiene la deduplicación de booking_paid', () => {
    setUrl('/booking/b-1');

    trackEvent('booking_paid', { booking_id: 'B-DEDUP' });
    trackEvent('booking_paid', { booking_id: 'B-DEDUP' });

    expect(captureMock).toHaveBeenCalledTimes(1);
    expect(gtagMock).toHaveBeenCalledTimes(1);
  });

  it('mantiene el aislamiento del propietario', () => {
    isOwnerActiveMock.mockReturnValue(true);
    setUrl('/abogado?email=test@example.com#frag');

    trackEvent('lawyer_profile_viewed', { lawyer_id: 'L1' });

    expect(captureMock).not.toHaveBeenCalled();
    expect(gtagMock).not.toHaveBeenCalled();
  });

  it('mantiene el marcado de tráfico interno sin exponer query string', () => {
    setUrl('/lawyer/abc?rut=12345678-9#frag');

    trackEvent('lawyer_profile_viewed', { lawyer_id: 'L1' });

    const props = captureMock.mock.calls[0][1];
    expect(props.is_internal).toBe(true);
    expect(props.page_path).toBe('/lawyer/abc');
    expect(JSON.stringify(props)).not.toContain('12345678-9');
  });

  it('no rompe el tracking de lawyer_profile_viewed', () => {
    setUrl('/abogado/123?rut=12345678-9#bio');

    track.lawyerProfileViewed({
      lawyer_id: 'lawyer-1',
      source: 'blog',
      cta_location: 'related_lawyers',
    });

    expect(captureMock).toHaveBeenCalledWith(
      'lawyer_profile_viewed',
      expect.objectContaining({
        lawyer_id: 'lawyer-1',
        source: 'blog',
        cta_location: 'related_lawyers',
        page_path: '/abogado/123',
      })
    );
    expect(gtagMock).toHaveBeenCalledWith(
      'event',
      'lawyer_profile_viewed',
      expect.objectContaining({
        lawyer_id: 'lawyer-1',
        page_path: '/abogado/123',
      })
    );
  });
});
