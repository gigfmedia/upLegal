// @vitest-environment node
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const rootRequire = createRequire(import.meta.url);
const mpRequire = createRequire(rootRequire.resolve('mercadopago'));
const uuidPackagePath = mpRequire.resolve('uuid/package.json');
const uuidPackage = JSON.parse(readFileSync(uuidPackagePath, 'utf8'));
const uuid = mpRequire('uuid');
const { AppConfig } = mpRequire('mercadopago/dist/utils/config');
const { RestClient } = mpRequire('mercadopago/dist/utils/restClient');
const { MercadoPagoConfig, Preference, Payment } = mpRequire('mercadopago');

describe('mercadopago uuid override', () => {
  it('installs uuid 11.1.1 for mercadopago without changing the top-level uuid', () => {
    expect(uuidPackage.version).toBe('11.1.1');
    expect(rootRequire('uuid/package.json').version).toBe('14.0.1');
  });

  it('generates RFC 9562 version 4 UUIDs through the CJS entry used by mercadopago', () => {
    const ids = Array.from({ length: 512 }, () => uuid.v4());

    expect(ids.every((id) => UUID_V4.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('exposes a matching ESM entry that also generates version 4 UUIDs', async () => {
    const esmEntry = path.resolve(
      path.dirname(uuidPackagePath),
      uuidPackage.exports['.'].node.import,
    );
    const esm = await import(pathToFileURL(esmEntry).href);

    expect(esm.v4()).toMatch(UUID_V4);
  });

  it('generates a fresh v4 idempotency key for every write operation', () => {
    const first = RestClient.generateIdempotencyKey();
    const second = RestClient.generateIdempotencyKey();

    expect(first).toMatch(UUID_V4);
    expect(second).toMatch(UUID_V4);
    expect(first).not.toBe(second);
  });
});

describe('mercadopago preference and payment flows', () => {
  let server;
  let originalBaseUrl;
  const requests = [];

  beforeAll(async () => {
    originalBaseUrl = AppConfig.BASE_URL;
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        requests.push({
          url: req.url,
          method: req.method,
          headers: req.headers,
          body: raw ? JSON.parse(raw) : null,
        });
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify(
            req.url === '/checkout/preferences/'
              ? { id: 'pref-test', init_point: 'https://checkout.test/pref' }
              : { id: 123, status: 'approved' },
          ),
        );
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    AppConfig.BASE_URL = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    AppConfig.BASE_URL = originalBaseUrl;
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    requests.length = 0;
  });

  it('creates a preference with a v4 idempotency key', async () => {
    const config = new MercadoPagoConfig({ accessToken: 'TEST-TOKEN' });
    const preference = new Preference(config);

    const result = await preference.create({
      body: { items: [{ title: 'Plan', quantity: 1, unit_price: 1000 }] },
    });

    expect(result).toMatchObject({ id: 'pref-test', init_point: 'https://checkout.test/pref' });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ url: '/checkout/preferences/', method: 'POST' });
    expect(requests[0].headers.authorization).toBe('Bearer TEST-TOKEN');
    expect(requests[0].headers['x-idempotency-key']).toMatch(UUID_V4);
  });

  it('creates a payment with its own v4 idempotency key', async () => {
    const config = new MercadoPagoConfig({ accessToken: 'TEST-TOKEN' });
    const payment = new Payment(config);

    const result = await payment.create({
      body: {
        transaction_amount: 1000,
        payment_method_id: 'pix',
        payer: { email: 'test@example.test' },
      },
    });

    expect(result).toMatchObject({ id: 123, status: 'approved' });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ url: '/v1/payments', method: 'POST' });
    expect(requests[0].headers.authorization).toBe('Bearer TEST-TOKEN');
    expect(requests[0].headers['x-idempotency-key']).toMatch(UUID_V4);
  });

  it('does not reuse the preference idempotency key for the payment', async () => {
    const config = new MercadoPagoConfig({ accessToken: 'TEST-TOKEN' });

    await new Preference(config).create({ body: { items: [] } });
    await new Payment(config).create({ body: { transaction_amount: 1 } });

    expect(requests).toHaveLength(2);
    expect(requests[0].headers['x-idempotency-key']).not.toBe(
      requests[1].headers['x-idempotency-key'],
    );
  });
});
