import * as Sentry from '@sentry/react';
import { reactRouterBrowserTracingIntegration } from '@sentry/react/react-router';

const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;

if (!dsn) {
  // Sin DSN no se inicializa: evita reportar a una cuenta ajena o quemar cuota.
  // Configurar VITE_SENTRY_DSN en Netlify para activar.
} else {
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    integrations: [reactRouterBrowserTracingIntegration()],
    tracesSampleRate: 0.1,
    tracePropagationTargets: [/^\//],
  });
}
