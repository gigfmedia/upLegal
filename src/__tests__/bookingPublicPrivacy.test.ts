import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (path: string) => readFileSync(resolve(path), 'utf-8');

describe('lecturas públicas de abogados usan solo public_profiles', () => {
  it('BookingPage no consulta profiles ni inventa disponibilidad', () => {
    const code = read('src/pages/BookingPage.tsx');
    expect(code).toContain("from('public_profiles')");
    expect(code).not.toContain("from('profiles')");
    expect(code).not.toContain('standardDay');
    expect(code).not.toContain('data.availability');
  });

  it('ScheduleModal no consulta profiles ni inventa disponibilidad', () => {
    const code = read('src/components/ScheduleModal.tsx');
    expect(code).toContain("from('public_profiles')");
    expect(code).not.toContain("from('profiles')");
    expect(code).not.toContain('standardDay');
    expect(code).not.toContain('data.availability');
  });

  it('ContactModal lee tarifa y datos del abogado solo desde public_profiles', () => {
    const code = read('src/components/ContactModal.tsx');
    expect(code).toContain("from('public_profiles')");
    expect(code).not.toContain("from('profiles')");
  });
});
