import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabaseClient', () => ({
  supabase: { auth: {} },
}));
vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));
vi.mock('@/lib/proAnalytics', () => ({ captureSignUpStarted: vi.fn() }));
import { sanitizeInternalRedirect } from '@/lib/safeRedirect';
import { sanitizePostAuthRedirect } from '@/lib/googleAuth';
import { sanitizeRedirectForConsent } from '@/lib/legalConsent';

describe('sanitizeInternalRedirect', () => {
  it('acepta rutas internas con query y hash', () => {
    expect(sanitizeInternalRedirect('/dashboard')).toBe('/dashboard');
    expect(sanitizeInternalRedirect('/lawyer/cases?tab=open#top')).toBe('/lawyer/cases?tab=open#top');
    expect(sanitizeInternalRedirect('  /notifications  ')).toBe('/notifications');
  });

  it('rechaza valores ausentes, vacíos o no string', () => {
    expect(sanitizeInternalRedirect(null)).toBeNull();
    expect(sanitizeInternalRedirect(undefined)).toBeNull();
    expect(sanitizeInternalRedirect('')).toBeNull();
    expect(sanitizeInternalRedirect('   ')).toBeNull();
  });

  it('rechaza URLs absolutas, protocol-relative y esquemas', () => {
    expect(sanitizeInternalRedirect('https://evil.example')).toBeNull();
    expect(sanitizeInternalRedirect('http://evil.example/path')).toBeNull();
    expect(sanitizeInternalRedirect('//evil.example/path')).toBeNull();
    expect(sanitizeInternalRedirect('javascript:alert(1)')).toBeNull();
    expect(sanitizeInternalRedirect('data:text/html,<script>alert(1)</script>')).toBeNull();
  });

  it('rechaza backslashes y caracteres de control', () => {
    expect(sanitizeInternalRedirect('/\\evil.example')).toBeNull();
    expect(sanitizeInternalRedirect('/path\u0000')).toBeNull();
    expect(sanitizeInternalRedirect('/path\u001f')).toBeNull();
  });

  it('rechaza encoding inválido y variantes codificadas peligrosas', () => {
    expect(sanitizeInternalRedirect('/%E0%A4%A')).toBeNull();
    expect(sanitizeInternalRedirect('/%2F%2Fevil.example')).toBeNull();
    expect(sanitizeInternalRedirect('/%5Cevil.example')).toBeNull();
    expect(sanitizeInternalRedirect('/..//evil.example')).toBeNull();
  });

  it('mantiene compatibilidad con los wrappers de auth y consentimiento', () => {
    expect(sanitizePostAuthRedirect('/lawyer/cases')).toBe('/lawyer/cases');
    expect(sanitizePostAuthRedirect('//evil.example')).toBeNull();
    expect(sanitizeRedirectForConsent('/lawyer/cases')).toBe('/lawyer/cases');
    expect(sanitizeRedirectForConsent('https://evil.example')).toBe('/');
  });
});
