// @vitest-environment node
// Validación estática de la migración de versionado de payment_gateway_id.
// No inicializa PGlite/PostgreSQL ni accede a servicios externos.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/migrations/20261125110000_payments_payment_gateway_id.sql', import.meta.url),
  'utf8'
);
const executableSql = migration.replace(/--.*$/gm, '');

describe('migración payment_gateway_id', () => {
  it('declara text solo cuando falta y rechaza tipos incompatibles', () => {
    expect(migration).toContain('ADD COLUMN payment_gateway_id text');
    expect(migration).toContain("v_data_type NOT IN ('text', 'character varying')");
    expect(migration).toContain("ERRCODE = '42804'");
  });

  it('no impone NOT NULL, no hace backfill y no crea índices', () => {
    expect(executableSql).not.toMatch(/payment_gateway_id[^;]*NOT\s+NULL/i);
    expect(executableSql).not.toMatch(/\bUPDATE\s+public\.payments\b/i);
    expect(executableSql).not.toMatch(/\bCREATE\s+(UNIQUE\s+)?INDEX\b/i);
  });
});
