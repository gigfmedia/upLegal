import { supabase } from '@/lib/supabaseClient';

/**
 * Verifies a RUT with the Poder Judicial (PJUD) API
 * @param rut The RUT to verify (formatted as XX.XXX.XXX-X)
 * @param fullName The full name of the lawyer to verify
 * @returns Promise with verification result
 */
export const RENDER_SERVER_URL = 'https://uplegal-service.onrender.com';

export interface PjudVerificationResult {
  valid: boolean;
  registryMatch: boolean;
  identityVerified: boolean;
  pendingIdentity: boolean;
  verified: false;
  message?: string;
  verificationProof?: string;
  data?: { nombre?: string; nombreCompleto?: string } & Record<string, unknown>;
}

export const verifyRutWithPJUD = async (
  rut: string,
  fullName?: string,
  { authenticate = true }: { authenticate?: boolean } = {},
): Promise<PjudVerificationResult> => {
  try {
    if (!rut) {
      return {
        valid: false,
        registryMatch: false,
        identityVerified: false,
        pendingIdentity: true,
        verified: false,
        message: 'El RUT es requerido',
      };
    }

    const cleanRut = rut.replace(/[^0-9kK]/g, '').toUpperCase();
    if (cleanRut.length < 2) {
      return {
        valid: false,
        registryMatch: false,
        identityVerified: false,
        pendingIdentity: true,
        verified: false,
        message: 'RUT inválido',
      };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (authenticate) {
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      }

      const requestBody: { rut: string; fullName?: string } = { rut: cleanRut };
      if (fullName && fullName.trim()) {
        requestBody.fullName = fullName.trim();
      }

      const response = await fetch(`${RENDER_SERVER_URL}/verify-lawyer`, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (response.status === 429) {
        return {
          valid: false,
          registryMatch: false,
          identityVerified: false,
          pendingIdentity: true,
          verified: false,
          message: 'Demasiadas verificaciones. Espera unos minutos e inténtalo de nuevo.',
        };
      }

      if (response.status >= 500) {
        return {
          valid: false,
          registryMatch: false,
          identityVerified: false,
          pendingIdentity: true,
          verified: false,
          message: 'El servicio de verificación no está disponible. Inténtalo nuevamente más tarde.',
        };
      }

      if (!response.ok) {
        return {
          valid: false,
          registryMatch: false,
          identityVerified: false,
          pendingIdentity: true,
          verified: false,
          message: 'No se pudo verificar el RUT. Revisa los datos e inténtalo de nuevo.',
        };
      }

      const data = await response.json();
      const registryMatch = data?.registryMatch === true
        || data?.pjudRegistryMatch === true
        || data?.verified === true;
      const details = data?.details || {};

      return {
        valid: registryMatch,
        registryMatch,
        identityVerified: false,
        pendingIdentity: true,
        verified: false,
        message: data?.message || (registryMatch
          ? 'RUT encontrado en el registro del Poder Judicial. La verificación de identidad queda pendiente de revisión.'
          : 'El RUT no está registrado como abogado en el Poder Judicial. Verifica que el RUT y nombre coincidan con tu registro oficial.'),
        verificationProof: typeof data?.verificationProof === 'string' ? data.verificationProof : undefined,
        data: {
          nombre: details.nombre || details.nombreCompleto || undefined,
          nombreCompleto: details.nombreCompleto || details.nombre || undefined,
          region: details.region || undefined,
          ...details,
        },
      };
    } catch (error) {
      if (error instanceof Error) {
        if (error.name === 'AbortError' || error.message.includes('Timeout')) {
          return {
            valid: false,
            registryMatch: false,
            identityVerified: false,
            pendingIdentity: true,
            verified: false,
            message: 'La verificación tardó demasiado. Por favor, inténtalo de nuevo.',
          };
        }
        if (error.message.includes('Failed to fetch') || error.message.includes('NetworkError')) {
          return {
            valid: false,
            registryMatch: false,
            identityVerified: false,
            pendingIdentity: true,
            verified: false,
            message: 'Error de conexión. Por favor, verifica tu internet e inténtalo de nuevo.',
          };
        }
      }
      console.error('Verification error:', error);
      return {
        valid: false,
        registryMatch: false,
        identityVerified: false,
        pendingIdentity: true,
        verified: false,
        message: 'Error al conectar con el servicio de verificación. Por favor, intente nuevamente.',
      };
    } finally {
      clearTimeout(timeoutId);
    }
  } catch (error) {
    console.error('Error en la función de verificación:', error);
    return {
      valid: false,
      registryMatch: false,
      identityVerified: false,
      pendingIdentity: true,
      verified: false,
      message: 'Error al procesar la verificación del RUT',
    };
  }
};

/**
 * Persiste de forma autoritativa una verificación previamente emitida por Render.
 * El cliente nunca escribe rut/pjud_verified/verified directamente.
 */
export const persistVerificationProof = async (
  verificationProof?: string | null,
): Promise<{ success: boolean; status?: 'pending' | 'verified'; message?: string }> => {
  if (!verificationProof) {
    return { success: false, message: 'Falta la prueba de verificación del RUT.' };
  }

  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) {
    return { success: false, message: 'Debes iniciar sesión para guardar la verificación.' };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(`${RENDER_SERVER_URL}/api/profile/verification`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ verificationProof }),
      signal: controller.signal,
    });

    let data: { success?: boolean; status?: 'pending' | 'verified'; error?: string } | null = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok || data?.success !== true) {
      return {
        success: false,
        message: data?.error || 'No se pudo guardar la verificación del RUT.',
      };
    }

    return { success: true, status: data?.status || 'pending' };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'AbortError';
    return {
      success: false,
      message: timedOut
        ? 'La verificación tardó demasiado. Inténtalo de nuevo.'
        : 'No se pudo conectar con el servicio de verificación.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
};

/**
 * Cleans and formats a RUT string (removes dots and dash, keeps only numbers and K)
 * @param rut The RUT to clean
 * @returns Cleaned RUT string (12345678-9)
 */
export const cleanRut = (rut: string): string => {
  return rut.replace(/\./g, '').replace(/-/g, '').toUpperCase();
};

/**
 * Formats a RUT string with dots and dash (XX.XXX.XXX-X)
 * @param rut The RUT to format (can be with or without formatting)
 * @returns Formatted RUT string
 */
export const formatRut = (rut: string): string => {
  // Clean the RUT first
  const clean = cleanRut(rut);
  if (!clean) return '';

  // Extract verifier digit (last character)
  const verifier = clean.slice(-1);
  // Get the number part
  const numberPart = clean.slice(0, -1);

  // Format the number part with dots
  let formatted = '';
  for (let i = numberPart.length - 1, j = 1; i >= 0; i--, j++) {
    formatted = numberPart[i] + formatted;
    if (j % 3 === 0 && i > 0) {
      formatted = '.' + formatted;
    }
  }

  // Add the verifier digit with a dash
  return `${formatted}-${verifier}`;
};

/**
 * Validates a RUT using the verification digit algorithm
 * @param rut The RUT to validate (with or without formatting)
 * @returns boolean indicating if the RUT is valid
 */
export const validateRut = (rut: string): boolean => {
  // Clean the RUT
  const clean = cleanRut(rut);
  
  // Basic format validation
  if (!/^\d{7,8}[0-9K]$/i.test(clean)) {
    return false;
  }

  // Extract verifier digit and number part
  const verifier = clean.slice(-1).toUpperCase();
  const numberPart = clean.slice(0, -1);

  // Calculate the expected verifier digit
  let sum = 0;
  let multiplier = 2;
  
  for (let i = numberPart.length - 1; i >= 0; i--) {
    sum += parseInt(numberPart.charAt(i)) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }
  
  const calculatedVerifier = (11 - (sum % 11)) % 11;
  const expectedVerifier = calculatedVerifier === 10 ? 'K' : calculatedVerifier.toString();
  
  return verifier === expectedVerifier;
};
