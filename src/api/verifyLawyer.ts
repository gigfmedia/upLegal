import { supabase } from '@/lib/supabaseClient';

// Validate RUT format (Chilean ID)
const validateRUT = (rut: string): boolean => {
  // Remove dots and dash
  const cleanRut = rut.replace(/\./g, '').replace(/-/g, '').toUpperCase();
  
  // Check format
  if (!/^\d{7,8}[0-9K]$/.test(cleanRut)) {
    return false;
  }
  
  // Validate check digit
  const rutDigits = cleanRut.slice(0, -1);
  const checkDigit = cleanRut.slice(-1);
  
  let sum = 0;
  let multiplier = 2;
  
  // Calculate check digit
  for (let i = rutDigits.length - 1; i >= 0; i--) {
    sum += parseInt(rutDigits.charAt(i)) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }
  
  const calculatedCheckDigit = 11 - (sum % 11);
  const expectedCheckDigit = calculatedCheckDigit === 11 ? '0' :
                         calculatedCheckDigit === 10 ? 'K' : 
                         calculatedCheckDigit.toString();
  
  return expectedCheckDigit === checkDigit;
};

export interface VerificationResult {
  verified: boolean;
  registryMatch: boolean;
  identityVerified: boolean;
  pendingIdentity: boolean;
  message: string;
  error?: string;
  details?: Record<string, unknown>;
  verificationProof?: string;
}

export const verifyLawyer = async (rut: string, _fullName?: string): Promise<VerificationResult> => {
  try {
    if (!validateRUT(rut)) {
      const errorMsg = 'Formato de RUT inválido. Use el formato 12.345.678-9';
      return {
        verified: false,
        registryMatch: false,
        identityVerified: false,
        pendingIdentity: true,
        message: errorMsg,
        error: errorMsg,
      };
    }

    const backendUrl = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001';
    const endpoint = `${backendUrl.replace(/\/$/, '')}/verify-lawyer`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (session?.access_token) {
        headers.Authorization = `Bearer ${session.access_token}`;
      }

      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ rut }),
        signal: controller.signal,
      });

      if (response.status === 429) {
        return {
          verified: false,
          registryMatch: false,
          identityVerified: false,
          pendingIdentity: true,
          message: 'Demasiadas verificaciones. Espera unos minutos e inténtalo de nuevo.',
          error: 'rate_limited',
        };
      }

      if (response.status >= 500) {
        return {
          verified: false,
          registryMatch: false,
          identityVerified: false,
          pendingIdentity: true,
          message: 'El servicio de verificación no está disponible. Inténtalo nuevamente más tarde.',
          error: 'service_unavailable',
        };
      }

      if (!response.ok) {
        return {
          verified: false,
          registryMatch: false,
          identityVerified: false,
          pendingIdentity: true,
          message: 'No se pudo verificar el RUT. Revisa los datos e inténtalo de nuevo.',
          error: `http_${response.status}`,
        };
      }

      const payload = await response.json();
      const registryMatch = payload?.registryMatch === true
        || payload?.pjudRegistryMatch === true
        || payload?.verified === true;
      if (registryMatch) {
        return {
          verified: false,
          registryMatch: true,
          identityVerified: false,
          pendingIdentity: true,
          message: payload.message || 'RUT encontrado en el Poder Judicial. La verificación de identidad queda pendiente de revisión.',
          details: payload.details,
          verificationProof: typeof payload.verificationProof === 'string'
            ? payload.verificationProof
            : undefined,
        };
      }

      return {
        verified: false,
        registryMatch: false,
        identityVerified: false,
        pendingIdentity: true,
        message: payload?.message || 'El RUT no está registrado como abogado en el Poder Judicial',
      };
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'AbortError';
      const errorMsg = timedOut
        ? 'timeout'
        : error instanceof Error ? error.message : 'Error desconocido al verificar con el Poder Judicial';
      if (!timedOut) console.error('Error en verifyLawyer:', errorMsg);
      return {
        verified: false,
        registryMatch: false,
        identityVerified: false,
        pendingIdentity: true,
        message: timedOut
          ? 'La verificación tardó demasiado. Por favor, inténtalo de nuevo.'
          : 'No se pudo conectar con el servicio de verificación. Inténtalo nuevamente más tarde.',
        error: errorMsg,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : 'Error desconocido al verificar con el Poder Judicial';
    console.error('Error en verifyLawyer:', errorMsg);
    return {
      verified: false,
      registryMatch: false,
      identityVerified: false,
      pendingIdentity: true,
      message: 'No se pudo conectar con el servicio de verificación. Inténtalo nuevamente más tarde.',
      error: errorMsg,
    };
  }
};
