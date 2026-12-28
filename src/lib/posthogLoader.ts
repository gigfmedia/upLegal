import type { CaptureResult, PostHog } from 'posthog-js';
import { getStoredConsent } from './cookieConsent';

const URL_PROPERTY_KEYS = [
  '$current_url',
  '$referrer',
  '$initial_current_url',
  '$initial_referrer',
  '$session_entry_url',
  '$session_entry_referrer',
] as const;

export function sanitizePostHogUrl(raw: unknown): unknown {
  if (typeof raw !== 'string' || !raw) return raw;
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`;
  } catch {
    return raw.split('#')[0].split('?')[0];
  }
}

function sanitizeUrlProperties<T extends Record<string, unknown>>(properties: T): T {
  const sanitized: Record<string, unknown> = { ...properties };
  for (const key of URL_PROPERTY_KEYS) {
    const value = sanitized[key];
    if (typeof value === 'string') {
      sanitized[key] = sanitizePostHogUrl(value);
    }
  }
  return sanitized as T;
}

function sanitizeSetOnce<T>(value: T): T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return sanitizeUrlProperties(value as Record<string, unknown>) as T;
}

export function sanitizePostHogEvent(result: CaptureResult | null): CaptureResult | null {
  if (!result) return result;
  const properties = result.properties
    ? sanitizeUrlProperties(result.properties)
    : result.properties;
  if (properties?.$set_once !== undefined) {
    properties.$set_once = sanitizeSetOnce(properties.$set_once);
  }
  const sanitized: CaptureResult = { ...result, properties };
  if (result.$set_once !== undefined) {
    sanitized.$set_once = sanitizeSetOnce(result.$set_once);
  }
  return sanitized;
}

const posthogKey = import.meta.env.VITE_POSTHOG_KEY || 'phc_CSTbdRjVd5ffcXTJNXS8ZgNtfir4AA3TzU2CTrpvU73C';
const posthogHost = import.meta.env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com';

let posthogInstance: PostHog | null = null;
let loadPromise: Promise<PostHog> | null = null;

// Cola acotada al vuelo de init: solo acumula llamadas hechas CON
// consentimiento analytics vigente (entre loadPostHog() y su init).
// Sin consentimiento, las llamadas se descartan (nunca se encolan ni se
// reproducen después). Sin replay de eventos pre-consentimiento.
const pendingCalls: Array<() => void> = [];

/** `true` solo si el usuario otorgó consentimiento analytics (versión válida). */
const hasAnalyticsConsent = (): boolean => {
  try {
    return getStoredConsent()?.analytics === true;
  } catch {
    return false;
  }
};

export const loadPostHog = (): Promise<PostHog> => {
  if (loadPromise) return loadPromise;

  loadPromise = import('posthog-js')
    .then((mod) => {
      const posthog = mod.default;
      posthog.init(posthogKey, {
        api_host: posthogHost,
        defaults: '2026-01-30',
        person_profiles: 'identified_only',
        before_send: sanitizePostHogEvent,
      });
      posthogInstance = posthog;
      const queued = pendingCalls.splice(0, pendingCalls.length);
      queued.forEach((call) => {
        try {
          call();
        } catch {
          // noop — nunca dejar que la cola rompa el flujo
        }
      });
      return posthog;
    })
    .catch((err) => {
      loadPromise = null;
      throw err;
    });

  return loadPromise;
};

const runWhenReady = (call: (posthog: PostHog) => void): void => {
  if (posthogInstance) {
    try {
      call(posthogInstance);
    } catch {
      // noop
    }
    return;
  }
  // Sin consentimiento analytics: descartar, NO encolar. Los eventos
  // pre-consentimiento no deben conservarse para un replay posterior.
  if (!hasAnalyticsConsent()) return;
  pendingCalls.push(() => {
    try {
      if (posthogInstance) call(posthogInstance);
    } catch {
      // noop
    }
  });
};

export const getPostHogInstance = (): PostHog | null => posthogInstance;

/**
 * Vacía la cola de vuelo (se usa al revocar opcionales: nada pendiente debe
 * viajar sin consentimiento vigente).
 */
export const dropPendingCalls = (): void => {
  pendingCalls.splice(0, pendingCalls.length);
};

/** Solo para tests: resetea el singleton y la cola. */
export const resetPostHogForTests = (): void => {
  posthogInstance = null;
  loadPromise = null;
  pendingCalls.splice(0, pendingCalls.length);
};

// Facade con gate de consentimiento: sin `analytics === true` las llamadas
// se descartan (sin cola ni replay). Con consentimiento, los métodos se
// encolan solo durante el vuelo de init y luego van directo a la instancia,
// así la captura comienza desde el momento del consentimiento.
export const posthog = {
  register: (properties: Record<string, unknown>): void => {
    runWhenReady((ph) => ph.register(properties));
  },
  capture: (event_name: string, properties?: Record<string, unknown>): void => {
    runWhenReady((ph) => ph.capture(event_name, properties));
  },
  /**
   * FASE 1B — identify centralizado. Solo corre con consentimiento analytics
   * vigente (vía runWhenReady) y nunca antes de una sesión válida: los
   * callers (proAnalytics) garantizan el user.id de Supabase Auth.
   * Nunca pasar email/RUT/nombre como identificador.
   */
  identify: (distinctId: string): void => {
    if (!distinctId) return;
    runWhenReady((ph) => ph.identify(distinctId));
  },
  /**
   * FASE 1B — reset centralizado (logout / cambio de cuenta). Solo actúa
   * sobre instancia existente: sin init no hay nada que resetear y no se
   * encola (un reset diferido podría limpiar la identidad equivocada).
   */
  reset: (): void => {
    if (posthogInstance) {
      try {
        posthogInstance.reset();
      } catch {
        // noop
      }
    }
  },
  startSessionRecording: (): void => {
    runWhenReady((ph) => ph.startSessionRecording());
  },
  get_distinct_id: (): string | null => posthogInstance?.get_distinct_id() ?? null,
};