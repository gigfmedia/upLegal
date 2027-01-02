import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from "@/lib/supabaseClient";
import { useToast } from "@/hooks/use-toast";
import { Profile } from '@/hooks/useProfile';
import { ProfileCompletion } from '@/components/ProfileCompletion';
import { Alert, AlertDescription } from '@/components/ui/alert';

type Json = 
  | string 
  | number 
  | boolean 
  | null 
  | { [key: string]: Json | undefined } 
  | Json[]
  | Record<string, unknown>;

export interface Profile {
  id: string;
  user_id: string;
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
  avatar_url: string | null;
  bio: string | null;
  location: string | null;
  phone: string | null;
  website: string | null;
  role: 'client' | 'lawyer';
  specialties: string[] | null;
  hourly_rate_clp: number | null;
  contact_fee_clp: number | null;
  payment_method?: string | null;
  payment_status?: 'unverified' | 'pending' | 'verified' | 'rejected' | null;
  response_time?: string | null;
  satisfaction_rate?: number | null;
  languages?: string[] | null;
  availability?: string | null;
  verified?: boolean;
  available_for_hire?: boolean;
  bar_association_number?: string | null;
  meet_link?: string | null;
  education?: string | Record<string, unknown> | null;
  university?: string | null;
  study_start_year?: number | string | null;
  study_end_year?: number | string | null;
  certifications?: string | Record<string, unknown> | null;
  rut?: string | null;
  pjud_verified?: boolean;
  experience_years?: number | null;
  rating?: number;
  review_count?: number;
  has_used_free_consultation?: boolean; 
  visibility_settings?: {
    profile_visible: boolean;
    show_online_status: boolean;
    allow_direct_messages: boolean;
  } | null;
  verification_documents?: {
    id_verification?: {
      status: 'pending' | 'approved' | 'rejected' | 'not_uploaded';
      rejection_reason?: string | null;
      verified_at?: string | null;
    };
    bar_verification?: {
      status: 'pending' | 'approved' | 'rejected' | 'not_uploaded';
      bar_number: string;
      state: string;
      rejection_reason?: string | null;
      verified_at?: string | null;
    };
  } | null;
  created_at: string;
  updated_at: string | null;
}

export interface LawyerService {
  id?: string;
  lawyer_user_id: string;
  title: string;
  description: string;
  price_clp: number;
  delivery_time: string;
  features: string[];
  available: boolean;
  requires_quote?: boolean;
}

export function useProfile(userId?: string) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [services, setServices] = useState<LawyerService[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { toast } = useToast();

  const fetchServices = useCallback(async (id: string) => {
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from('lawyer_services')
        .select('*')
        .eq('lawyer_user_id', id)
        .order('created_at', { ascending: false });

      if (error) {
        console.error('Error fetching services:', error);
        return [];
      }

      const servicesData = (data || []).map((service) => ({
        ...service,
        features: Array.isArray(service.features) 
          ? service.features 
          : typeof service.features === 'string' 
            ? service.features.split('\n').filter(Boolean)
            : []
      }));

      setServices(servicesData);
      return servicesData;
    } catch (error) {
      console.error('Error in fetchServices:', error);
      return [];
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const fetchProfile = useCallback(async (id: string) => {
    try {
      setLoading(true);
      // Owner-scoped: try private profile RPC first (uses auth.uid(), limited to owner)
      type PrivateProfile = {
        id: string;
        user_id: string;
        first_name: string | null;
        last_name: string | null;
        display_name: string | null;
        role: 'client' | 'lawyer';
        [key: string]: unknown;
      };
      let privateProfile: PrivateProfile | null = null;
      let privateErr: unknown = null;
      try {
        const { data, error } = await supabase.rpc('get_my_private_profile');
        privateProfile = data as unknown as PrivateProfile | null;
        privateErr = error;
      } catch (e) {
        privateErr = e;
      }

      // Determine profile status
      const rpcSucceeded = privateErr == null;
      const hasPrivateData = privateProfile != null;

      // Try to get public profile data only if RPC didn't succeed or we need fallback
      type PublicProfile = {
        id: string;
        user_id: string;
        first_name: string | null;
        last_name: string | null;
        display_name: string | null;
        [key: string]: unknown;
      };
      let publicProfile: PublicProfile | null = null;
      let pubErr: unknown = null;
      if (!rpcSucceeded) {
        // RPC failed; try public view as fallback for unlisted owners
        try {
          const { data, error } = await supabase
            .from('public_profiles')
            .select('*')
            .eq('user_id', id)
            .single<DatabaseProfile>();
          publicProfile = data;
          pubErr = error;
        } catch (e) {
          pubErr = e;
        }
      }

      // Assemble profile based on what's available
      let firstName: string | null = null;
      let lastName: string | null = null;
      let dispName: string | null = null;
      let avatarUrl: string | null = null;
      let educationVal: string | Record<string, unknown> | null = null;
      let universityVal: string | null = null;
      let verificationStatus: string | null = null;
      let identificationVerified = false;
      let pjudMatch = false;
      let availableForHire = false;

      if (rpcSucceeded) {
        // Owner has profile via RPC - use private data
        firstName = privateProfile?.data?.first_name ?? null;
        lastName = privateProfile?.data?.last_name ?? null;
        dispName = privateProfile?.data?.display_name ?? null;
        avatarUrl = privateProfile?.data?.avatar_url ?? null;
        educationVal = privateProfile?.data?.education ?? null;
        universityVal = privateProfile?.data?.university ?? null;
        verificationStatus = privateProfile?.data?.identity_verification_status ?? null;
        identificationVerified = Boolean(privateProfile?.data?.identity_verified ?? false);
        pjudMatch = Boolean(privateProfile?.data?.pjud_registry_match ?? false);
        availableForHire = Boolean(privateProfile?.data?.available_for_hire ?? false);
      } else if (publicProfile) {
        // Owner is unlisted (no RPC row, but public row exists)
        // Distinguish from error case
        firstName = publicProfile?.first_name ?? null;
        lastName = publicProfile?.last_name ?? null;
        dispName = publicProfile?.display_name ?? null;
        avatarUrl = publicProfile?.avatar_url ?? null;
        educationVal = publicProfile?.education ?? null;
        universityVal = publicProfile?.university ?? null;
        // Public view doesn't have verification fields - mark as unknown
        verificationStatus = null;
        identificationVerified = false;
        pjudMatch = false;
        availableForHire = Boolean(publicProfile?.available_for_hire ?? false);
      }
      // else: neither RPC nor public data available - profileData will have nulls

      const profileData: Profile = {
        id: id,
        user_id: id,
        first_name: firstName,
        last_name: lastName,
        display_name: dispName,
        avatar_url: avatarUrl,
        bio: privateProfile?.data?.bio,
        location: privateProfile?.data?.location,
        phone: privateProfile?.data?.phone,
        website: privateProfile?.data?.website,
        specialties: privateProfile?.data?.specialties,
        hourly_rate_clp: publicProfile?.hourly_rate_clp ?? privateProfile?.data?.hourly_rate_clp ?? null,
        response_time: publicProfile?.response_time ?? null,
        satisfaction_rate: publicProfile?.satisfaction_rate ?? null,
        languages: publicProfile?.languages ?? privateProfile?.data?.languages ?? null,
        availability: publicProfile?.availability ?? privateProfile?.data?.availability ?? null,
        verified: identificationVerified,
        pjud_registry_match: pjudMatch,
        identity_verified: identificationVerified,
        identity_verification_status: verificationStatus,
        available_for_hire: availableForHire,
        bar_number: publicProfile?.bar_number ?? null,
        // meet_link and verification_documents are owner-scoped; exposed only in editor contexts
        study_start_year: publicProfile?.study_start_year ?? privateProfile?.data?.study_start_year ?? null,
        study_end_year: publicProfile?.study_end_year ?? privateProfile?.data?.study_end_year ?? null,
        meet_link: privateProfile?.data?.meet_link ?? null,
        created_at: publicProfile?.created_at || privateProfile?.data?.created_at || new Date().toISOString(),
        updated_at: publicProfile?.updated_at ?? privateProfile?.data?.updated_at ?? null
      };

      setProfile(profileData);
      setError(null);
      return profileData;
    } catch (error) {
      console.error('Error in fetchProfile:', error);
      setError('An error occurred while fetching profile');
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const updateProfile = useCallback(async (profile: Partial<Profile>) => {
    if (!profile) return null;
    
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
      const { error } = await supabase.rpc('update_my_profile', {
        p_fields: jsonFields
      });
      
      if (error) {
        console.error('[Auth] Error updating profile:', error);
        throw new Error('Error al actualizar el perfil: ' + error.message);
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
      
      return await fetchProfile(authUser.id);
    } catch (error) {
      console.error('[Auth] Error in updateProfile:', error);
      throw error instanceof Error ? error : new Error('Error desconocido al actualizar el perfil');
    }
  }, [user]);

  const refreshUser = useCallback(async (): Promise<Profile> => {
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
  }, [user]);

  const updateService = useCallback(async (serviceId: string, updates: Partial<LawyerService>) => {
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from('lawyer_services')
        .update(updates)
        .eq('id', serviceId)
        .single<LawyerService>();

      if (error || !data) {
        console.error('Error updating service:', error);
        throw error || new Error('Failed to update service');
      }

      setServices(prev => prev.map(s => s.id === serviceId ? { ...s, ...data } : s));
      return data;
    } catch (error) {
      console.error('Error in updateService:', error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "Could not update service. Please try again.",
      });
      throw error;
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const deleteService = useCallback(async (serviceId: string) => {
    try {
      setLoading(true);
      const { error } = await supabase
        .from('lawyer_services')
        .delete()
        .eq('id', serviceId);

      if (error) {
        console.error('Error deleting service:', error);
        throw error;
      }

      setServices(prev => prev.filter(s => s.id !== serviceId));
      return true;
    } catch (error) {
      console.error('Error in deleteService:', error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "Could not delete service. Please try again.",
      });
      throw error;
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const refreshProfile = useCallback(() => {
    if (userId) {
      return fetchProfile(userId);
    }
    return Promise.resolve(null);
  }, [fetchProfile, userId]);

  const refreshServices = useCallback(() => {
  const createService = useCallback(async (service: Omit<LawyerService, 'id'>) => {
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from('lawyer_services')
        .insert([service])
        .select()
        .single<LawyerService>();

      if (error) {
        console.error('Error creating service:', error);
        throw error;
      }

      setServices(prev => [...prev, data]);
      return data;
    } catch (error) {
      console.error('Error in createService:', error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "Could not create service. Please try again.",
      });
      throw error;
    } finally {
      setLoading(false);
    }
  }, [toast]);
    if (userId) {
      return fetchServices(userId);
    }
    return Promise.resolve([]);
  }, [fetchServices, userId]);

  // Calcular el porcentaje de completitud del perfil
  const completionPercentage = useMemo(() => {
    if (!profile) return 0;
    return calculateProfileCompletion({
      ...profile,
      servicesCount: services?.length || 0
    });
  }, [profile, services]);

  return {
    profile,
    services,
    loading,
    error,
    updateProfile,
    createService,
    updateService,
    deleteService,
    refreshProfile,
    refreshServices,
    completionPercentage
  };
}