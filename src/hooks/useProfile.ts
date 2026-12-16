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
      // 1️⃣ Datos públicos mediante vista (solo campos visibles)
      const { data: publicProfile, error: pubErr } = await supabase
        .from('public_profiles')
        .select('*')
        .eq('user_id', id)
        .single<DatabaseProfile>();

      // 2️⃣ Datos privados mediante RPC segura (solo campos necesarios para el perfil propio)
      const { data: privateProfile, error: privErr } = await supabase.rpc('get_my_private_profile');

      // Fusionar ambos resultados; si privateProfile falla, usamos solo los datos públicos
      const profileData: Profile = {
        id: id,
        user_id: id,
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
      
      return await loadUserProfile(authUser);
    } catch (error) {
      console.error('[Auth] Error in updateProfile:', error);
      throw error instanceof Error ? error : new Error('Error desconocido al actualizar el perfil');
    }
  }, [user, loadUserProfile]);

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
  }, [user, loadUserProfile]);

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