import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  init: vi.fn(),
  capture: vi.fn(),
  register: vi.fn(),
  startSessionRecording: vi.fn(),
  stopSessionRecording: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
}));

vi.mock('posthog-js', () => ({
  default: {
    init: (...args: unknown[]) => mocks.init(...args),
    capture: (...args: unknown[]) => mocks.capture(...args),
    register: (...args: unknown[]) => mocks.register(...args),
    startSessionRecording: (...args: unknown[]) => mocks.startSessionRecording(...args),
    stopSessionRecording: (...args: unknown[]) => mocks.stopSessionRecording(...args),
    opt_in_capturing: (...args: unknown[]) => mocks.opt_in_capturing(...args),
    opt_out_capturing: (...args: unknown[]) => mocks.opt_out_capturing(...args),
    get_distinct_id: () => 'test-distinct-id',
  },
}));

import { posthog, resetPostHogForTests, sanitizePostHogEvent } from './posthogLoader';
import { ensurePostHog } from './consentTrackers';
import { CONSENT_STORAGE_KEY } from './cookieConsent';

function seedConsent(analytics: boolean) {
  window.localStorage.setItem(
    CONSENT_STORAGE_KEY,
    JSON.stringify({
      version: '1',
      necessary: true,
      analytics,
      marketing: false,
      preferences: false,
      timestamp: new Date().toISOString(),
    }),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  resetPostHogForTests();
  Object.values(mocks).forEach((fn) => fn.mockClear());
});

describe('PostHog pre-consent: sin replay', () => {
  it('GIVEN analytics=false, WHEN hay eventos y luego analytics=true, THEN los anteriores NO se envían y solo los nuevos sí', async () => {
    // GIVEN analytics=false (sin decisión guardada)
    expect(window.localStorage.getItem(CONSENT_STORAGE_KEY)).toBeNull();

    // WHEN ocurren eventos PostHog pre-consentimiento
    posthog.capture('pre_cta_clicked', { location: 'hero' });
    posthog.capture('pre_page_viewed', { page_path: '/' });
    posthog.register({ pre_prop: true });

    // AND posteriormente analytics=true (otorgamiento) + init una sola vez
    seedConsent(true);
    await ensurePostHog();
    await ensurePostHog();
    expect(mocks.init).toHaveBeenCalledTimes(1);

    // THEN los eventos anteriores NO son enviados (sin replay)
    const sentEvents = mocks.capture.mock.calls.map((call) => call[0]);
    expect(sentEvents).not.toContain('pre_cta_clicked');
    expect(sentEvents).not.toContain('pre_page_viewed');
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(mocks.register).not.toHaveBeenCalled();

    // AND únicamente eventos nuevos posteriores al consentimiento sí se envían
    posthog.capture('post_cta_clicked', { location: 'hero' });
    expect(mocks.capture).toHaveBeenCalledTimes(1);
    expect(mocks.capture).toHaveBeenCalledWith('post_cta_clicked', { location: 'hero' });
  });

  it('con analytics=false persistido, los eventos se descartan aunque haya init previo revocado', async () => {
    seedConsent(true);
    await ensurePostHog();
    expect(mocks.init).toHaveBeenCalledTimes(1);

    // Revocación: instancia existe, pero el facade directo también debe
    // respetar... (la revocación real la aplica disablePostHog + opt-out;
    // aquí se verifica que sin consentimiento no se encola nada nuevo que
    // pueda reenviarse en un init futuro)
    seedConsent(false);
    window.localStorage.setItem(
      CONSENT_STORAGE_KEY,
      JSON.stringify({
        version: '1',
        necessary: true,
        analytics: false,
        marketing: false,
        preferences: false,
        timestamp: new Date().toISOString(),
      }),
    );
    resetPostHogForTests();
    mocks.capture.mockClear();
    posthog.capture('revoked_event');
    seedConsent(true);
    await ensurePostHog();
    expect(mocks.capture).not.toHaveBeenCalledWith(
      'revoked_event',
      expect.anything(),
    );
  });
});

describe('PostHog URL sanitization before_send', () => {
  it('registra el hook before_send al inicializar', async () => {
    seedConsent(true);
    await ensurePostHog();
    const config = mocks.init.mock.calls[0][1] as { before_send?: unknown };
    expect(typeof config.before_send).toBe('function');
  });

  it('elimina query y fragmento de props URL automáticas y conserva atribución explícita', () => {
    const sanitized = sanitizePostHogEvent({
      uuid: 'event-1',
      event: '$pageview',
      properties: {
        $current_url: 'https://legalup.cl/abogado?rut=12345678-9&email=test@example.com#fragmento-sensible',
        $referrer: 'https://legalup.cl/mensajes?email=test@example.com#token=secreto',
        $initial_current_url: 'https://legalup.cl/abogado?rut=12345678-9#inicial',
        $initial_referrer: 'https://legalup.cl/mensajes?token=secreto',
        $session_entry_url: 'https://legalup.cl/abogado?utm_source=google#entrada',
        $session_entry_referrer: 'https://legalup.cl/mensajes?email=test@example.com',
        $pathname: '/abogado',
        utm_source: 'google',
        utm_campaign: 'arriendo',
      },
    });

    expect(sanitized?.properties).toEqual({
      $current_url: 'https://legalup.cl/abogado',
      $referrer: 'https://legalup.cl/mensajes',
      $initial_current_url: 'https://legalup.cl/abogado',
      $initial_referrer: 'https://legalup.cl/mensajes',
      $session_entry_url: 'https://legalup.cl/abogado',
      $session_entry_referrer: 'https://legalup.cl/mensajes',
      $pathname: '/abogado',
      utm_source: 'google',
      utm_campaign: 'arriendo',
    });
    expect(JSON.stringify(sanitized)).not.toContain('12345678-9');
    expect(JSON.stringify(sanitized)).not.toContain('test@example.com');
    expect(JSON.stringify(sanitized)).not.toContain('fragmento-sensible');
    expect(JSON.stringify(sanitized)).not.toContain('token=secreto');
  });

  it('sanea URLs relativas o inválidas sin lanzar y respeta eventos nulos', () => {
    expect(sanitizePostHogEvent(null)).toBeNull();
    expect(
      sanitizePostHogEvent({
        uuid: 'event-2',
        event: '$current_url',
        properties: {
          $current_url: '/abogado?rut=123#token',
          $referrer: '',
        },
      })?.properties,
    ).toEqual({
      $current_url: '/abogado',
      $referrer: '',
    });
  });

  it('sanea las propiedades URL de $set_once de nivel superior y conserva las demás propiedades', () => {
    const sanitized = sanitizePostHogEvent({
      uuid: 'event-3',
      event: '$identify',
      properties: {
        $current_url: 'https://legalup.cl/abogado?rut=11111111-1#fragmento',
      },
      $set_once: {
        $initial_current_url: 'https://legalup.cl/abogado?rut=12345678-9&email=test@example.com#inicial',
        $initial_referrer: 'https://www.google.com/search?q=rut+12345678-9#resultado',
        $session_entry_url: 'https://legalup.cl/mensajes?token=secreto&email=test@example.com#entrada',
        $session_entry_referrer: '/mensajes?email=test@example.com#fragmento',
        plan: 'pro',
        user_role: 'lawyer',
        $initial_referring_domain: 'www.google.com',
      },
    });

    expect(sanitized?.$set_once).toEqual({
      $initial_current_url: 'https://legalup.cl/abogado',
      $initial_referrer: 'https://www.google.com/search',
      $session_entry_url: 'https://legalup.cl/mensajes',
      $session_entry_referrer: '/mensajes',
      plan: 'pro',
      user_role: 'lawyer',
      $initial_referring_domain: 'www.google.com',
    });
    expect(sanitized?.properties.$current_url).toBe('https://legalup.cl/abogado');
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain('12345678-9');
    expect(serialized).not.toContain('11111111-1');
    expect(serialized).not.toContain('test@example.com');
    expect(serialized).not.toContain('token=secreto');
    expect(serialized).not.toContain('q=rut');
    expect(serialized).not.toContain('#inicial');
    expect(serialized).not.toContain('#resultado');
    expect(serialized).not.toContain('#entrada');
  });

  it('sanea $set_once anidado en properties y no altera propiedades no URL', () => {
    const sanitized = sanitizePostHogEvent({
      uuid: 'event-4',
      event: '$set',
      properties: {
        distinct_id: 'user-123',
        $set_once: {
          $initial_current_url: 'https://legalup.cl/perfil?token=abc#fragmento',
          $session_entry_referrer: 'https://legalup.cl/casos?rut=99.999.999-9#token',
          initial_plan: 'pro',
        },
      },
    });

    expect(sanitized?.properties).toEqual({
      distinct_id: 'user-123',
      $set_once: {
        $initial_current_url: 'https://legalup.cl/perfil',
        $session_entry_referrer: 'https://legalup.cl/casos',
        initial_plan: 'pro',
      },
    });
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain('99.999.999-9');
    expect(serialized).not.toContain('token=abc');
    expect(serialized).not.toContain('#fragmento');
  });

  it('preserva valores legítimos no URL de $set_once y no muta el evento original', () => {
    const original = {
      uuid: 'event-5',
      event: '$identify',
      properties: {
        plan: 'pro',
      },
      $set_once: {
        plan: 'pro',
        active: true,
        seats: 3,
        nullable: null,
        $initial_current_url: 'https://legalup.cl/perfil?token=abc#fragmento',
      },
    };

    const sanitized = sanitizePostHogEvent(original);

    expect(sanitized?.$set_once).toEqual({
      plan: 'pro',
      active: true,
      seats: 3,
      nullable: null,
      $initial_current_url: 'https://legalup.cl/perfil',
    });
    expect(original.$set_once.$initial_current_url).toBe('https://legalup.cl/perfil?token=abc#fragmento');
    expect(sanitized?.properties.plan).toBe('pro');
  });
});
