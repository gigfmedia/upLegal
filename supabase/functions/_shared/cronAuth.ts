const encoder = new TextEncoder();

export type CronAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 500; code: string; publicError: string };

function isNonBlank(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export async function authorizeCron(req: Request, secretName: string): Promise<CronAuthResult> {
  let configuredSecret: string | undefined;

  try {
    configuredSecret = Deno.env.get(secretName);
  } catch {
    return {
      ok: false,
      status: 500,
      code: 'AUTH_CONFIG_UNREADABLE',
      publicError: 'Configuration error',
    };
  }

  if (!isNonBlank(configuredSecret)) {
    return {
      ok: false,
      status: 500,
      code: 'AUTH_CONFIG_MISSING',
      publicError: 'Configuration error',
    };
  }

  const headerSecret = req.headers.get('x-cron-secret');

  if (!isNonBlank(headerSecret)) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_HEADER_MISSING',
      publicError: 'Unauthorized',
    };
  }

  let matches = false;

  try {
    matches = await constantTimeEqual(configuredSecret, headerSecret);
  } catch {
    return {
      ok: false,
      status: 500,
      code: 'AUTH_COMPARE_FAILED',
      publicError: 'Internal server error',
    };
  }

  if (!matches) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_HEADER_INVALID',
      publicError: 'Unauthorized',
    };
  }

  return { ok: true };
}

export async function isDryRunRequest(req: Request): Promise<boolean> {
  if (req.method !== 'POST') return false;

  try {
    const body = await req.clone().json();
    return body?.dry_run === true;
  } catch {
    return false;
  }
}

async function constantTimeEqual(expected: string, received: string): Promise<boolean> {
  const [expectedDigest, receivedDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
    crypto.subtle.digest('SHA-256', encoder.encode(received)),
  ]);
  const expectedBytes = new Uint8Array(expectedDigest);
  const receivedBytes = new Uint8Array(receivedDigest);

  if (expectedBytes.length !== receivedBytes.length) return false;

  let difference = 0;

  for (let index = 0; index < expectedBytes.length; index += 1) {
    difference |= expectedBytes[index] ^ receivedBytes[index];
  }

  return difference === 0;
}
