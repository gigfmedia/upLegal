import { articles } from './blogArticles';

export type LegalClusterKey = 'familia' | 'penal' | 'civil';
export type LegalAudience = 'arriendo' | 'familia' | 'penal' | 'civil' | 'otro';

export interface LegalSegment {
  id: string;
  match: string[];
  question: string | null;
  audienceLine: string;
  specialties: string[];
  relatedSlugs: string[];
}

export interface LegalCluster {
  key: LegalClusterKey;
  label: string;
  landingPath: string;
  specialties: string[];
  segments: LegalSegment[];
}

export interface LegalContext {
  cluster: LegalClusterKey | null;
  segment: LegalSegment;
  audience: LegalAudience;
  question: string | null;
  audienceLine: string;
  specialties: string[];
  relatedSlugs: string[];
  landingPath: string | null;
}

const ARRIENDO_SLUGS = new Set([
  'terminar-contrato-arriendo-antes-de-tiempo-chile-2026',
  'no-puedo-pagar-gastos-comunes-que-hago-chile-2026',
  'como-desalojar-a-un-familiar-de-mi-casa-chile-2026',
  'me-pueden-demandar-por-no-pagar-el-arriendo-chile-2026',
  'contrato-de-arriendo-chile-2026',
  'derecho-arrendamiento-chile-guia-completa-2026',
  'tacita-reconduccion-chile-2026',
  'reajuste-arriendo-ipc-chile-2026',
  'cuantos-meses-debo-arriendo-para-que-me-desalojen-chile-2026',
  'dicom-deuda-arriendo-chile-2026',
  'no-devuelven-garantia-arriendo-chile-2026',
  'que-pasa-si-no-tengo-contrato-de-arriendo-chile-2026',
  'orden-desalojo-chile-2026',
  'arrendador-puede-cambiar-cerradura-chile-2026',
  'me-subieron-el-arriendo-que-hago-2026',
  'ley-devuelveme-mi-casa-chile-2026',
  'como-desalojar-a-una-persona-de-mi-propiedad-chile-2026',
  'cuanto-demora-juicio-desalojo-chile-2026',
  'me-quieren-desalojar-que-hago-chile-2026',
]);

const FAMILIA_SLUGS = new Set([
  'impugnacion-paternidad-chile-2026',
  'reconocimiento-paternidad-chile-2026',
  'autorizacion-salir-pais-menores-chile-2026',
  'pension-alimentos-mayores-18-chile-2026',
  'incumplimiento-regimen-visitas-chile-2026',
  'violencia-intrafamiliar-chile-2026',
  'liquidacion-bienes-divorcio-chile-2026',
  'acuerdo-completo-y-suficiente-chile-2026',
  'liquidacion-sociedad-conyugal-chile-2026',
  'cese-de-convivencia-chile-2026',
  'compensacion-economica-divorcio-chile-2026',
  'divorcio-unilateral-chile-2026',
  'mediacion-familiar-chile-2026',
  'cuidado-personal-hijos-chile-2026',
  'regimen-de-visitas-chile-2026',
  'aumento-pension-alimentos-chile-2026',
  'rebaja-pension-alimentos-chile-2026',
  'divorcio-de-mutuo-acuerdo-chile-2026',
  'deuda-pension-alimentos-chile-2026',
  'derecho-de-familia-chile-2026',
]);

const PENAL_SLUGS = new Set([
  'querella-criminal-chile-2026',
  'manejo-estado-ebriedad-ley-emilia-chile-2026',
  'usurpacion-inmueble-chile-2026',
  'amenazas-whatsapp-chile-2026',
  'me-acusaron-delito-no-cometi-chile-2026',
  'declarar-fiscalia-imputado-testigo-chile-2026',
  'formalizacion-chile-2026',
  'citacion-fiscalia-chile-2026',
  'receptacion-chile-2026',
  'violacion-de-morada-chile-2026',
  'violencia-contra-carabineros-desordenes-publicos-chile-2026',
  'control-de-detencion-chile-2026',
  'robo-chile-2026',
  'hurto-chile-2026',
  'orden-de-alejamiento-chile-2026',
  'apropiacion-indebida-chile-2026',
  'lesiones-leves-chile-2026',
  'estafa-chile-2026',
  'constancia-por-amenazas-en-chile-2026',
  'derecho-penal-chile-2026',
]);

const ARRIENDO_LINE = 'Abogados que atienden casos de arriendo y propiedad';
const FAMILIA_LINE = 'Abogados con especialidad declarada en Derecho de Familia';
const PENAL_LINE = 'Abogados con especialidad declarada en Derecho Penal';
const CIVIL_LINE = 'Abogados disponibles para consultas de Derecho Civil';

const ARRIENDO_SEGMENTS: LegalSegment[] = [
  { id: 'arriendo-garantia', match: ['garantia'], question: '¿No te devolvieron la garantía?', audienceLine: ARRIENDO_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['me-quieren-desalojar-que-hago-chile-2026', 'orden-desalojo-chile-2026', 'contrato-de-arriendo-chile-2026'] },
  { id: 'arriendo-desalojo-familiar', match: ['como-desalojar-a-un-familiar', 'como-desalojar-a-una-persona', 'ley-devuelveme-mi-casa'], question: '¿Necesitas recuperar tu propiedad?', audienceLine: ARRIENDO_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['cuanto-demora-juicio-desalojo-chile-2026', 'orden-desalojo-chile-2026', 'me-pueden-demandar-por-no-pagar-el-arriendo-chile-2026'] },
  { id: 'arriendo-desalojo', match: ['me-quieren-desalojar', 'desalojo', 'desalojar', 'lanzamiento'], question: '¿Te están pidiendo dejar la propiedad?', audienceLine: ARRIENDO_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['como-desalojar-a-un-familiar-de-mi-casa-chile-2026', 'orden-desalojo-chile-2026', 'cuanto-demora-juicio-desalojo-chile-2026'] },
  { id: 'arriendo-reajuste', match: ['reajuste', 'ipc'], question: '¿Tienes dudas sobre el reajuste de tu arriendo?', audienceLine: ARRIENDO_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['me-subieron-el-arriendo-que-hago-2026', 'derecho-arrendamiento-chile-guia-completa-2026', 'tacita-reconduccion-chile-2026'] },
  { id: 'arriendo-sin-contrato', match: ['sin-contrato', 'no-tengo-contrato'], question: '¿Tienes un problema de arriendo sin contrato escrito?', audienceLine: ARRIENDO_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['contrato-de-arriendo-chile-2026', 'no-devuelven-garantia-arriendo-chile-2026', 'me-quieren-desalojar-que-hago-chile-2026'] },
  { id: 'arriendo-demanda', match: ['me-pueden-demandar-por-no-pagar-el-arriendo', 'cuantos-meses'], question: '¿Te están demandando por no pagar el arriendo?', audienceLine: ARRIENDO_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['no-puedo-pagar-gastos-comunes-que-hago-chile-2026', 'orden-desalojo-chile-2026', 'derecho-arrendamiento-chile-guia-completa-2026'] },
  { id: 'arriendo-deuda', match: ['dicom', 'deuda-arriendo', 'demandar-por-no-pagar', 'cobranza', 'embargo', 'ejecutivo', 'no-me-pagan'], question: '¿Tienes una deuda de arriendo encima?', audienceLine: ARRIENDO_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['me-pueden-demandar-por-no-pagar-el-arriendo-chile-2026', 'orden-desalojo-chile-2026', 'contrato-de-arriendo-chile-2026'] },
  { id: 'arriendo-cerradura', match: ['cerradura'], question: '¿Tu arrendador te cambió la cerradura?', audienceLine: ARRIENDO_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['me-quieren-desalojar-que-hago-chile-2026', 'contrato-de-arriendo-chile-2026', 'orden-desalojo-chile-2026'] },
  { id: 'arriendo-tacita', match: ['tacita'], question: '¿Tu contrato venció y sigues arrendando?', audienceLine: ARRIENDO_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['contrato-de-arriendo-chile-2026', 'terminar-contrato-arriendo-antes-de-tiempo-chile-2026', 'reajuste-arriendo-ipc-chile-2026'] },
  { id: 'arriendo-contrato', match: ['contrato', 'compraventa', 'cesion'], question: '¿Vas a firmar un contrato?', audienceLine: ARRIENDO_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['no-devuelven-garantia-arriendo-chile-2026', 'tacita-reconduccion-chile-2026', 'me-subieron-el-arriendo-que-hago-2026'] },
  { id: 'arriendo-general', match: ['arriendo', 'arrendamiento'], question: '¿Necesitas revisar tu caso de arriendo?', audienceLine: ARRIENDO_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['derecho-arrendamiento-chile-guia-completa-2026', 'contrato-de-arriendo-chile-2026', 'no-devuelven-garantia-arriendo-chile-2026'] },
];

const FAMILIA_SEGMENTS: LegalSegment[] = [
  { id: 'familia-paternidad', match: ['impugnacion', 'paternidad', 'filiacion'], question: '¿Tienes dudas sobre la paternidad o filiación?', audienceLine: FAMILIA_LINE, specialties: ['Derecho de Familia'], relatedSlugs: ['derecho-de-familia-chile-2026', 'pension-alimentos-mayores-18-chile-2026', 'regimen-de-visitas-chile-2026'] },
  { id: 'familia-pension', match: ['pension-alimentos', 'aumento-pension', 'rebaja-pension', 'deuda-pension'], question: '¿Necesitas resolver un tema de pensión de alimentos?', audienceLine: FAMILIA_LINE, specialties: ['Derecho de Familia'], relatedSlugs: ['aumento-pension-alimentos-chile-2026', 'deuda-pension-alimentos-chile-2026', 'derecho-de-familia-chile-2026'] },
  { id: 'familia-visitas', match: ['regimen-de-visitas', 'incumplimiento-regimen'], question: '¿Tienes un problema con el régimen de visitas?', audienceLine: FAMILIA_LINE, specialties: ['Derecho de Familia'], relatedSlugs: ['regimen-de-visitas-chile-2026', 'cuidado-personal-hijos-chile-2026', 'derecho-de-familia-chile-2026'] },
  { id: 'familia-divorcio', match: ['divorcio', 'cese-de-convivencia', 'compensacion-economica', 'liquidacion', 'acuerdo-completo', 'mediacion'], question: '¿Necesitas orientación para tu divorcio o separación?', audienceLine: FAMILIA_LINE, specialties: ['Derecho de Familia'], relatedSlugs: ['divorcio-de-mutuo-acuerdo-chile-2026', 'cese-de-convivencia-chile-2026', 'derecho-de-familia-chile-2026'] },
  { id: 'familia-cuidado', match: ['cuidado-personal'], question: '¿Necesitas definir el cuidado personal de tus hijos?', audienceLine: FAMILIA_LINE, specialties: ['Derecho de Familia'], relatedSlugs: ['regimen-de-visitas-chile-2026', 'incumplimiento-regimen-visitas-chile-2026', 'derecho-de-familia-chile-2026'] },
  { id: 'familia-autorizacion', match: ['autorizacion-salir-pais'], question: '¿Necesitas autorización para salir del país con un menor?', audienceLine: FAMILIA_LINE, specialties: ['Derecho de Familia'], relatedSlugs: ['cuidado-personal-hijos-chile-2026', 'regimen-de-visitas-chile-2026', 'derecho-de-familia-chile-2026'] },
  { id: 'familia-vif', match: ['violencia-intrafamiliar'], question: '¿Necesitas orientación por violencia intrafamiliar?', audienceLine: FAMILIA_LINE, specialties: ['Derecho de Familia'], relatedSlugs: ['derecho-de-familia-chile-2026', 'regimen-de-visitas-chile-2026', 'cuidado-personal-hijos-chile-2026'] },
  { id: 'familia-general', match: [], question: '¿Necesitas revisar un tema de familia?', audienceLine: FAMILIA_LINE, specialties: ['Derecho de Familia'], relatedSlugs: ['divorcio-de-mutuo-acuerdo-chile-2026', 'pension-alimentos-mayores-18-chile-2026', 'derecho-de-familia-chile-2026'] },
];

const PENAL_SEGMENTS: LegalSegment[] = [
  { id: 'penal-amenazas', match: ['amenaza', 'orden-de-alejamiento', 'violencia-contra-carabineros'], question: '¿Necesitas orientación por amenazas o medidas de protección?', audienceLine: PENAL_LINE, specialties: ['Derecho Penal'], relatedSlugs: ['orden-de-alejamiento-chile-2026', 'constancia-por-amenazas-en-chile-2026', 'derecho-penal-chile-2026'] },
  { id: 'penal-patrimonial', match: ['receptacion', 'apropiacion-indebida', 'robo', 'hurto', 'estafa'], question: '¿Te acusan o fuiste víctima de un delito patrimonial?', audienceLine: PENAL_LINE, specialties: ['Derecho Penal'], relatedSlugs: ['receptacion-chile-2026', 'apropiacion-indebida-chile-2026', 'estafa-chile-2026'] },
  { id: 'penal-inmueble', match: ['usurpacion-inmueble', 'violacion-de-morada'], question: '¿Necesitas orientación por un delito relacionado con un inmueble?', audienceLine: PENAL_LINE, specialties: ['Derecho Penal'], relatedSlugs: ['usurpacion-inmueble-chile-2026', 'apropiacion-indebida-chile-2026', 'derecho-penal-chile-2026'] },
  { id: 'penal-defensa', match: ['querella', 'me-acusaron', 'declarar-fiscalia', 'formalizacion', 'citacion-fiscalia', 'control-de-detencion'], question: '¿Tienes una causa penal o una citación del Ministerio Público?', audienceLine: PENAL_LINE, specialties: ['Derecho Penal'], relatedSlugs: ['citacion-fiscalia-chile-2026', 'formalizacion-chile-2026', 'control-de-detencion-chile-2026'] },
  { id: 'penal-transito', match: ['manejo-estado-ebriedad', 'lesiones'], question: '¿Necesitas asesoría por un delito de tránsito o lesiones?', audienceLine: PENAL_LINE, specialties: ['Derecho Penal'], relatedSlugs: ['lesiones-leves-chile-2026', 'manejo-estado-ebriedad-ley-emilia-chile-2026', 'derecho-penal-chile-2026'] },
  { id: 'penal-general', match: [], question: '¿Necesitas asesoría en un tema penal?', audienceLine: PENAL_LINE, specialties: ['Derecho Penal'], relatedSlugs: ['derecho-penal-chile-2026', 'querella-criminal-chile-2026', 'citacion-fiscalia-chile-2026'] },
];

const CIVIL_SEGMENTS: LegalSegment[] = [
  { id: 'civil-deudas', match: ['deuda', 'cobrar', 'cobranza', 'embargo', 'ejecutivo', 'pagare', 'prescripcion', 'reconocimiento', 'cesion', 'no-me-pagan'], question: '¿Tienes una deuda o un juicio ejecutivo?', audienceLine: CIVIL_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['pagare-chile-2026', 'juicio-ejecutivo-chile-2026', 'embargo-chile-2026'] },
  { id: 'civil-herencias', match: ['herencia', 'sucesion', 'testamento', 'posesion-efectiva'], question: '¿Necesitas tramitar una herencia?', audienceLine: CIVIL_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['herencia-posesion-efectiva-chile-2026', 'contrato-compraventa-chile-2026', 'reconocimiento-de-deuda-chile-2026'] },
  { id: 'civil-contratos', match: ['negligencia', 'incumplimiento', 'nulidad', 'compraventa', 'accidente', 'constitucion-empresa'], question: null, audienceLine: CIVIL_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['incumplimiento-contrato-servicios-chile-2026', 'nulidad-contrato-chile-2026', 'contrato-compraventa-chile-2026'] },
  { id: 'civil-general', match: [], question: null, audienceLine: CIVIL_LINE, specialties: ['Derecho Civil'], relatedSlugs: ['como-cobrar-deuda-legalmente-chile-2026', 'herencia-posesion-efectiva-chile-2026', 'contrato-compraventa-chile-2026'] },
];

export const LEGAL_CLUSTERS: Record<LegalClusterKey, LegalCluster> = {
  familia: { key: 'familia', label: 'Familia', landingPath: '/abogado-familia', specialties: ['Derecho de Familia'], segments: FAMILIA_SEGMENTS },
  penal: { key: 'penal', label: 'Penal', landingPath: '/abogado-penal', specialties: ['Derecho Penal'], segments: PENAL_SEGMENTS },
  civil: { key: 'civil', label: 'Civil y arriendo', landingPath: '/abogado-civil', specialties: ['Derecho Civil'], segments: CIVIL_SEGMENTS },
};

function clusterFromCategory(category?: string): LegalClusterKey | null {
  const c = (category || '').toLowerCase();
  if (c.includes('familia')) return 'familia';
  if (c.includes('penal')) return 'penal';
  if (c.includes('civil') || c.includes('inmobiliario') || c.includes('arriendo')) return 'civil';
  return null;
}

function clusterFromSlug(slug: string): LegalClusterKey | null {
  if (ARRIENDO_SLUGS.has(slug)) return 'civil';
  if (FAMILIA_SLUGS.has(slug)) return 'familia';
  if (PENAL_SLUGS.has(slug)) return 'penal';
  return null;
}

function resolveArriendoSegment(slug: string): LegalSegment {
  for (const segment of ARRIENDO_SEGMENTS) {
    if (segment.match.some((k) => slug.includes(k))) return segment;
  }
  return ARRIENDO_SEGMENTS[ARRIENDO_SEGMENTS.length - 1];
}

function resolveSegment(cluster: LegalClusterKey, slug: string): LegalSegment {
  if (cluster === 'civil' && ARRIENDO_SLUGS.has(slug)) return resolveArriendoSegment(slug);
  const segments = LEGAL_CLUSTERS[cluster].segments;
  for (const segment of segments) {
    if (segment.match.some((k) => slug.includes(k))) return segment;
  }
  return segments[segments.length - 1];
}

function nonClusterContext(slug: string, category: string): LegalContext {
  const seed: LegalSegment = {
    id: 'otro',
    match: [],
    question: null,
    audienceLine: `Abogados disponibles para consultas de ${category}`,
    specialties: category && category !== 'all' ? [category] : [],
    relatedSlugs: [],
  };
  return {
    cluster: null,
    segment: seed,
    audience: 'otro',
    question: null,
    audienceLine: seed.audienceLine,
    specialties: seed.specialties,
    relatedSlugs: [],
    landingPath: null,
  };
}

export function resolveLegalContext(articleSlug: string, category?: string): LegalContext {
  const slug = (articleSlug || '').toLowerCase();
  const cluster = clusterFromSlug(slug) || clusterFromCategory(category);
  if (!cluster) return nonClusterContext(slug, category || '');

  const segment = resolveSegment(cluster, slug);
  let audience: LegalAudience;
  let landingPath: string;
  if (cluster === 'familia') {
    audience = 'familia';
    landingPath = '/abogado-familia';
  } else if (cluster === 'penal') {
    audience = 'penal';
    landingPath = '/abogado-penal';
  } else if (ARRIENDO_SLUGS.has(slug)) {
    audience = 'arriendo';
    landingPath = '/abogado-arriendo';
  } else {
    audience = 'civil';
    landingPath = '/abogado-civil';
  }

  return {
    cluster,
    segment,
    audience,
    question: segment.question,
    audienceLine: segment.audienceLine,
    specialties: segment.specialties,
    relatedSlugs: segment.relatedSlugs,
    landingPath,
  };
}

/** Resolving landing from a blog slug/category. Returns null for non-cluster areas. */
export function resolveClusterLanding(slug?: string, category?: string): string | null {
  const ctx = resolveLegalContext(slug || '', category);
  return ctx.cluster ? ctx.landingPath : null;
}

export function clusterFromCtaCategory(category: string): LegalClusterKey | null {
  if (category === 'familia') return 'familia';
  if (category === 'penal') return 'penal';
  if (category === 'civil' || category === 'arriendo') return 'civil';
  return null;
}

export function getRelatedArticleLinks(slugs: string[], currentSlug: string, limit = 3): { slug: string; title: string }[] {
  return slugs
    .filter((slug) => slug !== currentSlug)
    .map((slug) => ({ slug, title: articles.find((a) => a.id === slug)?.title || slug }))
    .filter((link) => Boolean(link.title))
    .slice(0, limit);
}
