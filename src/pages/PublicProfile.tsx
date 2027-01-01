import { bookingClientTotal } from '../../shared/bookingPricing.mjs';
import { useBookingPricing } from '@/hooks/useBookingPricing';
import { useState, useEffect, useLayoutEffect, useCallback, useMemo } from "react";
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext/clean/useAuth';
import { supabase } from '../lib/supabaseClient';
import { useToast } from "@/components/ui/use-toast";
import Header from '../components/Header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Separator } from "@/components/ui/separator";
import { ScheduleModal } from "@/components/ScheduleModal";
import { ServicesSection } from "@/components/ServicesSection";
import { LawyerReviewsSection } from "@/components/reviews/LawyerReviewsSection";
import { AuthModal } from "@/components/AuthModal";
import { FavoriteButton } from "@/components/FavoriteButton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { StickyBottomBar } from "@/components/StickyBottomBar";
import { resolveStoredArticleSlug } from '@/lib/bookingAttribution';
import {
  Star,
  MapPin,
  ShieldCheck,
  MessageSquare,
  Calendar,
  Scale,
  Clock,
  User,
  Briefcase,
  MessageCircle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  ChevronLeft,
  X,
  Plus,
  Minus,
  Check,
  ExternalLink,
  Phone,
  Mail,
  Globe,
  Linkedin,
  FileText,
  AlertCircle,
  ThumbsUp,
  Eye,
  Building2,
  DollarSign,
  CheckCircle,
  Gavel,
  UserCheck,
} from "lucide-react";

interface PublicProfileProps {
  userData?: {
    id?: string;
    profileViews: number;
  };
}

interface ServiceType {
  id: string;
  name: string;
  title: string;
  description: string;
  price: number;
  price_clp: number;
  duration?: number | string;
  delivery_time: string; // Made required since we provide a default
  features: string[] | string;
  available: boolean;
  lawyer_id?: string;
  lawyer_user_id?: string;
  created_at?: string;
  updated_at?: string;
  originalTitle: string; // Required for sorting
  [key: string]: unknown; // Allow additional properties
}

interface Availability {
  available_today?: boolean;
  available_this_week?: boolean;
  quick_response?: boolean;
  emergency_consultations?: boolean;
  [key: string]: unknown;
}

interface LawyerProfile {
  id: string;
  user_id?: string;
  first_name: string;
  last_name: string;
  avatar_url?: string;
  bio?: string;
  hasBio?: boolean;
  services?: ServiceType[];
  available_today?: boolean;
  available_this_week?: boolean;
  quick_response?: boolean;
  emergency_consultations?: boolean;
  profile_views?: number;
  location?: string;
  specialties?: string | string[] | null;
  hourly_rate_clp?: number | null;
  rating?: number | null;
  review_count?: number;
  experience_years?: number | null;
  verified?: boolean;
  is_founder?: boolean;
  languages?: string[] | null;
  availability?: Availability | string | null;
  education?: string;
  university?: string;
  study_start_year?: string | number | null;
  study_end_year?: string | number | null;
  created_at?: string; // Fecha de creación del perfil
  [key: string]: unknown; // For any additional properties
}

// Extended type that includes profile_views
interface LawyerWithViews extends Omit<LawyerProfile, 'profile_views'> {
  profile_views?: number;
}

// Helper function to create a URL-friendly slug from a string
const createSlug = (str: string): string => {
  if (!str) return '';

  return str
    // Remove accents
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    // Convert to lowercase
    .toLowerCase()
    // Replace spaces and special characters with hyphens
    .replace(/[^a-z0-9]+/g, '-')
    // Remove leading/trailing hyphens
    .replace(/^-+|-+$/g, '')
    // Replace multiple consecutive hyphens with a single one
    .replace(/-+/g, '-');
};

const publicProfileClpFormatter = new Intl.NumberFormat('es-CL', {
  style: 'currency',
  currency: 'CLP',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const PublicProfile = ({ userData: propUser }: PublicProfileProps) => {
  const { path } = useParams<{ path: string }>();
  const location = useLocation();
  const navigate = useNavigate();

  // Get the ID and slug from the URL parameters
  const { id: urlId, slug } = useParams<{ id?: string; slug?: string }>();
  const { user: currentUser } = useAuth();

  // Extract the ID from the URL
  const id = useMemo(() => {

    // If we have an ID from the URL params, use that
    if (urlId) {
      return urlId;
    }

    // If we have a slug, try to extract the ID from it
    if (slug) {
      // UUID regex pattern
      const uuidRegex = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
      const match = slug.match(uuidRegex);

      if (match) {
        return match[0];
      }

      console.warn('No UUID found in slug:', slug);
    }

    console.error('No ID could be extracted from URL');
    return '';
  }, [urlId, slug]);

  // State declarations
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lawyer, setLawyer] = useState<LawyerWithViews | null>(null);
  const [isScheduleModalOpen, setIsScheduleModalOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);

  const { clientSurchargePercent } = useBookingPricing();
  const displayHourlyRate = lawyer?.hourly_rate_clp !== null && lawyer?.hourly_rate_clp !== undefined
    ? bookingClientTotal(lawyer.hourly_rate_clp, clientSurchargePercent)
    : lawyer?.hourly_rate_clp;
  const [authAction, setAuthAction] = useState<(() => void) | null>(null);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [services, setServices] = useState<ServiceType[]>([]);
  const { toast } = useToast();

  // Handle booking a service
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const handleBookService = useCallback(async (_service: ServiceType) => {
    if (!currentUser) {
      setAuthMode('login');
      setIsAuthModalOpen(true);
      return;
    }

    // Legacy — booking is handled by ServicesSection + PreCheckoutModal flow
    toast({
      title: 'Servicio reservado',
      description: `Has reservado el servicio: ${_service.title}`,
    });
  }, [currentUser, toast, setAuthMode, setIsAuthModalOpen]);

  // Check if we need to redirect to the new URL format
  useEffect(() => {
    // If we have the lawyer data, ensure we're using the correct URL format
    if (id && lawyer) {
      const fullName = `${lawyer.first_name || ''} ${lawyer.last_name || ''}`.trim();
      const nameSlug = fullName ? createSlug(fullName) : 'abogado';
      const expectedPath = `/abogado/${nameSlug}-${id}`;

      // Only redirect if we're not already on the correct path
      if (location.pathname !== expectedPath && !location.pathname.startsWith('/abogado/abogado-')) {
        navigate(expectedPath, { replace: true });
      }
    }
  }, [id, lawyer, location.pathname, navigate]);

  // Memoize the handleServiceAction function to prevent unnecessary re-renders
  const handleServiceAction = useCallback((actionType: 'schedule' | 'book', serviceItem?: ServiceType) => {
    if (!serviceItem) return;

    if (!currentUser) {
      const pendingAction = {
        type: actionType,
        serviceId: serviceItem.id,
        lawyerId: id,
        service: {
          id: serviceItem.id,
          name: serviceItem.name || '',
          title: serviceItem.title || '',
          description: serviceItem.description || '',
          price: serviceItem.price || 0,
          price_clp: serviceItem.price_clp || 0,
          delivery_time: serviceItem.delivery_time || '',
          features: Array.isArray(serviceItem.features) ? serviceItem.features : [],
          available: serviceItem.available !== false
        }
      };

      sessionStorage.setItem('pendingAction', JSON.stringify(pendingAction));
      setAuthMode('login');
      setIsAuthModalOpen(true);
      return;
    }

    if (actionType === 'schedule') {
      setIsScheduleModalOpen(true);
    } else if (actionType === 'book') {
      handleBookService(serviceItem);
    }
  }, [
    currentUser,
    id,
    setAuthMode,
    setIsAuthModalOpen,
    setIsScheduleModalOpen,
    handleBookService
  ]);

  // Handle pending actions after login
  useEffect(() => {
    if (currentUser) {
      const pendingAction = sessionStorage.getItem('pendingAction');
      if (pendingAction) {
        try {
          const action = JSON.parse(pendingAction);
          if (action.service) {
            if (action.type === 'schedule') {
              handleServiceAction('schedule', action.service);
            }
          }
        } catch (error) {
          console.error('Error processing pending action:', error);
        } finally {
          sessionStorage.removeItem('pendingAction');
        }
      }
    }
  }, [currentUser, handleServiceAction]);

  // Type guard to check if an object is a valid service
  const isValidService = (service: unknown): service is ServiceType => {
    return (
      typeof service === 'object' &&
      service !== null &&
      'id' in service &&
      typeof service.id === 'string'
    );
  };

  // Parse features from string or array
  const parseFeatures = useCallback((features: string | string[] | null | undefined): string[] => {
    if (!features) return [];
    if (Array.isArray(features)) {
      return features.filter((f): f is string => typeof f === 'string');
    }
    if (typeof features === 'string') {
      return features.split('\n').filter(Boolean);
    }
    return [];
  }, []);

  // Define a type for the raw profile data from the API
  interface RawProfileData {
    id: string;
    user_id: string;
    first_name: string;
    last_name: string;
    display_name: string;
    avatar_url?: string;
    bio?: string;
    location?: string;
    phone?: string;
    website?: string;
    specialties?: string | string[] | null;
    hourly_rate_clp?: number | null;
    rating?: number | null;
    review_count?: number;
    experience_years?: number | null;
    verified?: boolean;
    languages?: string[] | null;
    availability?: string | Availability | null;
    services?: ServiceType[] | null;
    education?: string;
    university?: string;
    study_start_year?: string | number | null;
    study_end_year?: string | number | null;
    [key: string]: unknown;
  }

  // Helper function to safely convert unknown to string
  const safeToString = (value: unknown, defaultValue: string = ''): string => {
    if (value === null || value === undefined) return defaultValue;
    if (typeof value === 'string') return value || defaultValue;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) return value.length > 0 ? value.join(', ') : defaultValue;
    try {
      const str = JSON.stringify(value);
      return str === '{}' || str === '[]' ? defaultValue : str;
    } catch {
      return defaultValue;
    }
  };

  // Update the lawyer state with the fetched data
  const updateLawyerState = useCallback((profile: RawProfileData) => {
    if (!profile) {
      console.error('No profile data provided to updateLawyerState');
      return;
    }

    // Parse availability with better error handling and fallbacks
    let availability: Availability = {
      available_today: false,
      available_this_week: false,
      quick_response: false,
      emergency_consultations: false
    };

    try {
      if (profile.availability) {
        if (typeof profile.availability === 'string') {
          // Try to parse the string as JSON
          try {
            const parsed = JSON.parse(profile.availability);
            if (parsed && typeof parsed === 'object') {
              availability = {
                ...availability,
                ...parsed
              };
            }
          } catch (e) {
            console.warn('Failed to parse availability JSON, using default values');
          }
        } else if (typeof profile.availability === 'object') {
          // If it's already an object, use it directly
          availability = {
            ...availability,
            ...(profile.availability as Availability)
          };
        }
      }
    } catch (e) {
      console.error('Error processing availability:', e);
      // Continue with default values if there's an error
    }

    // Ensure specialties is properly typed
    const specialties = Array.isArray(profile.specialties)
      ? profile.specialties
      : typeof profile.specialties === 'string'
        ? [profile.specialties]
        : [];

    // Create a properly typed lawyer object
    const lawyerProfile: LawyerProfile = {
      ...profile,
      id: profile.id || '',
      first_name: profile.first_name || '',
      last_name: profile.last_name || '',
      availability,
      hasBio: !!profile.bio,
      specialties,
      // Ensure all required fields have default values
      user_id: profile.user_id || profile.id || '',
      display_name: profile.display_name || `${profile.first_name || ''} ${profile.last_name || ''}`.trim() || 'Abogado',
      rating: typeof profile.rating === 'number' ? profile.rating : null,
      review_count: typeof profile.review_count === 'number' ? profile.review_count : 0,
      hourly_rate_clp: typeof profile.hourly_rate_clp === 'number' ? profile.hourly_rate_clp : null,
      experience_years: typeof profile.experience_years === 'number' ? profile.experience_years : null,
      verified: !!profile.verified,
      is_founder: (profile as Record<string, unknown>).is_founder === true,
      languages: Array.isArray(profile.languages) ? profile.languages : [],
      education: profile.education,
      university: profile.university,
      study_start_year: profile.study_start_year,
      study_end_year: profile.study_end_year,
    };

    setLawyer(lawyerProfile);
  }, []);

  // Debug: Log the lawyer object when it changes
  useEffect(() => {
  }, [lawyer]);

  // Fetch profile data when component mounts
  const fetchProfile = useCallback(async (profileId: string) => {
    if (!profileId) {
      console.error('No ID provided to fetchProfile');
      setError('ID de perfil no válido');
      setLoading(false);
      return null;
    }

    // Clean the ID in case it contains any extra characters
    const cleanId = profileId.trim();
    try {
      setLoading(true);
      setError(null);

      // First try to get the profile by ID (usa la vista public_profiles para datos seguros)
      const { data: profile, error: profileError } = await supabase
        .from('public_profiles')
        .select('id, user_id, role, first_name, last_name, display_name, avatar_url, bio, phone, location, website, specialties, hourly_rate_clp, contact_fee_clp, response_time, satisfaction_rate, languages, availability, available_for_hire, verified, pjud_verified, pjud_registry_match, identity_verified, identity_verified_at, identity_verification_method, identity_verification_status, public_listing_enabled, bar_number, bar_association_number, education, certifications, experience_years, rating, review_count, case_count, university, study_start_year, study_end_year, profile_setup_completed, is_founder, meet_link, has_used_free_consultation, rut, verification_message, terms_accepted_at, terms_version, privacy_acknowledged_at, privacy_version, created_at, updated_at')
        .or(`id.eq.${cleanId},user_id.eq.${cleanId}`)
        .single();

      if (profileError) throw profileError;
      if (!profile) throw new Error('No se encontró el perfil');


      // Get appointment count for this lawyer (excluding pending payments)
      const { data: appointmentCounts, error: countError } = await supabase
        .from('appointments')
        .select('lawyer_id, status')
        .eq('lawyer_id', profile.id)
        .neq('status', 'pending_payment');

      // Add appointment count to profile
      const profileWithCount = {
        ...profile,
        profile_views: appointmentCounts?.length || 0
      };

      // Update the lawyer state
      updateLawyerState(profileWithCount);

      // If we have a slug, check if it matches the expected format
      if (slug) {
        const expectedSlug = `${createSlug(profile.first_name || '')}-${createSlug(profile.last_name || '')}`;
        const currentSlug = slug.replace(`-${cleanId}`, '');

        if (expectedSlug !== currentSlug) {
          // Redirect to the canonical URL
          const newPath = `/abogado/${expectedSlug}-${cleanId}`;
          navigate(newPath, { replace: true });
        }
      }

      return profile;

    } catch (error) {
      console.error('Error in fetchProfile:', error);
      setError(`Error al cargar el perfil: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    } finally {
      setLoading(false);
    }
  }, [slug, navigate, updateLawyerState]);

  useEffect(() => {
    if (id) {
      fetchProfile(id);
    }
  }, [id, fetchProfile]);

  // Fetch services for the lawyer
  useEffect(() => {
    const fetchLawyerServices = async () => {
      if (!lawyer?.user_id) return;

      try {
        const { data, error } = await supabase
          .from('lawyer_services')
          .select('*')
          .eq('lawyer_user_id', lawyer.user_id)
          .order('sort_order', { ascending: true });

        if (error) {
          console.error('Error fetching services:', error);
          return;
        }

        // Map services to ServiceType format
        const servicesData = (data || []).map((service: {
          id: string;
          title: string;
          description: string;
          price_clp: number;
          delivery_time: string;
          features: string[] | string | null;
          available: boolean;
          requires_quote?: boolean | null;
        }) => ({
          id: service.id,
          title: service.title,
          description: service.description,
          price_clp: service.price_clp,
          delivery_time: service.delivery_time,
          features: Array.isArray(service.features)
            ? service.features
            : typeof service.features === 'string'
              ? service.features.split('\n').filter(Boolean)
              : [],
          available: service.available,
          requires_quote: service.requires_quote || false,
        }));

        setServices(servicesData);
      } catch (error) {
        console.error('Error in fetchLawyerServices:', error);
      }
    };

    fetchLawyerServices();
  }, [lawyer?.user_id]);

  // Handle scroll to section when hash is present in URL
  useLayoutEffect(() => {
    if (!loading && location.hash) {
      const hash = location.hash.substring(1);

      // Function to attempt scroll
      const scrollToElement = (attempts = 0) => {
        const element = document.getElementById(hash);

        if (element) {
          // Element found, scroll to it
          setTimeout(() => {
            element.scrollIntoView({
              behavior: 'smooth',
              block: 'start',
              inline: 'nearest'
            });
          }, 100);
        } else if (attempts < 10) {
          // Element not found yet, retry after a delay
          setTimeout(() => scrollToElement(attempts + 1), 200);
        } else {
          console.error('Element not found after 10 attempts:', hash);
        }
      };

      // Start attempting to scroll
      scrollToElement();
    }
  }, [loading, location.hash, lawyer]);

  // Extend the LawyerProfile type to include profile_views
  interface LawyerWithViews extends Omit<LawyerProfile, 'profile_views'> {
    profile_views?: number;
  }

  // Type assertion for the lawyer data
  const lawyerWithViews = lawyer as LawyerWithViews | null;

  // Format data for display
  const profileData = useMemo(() => {
    const lawyerWithViews = lawyer as LawyerWithViews | null;

    // Format education information if available
    const education = [];
    if (lawyerWithViews?.education) {
      let educationStr = lawyerWithViews.education;
      if (lawyerWithViews.university) {
        educationStr += `, ${lawyerWithViews.university}`;
      }
      if (lawyerWithViews.study_start_year || lawyerWithViews.study_end_year) {
        const startYear = lawyerWithViews.study_start_year || '-';
        const endYear = lawyerWithViews.study_end_year || '-';
        educationStr += ` (${startYear} - ${endYear})`;
      }
      education.push(educationStr);
    }

    return {
      hourlyRate: lawyerWithViews?.hourly_rate_clp || 0,
      specialties: lawyerWithViews?.specialties || [],
      location: lawyerWithViews?.location || 'Sin ubicación',
      bio: lawyerWithViews?.bio || 'Este abogado no ha proporcionado una biografía.',
      education: education,
      experience: [
        lawyerWithViews?.experience_years
          ? `${lawyerWithViews.experience_years} ${lawyerWithViews.experience_years === 1 ? 'año' : 'años'} de experiencia`
          : 'Recién comenzando'
      ],
      certifications: lawyerWithViews?.certifications
        ? (typeof lawyerWithViews.certifications === 'string'
          ? lawyerWithViews.certifications.split('\n').filter(cert => cert.trim() !== '')
          : Array.isArray(lawyerWithViews.certifications)
            ? lawyerWithViews.certifications
            : [])
        : [],
      languages: lawyerWithViews?.languages || ["Español"],
      availability: "Disponible",
      responseTime: "< 2 horas",
      completionRate: "98%",
      recentWork: [
        {
          title: "Asesoría Legal",
          description: "Asesoría legal personalizada a clientes particulares y empresas.",
          date: "Reciente",
          rating: 5
        },
        {
          title: "Defensa Penal",
          description: "Representación exitosa en casos penales complejos.",
          date: "Último mes",
          rating: 4
        }
      ],
      profile_views: lawyerWithViews?.profile_views || 0
    };
  }, [lawyer]);

  // Debug logs removed for production
  const bookingSlug = lawyer
    ? `${createSlug(`${lawyer.first_name} ${lawyer.last_name}`)}-${lawyer.user_id}`
    : "";

  // Format price in CLP with proper type safety
  const formatPrice = (price: unknown): string => {
    // Handle null or undefined
    if (price === null || price === undefined) {
      return 'Precio no disponible';
    }

    // Convert to number if it's a string
    let priceNum: number;
    if (typeof price === 'string') {
      const parsed = parseFloat(price);
      if (isNaN(parsed)) return 'Precio no disponible';
      priceNum = parsed;
    } else if (typeof price === 'number') {
      if (isNaN(price)) return 'Precio no disponible';
      priceNum = price;
    } else if (typeof price === 'bigint') {
      priceNum = Number(price);
    } else {
      return 'Precio no disponible';
    }

    // Format the price as CLP
    try {
      return publicProfileClpFormatter.format(priceNum);
    } catch (error) {
      console.error('Error formatting price:', error);
      return `${priceNum} CLP`; // Fallback format if Intl fails
    }
  };

  // Skeleton component for the profile header
  const ProfileHeaderSkeleton = () => (
    <Card className="overflow-hidden shadow-sm">
      <CardContent className="p-6 md:p-8">
        <div className="flex flex-col md:flex-row gap-8">
          <div className="flex flex-col items-center">
            <div className="relative h-28 w-28 md:h-32 md:w-32 mb-4 rounded-md ring-4 ring-white shadow-md overflow-hidden">
              <Skeleton className="h-full w-full rounded-md" />
            </div>
            <Skeleton className="h-5 w-24 rounded-full" />
          </div>

          <div className="flex-1 space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <Skeleton className="h-9 w-64" />
              <Skeleton className="h-5 w-24 rounded-full" />
              <Skeleton className="h-5 w-5 rounded-full" />
            </div>

            <div className="flex items-center gap-4">
              <div className="flex items-center">
                <Skeleton className="h-5 w-5 mr-1" />
                <Skeleton className="h-5 w-16" />
                <Skeleton className="h-4 w-20 ml-1" />
              </div>
              <div className="flex items-center">
                <Skeleton className="h-4 w-4 mr-1" />
                <Skeleton className="h-4 w-40" />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-6">
                <div className="flex items-center">
                  <Skeleton className="h-4 w-4 mr-1" />
                  <Skeleton className="h-4 w-36" />
                </div>
                <div className="flex items-center">
                  <Skeleton className="h-4 w-4 mr-1" />
                  <Skeleton className="h-4 w-32" />
                </div>
                <div className="flex items-center">
                  <Skeleton className="h-4 w-4 mr-1" />
                  <Skeleton className="h-4 w-24" />
                </div>
              </div>
            </div>

            <div className="flex items-center">
              <Skeleton className="h-4 w-48" />
            </div>
          </div>

          <div className="md:pl-6 md:ml-6 md:border-l-2 md:border-gray-200 w-full md:w-64 lg:w-72 mt-6 md:mt-0 flex-shrink-0">
            <Skeleton className="h-10 w-40 mb-4" />
            <div className="space-y-3 w-full">
              <Skeleton className="h-10 w-full rounded-md" />
              {/* <Skeleton className="h-10 w-full rounded-md" /> */}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );

  // Skeleton component for the about section
  const AboutSectionSkeleton = () => (
    <Card>
      <CardHeader>
        <Skeleton className="h-6 w-32" />
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-4/5" />
        </div>

        <div className="grid md:grid-cols-2 gap-6 mt-8">
          <div className="space-y-6">
            <div>
              <Skeleton className="h-5 w-24 mb-3" />
              <div className="space-y-4">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-4 w-32" />
              </div>
            </div>

            <div>
              <Skeleton className="h-5 w-24 mb-3" />
              <div className="flex flex-wrap gap-2">
                <Skeleton className="h-6 w-16 rounded-full" />
                <Skeleton className="h-6 w-20 rounded-full" />
              </div>
            </div>
          </div>

          <div>
            <Skeleton className="h-5 w-32 mb-3" />
            <div className="space-y-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );

  // Skeleton component for the experience section
  const ExperienceSectionSkeleton = () => (
    <Card>
      <CardHeader>
        <Skeleton className="h-6 w-32" />
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="border-l-2 border-blue-200 pl-4">
              <Skeleton className="h-5 w-64" />
              <Skeleton className="h-4 w-48 mt-1" />
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );


  // Skeleton component for the reviews section
  const ReviewsSectionSkeleton = () => (
    <div className="bg-white rounded-lg border border-gray-200 p-6">
      {/* Header */}
      <div className="mb-6">
        <Skeleton className="h-7 w-64 mb-2" />
        <Skeleton className="h-4 w-80" />
      </div>

      {/* Rating Summary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-8 mb-8 pb-8 border-b border-gray-200">
        {/* Average Rating */}
        <div className="flex flex-col items-center justify-center text-center">
          <Skeleton className="h-16 w-24 mb-2" />
          <div className="flex gap-1 mb-2">
            {[1, 2, 3, 4, 5].map((star) => (
              <Skeleton key={star} className="h-5 w-5" />
            ))}
          </div>
          <Skeleton className="h-4 w-40" />
        </div>

        {/* Rating Distribution */}
        <div className="space-y-2">
          {[5, 4, 3, 2, 1].map((rating) => (
            <div key={rating} className="flex items-center gap-3">
              <Skeleton className="h-4 w-4" />
              <Skeleton className="h-4 w-4" />
              <Skeleton className="h-2 flex-1 rounded-full" />
              <Skeleton className="h-4 w-8" />
            </div>
          ))}
        </div>
      </div>

      {/* Reviews List */}
      <div className="space-y-6">
        {[1, 2, 3].map((i) => (
          <div key={i} className="border-b border-gray-200 pb-6 last:border-0">
            <div className="flex items-start gap-4">
              {/* Avatar */}
              <Skeleton className="h-10 w-10 rounded-full flex-shrink-0" />

              {/* Content */}
              <div className="flex-1 min-w-0">
                <div className="flex items-start justify-between gap-4 mb-2">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <Skeleton className="h-5 w-32" />
                      <Skeleton className="h-5 w-20" />
                    </div>
                    <Skeleton className="h-4 w-40" />
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <div className="flex gap-1">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <Skeleton key={star} className="h-3 w-3" />
                      ))}
                    </div>
                    <Skeleton className="h-3 w-16" />
                  </div>
                </div>
                <Skeleton className="h-4 w-full mb-2" />
                <Skeleton className="h-4 w-5/6 mb-2" />
                <Skeleton className="h-4 w-4/5" />

                {/* Actions */}
                <div className="flex items-center gap-4 mt-4">
                  <Skeleton className="h-8 w-20" />
                  <Skeleton className="h-8 w-24" />
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  // Skeleton component for the services section
  const ServicesSectionSkeleton = () => (
    <Card className="border shadow-sm">
      <CardHeader className="p-6">
        <CardTitle className="text-2xl font-semibold leading-none tracking-tight">
          <Skeleton className="h-7 w-48" />
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-6">
          {[1, 2].map((row, rowIndex) => (
            <div key={rowIndex} className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {[1, 2].map((col, colIndex) => (
                <div key={`${rowIndex}-${colIndex}`} className="border rounded-lg p-6">
                  <div className="flex justify-between items-start mb-4">
                    <Skeleton className="h-6 w-40" />
                    <Skeleton className="h-5 w-24" />
                  </div>
                  <Skeleton className="h-5 w-32 mb-4" />
                  <div className="space-y-3 mb-6">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="flex items-center">
                        <Skeleton className="h-4 w-4 rounded-full mr-2" />
                        <Skeleton className="h-4 w-3/4" />
                      </div>
                    ))}
                  </div>
                  <div className="flex justify-between items-center pt-4 border-t">
                    <div className="flex items-center">
                      <Skeleton className="h-4 w-4 mr-2" />
                      <Skeleton className="h-4 w-20" />
                    </div>
                    <Skeleton className="h-10 w-32 rounded-md" />
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Header />
        <div className="bg-muted pt-32 px-4 sm:px-6 lg:px-8 pb-8">
          <div className="max-w-7xl mx-auto space-y-8">
            <ProfileHeaderSkeleton />
            <AboutSectionSkeleton />
            <ExperienceSectionSkeleton />
            <ReviewsSectionSkeleton />
            <ServicesSectionSkeleton />
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-4">
        <div className="max-w-md w-full bg-white p-8 rounded-lg shadow-md text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-100">
            <AlertCircle className="h-6 w-6 text-red-600" />
          </div>
          <h2 className="mt-3 text-lg font-medium text-gray-900">Error al cargar el perfil</h2>
          <p className="mt-2 text-sm text-gray-600">{error}</p>
          <Button
            onClick={() => fetchProfile()}
            className="mt-4"
            variant="outline"
          >
            Reintentar
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Header />

      <div className="bg-muted pt-32 px-4 sm:px-6 lg:px-8 pb-8">
        <div className="max-w-7xl mx-auto">
          <div className="space-y-8">
            {/* Profile Header */}
            <Card className="overflow-hidden shadow-sm relative">
              <CardContent className="p-6 md:p-8">
                <div className="flex flex-col md:flex-row gap-8">
                  <div className="flex flex-col items-center relative">
                    {/* Mobile-only verified badge */}
                    {lawyer?.verified && (
                      <div className="sm:hidden absolute -top-1 -left-1 z-10">
                        <div className="flex items-center gap-1.5 bg-blue-50 text-blue-700 px-2 py-0.5 rounded-full whitespace-nowrap">
                          <ShieldCheck className="h-3.5 w-3.5 flex-shrink-0" />
                          <span className="text-xs font-medium">
                            {lawyer?.pjud_verified ? 'Verificado PJUD' : 'Verificado'}
                          </span>
                        </div>
                      </div>
                    )}
                    {lawyer?.is_founder ? (
                      <div className="sm:hidden absolute -bottom-1 -left-1 z-10">
                        <div className="flex items-center gap-1.5 bg-amber-50 text-amber-800 px-2 py-0.5 rounded-full whitespace-nowrap border border-amber-200">
                          <span className="text-xs font-medium">Founder</span>
                        </div>
                      </div>
                    ) : null}
                    <div className="relative h-28 w-28 md:h-32 md:w-32 rounded-md ring-4 ring-white shadow-md overflow-hidden">
                      <Avatar className="h-full w-full rounded-md">
                        <AvatarImage
                          src={lawyer?.avatar_url || ''}
                          alt={`${lawyer?.first_name || ''} ${lawyer?.last_name || ''}`.trim()}
                          className="object-cover w-full h-full"
                        />
                        <AvatarFallback className="bg-green-900 text-green-600 text-3xl font-medium h-full w-full flex items-center justify-center">
                          {lawyer?.first_name && lawyer.last_name
                            ? `${lawyer.first_name[0]}${lawyer.last_name[0]}`.toUpperCase()
                            : 'AB'}
                        </AvatarFallback>
                      </Avatar>
                    </div>
                    {/* {lawyer?.hourly_rate_clp > 60000 && (
                        <Badge variant="default" className="mt-2 mb-2 px-3 py-1.5 inline-flex items-center justify-center gap-2 bg-gray-100">
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800">🏅 Premium</span>
                        </Badge>
                      )} */}
                    <Badge className="mt-2 mb-2 px-3 py-1.5 inline-flex items-center justify-center gap-2 bg-green-100 text-green-800">
                      <span className="inline-block h-2.5 w-2.5 rounded-full bg-green-400 animate-pulse"></span>
                      <span>Disponible</span>
                    </Badge>
                  </div>

                  <div className="flex-1 space-y-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-2">
                        <div className="flex flex-col gap-2">
                          <h2 className="text-2xl md:text-3xl font-bold text-gray-900">
                            {lawyer ? `${lawyer.first_name} ${lawyer.last_name}` : 'Cargando...'}
                          </h2>
                          {lawyer && `${lawyer.first_name} ${lawyer.last_name}`.toLowerCase().includes('jorge') && `${lawyer.first_name} ${lawyer.last_name}`.toLowerCase().includes('pacheco') && (
                            <div className="text-sm text-gray-500 italic">
                              Casos complejos · Alta experiencia
                            </div>
                          )}
                        </div>

                        {/* Desktop verified badge next to name */}
                        {lawyer?.verified && (
                          <div className="hidden sm:flex items-center gap-1.5 bg-blue-50 text-blue-700 px-2 py-0.5 rounded-full self-start mt-2">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            <span className="text-xs font-medium">
                              {lawyer?.pjud_verified ? 'Verificado en PJUD' : 'Verificado'}
                            </span>
                          </div>
                        )}
                        {lawyer?.is_founder ? (
                          <div className="hidden sm:flex items-center gap-1.5 bg-amber-50 text-amber-800 px-2 py-0.5 rounded-full self-start mt-2 border border-amber-200">
                            <span className="text-xs font-medium">Founder</span>
                          </div>
                        ) : null}
                      </div>
                      {lawyer && (
                        <div className="hidden sm:flex items-center">
                          {/* Favorite button moved to booking CTA row */}
                        </div>
                      )}
                    </div>

                    <div className="w-full">
                      {/* Specialty Badges */}
                      {lawyer?.specialties && lawyer.specialties.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-1">
                          {Array.isArray(lawyer.specialties) ? (
                            lawyer.specialties.map((specialty, index) => (
                              <Badge
                                key={index}
                                variant="outline"
                                className="text-xs px-2 py-0.5 bg-gray-100 text-gray-700"
                              >
                                {specialty}
                              </Badge>
                            ))
                          ) : (
                            <Badge
                              variant="outline"
                              className="text-xs px-2 py-0.5 bg-gray-100 text-gray-700"
                            >
                              {lawyer.specialties}
                            </Badge>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-3 w-full">
                      {lawyer?.review_count > 0 && (
                        <div
                          className="flex items-center w-full sm:w-auto cursor-pointer select-none"
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            document
                              .getElementById('reviews-section')
                              ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              document
                                .getElementById('reviews-section')
                                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }
                          }}
                          aria-label="Ir a la sección de reseñas"
                        >
                          <span className="font-semibold whitespace-nowrap">
                            {lawyer.rating ? Number(lawyer.rating).toFixed(1) : 'N/A'}
                          </span>
                          <div className="flex items-center ml-2">
                            {[1, 2, 3, 4, 5].map((star) => (
                              <Star
                                key={star}
                                className="h-4 w-4 text-yellow-400 fill-current flex-shrink-0"
                              />
                            ))}
                          </div>
                          <span className="text-gray-600 ml-1">
                            ({lawyer.review_count}{lawyer.review_count !== 1 ? 's' : ''})
                          </span>
                        </div>
                      )}
                      <div className="flex items-center w-full sm:w-auto pt-3 sm:border-t-0 sm:pt-0">
                        <MapPin className="h-4 w-4 mr-1 text-gray-600 flex-shrink-0" />
                        <span className="truncate">{lawyer?.location || 'Sin ubicación'}</span>
                      </div>
                    </div>

                    <div className="w-full">
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div id="experience-block" className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-gray-600 w-full sm:w-auto">
                          <div className="flex items-center gap-6">
                            {profileData.experience.length > 0 ? (
                              <>
                                <div className="flex items-center">
                                  <Briefcase className="h-4 w-4 mr-1.5 text-gray-500 flex-shrink-0" />
                                  <span>{profileData.experience[0]}</span>
                                </div>
                                {lawyer?.created_at && (
                                  <div className="flex items-center">
                                    <UserCheck className="h-4 w-4 mr-1 flex-shrink-0" />
                                    <span>Miembro desde {(() => { const d = new Date(lawyer.created_at).toLocaleDateString('es-CL', { month: 'long', year: 'numeric' }); return d.charAt(0).toUpperCase() + d.slice(1); })()}</span>
                                  </div>
                                )}
                              </>
                            ) : (
                              <p className="text-gray-500">No se ha proporcionado información de experiencia</p>
                            )}
                          </div>
                          {/* <div className="flex items-center min-w-[160px]">
                            <Clock className="h-4 w-4 mr-1 flex-shrink-0" />
                            <span className="truncate">Responde en {typeof profileData.responseTime === 'string' ? profileData.responseTime : 'poco tiempo'}</span>
                          </div> */}
                          {/*<div className="flex items-center min-w-[140px]">
                            <ThumbsUp className="h-4 w-4 mr-1 flex-shrink-0" />
                            <span className="truncate">{profileData.completionRate} éxito en trabajos</span>
                          </div>*/}
                          {lawyer?.profile_views ? (
                            <div className="flex items-center">
                              <Gavel className="h-4 w-4 mr-1 flex-shrink-0" />
                              <span>{lawyer.profile_views} casos</span>
                            </div>
                          ) : null}

                        </div>
                      </div>
                    </div>

                    {/* {lawyer?.website && (
                      <div className="flex items-center">
                        <a 
                          href={lawyer.website.startsWith('http') ? lawyer.website : `https://${lawyer.website}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-600 hover:underline flex items-center gap-1.5"
                        >
                          Ir al sitio de {lawyer.first_name?.split(' ')[0] || 'abogado'}
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    )} */}
                  </div>

                  <div className="md:pl-6 md:ml-6 md:border-l-2 md:border-gray-200 w-full md:w-68 lg:w-72 mt-6 md:mt-0 flex-shrink-0">
                    <div className="text-3xl font-bold text-primary mb-4 text-center md:text-left">
                      {displayHourlyRate !== undefined && displayHourlyRate !== null
                        ? formatPrice(displayHourlyRate) + ' CLP'
                        : 'Consultar precio'}
                      {/* <span className="text-gray-500 text-sm ml-1">/hora</span> */}
                      <small className="text-gray-500 text-xs block">Consulta 60 min</small>

                    </div>

                    <div className="space-y-3 w-full">
                      <div className="flex gap-3 w-full">
                        <Button
                          className={`flex-1 h-11 ${(currentUser?.id === lawyer?.user_id || !lawyer?.hourly_rate_clp) ? 'opacity-50 cursor-not-allowed' : ''} bg-gray-900 hover:bg-green-900`}
                          onClick={(e) => {
                            e.preventDefault();
                            if (currentUser?.id !== lawyer?.user_id && lawyer) {
                              window.gtag?.('event', 'select_lawyer', {
                                lawyer_id: lawyer.user_id || lawyer.id,
                              });
                              const fullName = `${lawyer.first_name || ''} ${lawyer.last_name || ''}`.trim();
                              const nameSlug = fullName ? createSlug(fullName) : 'abogado';
                              const articleSlug = new URLSearchParams(window.location.search).get('article_slug') || resolveStoredArticleSlug(window.location.pathname, window.location.search) || '';
                              const articleParam = articleSlug ? `?article_slug=${encodeURIComponent(articleSlug)}` : '';
                              navigate(`/booking/${nameSlug}-${lawyer.user_id}${articleParam}`);
                            }
                          }}
                          disabled={currentUser?.id === lawyer?.user_id || !lawyer?.hourly_rate_clp}
                          title={!lawyer?.hourly_rate_clp ? 'El abogado aún no ha configurado su tarifa' : ''}
                        >
                          <Calendar className="h-4 w-4 mr-2" />
                          Agenda consulta
                        </Button>

                        {lawyer && (
                          <FavoriteButton
                            lawyerId={lawyer.id}
                            showText={false}
                            size="icon"
                            variant="outline"
                            onAuthRequired={() => setIsAuthModalOpen(true)}
                            className="h-11 w-11 rounded-lg border border-gray-900 text-gray-900 hover:bg-green-900 hover:text-white"
                          />
                        )}
                      </div>
                      {currentUser?.id === lawyer?.user_id && (
                        <p className="text-xs text-gray-500 text-center mt-1">
                          No puedes contactar ni agendar contigo mismo
                        </p>
                      )}
                      {!lawyer?.hourly_rate_clp && currentUser?.id !== lawyer?.user_id && (
                        <p className="text-xs text-gray-500 text-center mt-1">
                          El abogado aún no ha configurado su tarifa
                        </p>
                      )}
                      {/* <small className="text-gray-500 text-xs block mt-1">La duración puede variar según el caso y la disponibilidad del abogado</small> */}
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* About Section */}
            <Card>
              <CardHeader>
                <CardTitle>Acerca de</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="prose max-w-none">
                  {lawyer?.bio && typeof lawyer.bio === 'string' && lawyer.bio.trim() !== '' ? (
                    <div className="whitespace-pre-line text-gray-700 mb-6">
                      {lawyer.bio}
                    </div>
                  ) : (
                    <p className="text-gray-500 italic mb-6">
                      Este abogado no ha proporcionado una biografía.
                    </p>
                  )}
                </div>

                <div className="grid md:grid-cols-2 gap-6 mt-8">
                  <div>
                    {/* Educación Section */}
                    {(lawyer?.education || lawyer?.university) && (
                      <div className="mb-6">
                        <h4 className="font-semibold mb-3">Educación</h4>
                        <div className="space-y-4">
                          <div className="relative pl-4 border-l-2 border-green-600">
                            <div className="space-y-1">
                              {lawyer?.education && (
                                <p className="font-medium text-gray-900">
                                  {lawyer.education}
                                </p>
                              )}
                              <p className="text-gray-500">
                                {lawyer?.university || 'No hay Universidad registrada'}
                              </p>
                              {(lawyer?.study_start_year || lawyer?.study_end_year) && (
                                <p className="text-gray-500 text-sm">
                                  {lawyer?.study_start_year || ''} {lawyer?.study_start_year && lawyer?.study_end_year ? '-' : ''} {lawyer?.study_end_year || ''}
                                </p>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Languages Section */}
                    <div>
                      <h4 className="font-semibold mb-3">Idiomas</h4>
                      {lawyer?.languages && lawyer.languages.length > 0 ? (
                        <div className="flex flex-wrap gap-2">
                          {lawyer.languages.flatMap(lang =>
                            typeof lang === 'string'
                              ? lang.split(',').map(l => l.trim()).filter(Boolean)
                              : []
                          ).map((lang, index) => (
                            <span
                              key={index}
                              className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-gray-100 text-green-900"
                            >
                              {lang}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-gray-500 text-sm">No se han especificado idiomas</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <h4 className="font-semibold mb-3">Certificaciones</h4>
                    <ul className="space-y-2">
                      {profileData.certifications.length > 0 ? (
                        profileData.certifications.map((cert, index) => (
                          <li key={index} className="text-gray-600">· {cert}</li>
                        ))
                      ) : (
                        <li className="text-gray-500">No hay certificaciones registradas</li>
                      )}
                    </ul>
                  </div>
                </div>
              </CardContent>
            </Card>



            {/* Services Section */}
            <Card className="border shadow-sm pb-4">
              <CardHeader className="p-6">
                <CardTitle className="text-2xl font-semibold leading-none tracking-tight">Servicios ofrecidos</CardTitle>
                <p className="text-gray-600">
                  Conoce los servicios legales que ofrece este abogado
                </p>

              </CardHeader>
              <CardContent>
                <ServicesSection
                  services={services}
                  isLoading={loading}
                  isOwner={currentUser?.id === lawyer?.user_id}
                  lawyerId={lawyer.user_id}
                  lawyerName={`${lawyer.first_name} ${lawyer.last_name}`}
                />
              </CardContent>
            </Card>

            {/* Reviews Section */}
            {lawyer && (
              <div id="reviews-section" className="scroll-mt-28">
                <LawyerReviewsSection
                  lawyerId={lawyer.id}
                  lawyerName={`${lawyer.first_name} ${lawyer.last_name}`}
                />
              </div>
            )}


          </div>

        </div>
      </div>

      {/* Sticky Bottom Bar - aparece al hacer scroll */}
      {lawyer && (
        <StickyBottomBar
          price={displayHourlyRate !== undefined && displayHourlyRate !== null
            ? formatPrice(displayHourlyRate) + ' CLP'
            : 'Consultar precio'}
          duration="Consulta 60 min"
          targetId="experience-block"
          onBookClick={() => {
            if (currentUser?.id !== lawyer?.user_id && lawyer) {
              window.gtag?.('event', 'select_lawyer', {
                lawyer_id: lawyer.user_id || lawyer.id,
              });
              const fullName = `${lawyer.first_name || ''} ${lawyer.last_name || ''}`.trim();
              const nameSlug = fullName ? createSlug(fullName) : 'abogado';
              const articleSlug2 = new URLSearchParams(window.location.search).get('article_slug') || resolveStoredArticleSlug(window.location.pathname, window.location.search) || '';
              const articleParam2 = articleSlug2 ? `?article_slug=${encodeURIComponent(articleSlug2)}` : '';
              navigate(`/booking/${nameSlug}-${lawyer.user_id}${articleParam2}`);
            }
          }}
          disabled={currentUser?.id === lawyer?.user_id || !lawyer?.hourly_rate_clp}
        />
      )}

      {/* Modals */}
      {lawyer && (
        <>
          <ScheduleModal
            isOpen={isScheduleModalOpen}
            onClose={() => setIsScheduleModalOpen(false)}
            lawyerId={lawyer.id}
            lawyerName={`${lawyer.first_name} ${lawyer.last_name}`}
            hourlyRate={lawyer.hourly_rate_clp || 0}
          />

          <AuthModal
            isOpen={isAuthModalOpen}
            onClose={() => {
              setIsAuthModalOpen(false);
              setAuthAction(null);
            }}
            onLoginSuccess={() => {
              if (authAction) {
                authAction();
              }
              setIsAuthModalOpen(false);
            }}
            mode={authMode}
            onModeChange={(newMode) => setAuthMode(newMode as 'login' | 'signup')}
          />
        </>
      )}
    </div>
  );
};

export default PublicProfile;