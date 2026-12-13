import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts';
import { authorizeCron, isDryRunRequest } from './cronAuth.ts';

const SECRET_NAME = 'TEST_CRON_AUTH_SECRET';
const SECRET = 'test-secret-value';

function requestWithSecret(secret?: string): Request {
  const headers = new Headers();

  if (secret !== undefined) {
    headers.set('x-cron-secret', secret);
  }

  return new Request('http://localhost/test', { headers });
}

Deno.test('authorizeCron rejects when the configured secret is missing', async () => {
  Deno.env.delete(SECRET_NAME);

  const result = await authorizeCron(requestWithSecret(SECRET), SECRET_NAME);

  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.status, 500);
    assertEquals(result.code, 'AUTH_CONFIG_MISSING');
    assertEquals(result.publicError, 'Configuration error');
  }
});

Deno.test('authorizeCron rejects when the configured secret is blank', async () => {
  Deno.env.set(SECRET_NAME, '   ');

  try {
    const result = await authorizeCron(requestWithSecret(SECRET), SECRET_NAME);

    assertEquals(result.ok, false);
    if (!result.ok) {
      assertEquals(result.status, 500);
      assertEquals(result.code, 'AUTH_CONFIG_MISSING');
    }
  } finally {
    Deno.env.delete(SECRET_NAME);
  }
});

Deno.test('authorizeCron rejects a missing header', async () => {
  Deno.env.set(SECRET_NAME, SECRET);

  try {
    const result = await authorizeCron(requestWithSecret(), SECRET_NAME);

    assertEquals(result.ok, false);
    if (!result.ok) {
      assertEquals(result.status, 401);
      assertEquals(result.code, 'AUTH_HEADER_MISSING');
      assertEquals(result.publicError, 'Unauthorized');
    }
  } finally {
    Deno.env.delete(SECRET_NAME);
  }
});

Deno.test('authorizeCron rejects an incorrect secret', async () => {
  Deno.env.set(SECRET_NAME, SECRET);

  try {
    const result = await authorizeCron(requestWithSecret('wrong-secret'), SECRET_NAME);

    assertEquals(result.ok, false);
    if (!result.ok) {
      assertEquals(result.status, 401);
      assertEquals(result.code, 'AUTH_HEADER_INVALID');
      assertEquals(result.publicError, 'Unauthorized');
    }
  } finally {
    Deno.env.delete(SECRET_NAME);
  }
});

Deno.test('authorizeCron accepts the configured secret', async () => {
  Deno.env.set(SECRET_NAME, SECRET);

  try {
    const result = await authorizeCron(requestWithSecret(SECRET), SECRET_NAME);

    assertEquals(result.ok, true);
  } finally {
    Deno.env.delete(SECRET_NAME);
  }
});

Deno.test('isDryRunRequest only accepts POST bodies with dry_run true', async () => {
  const dryRun = new Request('http://localhost/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dry_run: true }),
  });
  const regular = new Request('http://localhost/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dry_run: false }),
  });
  const invalid = new Request('http://localhost/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'not-json',
  });

  assertEquals(await isDryRunRequest(dryRun), true);
  assertEquals(await isDryRunRequest(regular), false);
  assertEquals(await isDryRunRequest(invalid), false);
});
