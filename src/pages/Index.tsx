import { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from "react";
import { useNavigate, Link } from "react-router-dom";
import { toast } from "sonner";
import { supabase } from "@/lib/supabaseClient";
import { track } from "@/lib/track";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { SearchBar } from "@/components/SearchBar";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import Search from "lucide-react/dist/esm/icons/search";
import Users from "lucide-react/dist/esm/icons/users";
import Shield from "lucide-react/dist/esm/icons/shield";
import ShieldCheck from "lucide-react/dist/esm/icons/shield-check";
import FileText from "lucide-react/dist/esm/icons/file-text";
import Briefcase from "lucide-react/dist/esm/icons/briefcase";
import Building2 from "lucide-react/dist/esm/icons/building-2";
import Scale from "lucide-react/dist/esm/icons/scale";
import DollarSign from "lucide-react/dist/esm/icons/dollar-sign";
import Lightbulb from "lucide-react/dist/esm/icons/lightbulb";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right";

import { useAuth } from "@/contexts/AuthContext";
import { Lawyer, LawyerCard, lawyerNameSlug } from "@/components/LawyerCard";
import { trackEvent } from "@/lib/track";
import Header from "@/components/Header";
import { getVerifiedLawyersCount } from "@/lib/verifiedLawyers";
import { getCompletedCasesCount } from "@/lib/caseServiceCounter";
import { HomeGrowthHacks } from "@/components/HomeGrowthHacks";
import { detectEspecialidad } from "@/utils/askLLM";
import { useLegalCategoryClassifier } from "@/hooks/useLegalCategoryClassifier";
import { useProFounderCapacity } from "@/hooks/useProSubscription";
import { resolveFounderAvailability } from "@/lib/proFounderDisplay";
import { sanitizeInternalRedirect } from "@/lib/safeRedirect";

import { PaymentMethods as MPbadge } from '@/components/MercadoPagoBadge';

const AuthModal = lazy(() => import("@/components/AuthModal").then(m => ({ default: m.AuthModal })));
const TestimonialsSection = lazy(() => import("@/components/TestimonialsSection").then(m => ({ default: m.TestimonialsSection })));

const Index = () => {
  const { user, isLoading } = useAuth();
  const founderCapacity = useProFounderCapacity();
  const founderAvailability = resolveFounderAvailability({
    loading: founderCapacity.isLoading,
    error: founderCapacity.isError,
    remaining: founderCapacity.data?.remaining,
    max: founderCapacity.data?.max,
  });

  const navigate = useNavigate();
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [pendingRedirect, setPendingRedirect] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [location, setLocation] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [verifiedCount, setVerifiedCount] = useState<number | null>(null);
  const [completedCasesCount, setCompletedCasesCount] = useState<number | null>(null);
  const [isLoadingCount, setIsLoadingCount] = useState({
    verified: true,
    completed: true
  });
  // Estados para abogados destacados
  const [featuredLawyers, setFeaturedLawyers] = useState<Lawyer[]>([]);
  const [isLoadingFeatured, setIsLoadingFeatured] = useState(true);
  

  
  // Estado para FAQs
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(null);
  
  // Estado para placeholders rotativos con animación de escritura
  const featuredSectionRef = useRef<HTMLElement | null>(null);
  const [shouldLoadFeatured, setShouldLoadFeatured] = useState(false);

  // Check for login parameter in URL and open auth modal
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('login') === 'true') {
      const redirectTo = sanitizeInternalRedirect(urlParams.get('redirectTo'));
      if (redirectTo) setPendingRedirect(redirectTo);
      // 4.60A: error legible si el usuario canceló Google u OAuth falló.
      const oauthError = urlParams.get('oauth_error');
      if (oauthError) {
        toast.error('Acceso con Google no completado', { description: decodeURIComponent(oauthError) });
      }
      setShowAuthModal(true);
      setAuthMode('login');
      // Clean up URL without reloading the page (keep query params for redirect)
      window.history.replaceState({}, '', redirectTo ? window.location.pathname : '/');
    }
  }, []);

  useEffect(() => {
    if (shouldLoadFeatured) return;

    const node = featuredSectionRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry?.isIntersecting) {
          setShouldLoadFeatured(true);
          observer.disconnect();
        }
      },
      { root: null, rootMargin: '600px 0px', threshold: 0 }
    );

    observer.observe(node);

    const idleId = window.setTimeout(() => {
      setShouldLoadFeatured(true);
      observer.disconnect();
    }, 4000);

    return () => {
      window.clearTimeout(idleId);
      observer.disconnect();
    };
  }, [shouldLoadFeatured]);

  // Redirect after login if there's a pending redirect
  useEffect(() => {
    if (user && pendingRedirect) {
      const url = sanitizeInternalRedirect(pendingRedirect) ?? '/';
      setPendingRedirect(null);
      navigate(url, { replace: true });
    }
  }, [user, pendingRedirect, navigate]);

  // Handle contact click - memoized to prevent re-renders
  const handleContactClick = useCallback((lawyer: Lawyer) => {
    const lawyerId = lawyer.user_id || lawyer.id;
    const displayName =
      (lawyer as any).name ||
      `${(lawyer as any).first_name || ''} ${(lawyer as any).last_name || ''}`.trim();
    navigate(`/booking/${lawyerNameSlug(displayName)}-${lawyerId}`);
  }, [navigate]);

  // FASE 5.18D: Agendar explícito → booking directo (ruta canónica con slug).
  // Sin intercepción de AuthModal: el flujo de booking ya opera sin login
  // (modal de datos + pago invitado verificados en QA 5.16). Card → perfil.
  const handleFeaturedSchedule = useCallback((lawyer: Lawyer, cardPosition: number) => {
    const displayName =
      (lawyer as any).name ||
      `${(lawyer as any).first_name || ''} ${(lawyer as any).last_name || ''}`.trim();
    const slug = lawyerNameSlug(displayName);
    const lawyerId = (lawyer as any).user_id || (lawyer as any).id;
    try {
      trackEvent('featured_lawyer_booking_clicked', {
        lawyer_id: lawyerId,
        lawyer_slug: slug,
        specialty: Array.isArray((lawyer as any).specialties)
          ? (lawyer as any).specialties[0]
          : (lawyer as any).specialties,
        source: 'featured_lawyers',
        destination: 'booking',
        card_position: cardPosition,
        page_path: '/',
      });
    } catch {}
    navigate(`/booking/${slug}-${lawyerId}`);
  }, [navigate]);

  // Efecto para cargar los contadores (sin suscripciones en tiempo real para mejor performance)
  useEffect(() => {
    const loadInitialCounts = async () => {
      try {
        setIsLoadingCount({
          verified: true,
          completed: true
        });

        // Cargar ambos contadores en paralelo
        const [verifiedCount, completedCount] = await Promise.all([
          getVerifiedLawyersCount(),
          getCompletedCasesCount()
        ]);
        
        setVerifiedCount(verifiedCount);
        setCompletedCasesCount(completedCount);
      } catch (error) {
        console.error('Error al cargar los contadores:', error);
        // Establecer valores por defecto en caso de error
        setVerifiedCount(0);
        setCompletedCasesCount(1000);
      } finally {
        setIsLoadingCount({
          verified: false,
          completed: false
        });
      }
    };

    const w = window as any;
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(() => {
        loadInitialCounts();
      }, { timeout: 2500 });
      return;
    }

    const timeoutId = window.setTimeout(() => {
      loadInitialCounts();
    }, 1200);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, []);

  // Fetch featured lawyers
  useEffect(() => {
    if (!shouldLoadFeatured) return;
    const fetchFeaturedLawyers = async () => {
      try {
        setIsLoadingFeatured(true);
        const { searchLawyers } = await import('@/pages/api/search-lawyers');
        
        // Helper function for slug creation
        const createSlug = (str: string): string => {
          if (!str) return '';
          return str
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .replace(/-+/g, '-');
        };

        // 1. Fetch a pool of lawyers first to know their names and IDs
        const { lawyers: profileLawyers } = await searchLawyers({ 
          page: 1, 
          pageSize: 200, // Fetch many more to ensure we catch all popular ones
          minExperience: 1,
          orderBy: 'review_count',
          orderDirection: 'desc'
        });
        
        // 2. Fetch RECENT page views (last 60 days) to determine popularity
        const sixtyDaysAgo = new Date();
        sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60);
        
        const { data: viewsData } = await supabase
          .from('page_views')
          .select('page_path')
          .ilike('page_path', '%/abogado/%')
          .gte('created_at', sixtyDaysAgo.toISOString());

        // Pre-calculate counts by UUID to avoid O(N*M)
        const countsByUuid: Record<string, number> = {};
        const otherPaths: string[] = [];
        
        (viewsData || []).forEach(v => {
          const path = v.page_path.toLowerCase();
          const uuidMatch = path.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
          if (uuidMatch) {
            const id = uuidMatch[0];
            countsByUuid[id] = (countsByUuid[id] || 0) + 1;
          } else {
            otherPaths.push(path);
          }
        });

        if (profileLawyers && profileLawyers.length > 0) {
          const formattedLawyers = profileLawyers
            .filter((lawyer: any) => {
              const firstName = (lawyer.first_name || '').toLowerCase();
              const lastName = (lawyer.last_name || '').toLowerCase();
              
              if (firstName.includes('admin') || lastName.includes('admin')) return false;
              
              // Basic quality filter
              return lawyer.verified && lawyer.bio && lawyer.hourly_rate_clp > 0;
            })
            .map(lawyer => {
              const lawyerId = lawyer.id || '';
              const lawyerSlug = createSlug(`${lawyer.first_name || ''} ${lawyer.last_name || ''}`);
              
              // Sum UUID views + slug views from non-uuid paths
              let visits = countsByUuid[lawyerId] || 0;
              if (lawyerSlug) {
                otherPaths.forEach(path => {
                  if (path.includes(lawyerSlug)) visits++;
                });
              }

              return {
                id: lawyerId,
                user_id: lawyer.user_id || '',
                name: `${lawyer.first_name || ''} ${lawyer.last_name || ''}`.trim(),
                specialties: lawyer.specialties || [],
                rating: lawyer.rating || 0,
                reviews: lawyer.review_count || 0,
                location: lawyer.location || 'Sin ubicación',
                cases: 0,
                hourlyRate: lawyer.hourly_rate_clp || 0,
                consultationPrice: lawyer.hourly_rate_clp ? Math.round(lawyer.hourly_rate_clp * 0.5) : 0,
                image: lawyer.avatar_url || '',
                bio: lawyer.bio || '',
                verified: lawyer.verified || false,
                created_at: lawyer.created_at,
                visits: visits,
                availability: {
                  availableToday: true,
                  availableThisWeek: true,
                  quickResponse: true,
                  emergencyConsultations: true
                }
              };
            });
          
          // 1. Find the three specific featured lawyers by name
          const hansChristian = formattedLawyers.find(lawyer => {
            const fullName = lawyer.name.toLowerCase();
            return fullName.includes('hans-christian') && fullName.includes('bevensee');
          });

          const angelCristopher = formattedLawyers.find(lawyer => {
            const fullName = lawyer.name.toLowerCase();
            return fullName.includes('angel') && fullName.includes('cristopher') && fullName.includes('labra');
          });

          const mariaFernanda = formattedLawyers.find(lawyer => {
            const fullName = lawyer.name.toLowerCase();
            // Normalize accents to handle María with accent
            const normalized = fullName.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            return normalized.includes('maria') && normalized.includes('fernanda');
          });

          // 2. Set the featured lawyers to these three specific lawyers
          const topFeatured = [hansChristian, angelCristopher, mariaFernanda].filter(lawyer => lawyer !== undefined);
          
          setFeaturedLawyers(topFeatured);
        }
      } catch (error) {
        console.error('Error fetching featured lawyers:', error);
      } finally {
        setIsLoadingFeatured(false);
      }
    };

    fetchFeaturedLawyers();
  }, [shouldLoadFeatured]);

  // Categories for the slider
  const categories = [
    "Derecho Laboral",
    "Derecho de Familia",
    "Derecho Penal",
    "Derecho Civil",
    "Derecho Comercial",
    "Derecho Inmobiliario",
    "Derecho Tributario",
    "Derecho de Propiedad Intelectual",
    "Derecho de Extranjería"
  ] as const;

  const specialties = [
    "Derecho Corporativo",
    "Defensa Penal", 
    "Derecho Migratorio",
    "Derecho de Familia",
    "Accidentes y Lesiones",
    "Derecho Inmobiliario",
    "Derecho Laboral",
    "Propiedad Intelectual",
    "Planificación Patrimonial",
    "Derecho Tributario",
    "Negligencia Médica",
    "Derecho de Patentes",
    "Defensa DUI",
    "Divorcio"
  ];

  const handleAuthClick = (mode: 'login' | 'signup', role: 'client' | 'lawyer' = 'client') => {
    setAuthMode(mode);
    // If signing up as a lawyer, we'll set the role in the AuthModal
    if (mode === 'signup' && role === 'lawyer') {
      // We'll use a small timeout to ensure the modal is open before setting the role
      setTimeout(() => {
        const lawyerRadio = document.querySelector('input[value="lawyer"]') as HTMLInputElement;
        const lawyerLabel = lawyerRadio?.closest('label');
        if (lawyerRadio && lawyerLabel) {
          // Uncheck client radio if it's checked
          const clientRadio = document.querySelector('input[value="client"]') as HTMLInputElement;
          const clientLabel = clientRadio?.closest('label');
          
          if (clientRadio && clientLabel) {
            clientRadio.checked = false;
            clientLabel.classList.remove('border-blue-500', 'bg-blue-50');
            clientLabel.classList.add('border-gray-200', 'hover:border-gray-300', 'hover:bg-gray-50');
          }
          
          // Set and style lawyer radio
          lawyerRadio.checked = true;
          lawyerLabel.classList.add('border-blue-500', 'bg-blue-50');
          lawyerLabel.classList.remove('border-gray-200', 'hover:border-gray-300', 'hover:bg-gray-50');
          
          // Trigger change event
          lawyerRadio.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }, 100);
    }
    setShowAuthModal(true);
  };

  // Add a ref to track if a search is in progress
  const isSearching = useRef(false);
  const [isSearchingState, setIsSearchingState] = useState(false);
  const { classify, isClassifying } = useLegalCategoryClassifier();

  const handleSearch = useCallback(async (category?: string) => {
    // Prevent multiple rapid searches
    if (isSearching.current || isClassifying) return;

    try {
      isSearching.current = true;
      setIsSearchingState(true);

      // If both search term and location are empty, show all lawyers
      if (!searchTerm.trim() && !location.trim()) {
        navigate('/search');
        return;
      }

      const params = new URLSearchParams();

      // Set search term parameter if it exists and is not empty
      if (searchTerm && searchTerm.trim()) {
        const searchTermValue = searchTerm.trim();
        params.set('query', searchTermValue);

        // Clasificación inteligente vía LLM (reutiliza el mismo proveedor del ChatAssistant)
        let slug = "";
        let detectedCategory: string | null = null;
        if (searchTermValue.length >= 10) {
          try {
            const result = await classify(searchTermValue);
            slug = result.slug;
            detectedCategory = result.category;
          } catch {
            detectedCategory = detectEspecialidad(searchTermValue);
            if (detectedCategory) {
              const fallbackSlugs: Record<string, string> = {
                "Derecho Arrendamiento": "arriendo",
                "Derecho Laboral": "laboral",
                "Derecho Familia": "familia",
                "Derecho Penal": "penal",
                "Derecho Civil": "civil",
                "Derecho del Consumidor": "consumidor",
              };
              slug = fallbackSlugs[detectedCategory] || "";
            }
          }
        } else {
          detectedCategory = detectEspecialidad(searchTermValue);
        }

        if (slug) {
          params.set("categoria", slug);
          // Mantener compatibilidad con el filtro existente
          params.set("category", detectedCategory || "");
        } else if (detectedCategory) {
          params.set("category", detectedCategory);
        }

        // Pasar el texto del caso para contexto en /search
        params.set("caso", searchTermValue);
      }

      // Set location parameter if it exists and is not empty
      if (location && location.trim()) {
        params.set('location', location.trim());
      }

      // Add scroll parameter for mobile to scroll to sort section
      params.set('scrollTo', 'sort');

      // Navigate to search with the constructed parameters
      navigate(`/search${params.toString() ? `?${params.toString()}` : ''}`);
    } finally {
      // Reset the flag after a short delay to prevent rapid searches
      setTimeout(() => {
        isSearching.current = false;
        setIsSearchingState(false);
      }, 1000);
    }
  }, [navigate, searchTerm, location, classify, isClassifying]);
  
  // Effect to handle initial category from URL
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const category = urlParams.get('category');
    if (category) {
      setSelectedCategory(category);
    }
  }, []);

  const homePageFaqs = [
    {
      question: "¿Cómo funciona LegalUp?",
      answer: "LegalUp conecta clientes con abogados verificados en Chile de forma rápida y segura. Puedes buscar por especialidad, revisar perfiles, agendar una consulta online y recibir asesoría legal por videollamada."
    },
    {
      question: "¿Cuánto cuesta una consulta?",
      answer: "El costo depende del abogado y su especialidad. Cada perfil muestra claramente el precio de la consulta, sin tarifas ocultas, para que sepas exactamente cuánto pagar antes de agendar."
    },
    {
      question: "¿Puedo elegir al abogado?",
      answer: "Sí, puedes elegir libremente al abogado que prefieras. Puedes comparar perfiles, experiencia, especialidades y precios antes de tomar una decisión informada."
    },
    {
      question: "¿En cuánto tiempo me atienden?",
      answer: "Muchos abogados ofrecen disponibilidad inmediata o el mismo día. Puedes revisar horarios disponibles en cada perfil y agendar una consulta en el momento que más te convenga."
    },
    {
      question: "¿La asesoría es por videollamada o chat?",
      answer: "La asesoría se realiza principalmente por videollamada. Al agendar, recibirás un enlace en tu correo para conectarte fácilmente a la reunión con el abogado."
    },
    {
      question: "¿Es seguro usar LegalUp?",
      answer: "Sí, LegalUp protege tu información con conexiones seguras y procesos de verificación de abogados. Tu información personal y legal se mantiene confidencial en todo momento."
    },
    {
      question: "¿Qué pasa después de la consulta?",
      answer: "Después de la consulta, puedes continuar trabajando con el abogado si lo necesitas. Muchos profesionales ofrecen servicios adicionales como redacción de documentos o representación legal."
    }
  ];

  return (
    <div className="min-h-screen bg-gray-100">
      <HomeGrowthHacks faqs={homePageFaqs} />
      
      <Header onAuthClick={handleAuthClick} />
      
      {/* Hero Section - Padding top adjusted for Top Bar (40px) + Header (64px).
          Inset green bg with margin like LegalUp Pro hero (rounded on desktop). */}
      <section className="bg-gray-100 sm:bg-white">
        <div className="pt-32 sm:px-6 sm:pt-[128px] sm:pb-6">
          <div className="bg-gray-100 px-4 pb-16 sm:rounded-[40px] sm:px-8 sm:pt-16 sm:min-h-[calc(100dvh-152px)]">
            <div className="max-w-7xl mx-auto text-center">
          <p className="border border-gray-300 rounded-full p-1 text-sm text-gray-600 mb-8 max-w-3xl mx-auto w-fit px-2 py-2 mt-12 flex items-center gap-2">
            <span className="w-1 h-1 bg-green-400 rounded-full"></span>
            Abogados verificados en todo Chile
          </p>
          <h1 className="text-3xl sm:text-[3.5rem] leading-[1.4] sm:leading-[1.2] font-bold text-gray-900 font-serif my-8">
            Reserva una consulta con un&nbsp;
            <span className="text-green-900 underline underline-offset-8 font-serif italic">Abogado verificado.</span> 
            <br />Rápido, seguro y sin complicaciones.
          </h1>
          <p className="text-m sm:text-xl text-gray-900 mb-12 max-w-5xl mx-auto">
            Conecta con un abogado experto según tu caso. Videollamada, precios claros y disponibilidad inmediata.
          </p>
          {/* Search Section */}
          <div className="max-w-3xl mx-auto mb-8">
            <SearchBar
              searchTerm={searchTerm}
              onSearchTermChange={setSearchTerm}
              location={location}
              onLocationChange={setLocation}
              onSearch={handleSearch}
              onFiltersClick={() => {}}
              showMobileFilters={false}
              buttonWidth="1/3"
              className="h-10"
              placeholder="Ej: me quieren desalojar por no pagar arriendo..."
              isLoading={isSearchingState || isClassifying}
            />
          </div>

          <div className="mb-12">
            {/* <p className="text-gray-900 font-bold mb-4">Búsqueda rápida por especialidad:</p> */}
            <div className="flex flex-wrap gap-2 justify-center">
              {[
                "Arriendo",
                "Deudas",
                "Desalojo",
                "Despido",
                "Divorcio", 
                "Pensión alimentos",
                "Herencias",
                "Accidente laboral"
              ].map((tag) => (
                <button
                  key={tag}
                  onClick={() => {
                    window.gtag?.('event', 'cta_click', {
                      location: 'hero',
                      text: tag,
                    });
                    // Navigate to search page with the query parameter
                    navigate(`/search?query=${encodeURIComponent(tag)}`);
                  }}
                  className="border border-gray-300 hover:bg-gray-200 text-gray-600 px-3 py-2 rounded-full text-sm transition-colors"
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>

          {/* Stats */}
          {/* <div className="grid grid-cols-1 sm:grid-cols-2 gap-8 max-w-3xl mx-auto">
            <div className="text-center">
              <div className="flex flex-col items-center">
                <div className="text-3xl font-bold text-green-900 mb-2">
                  +10
                </div>
              </div>
              <div className="text-gray-900 mb-1">Áreas legales disponibles</div>
              <p className="text-sm text-gray-800">Despidos injustificados, Problemas de arriendo, Deudas y embargos, Familia y pensión alimenticia</p>
            </div> */}
            
            {/*<div className="text-center">
              <div className="text-3xl font-bold text-blue-600 mb-2">
                {isLoadingCount.completed ? (
                  <div className="h-8 w-24 bg-gray-200 rounded-md animate-pulse mx-auto"></div>
                ) : (
                  <>{completedCasesCount !== null ? `${completedCasesCount}+` : '10k+'}</>
                )}
              </div>
              <div className="text-gray-600">Casos Resueltos</div>
            </div>*/}
            {/* <div className="text-center">
              <div className="text-3xl font-bold text-blue-600 mb-2">4.8★</div>
              <div className="text-gray-600">Calificación Promedio</div>
            </div> */}
            {/* <div className="text-center">
              <div className="text-3xl font-bold text-green-900 mb-2">24/7</div>
              <div className="text-gray-900 mb-1">No enfrentes tu problema legal solo</div>
              <p className="text-sm text-gray-800">Recibe orientación legal clara y encuentra al abogado indicado para tu caso.</p>
            </div>
            
          </div> */}
            </div>
          </div>
        </div>
      </section>
      
      {/* Lista de Abogados */}
      <section ref={featuredSectionRef} id="abogados-destacados" className="py-16 px-4 sm:px-6 lg:px-8 bg-white">
        <div className="max-w-7xl mx-auto">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-8">
            <h2 className="text-2xl sm:text-3xl font-bold font-serif text-gray-900 whitespace-nowrap">
              Abogados destacados
            </h2>
            <Button variant="outline" onClick={() => navigate('/search')} className="w-full sm:w-auto">
              Ver abogados disponibles
            </Button>
          </div>
          
          {isLoadingFeatured ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {[...Array(3)].map((_, i) => (
                <Card key={i} className="overflow-hidden">
                  <CardContent className="p-6">
                    <div className="flex items-start space-x-4">
                      <Skeleton className="h-16 w-16 rounded-full" />
                      <div className="space-y-2 flex-1">
                        <Skeleton className="h-6 w-100" />
                        <div className="flex space-x-2">
                          <Skeleton className="h-6 w-16 rounded-full" />
                          <Skeleton className="h-6 w-16 rounded-full" />
                        </div>
                        <Skeleton className="h-4 w-1/2" />
                      </div>
                    </div>
                    <div className="mt-4 flex flex-wrap gap-2">
                      {[...Array(2)].map((_, i) => (
                        <Skeleton key={i} className="h-6 w-20 rounded-full" />
                      ))}
                    </div>
                    <div className="mt-4 space-y-2">
                      <Skeleton className="h-4 w-full" />
                      <Skeleton className="h-4 w-5/6" />
                      <Skeleton className="h-4 w-4/6" />
                    </div>
                    <div className="mt-6 flex flex-col space-y-2">
                      <Skeleton className="h-10 w-full rounded-md" />
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : (
            <div className="flex gap-4 overflow-x-auto pb-4 snap-x snap-mandatory scrollbar-hide sm:grid sm:grid-cols-2 lg:grid-cols-3 sm:gap-6 sm:overflow-visible sm:pb-0" style={{ scrollbarWidth: 'none', WebkitOverflowScrolling: 'touch' }}>
              {featuredLawyers.slice(0, 3).map((lawyer, idx) => (
                <div key={lawyer.id} className="w-[82%] snap-center shrink-0 sm:w-auto">
                  <LawyerCard
                    lawyer={lawyer}
                    onContactClick={() => {
                      if (!user) {
                        setAuthMode('login');
                        setShowAuthModal(true);
                        return;
                      }
                      handleContactClick(lawyer);
                    }}
                    onScheduleClick={() => handleFeaturedSchedule(lawyer, idx)}
                    user={user}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Features Section */}
      <section className="bg-white">
        <div className="pb-0 sm:px-6 sm:pb-6">
          <div className="bg-gray-100 sm:rounded-[40px]">
            <div className="py-20 px-4 sm:px-6 lg:px-8">
              <div className="max-w-7xl mx-auto">
      
          {/* Header */}
          <div className="mb-12">
            <h2 className="text-3xl font-bold font-serif text-left text-gray-900 mb-4">
              Encuentra el abogado correcto, sin perder tiempo
            </h2>
            <p className="text-left text-gray-600 mb-12">
              Busca, compara y decide con información clara, todo en un solo lugar.
            </p>
          </div>

          {/* Features */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            
            {/* Feature 1 */}
            <div className="group p-6 rounded-2xl border bg-white">
              {/* <div className="bg-blue-50 w-fit p-3 rounded-xl mb-4">
                <Search className="w-6 h-6 text-blue-600" />
              </div> */}

              <h3 className="text-lg font-semibold text-gray-900 mb-2">
                Busca según tu problema
              </h3>

              <ul className="text-gray-600 space-y-1">
                <li>• Filtra por tipo de caso</li>
                <li>• Encuentra abogados especializados</li>
                <li>• Resultados en segundos</li>
              </ul>
            </div>

            {/* Feature 2 */}
            <div className="group p-6 rounded-2xl border bg-white">
              {/* <div className="bg-blue-50 w-fit p-3 rounded-xl mb-4">
                <Scale className="w-6 h-6 text-blue-600" />
              </div> */}

              <h3 className="text-lg font-semibold text-gray-900 mb-2">
                Compara antes de decidir
              </h3>

              <ul className="text-gray-600 space-y-1">
                <li>• Revisa experiencia</li>
                <li>• Evalúa enfoque y especialidad</li>
                <li>• Elige con mejor información</li>
              </ul>
            </div>

            {/* Feature 3 */}
            <div className="group p-6 rounded-2xl border bg-white">
              {/* <div className="bg-blue-50 w-fit p-3 rounded-xl mb-4">
                <DollarSign className="w-6 h-6 text-blue-600" />
              </div> */}

              <h3 className="text-lg font-semibold text-gray-900 mb-2">
                Precios claros desde el inicio
              </h3>

              <ul className="text-gray-600 space-y-1">
                <li>• Valores visibles o rangos</li>
                <li>• Sin “depende del caso”</li>
                <li>• Sin sorpresas después</li>
              </ul>
            </div>
          </div>
          <MPbadge />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Emotional Block */}
      <section className="bg-white">
        <div className="pb-0 sm:px-6 sm:pb-6">
          <div className="bg-green-900 overflow-hidden sm:rounded-[40px]">
            <div className="py-24 px-4 sm:px-6 lg:px-8">
              <div className="max-w-7xl mx-auto text-center">
          {/* <div className="w-14 h-14 bg-white/10 rounded-2xl flex items-center justify-center mx-auto mb-5">
            <svg className="w-7 h-7 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
          </div> */}
          <span className="inline-block bg-green-600 text-white p-1 text-sm px-3 py-1 rounded-full mb-4 uppercase">
            Nuevo
          </span>
          <h2 className="text-3xl font-bold font-serif text-green-600 mb-3">
            Documentos Legales
          </h2>
          <p className="text-lg text-white mb-10 max-w-3xl mx-auto">
            Genera documentos legales profesionales en pocos minutos, completamente en línea.
          </p>

          <div className="flex lg:grid lg:grid-cols-5 gap-4 mt-8 overflow-x-auto snap-x snap-mandatory scrollbar-none pb-2 lg:overflow-visible lg:pb-0" style={{ scrollbarWidth: 'none', WebkitOverflowScrolling: 'touch' }}>
            <Link to="/documentos/pagare" onClick={() => window.gtag?.('event', 'document_cta_clicked', { location: 'home_documents_section', document_type: 'pagare' })} className="flex-shrink-0 w-[260px] lg:w-auto snap-start block">
              <div className="bg-white rounded-2xl p-5 text-left shadow-md border border-green-300 relative h-full group hover:shadow-lg hover:-translate-y-0.5 transition-all">
                <span className="inline-block bg-green-700 text-white text-xs font-bold px-2.5 py-0.5 rounded-full mb-3">
                  Nuevo
                </span>
                <h3 className="text-base font-bold text-green-900 mb-2">Mandato Pagaré</h3>
                <div className="space-y-1 mb-3">
                  {['Profesional', 'Listo para firmar', 'Enviado por correo'].map((item, i) => (
                    <div key={i} className="flex items-center gap-1.5 text-xs text-gray-600">
                      <span className="text-green-600 font-bold">✓</span>
                      {item}
                    </div>
                  ))}
                </div>
                <p className="text-lg font-bold text-gray-900 mb-3">Desde $9.990</p>
                <span className="block w-full text-center bg-green-900 group-hover:bg-green-800 text-white font-semibold py-2.5 rounded-lg text-sm transition-colors">
                  Generar ahora
                </span>
              </div>
            </Link>

            {[
              { title: 'Reconocimiento de deuda', items: ['Formaliza deudas', 'Reconocimiento voluntario', 'Acuerdo entre partes'], badge: 'Próximo' },
              { title: 'Contrato de arriendo', items: ['Acuerdo entre partes', 'Plazos y condiciones', 'Garantía incluida'], badge: 'Próximo' },
              { title: 'Poder simple', items: ['Autoriza a terceros', 'Trámites simples', 'Sin plazo fijo'], badge: 'Próximo' },
              { title: 'Carta de cobranza', items: ['Respaldar pagos', 'Cobro judicial', 'Formato profesional'], badge: 'Próximo' },
            ].map((doc, i) => (
              <div key={i} className="flex-shrink-0 w-[260px] lg:w-auto snap-start">
                <div className="bg-white/10 rounded-2xl p-5 text-left border border-white/10 relative opacity-60 cursor-not-allowed h-full">
                  <span className="inline-block bg-white/20 text-white text-xs font-bold px-2.5 py-0.5 rounded-full mb-3">
                    {doc.badge}
                  </span>
                  <h3 className="text-base font-bold text-white mb-2">{doc.title}</h3>
                  <div className="space-y-1 mb-3">
                    {doc.items.map((item, j) => (
                      <div key={j} className="flex items-center gap-1.5 text-xs text-white/60">
                        <span className="text-green-600 font-bold">○</span>
                        {item}
                      </div>
                    ))}
                  </div>
                  <p className="text-lg font-bold text-white/50 mb-3">—</p>
                  <div className="block w-full text-center bg-white/10 text-white/50 font-semibold py-2.5 rounded-lg text-sm cursor-not-allowed">
                    Próximamente
                  </div>
                </div>
              </div>
            ))}
          </div>

          <p className="text-sm text-white/70 mt-8 max-w-xl mx-auto leading-relaxed">
            Resuelve trámites legales sin esperar una consulta. Genera documentos profesionales en minutos y, si lo necesitas, un abogado puede revisarlos antes de utilizarlos.
          </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Categorías de Práctica */}
      <section className="py-16 px-4 sm:px-6 lg:px-8 bg-white">
        <div className="max-w-7xl mx-auto">
          <p className="text-left text-green-900 mb-2">
            Explora por especialidad
          </p>
          <h2 className="text-3xl font-bold font-serif text-left text-gray-900 mb-4">
            Áreas legales más consultadas
          </h2>

          <p className="text-left text-gray-600 mb-12">
          Al buscar asesoría y representación, las personas a menudo buscan abogados que se especialicen en el área del derecho más adecuada para sus necesidades.
          </p>
          
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
            {/* Derecho Laboral */}
            <Card 
              className="rounded-3xl group cursor-pointer transition-all duration-300 hover:shadow-lg hover:border-gray-900 border-2 hover:-translate-y-1 h-full"
              onClick={() => navigate('/abogados-laborales')}
            >

              <CardContent className="p-6">
                <div className="bg-green-900 w-12 h-12 rounded-lg flex items-center justify-center mb-4 transition-colors">
                  <Briefcase className="h-6 w-6 text-green-600" />
                </div>
                <h3 className="text-lg font-semibold mb-2">Derecho Laboral</h3>
                <p className="text-sm text-gray-600 line-clamp-3">Tutela Laboral, Despidos Injustificados, Despido Indirecto, Nulidad del despido, Acoso Laboral, entre otros.</p>
              </CardContent>
            </Card>

            {/* Derecho de Familia */}
            <Card 
              className="rounded-3xl group cursor-pointer transition-all duration-300 hover:shadow-lg hover:border-gray-900 border-2 hover:-translate-y-1 h-full"
              onClick={() => navigate('/abogados-divorcio')}
            >

              <CardContent className="p-6">
                <div className="bg-green-900 w-12 h-12 rounded-lg flex items-center justify-center mb-4 transition-colors">
                  <Users className="h-6 w-6 text-green-600" />
                </div>
                <h3 className="text-lg font-semibold mb-2">Derecho de Familia</h3>
                <p className="text-sm text-gray-600 line-clamp-3">Divorcios, Relación Directa y Regular, Filiación, Alimentos, Cuidado Personal, Medidas de Protección, Violencia Intrafamiliar, Autorización para salir del país, Adopción, Cumplimiento de Alimentos, entre otros.</p>
              </CardContent>
            </Card>

            {/* Derecho Civil */}
            <Card 
              className="rounded-3xl group cursor-pointer transition-all duration-300 hover:shadow-lg hover:border-gray-900 border-2 hover:-translate-y-1 h-full"
              onClick={() => navigate('/abogados-arriendo')}
            >
              <CardContent className="p-6">
                <div className="bg-green-900 w-12 h-12 rounded-lg flex items-center justify-center mb-4 transition-colors">
                  <Building2 className="h-6 w-6 text-green-600" />
                </div>
                <h3 className="text-lg font-semibold mb-2">Arriendos y Desalojos</h3>
                <p className="text-sm text-gray-600 line-clamp-3">Juicio de Arrendamiento, Ley Devuélveme mi Casa, Desalojos, Cobro de Rentas, Restitución de Garantía, entre otros.</p>
              </CardContent>
            </Card>

            {/* Derecho Civil */}
            <Card 
              className="rounded-3xl group cursor-pointer transition-all duration-300 hover:shadow-lg hover:border-gray-900 border-2 hover:-translate-y-1 h-full"
              onClick={() => navigate('/search?category=Derecho+Civil')}
            >

              <CardContent className="p-6">
                <div className="bg-green-900 w-12 h-12 rounded-lg flex items-center justify-center mb-4 transition-colors">
                  <Scale className="h-6 w-6 text-green-600" />
                </div>
                <h3 className="text-lg font-semibold mb-2">Derecho Civil</h3>
                <p className="text-sm text-gray-600 line-clamp-3">Nulidad de Contrato, Incumplimiento de contrato, Indemnización de Perjuicios, Juicio Ejecutivo, Juicio de Arrendamiento, Juicio de Precario, Cambio de Nombre, Interdicción, entre otros.</p>
              </CardContent>
            </Card>

            {/* Derecho Penal */}
            <Card 
              className="rounded-3xl group cursor-pointer transition-all duration-300 hover:shadow-lg hover:border-gray-900 border-2 hover:-translate-y-1 h-full"
              onClick={() => navigate('/abogados-penales')}
            >

              <CardContent className="p-6">
                <div className="bg-green-900 w-12 h-12 rounded-lg flex items-center justify-center mb-4 transition-colors">
                  <Shield className="h-6 w-6 text-green-600" />
                </div>
                <h3 className="text-lg font-semibold mb-2">Derecho Penal</h3>
                <p className="text-sm text-gray-600 line-clamp-3">Defensa penal en detenciones, formalizaciones y audiencias; representación de víctimas y presentación de querellas; asesoría en casos de delitos comunes; orientación frente a citaciones e investigaciones de Fiscalía; y gestión  salidas alternativas como acuerdos reparatorios o suspensiones condicionales, entre otros.</p>
              </CardContent>
            </Card>

            {/* Derecho Comercial */}
            <Card 
              className="rounded-3xl group cursor-pointer transition-all duration-300 hover:shadow-lg hover:border-gray-900 border-2 hover:-translate-y-1 h-full"
              onClick={() => navigate('/search?category=Derecho+Comercial')}
            >
              <CardContent className="p-6">
                <div className="bg-green-900 w-12 h-12 rounded-lg flex items-center justify-center mb-4 transition-colors">
                  <Building2 className="h-6 w-6 text-green-600" />
                </div>
                <h3 className="text-lg font-semibold mb-2">Derecho Comercial</h3>
                <p className="text-sm text-gray-600 line-clamp-3">Constitución de Sociedades, Modificación de Sociedades, Asesoramiento de empresas, Procedimiento de Reliquidación de Personas, entre otros.</p>
              </CardContent>
            </Card>

            {/* Derecho de Seguros */}
            {/* <Card 
              className="group cursor-pointer transition-all duration-300 hover:shadow-lg hover:border-blue-500 hover:-translate-y-1 h-full"
              onClick={() => navigate('/search?category=seguros')}
            >
              <CardContent className="p-6">
                <div className="bg-blue-100 w-12 h-12 rounded-lg flex items-center justify-center mb-4 group-hover:bg-blue-200 transition-colors">
                  <ShieldCheck className="h-6 w-6 text-blue-600" />
                </div>
                <h3 className="text-lg font-semibold mb-2">Derecho de Seguros</h3>
                <p className="text-sm text-gray-600">Reclamos a aseguradoras, siniestros, coberturas, etc.</p>
              </CardContent>
            </Card> */}

            {/* Derecho Inmobiliario */}
            <Card 
              className="rounded-3xl group cursor-pointer transition-all duration-300 hover:shadow-lg hover:border-gray-900 border-2 hover:-translate-y-1 h-full"
              onClick={() => navigate('/search?category=Derecho+de+Propiedad+Intelectual')}
            >
              <CardContent className="p-6">
                <div className="bg-green-900 w-12 h-12 rounded-lg flex items-center justify-center mb-4 transition-colors">
                  <Lightbulb className="h-6 w-6 text-green-600" />
                </div>
                <h3 className="text-lg font-semibold mb-2">Propiedad intelectual</h3>
                <p className="text-sm text-gray-600 line-clamp-3">Registro de marcas comerciales ante INAPI, renovación y vigilancia de marcas, oposiciones y defensas en procedimientos administrativos, asesoría en derechos de autor, protección de nombres comerciales y logotipos, entre otros.</p>
              </CardContent>
            </Card>

            {/* Ver todas las especialidades */}
            <Card 
              className="rounded-3xl group cursor-pointer transition-all duration-300 hover:shadow-lg hover:-translate-y-1 h-full border-2 border-dashed border-gray-300 hover:border-gray-500"
              onClick={() => navigate('/search')}
            >
              <CardContent className="p-6 flex flex-col items-center justify-center h-full">
                <div className="bg-green-900 w-12 h-12 rounded-full flex items-center justify-center mb-4 transition-colors">
                  <Search className="h-6 w-6 text-green-500" />
                </div>
                <h3 className="text-lg font-semibold mb-2 text-center">Ver todas las especialidades</h3>
                <p className="text-sm text-gray-600 text-center">Explora todas nuestras categorías de práctica legal.</p>
              </CardContent>
            </Card>
          </div>
        </div>
      </section>

      {/* Testimonials Section */}
      <Suspense fallback={<div className="h-40 animate-pulse bg-gray-50" />}>
        <TestimonialsSection />
      </Suspense>

      {/* FAQ Section */}
      <section className="bg-white">
        <div className="pb-0 sm:px-6 sm:pb-6">
          <div className="bg-gray-50 sm:rounded-[40px]">
            <div className="py-16 px-4 sm:px-6 lg:px-8">
              <div className="max-w-4xl mx-auto">
          <div className="text-center mb-12">
            <p className="border bg-gray-900 rounded-full p-1 text-sm text-white mb-4 max-w-3xl mx-auto w-fit px-2 mt-4">FAQ</p>
            <h2 className="text-3xl font-bold font-serif text-gray-900 mb-2">
              Preguntas Frecuentes
            </h2>
            <p className="text-gray-600">
              Resuelve tus dudas sobre cómo funciona nuestra plataforma
            </p>
          </div>
          
          <div className="space-y-4">
            {[
              {
                question: "¿Cómo funciona LegalUp?",
                answer: "LegalUp conecta clientes con abogados verificados de forma rápida y segura. Solo debes buscar un abogado según tu necesidad legal, revisar su perfil, agendar una consulta y realizar el pago. Luego recibirás asesoría profesional por videollamada."
              },
              {
                question: "¿Cuánto cuesta una consulta?",
                answer: "El costo varía según el abogado y su especialidad. Cada abogado establece su tarifa por hora, y puedes ver el precio de la consulta claramente en su perfil antes de agendar. No hay tarifas ocultas, pagas exactamente lo que ves."
              },
              {
                question: "¿Puedo elegir al abogado?",
                answer: "Sí, tienes total libertad para elegir al abogado que prefieras. Puedes revisar sus perfiles, especialidades, experiencia y tarifas antes de tomar tu decisión."
              },
              {
                question: "¿En cuánto tiempo me atienden?",
                answer: "Muchos de nuestros abogados ofrecen disponibilidad inmediata o el mismo día. Al revisar el perfil del abogado, podrás ver su disponibilidad y agendar una cita en el horario que mejor te convenga."
              },
              {
                question: "¿La asesoría es por videollamada o chat?",
                answer: "La comunicación con tu abogado es por videollamada. Al agendar, recibirás automáticamente un enlace en tu correo para unirte a la reunión."
              },
              {
                question: "¿Es seguro usar LegalUp?",
                answer: "Sí, LegalUp utiliza conexiones seguras y protege tu información personal y legal en todo momento. Además, todos los abogados pasan por un proceso de verificación antes de estar disponibles en la plataforma."
              },
              {
                question: "¿Qué pasa después de la consulta?",
                answer: "Después de la consulta, podrás seguir en contacto con el abogado si necesitas continuar con tu caso. Muchos abogados ofrecen servicios adicionales como redacción de documentos o representación legal, según tu necesidad."
              }
            ].map((faq, index) => (
              <Card 
                key={index}
                className="border border-gray-200 hover:border-black transition-colors cursor-pointer"
                onClick={() => setOpenFaqIndex(openFaqIndex === index ? null : index)}
              >
                <CardHeader className="">
                  <div className="flex justify-between items-center gap-3">
                    <div className="flex items-center gap-3 flex-1">
                      <div className="bg-gray-900 p-2 rounded-lg text-white text-sm w-7 h-7 flex items-center justify-center flex-shrink-0">{index + 1}</div>
                      <CardTitle className="text-lg font-semibold text-gray-900">
                        {faq.question}
                      </CardTitle>
                    </div>
                    <ChevronDown 
                      className={`h-5 w-5 text-black-600 transition-transform duration-200 ${
                        openFaqIndex === index ? 'transform rotate-180' : ''
                      }`}
                    />
                  </div>
                </CardHeader>
                {openFaqIndex === index && (
                  <CardContent className="pt-0">
                    <p className="text-gray-600 leading-relaxed">
                      {faq.answer}
                    </p>
                  </CardContent>
                )}
              </Card>
            ))}
          </div>
          <div className="text-center mb-12">
            <p className="text-center text-gray-900 font-bold items-center mt-8">¿Tienes otra duda?</p>
            <Button
              onClick={() => {
                window.gtag?.('event', 'cta_click', {
                  location: 'home',
                  text: 'Hablar con un abogado',
                });
                navigate('/search');
              }}
              className="bg-gray-900 text-white hover:bg-green-900 hover:text-white items-center mt-4"
            >
              Hablar con un abogado
            </Button>
          </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* LegalUp Pro para abogados (FASE 5.12) — espejo del CTA final de /pro.
          Excepción: conserva el marco con margen también en mobile.
          En desktop sin padding-top: el margen inferior del FAQ ya separa. */}
      <section className="bg-white">
        <div className="px-3 py-3 sm:px-6 sm:pb-6 sm:pt-0">
          <div className="overflow-hidden rounded-[28px] bg-gradient-to-b from-green-300 via-green-200 to-[#edf7f0] sm:rounded-[40px]">
        <div className="max-w-5xl mx-auto text-center px-5 py-14 sm:px-12 sm:py-20">
          <p className="text-sm font-semibold uppercase tracking-widest text-green-800 mb-3">
            LegalUp Pro para abogados
          </p>
          <h2 className="text-3xl font-bold tracking-tight text-gray-900 mb-4 sm:text-4xl">
            Gestiona tu práctica en un solo lugar
          </h2>
          <p className="mb-8 text-xl text-gray-700 lg:whitespace-nowrap">
            Organiza clientes, casos, solicitudes y citas, con IA integrada para tu trabajo diario.
          </p>
          <button 
              onClick={() => {
                track.commercialCTAClicked({ source: 'home_pro_cta', destination: '/pro' });
                navigate('/pro');
              }}
              className="inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 h-11 rounded-full px-8 bg-gray-900 text-white hover:bg-green-900"
            >
              Conocer LegalUp Pro →
            </button>
          <p className="mt-4 text-xs font-medium text-green-900">
            {founderAvailability.state === 'available'
              ? `Plan Free disponible · Pro desde $19.990/mes · ${founderAvailability.remaining} cupos Founder`
              : founderAvailability.state === 'sold_out'
                ? 'Plan Free disponible · Pro $49.990/mes · Cupos Founder agotados'
                : 'Plan Free disponible · Precio Pro según disponibilidad de cupos Founder'}
          </p>
        </div>
          </div>
        </div>
      </section>

      {/* Dual CTA Section */}
      {/* <section className="py-16 px-4 sm:px-6 lg:px-8 bg-green-900">
        <div className="max-w-6xl mx-auto">
          <div className="text-center mb-12">
            <p className="bg-green-600 rounded-full p-1 text-sm text-white mb-4 max-w-3xl mx-auto w-fit px-2 mt-4">AHORA</p>
            <h2 className="text-3xl font-bold font-serif text-center text-green-600 mb-2">
              Comienza hoy mismo
            </h2>
            <p className="text-white">
              Encuentra a tu abogado hoy, sin vueltas y sin perder tiempo
            </p>
          </div>
          
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            
            <Card className="border border-solid shadow-2xl z-10 relative">
              <CardContent className="p-10">
                <div className="text-center">
                  <div className="bg-green-900 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-6">
                    <Users className="h-8 w-8 text-green-600" />
                  </div>
                  <h3 className="text-2xl font-bold mb-4">
                    ¿Necesitas un Abogado?
                  </h3>
                  <p className="mb-8">
                    Encuentra al abogado perfecto para tu caso. Asesoría legal profesional, rápida y segura.
                  </p>
                    <Button 
                      size="lg" 
                      className="w-full bg-gray-900 hover:bg-green-900 text-white font-bold shadow-lg hover:shadow-xl transition-all"
                      onClick={() => {
                        window.gtag?.('event', 'cta_click', {
                          location: 'home',
                          text: 'Buscar Abogados',
                        });
                        window.gtag?.('event', 'click_buscar_abogado_home', {
                          event_category: 'engagement',
                          event_label: 'home_cta_client'
                        });
                        navigate('/search');
                      }}
                    >
                      Buscar Abogados
                    </Button>
                </div>
              </CardContent>
            </Card>

            
            <Card className="border border-solid shadow-lg bg-white/90 backdrop-blur">
              <CardContent className="p-10">
                <div className="text-center">
                  <div className="bg-gray-100 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-6">
                    <Briefcase className="h-8 w-8 text-green-900" />
                  </div>
                  <h3 className="text-2xl font-bold text-gray-900 mb-4">
                    ¿Eres Abogado?
                  </h3>
                  <p className="mb-8">
                    Únete a nuestra plataforma y conecta con clientes. Impulsa el crecimiento de tu estudio.
                  </p>
                    <Button 
                      size="lg" 
                      variant="outline"
                      className="w-full bg-gray-100 text-gray-900 hover:bg-gray-900 hover:text-white font-semibold"
                      onClick={() => {
                        window.gtag?.('event', 'click_comenzar_como_abogado_home', {
                          event_category: 'engagement',
                          event_label: 'home_cta_lawyer'
                        });
                        handleAuthClick('signup', 'lawyer');
                      }}
                      disabled={user?.user_metadata?.role === 'lawyer'}
                    >
                      {user?.user_metadata?.role === 'lawyer' ? 'Ya eres Abogado' : 'Comenzar como Abogado'}
                    </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </section> */}

      {showAuthModal && (
        <Suspense fallback={null}>
          <AuthModal
            isOpen={showAuthModal}
            onClose={() => { setShowAuthModal(false); setPendingRedirect(null); }}
            mode={authMode}
            onModeChange={setAuthMode}
            onLoginSuccess={() => {
              if (pendingRedirect) {
                const url = sanitizeInternalRedirect(pendingRedirect) ?? '/';
                setPendingRedirect(null);
                navigate(url, { replace: true });
              }
            }}
          />
        </Suspense>
      )}

    </div>
  );
};

export default Index;
