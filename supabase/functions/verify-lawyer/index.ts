import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import {
  createVerifyLawyerProxy,
  DEFAULT_RENDER_API_URL,
} from './proxy.ts';

/**
 * Edge Function de verificacion: proxy autenticado y acotado hacia Render.
 * La validacion de sesion, rate limits, scraping y persistencia viven en Render.
 */
const renderUrl = Deno.env.get('VERIFY_LAWYER_API_URL') || DEFAULT_RENDER_API_URL;
serve(createVerifyLawyerProxy({ renderUrl }));
