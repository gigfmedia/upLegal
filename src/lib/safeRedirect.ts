const INTERNAL_ORIGIN = 'https://legalup.invalid';

export function sanitizeInternalRedirect(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;

  let path = raw.trim();
  if (!path) return null;

  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }

  if (!path.startsWith('/') || path.startsWith('//')) return null;
  if (path.includes('\\')) return null;
  for (let i = 0; i < path.length; i += 1) {
    const code = path.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) return null;

  try {
    const parsed = new URL(path, INTERNAL_ORIGIN);
    if (parsed.origin !== INTERNAL_ORIGIN) return null;
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return null;
  } catch {
    return null;
  }

  return path;
}
