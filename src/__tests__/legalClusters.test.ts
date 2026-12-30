import { describe, it, expect } from 'vitest';
import { articles } from '@/data/blogArticles';
import {
  LEGAL_CLUSTERS,
  resolveLegalContext,
  resolveClusterLanding,
  getRelatedArticleLinks,
} from '@/data/legalClusters';

const slugs = new Set(articles.map((a) => a.id));

describe('clústeres legales: contexto y landings', () => {
  it('Familia usa su landing, especialidad real y no cae en Derecho Civil', () => {
    const ctx = resolveLegalContext('impugnacion-paternidad-chile-2026', 'Derecho de Familia');
    expect(ctx.cluster).toBe('familia');
    expect(ctx.audience).toBe('familia');
    expect(ctx.landingPath).toBe('/abogado-familia');
    expect(ctx.specialties).toEqual(['Derecho de Familia']);
    expect(ctx.audienceLine).not.toContain('Derecho Civil');
    expect(ctx.question).toContain('paternidad');
  });

  it('Penal usa su landing y especialidad Penal', () => {
    const ctx = resolveLegalContext('receptacion-chile-2026', 'Derecho Penal');
    expect(ctx.cluster).toBe('penal');
    expect(ctx.landingPath).toBe('/abogado-penal');
    expect(ctx.specialties).toEqual(['Derecho Penal']);
    expect(ctx.segment.id).toBe('penal-patrimonial');
  });

  it('Civil no arriendo usa /abogado-civil y mantiene fallback honesto', () => {
    const ctx = resolveLegalContext('negligencia-medica-chile-2026', 'Derecho Civil');
    expect(ctx.cluster).toBe('civil');
    expect(ctx.audience).toBe('civil');
    expect(ctx.landingPath).toBe('/abogado-civil');
    expect(ctx.question).toBeNull();
    expect(ctx.audienceLine).toBe('Abogados disponibles para consultas de Derecho Civil');
  });

  it('Arriendo dentro de Civil usa /abogado-arriendo', () => {
    const ctx = resolveLegalContext('no-devuelven-garantia-arriendo-chile-2026', 'Derecho Civil');
    expect(ctx.cluster).toBe('civil');
    expect(ctx.audience).toBe('arriendo');
    expect(ctx.landingPath).toBe('/abogado-arriendo');
    expect(ctx.segment.id).toBe('arriendo-garantia');
  });

  it('resolveClusterLanding devuelve null para áreas fuera de los 3 clústeres', () => {
    expect(resolveClusterLanding('despido-injustificado-chile-2026', 'Derecho Laboral')).toBeNull();
  });
});

describe('clústeres legales: enlaces internos válidos', () => {
  it('todos los relatedSlugs existen en el registro de artículos', () => {
    for (const cluster of Object.values(LEGAL_CLUSTERS)) {
      for (const segment of cluster.segments) {
        for (const slug of segment.relatedSlugs) {
          expect(slugs.has(slug), `${segment.id} → ${slug}`).toBe(true);
        }
      }
    }
  });

  it('getRelatedArticleLinks excluye el artículo actual y respeta el límite', () => {
    const ctx = resolveLegalContext('no-devuelven-garantia-arriendo-chile-2026', 'Derecho Inmobiliario');
    const links = getRelatedArticleLinks(
      ['no-devuelven-garantia-arriendo-chile-2026', ...ctx.relatedSlugs],
      'no-devuelven-garantia-arriendo-chile-2026',
      3
    );
    expect(links).toHaveLength(3);
    expect(links.every((l) => l.slug !== 'no-devuelven-garantia-arriendo-chile-2026')).toBe(true);
    expect(links.every((l) => l.title.length > 0)).toBe(true);
  });
});
