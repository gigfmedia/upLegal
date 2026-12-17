import { supabase } from './supabaseClient';

// Cache para almacenar el conteo en memoria
let cachedCount: number | null = null;

/**
 * Obtiene el conteo de abogados verificados
 * Utiliza caché en memoria para evitar consultas innecesarias
 */
export const getVerifiedLawyersCount = async (): Promise<number> => {
  // Forzar siempre una nueva consulta para obtener los datos más recientes
  
  try {
    // Primero, obtener todos los abogados
    const { data: lawyers, error, count } = await supabase
      .from('public_profiles')
      .select('first_name, pjud_verified, pjud_registry_match, identity_verified, verified')
      .eq('role', 'lawyer');

    if (error) throw error;
    
    // Solo cuentan como verificados el match PJUD y la identidad acreditada.
    const verifiedLawyers = lawyers?.filter(lawyer =>
      lawyer.pjud_registry_match === true &&
      lawyer.identity_verified === true &&
      !lawyer.first_name?.toLowerCase().includes('admin')
    ) || [];
    
    const verifiedCount = verifiedLawyers.length;
    
    // Actualizar la caché con el nuevo valor
    cachedCount = verifiedCount;
    return verifiedCount;
  } catch (error) {
    console.error('Error fetching verified lawyers count:', error);
    return 0;
  }
};

/**
 * Suscripción a cambios en los abogados verificados
 */
export const subscribeToVerifiedLawyers = (callback: (count: number) => void) => {
  const updateCount = async () => {
    const count = await getVerifiedLawyersCount();
    callback(count);
  };

  updateCount();

  // public_profiles es una vista; Realtime no entrega cambios de vistas.
  // Se usa polling para no volver a exponer public.profiles ni sus policies.
  const intervalId = setInterval(updateCount, 60000);

  return () => {
    clearInterval(intervalId);
  };
};
