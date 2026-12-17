import { useEffect, useState, useCallback } from 'react';
import { supabase } from '@/lib/supabaseClient';
import type { Session, User as SupabaseUser } from '@supabase/supabase-js';
import { toast } from '@/hooks/use-toast';
import type { AuthContextType, User } from '../auth.types';
import { Profile } from '@/hooks/useProfile';
import { AuthContext } from './context';


export default function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  // Load user profile from Supabase
  const loadUserProfile = useCallback(async (authUser: SupabaseUser): Promise<User> => {
    if (!authUser?.id) {
      throw new Error('Usuario no autenticado');
    }
    
    try {
      // 1️⃣ Datos públicos mediante vista (solo campos visibles)
      const { data: publicProfile, error: pubErr } = await supabase
        .from('public_profiles')
        .select('*')
        .eq('user_id', authUser.id)
        .single();

      // 2️⃣ Datos privados mediante RPC segura (solo campos necesarios para el perfil propio)
      const { data: privateProfile, error: privErr } = await supabase.rpc('get_my_private_profile');\n      // Validar éxito del RPC privado\n      if (privErr || !privateProfile?.success) {\n        console.error('[Auth] Error en get_my_private_profile:', privErr, privateProfile);\n        throw new Error('Error al obtener perfil privado');\n      }

      // Fusionar ambos resultados; si privateProfile falla, usamos solo los datos públicos
      const safeProfile: Profile = {
        id: authUser.id,
        user_id: authUser.id,
        first_name: publicProfile?.first_name ?? null,
        last_name: publicProfile?.last_name ?? null,
        display_name: publicProfile?.display_name ?? null,
        avatar_url: publicProfile?.avatar_url ?? null,
        bio: privateProfile?.data?.bio ?? publicProfile?.bio ?? null,
        location: privateProfile?.data?.location ?? publicProfile?.location ?? null,
        phone: privateProfile?.data?.phone ?? publicProfile?.phone ?? null,
        website: privateProfile?.data?.website ?? publicProfile?.website ?? null,
        specialties: privateProfile?.data?.specialties ?? publicProfile?.specialties ?? null,
        hourly_rate_clp: publicProfile?.hourly_rate_clp ?? null,
        response_time: publicProfile?.response_time ?? null,
        satisfaction_rate: publicProfile?.satisfaction_rate ?? null,
        languages: publicProfile?.languages ?? null,
        availability: publicProfile?.availability ?? null,
        verified: Boolean(publicProfile?.verified ?? false),
        pjud_registry_match: Boolean(publicProfile?.pjud_registry_match ?? false),
        identity_verified: Boolean(privateProfile?.data?.identity_verified ?? publicProfile?.identity_verified ?? false),
        identity_verification_status: privateProfile?.data?.identity_verification_status ?? publicProfile?.identity_verification_status ?? null,
        available_for_hire: Boolean(publicProfile?.available_for_hire ?? false),
        bar_number: publicProfile?.bar_number ?? null,
        // meet_link y verification_documents NO se exponen en la carga pública por privacidad
        created_at: publicProfile?.created_at || new Date().toISOString(),
        updated_at: publicProfile?.updated_at || null
      };

      if (!authUser.email) {
        throw new Error('El usuario no tiene un correo electrónico asociado');
      }

      const userData: User = {
        id: authUser.id,
        email: authUser.email,
        name: safeProfile.display_name || authUser.user_metadata?.name || authUser.email.split('@')[0] || 'User',
        role: (authUser.user_metadata?.role as 'client' | 'lawyer') || 'client',
        hasUsedFreeConsultation: safeProfile.has_used_free_consultation,
        profile: safeProfile
      };

      setUser(userData);
      return userData;
    } catch (error) {
      console.error('Error loading user profile:', error);
      
      // Lanzamos el error en lugar de devolver un usuario por defecto
      throw error instanceof Error ? error : new Error('Error al cargar el perfil del usuario');
    }
  }, []);

  // Check if user is logged in
  const checkUser = useCallback(async () => {
    try {
      const { data: { session }, error } = await supabase.auth.getSession();
      
      if (error) {
        console.error('[Auth] Error getting session:', error);
        throw error;
      }
      
      setSession(session);
      
      if (session?.user) {
        await loadUserProfile(session.user);
      } else {
        setUser(null);
      }
    } catch (error) {
      console.error('Error checking user:', error);
      setError(error instanceof Error ? error : new Error('An unknown error occurred'));
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, [loadUserProfile]);

  // Login with email/password
  const login = useCallback(async (email: string, password: string): Promise<User> => {
    try {
      setIsLoading(true);
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password: password
      });

      if (error) {
        console.error('[Auth] Login error:', error);
        let errorMessage = 'Error al iniciar sesión';
        
        if (error.message.includes('Invalid login credentials')) {
          errorMessage = 'Correo o contraseña incorrectos';
        } else if (error.message.includes('Email not confirmed')) {
          errorMessage = 'Por favor verifica tu correo electrónico antes de iniciar sesión';
        }
        
        toast({
          title: 'Error',
          description: errorMessage,
          variant: 'destructive'
        });
        
        throw new Error(errorMessage);
      }

      if (!data?.user) {
        throw new Error('No se pudo obtener la información del usuario');
      }

      const userProfile = await loadUserProfile(data.user);
      
      if (!userProfile) {
        throw new Error('No se pudo cargar el perfil del usuario');
      }
    
      toast({
        title: '¡Bienvenido!',
        description: 'Has iniciado sesión correctamente.'
      });
      
      return userProfile;
    } catch (error) {
      console.error('[Auth] Error in login process:', error);
      throw error;
    } finally {
      setIsLoading(false);
    }
  }, [loadUserProfile]);

  // Sign up new user
  const signup = useCallback(async (email: string, password: string, name: string, role: 'client' | 'lawyer'): Promise<User> => {
    try {
      setIsLoading(true);
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            name,
            role,
          },
        },
      });

      if (error) {
        console.error('Signup error:', error);
        let errorMessage = 'Error al crear la cuenta';
        
        if (error.message.includes('already registered')) {
          errorMessage = 'Este correo ya está registrado';
        } else if (error.message.includes('password')) {
          errorMessage = 'La contraseña debe tener al menos 6 caracteres';
        }
        
        toast({
          title: 'Error',
          description: errorMessage,
          variant: 'destructive'
        });
        
        throw new Error(errorMessage);
      }

      if (data?.user) {
        // Create profile for new user
        const { error: profileError } = await supabase
          .from('profiles')
          .insert([
            {
              user_id: data.user.id,
              display_name: name,
              role,
              has_used_free_consultation: false,
            },
          ]);

        if (profileError) {
          console.error('Error creating profile:', profileError);
          throw new Error('Error al crear el perfil del usuario');
        }

        const userProfile = await loadUserProfile(data.user);
        
        if (!userProfile) {
          throw new Error('No se pudo cargar el perfil del usuario después de crearlo');
        }
        
        toast({
          title: '¡Cuenta creada!',
          description: 'Por favor verifica tu correo electrónico para activar tu cuenta.'
        });
        
        return userProfile;
      }
    } catch (error) {
      console.error('Signup error:', error);
      throw error instanceof Error ? error : new Error('Error desconocido al crear la cuenta');
    }
  }, [loadUserProfile]);

  // Logout user
  const logout = useCallback(async () => {
    try {
      setIsLoading(true);
      const { error } = await supabase.auth.signOut();
      
      if (error) throw error;
      
      setUser(null);
      setSession(null);
      
      toast({
        title: 'Sesión cerrada',
        description: 'Has cerrado sesión correctamente.'
      });
    } catch (error) {
      console.error('Error logging out:', error);
      toast({
        title: 'Error',
        description: 'No se pudo cerrar la sesión. Por favor, inténtalo de nuevo.',
        variant: 'destructive'
      });
      throw error;
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Update user profile
  const updateProfile = useCallback(async (profile: Partial<Profile>) => {
    if (!user) {
      throw new Error('No hay un usuario autenticado para actualizar');
    }
    
    try {
      // Build object with only allowed fields for update_my_profile RPC
      const allowedKeys = [
        'display_name','bio','phone','location','website',
        'specialties','languages','experience_years',
        'hourly_rate_clp','contact_fee_clp',
        'response_time','satisfaction_rate',
        'certifications','bar_association_number',
        'bar_number','education','university',
        'profile_setup_completed','is_founder'
      ];
      const jsonFields = Object.fromEntries(
        Object.entries(profile).filter(([k]) => allowedKeys.includes(k))
      );
      const { error, data } = await supabase.rpc('update_my_profile', {
        p_fields: jsonFields
      });
      
      // Validar éxito del RPC de actualización
      if (error || !data?.success) {
        console.error('[Auth] Error en update_my_profile:', error, data);
        throw new Error('Error al actualizar el perfil: ' + (data?.error?.message || error?.message || 'Error desconocido'));
      }
      
      // Refresh user data
      const { data: { user: authUser }, error: userError } = await supabase.auth.getUser();
      
      if (userError) {
        console.error('[Auth] Error getting updated user:', userError);
        throw new Error('No se pudo obtener la información actualizada del usuario');
      }
      
      if (!authUser) {
        throw new Error('No se encontró el usuario autenticado');
      }
      
      return await loadUserProfile(authUser);
    } catch (error) {
      console.error('[Auth] Error in updateProfile:', error);
      throw error instanceof Error ? error : new Error('Error desconocido al actualizar el perfil');
    }
  }, [user, loadUserProfile]);

  // Refresh user data
  const refreshUser = useCallback(async (): Promise<User> => {
    if (!user) {
      throw new Error('No hay un usuario autenticado para actualizar');
    }
    
    try {
      const { data: { user: authUser }, error } = await supabase.auth.getUser();
      if (error) throw error;
      
      if (!authUser) {
        throw new Error('No se pudo obtener la información del usuario autenticado');
      }
      
      const updatedProfile = await loadUserProfile(authUser);
      
      if (!updatedProfile) {
        throw new Error('No se pudo cargar el perfil actualizado del usuario');
      }
      
      return updatedProfile;
    } catch (error) {
      console.error('Error refreshing user:', error);
      throw error instanceof Error ? error : new Error('Error desconocido al actualizar el usuario');
    }
  }, [user, loadUserProfile]);

  // Set up auth state listener
  useEffect(() => {
    
    // Initial check
    checkUser().catch(error => {
      console.error('[Auth] Error in initial checkUser:', error);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, session) => {
        try {
          setSession(session);
          
          if (session?.user) {
            await loadUserProfile(session.user);
          } else {
            setUser(null);
          }
        } catch (error) {
          console.error('[Auth] Error in auth state change handler:', error);
          setUser(null);
        }
      }
    );

    return () => {
      subscription?.unsubscribe();
    };
  }, [checkUser, loadUserProfile]);

  const value = {
    user,
    isLoading,
    login,
    signup,
    logout: async () => {
      await logout();
    },
    updateProfile,
    refreshUser,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}
