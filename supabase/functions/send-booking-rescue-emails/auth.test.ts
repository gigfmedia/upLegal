import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts';
import { authorizeCron } from '../_shared/cronAuth.ts';

const SECRET_NAME = 'BOOKING_RESCUE_CRON_SECRET';
const SECRET = 'booking-rescue-test-secret';

function requestWithSecret(secret?: string): Request {
  const headers = new Headers();

  if (secret !== undefined) {
    headers.set('x-cron-secret', secret);
  }

  return new Request('http://localhost/send-booking-rescue-emails', { headers });
}

async function withEnv<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const original = Deno.env.get(SECRET_NAME);

  try {
    if (value === undefined) {
      Deno.env.delete(SECRET_NAME);
    } else {
      Deno.env.set(SECRET_NAME, value);
    }

    return await fn();
  } finally {
    if (original === undefined) {
      Deno.env.delete(SECRET_NAME);
    } else {
      Deno.env.set(SECRET_NAME, original);
    }
  }
}

Deno.test('booking rescue rejects when BOOKING_RESCUE_CRON_SECRET is missing', async () => {
  await withEnv(undefined, async () => {
    const result = await authorizeCron(requestWithSecret(SECRET), SECRET_NAME);

    assertEquals(result.ok, false);
    if (!result.ok) {
      assertEquals(result.status, 500);
      assertEquals(result.code, 'AUTH_CONFIG_MISSING');
      assertEquals(result.publicError, 'Configuration error');
    }
  });
});

Deno.test('booking rescue rejects an invalid secret', async () => {
  await withEnv(SECRET, async () => {
    const result = await authorizeCron(requestWithSecret('wrong-secret'), SECRET_NAME);

    assertEquals(result.ok, false);
    if (!result.ok) {
      assertEquals(result.status, 401);
      assertEquals(result.code, 'AUTH_HEADER_INVALID');
      assertEquals(result.publicError, 'Unauthorized');
    }
  });
});

Deno.test('booking rescue accepts the configured secret', async () => {
  await withEnv(SECRET, async () => {
    const result = await authorizeCron(requestWithSecret(SECRET), SECRET_NAME);

    assertEquals(result.ok, true);
  });
});
