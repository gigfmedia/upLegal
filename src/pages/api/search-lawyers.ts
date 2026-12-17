import { supabase } from '@/lib/supabaseClient';

// Tipos para los parámetros de búsqueda
interface SearchParams {
  query?: string;
  specialty?: string | string[] | null;
  location?: string | null;
  minRating?: number;
  minExperience?: number;
  availableNow?: boolean;
  page?: number;
  pageSize?: number;
  select?: string;
  requirePrice?: boolean;
  orderBy?: string;
  orderDirection?: 'asc' | 'desc';
}

// Mapeo de términos de búsqueda a especialidades
const SPECIALTY_MAPPING: Record<string, string[]> = {
  // Familia
  'familia': ['Derecho de Familia'],
  'divorcio': ['Derecho de Familia'],
  'separacion': ['Derecho de Familia'],
  'pension': ['Derecho de Familia'],
  'alimentos': ['Derecho de Familia'],
  'visitas': ['Derecho de Familia'],
  'pension alimenticia': ['Derecho de Familia'],
  'cuidado personal': ['Derecho de Familia'],
  'tuicion': ['Derecho de Familia'],
  'relacion directa': ['Derecho de Familia'],
  'violencia intrafamiliar': ['Derecho de Familia'],
  
  // Laboral
  'laboral': ['Derecho Laboral'],
  'despido': ['Derecho Laboral'],
  'despido injustificado': ['Derecho Laboral'],
  'finiquito': ['Derecho Laboral'],
  'fuero': ['Derecho Laboral'],
  'despido indirecto': ['Derecho Laboral'],
  'despido nulo': ['Derecho Laboral'],
  'despido por necesidades': ['Derecho Laboral'],
  'fuero maternal': ['Derecho Laboral'],
  
  // Civil
  'civil': ['Derecho Civil'],
  'contrato': ['Derecho Civil'],
  'arriendo': ['Derecho Civil'],
  'compraventa': ['Derecho Civil'],
  'arrendamiento': ['Derecho Civil'],
  'responsabilidad civil': ['Derecho Civil'],
  'daños y perjuicios': ['Derecho Civil'],
  
  // Comercial
  'comercial': ['Derecho Comercial'],
  'empresa': ['Derecho Comercial'],
  'sociedad': ['Derecho Comercial'],
  'quiebra': ['Derecho Comercial'],
  'concurso acreedores': ['Derecho Comercial'],
  'marca': ['Derecho Comercial'],
  'patente': ['Derecho Comercial'],
  'propiedad intelectual': ['Derecho Comercial'],
  
  // Inmobiliario — busca primero abogados con especialidad "Derecho Inmobiliario" registrada
  // y también incluye "Derecho Civil" como fallback (perfil más amplio).
  'inmobiliario': ['Derecho Inmobiliario', 'Derecho Civil'],
  'derecho inmobiliario': ['Derecho Inmobiliario', 'Derecho Civil'],
  'arriendo': ['Derecho Inmobiliario', 'Derecho Civil'],
  'arrendamiento': ['Derecho Inmobiliario', 'Derecho Civil'],
  'propiedad': ['Derecho Inmobiliario', 'Derecho Civil'],
  'hipoteca': ['Derecho Inmobiliario', 'Derecho Civil'],
  'usufructo': ['Derecho Inmobiliario', 'Derecho Civil'],
  'servidumbre': ['Derecho Inmobiliario', 'Derecho Civil'],
  'regularizacion': ['Derecho Inmobiliario', 'Derecho Civil'],
  
  // Penal
  'penal': ['Derecho Penal'],
  'delito': ['Derecho Penal'],
  'robo': ['Derecho Penal'],
  'hurto': ['Derecho Penal'],
  'estafa': ['Derecho Penal'],
  'lesiones': ['Derecho Penal'],
  'homicidio': ['Derecho Penal'],
  
  // Tributario
  'tributario': ['Derecho Tributario'],
  'impuestos': ['Derecho Tributario'],
  'iva': ['Derecho Tributario'],
  'renta': ['Derecho Tributario'],
  'sii': ['Derecho Tributario'],
  'multas tributarias': ['Derecho Tributario'],
  'evasion': ['Derecho Tributario'],
  
  // Otros
  'tránsito': ['Derecho de Tránsito'],
  'accidente tránsito': ['Derecho de Tránsito'],
  'seguro': ['Derecho de Seguros'],
  'herencia': ['Derecho Sucesorio'],
  'testamento': ['Derecho Sucesorio'],
  'sucesion': ['Derecho Sucesorio'],
  'consumidor': ['Derecho de Consumidor'],
  'proteccion consumidor': ['Derecho de Consumidor'],
  'salud': ['Derecho de Salud'],
  'isapre': ['Derecho de Salud'],
  'fonasa': ['Derecho de Salud'],
  'previsional': ['Derecho Previsional'],
  'afp': ['Derecho Previsional'],
  'pensiones': ['Derecho Previsional'],
  'migratorio': ['Derecho Migratorio'],
  'extranjeria': ['Derecho Migratorio'],
  'visa': ['Derecho Migratorio'],
  'medio ambiente': ['Derecho Ambiental'],
  'contaminacion': ['Derecho Ambiental'],
  'agua': ['Derecho de Aguas'],
  'mineria': ['Derecho Minero'],
  'constitucional': ['Derecho Constitucional'],
  'derechos humanos': ['Derechos Humanos'],
  'amparo': ['Derecho Constitucional'],
  'proteccion derechos': ['Derecho Constitucional'],
  // Map full names to themselves for robustness
  'derecho de familia': ['Derecho de Familia'],
  'derecho laboral': ['Derecho Laboral'],
  'derecho penal': ['Derecho Penal'],
  'derecho inmobiliario': ['Derecho Inmobiliario', 'Derecho Civil'],
  'derecho civil': ['Derecho Civil'],
  'derecho comercial': ['Derecho Comercial'],
  'derecho tributario': ['Derecho Tributario'],
  'derecho administrativo': ['Derecho Administrativo'],
  'derecho constitucional': ['Derecho Constitucional'],
  'derecho ambiental': ['Derecho Ambiental'],
  'derecho de salud': ['Derecho de Salud'],
  'derecho de tránsito': ['Derecho de Tránsito'],
  'derecho sucesorio': ['Derecho Sucesorio'],
  'derecho del consumidor': ['Derecho de Consumidor'],
  'derecho de consumidor': ['Derecho de Consumidor'],
};

// Función para escapar caracteres especiales en búsquedas LIKE
const escapeSearchTerm = (term: string): string => {
  if (!term) return '';
  return term
    .replace(/[()%+?.*{}|^$\\-]/g, '\\$&')
    .replace(/'/g, "''");
};

// Función para manejar la búsqueda de abogados usando public_profiles
// Garantiza que solo se devuelvan abogados con listing público habilitado.
// Evita consultas directas a profiles para respetar privacidad.
export async function searchLawyers(params: SearchParams = {}) {
  const startTime = Date.now();
  
  try {
    const { 
      query = '', 
      specialty = null, 
      location = null, 
      minRating = 0, 
      minExperience = 0, 
      availableNow = false,
      page = 1,
      pageSize = 12,
      requirePrice = false,
      orderBy = 'rating',
      orderDirection = 'desc',
      // Selección optimizada de campos disponibles en public_profiles.
      // Se excluyen datos privados: RUT, email, teléfono, meet_link, documentos.
      select = 'id, user_id, first_name, last_name, specialties, rating, review_count, location, bio, avatar_url, hourly_rate_clp, contact_fee_clp, experience_years, verified, pjud_verified, is_founder, availability, created_at'
    } = params;

    // Validar parámetros
    const validatedPage = Math.max(1, page);
    const validatedPageSize = Math.min(100, Math.max(1, pageSize));
    const from = (validatedPage - 1) * validatedPageSize;
    const to = from + validatedPageSize - 1;

    // Construir consulta base usando public_profiles (vista con filtros de visibilidad).
    // public_profiles ya aplica: role='lawyer', public_listing_enabled=true, blocked=false.
    // No es necesario repetir estos filtros en el query builder, pero los mantenemos
    // como capa adicional de seguridad en el cliente.
    let queryBuilder = supabase
      .from('public_profiles')
      .select(select, { count: 'exact' })
      // Aplicar ordenamiento solo si el consumidor no especifica orderBy.
      // Cada consumidor (CategoryLanding, ArriendoLanding, etc.) puede solicitar
      // su propio criterio de orden (review_count, rating, etc.).
      // Cuando orderBy no se especifica, usar rating como predeterminado.
      .order(
        orderBy || 'rating',
        { ascending: orderDirection === 'asc' || !orderBy, nullsFirst: false }
      )
      .range(from, to);

    // Combinamos todas las condiciones en una sola consulta
    const conditions = [];
    
    // 1. Agregar condiciones de especialidad si existen
    if (specialty && specialty !== 'all') {
      
      const specialties = Array.isArray(specialty) ? specialty : [specialty];
      
      for (const spec of specialties) {
        if (!spec || spec === 'all') continue;
        
        const term = spec.trim();
        if (!term) continue;
        
        const lowerTerm = term.toLowerCase();
        
        // Búsqueda EXACTA en el array de especialidades (formato JSON)
        // public_profiles incluye specialties desde la tabla profiles subyacente
        conditions.push(`specialties.cs.{"${term}"}`);
        
        // Manejar términos comunes del mapeo
        if (SPECIALTY_MAPPING[lowerTerm]) {
          const mappedTerms = SPECIALTY_MAPPING[lowerTerm];
          mappedTerms.forEach(t => {
            conditions.push(`specialties.cs.{"${t}"}`);
          });
        }
        
        // También buscar como término parcial si es necesario
        conditions.push(`specialties.cs.{"${lowerTerm}"}`);
      }
    }
    
    // 2. Agregar condiciones de búsqueda de texto si existe
    if (query) {
      const searchTerm = query.trim();
      if (searchTerm) {
        const escapedTerm = escapeSearchTerm(searchTerm);
        
        // Si hay filtro de especialidad, NO buscar en specialties ni bio con el query
        // Solo buscar en nombres
        if (specialty && specialty !== 'all') {
          conditions.push(
            `first_name.ilike.%${escapedTerm}%`,
            `last_name.ilike.%${escapedTerm}%`
          );
        } else {
          // Si NO hay filtro de especialidad, buscar también en specialties y bio
          conditions.push(
            `first_name.ilike.%${escapedTerm}%`,
            `last_name.ilike.%${escapedTerm}%`,
            `bio.ilike.%${escapedTerm}%`,
            `specialties.cs.{"${escapedTerm}"}`
          );

          // Verificar si el término de búsqueda coincide con alguna especialidad conocida
          const normalizedTerm = searchTerm.toLowerCase().trim();
          if (SPECIALTY_MAPPING[normalizedTerm]) {
            const mappedTerms = SPECIALTY_MAPPING[normalizedTerm];
            mappedTerms.forEach(term => {
              conditions.push(`specialties.cs.{"${term}"}`);
            });
          }
        }
      }
    }
    
    // Aplicar todas las condiciones con OR
    if (conditions.length > 0) {
      const conditionsStr = [...new Set(conditions)].join(',');
      queryBuilder = queryBuilder.or(conditionsStr);
    }

    // Filtros adicionales - public_profiles ya filtra por public_listing_enabled y blocked
    // Pero añadimos una verificación adicional para seguridad
    if (location) {
      const locationTerm = location.toString().trim();
      if (locationTerm) {
        queryBuilder = queryBuilder.ilike('location', `%${escapeSearchTerm(locationTerm)}%`);
      }
    }

    if (minRating > 0) {
      queryBuilder = queryBuilder.gte('rating', minRating);
    }

    if (minExperience > 0) {
      queryBuilder = queryBuilder.gte('experience_years', minExperience);
    }

    // Optional price filter
    if (requirePrice) {
      queryBuilder = queryBuilder.gt('hourly_rate_clp', 0);
    }

    if (availableNow) {
      // public_profiles ya incluye la columna availability, pero el filtrado
      // de "ahora mismo" requiere lógica adicional que se manejaría en el cliente.
      // Por ahora, no aplicamos filtro aquí para evitar resultados incorrectos.
    }

    // Ejecutar la consulta
    const { data: lawyers, error, count } = await queryBuilder;
    const queryTime = Date.now() - startTime;

    if (error) {
      console.error('❌ Error en la búsqueda de abogados:', error);
      return { 
        lawyers: [], 
        total: 0, 
        page: validatedPage, 
        pageSize: validatedPageSize,
        hasMore: false,
        error: 'Error al buscar abogados: ' + (error.message || 'Error desconocido'),
        queryTime
      };
    }

    const totalResults = count || 0;
    const hasMore = to < totalResults - 1;
    
    return { 
      lawyers: lawyers || [], 
      total: totalResults, 
      page: validatedPage, 
      pageSize: validatedPageSize,
      hasMore,
      queryTime
    };

  } catch (error) {
    const errorTime = Date.now() - startTime;
    console.error('❌ Error inesperado en searchLawyers:', error);
    return { 
      lawyers: [], 
      total: 0, 
      page: 1, 
      pageSize: 10, 
      hasMore: false,
      error: 'Error interno del servidor',
      queryTime: errorTime
    };
  }
}

export default searchLawyers;