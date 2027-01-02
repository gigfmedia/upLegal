import { consultationBase, bookingClientTotal } from '../../shared/bookingPricing.mjs';
import { useBookingPricing } from '@/hooks/useBookingPricing';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '@/lib/supabaseClient';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Calendar, Clock, DollarSign, User, ArrowLeft, ShieldCheck, Loader2, Star, Quote, Globe, AlertTriangle } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { format, addDays, startOfDay, parseISO, isBefore, isAfter, setHours, setMinutes } from 'date-fns';
import { filterSlotsByConfig, hasSurvivingSlotToday } from '@/lib/bookingAvailability';
import { es } from 'date-fns/locale';
import { isChileanHoliday } from '@/lib/holidays';
import PreCheckoutModal from '@/components/PreCheckoutModal';
import Header from '@/components/Header';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { PaymentMethods } from '@/components/MercadoPagoBadge';
import { useFeatureFlagVariantKey } from '@posthog/react';
import posthog from 'posthog-js';
import { resolveStoredArticleSlug } from '@/lib/bookingAttribution';

interface LawyerProfile {
  user_id: string;
  first_name: string;
  last_name: string;
  specialties: string[];
  avatar_url: string;
  hourly_rate_clp: number;
  bio: string;
  pjud_verified: boolean;
  review_count?: number;
  availability?: Record<string, boolean[]> | string | null;
}

interface TimeSlot {
  time: string;
  available: boolean;
}

// Testimonials by legal specialty for social proof
const TESTIMONIALS: Record<string, { quote: string; author: string; extra: string }> = {
  'Laboral': {
    quote: "Me orientó sobre mi despido y qué pasos seguir.",
    author: "Carolina H",
    extra: "Ingeniera Civil"
  },
  'Derecho Laboral': {
    quote: "Me orientó sobre mi despido y qué pasos seguir.",
    author: "Carolina H",
    extra: "Ingeniera Civil"
  },
  'Familia': {
    quote: "Me explicó claramente el proceso de divorcio y mis opciones.",
    author: "María José R",
    extra: "Empresaria"
  },
  'Derecho de Familia': {
    quote: "Me explicó claramente el proceso de divorcio y mis opciones.",
    author: "María José R",
    extra: "Empresaria"
  },
  'Civil': {
    quote: "Me explicó claramente mi contrato de arriendo y qué hacer.",
    author: "Felipe A",
    extra: "Arquitecto"
  },
  'Derecho Civil': {
    quote: "Me explicó claramente mi contrato de arriendo y qué hacer.",
    author: "Felipe A",
    extra: "Arquitecto"
  },
  'Penal': {
    quote: "Entendí exactamente mi situación legal y los pasos a seguir.",
    author: "Juan Pablo M",
    extra: "Contador"
  },
  'Derecho Penal': {
    quote: "Salí de la consulta tranquila, con un plan de acción y la sensación de haber hablado con alguien que realmente sabe lo que hace.",
    author: "Marcela Oyarzún",
    extra: "Médico Psiquiatra"
  },
  'Default': {
    quote: "Entendió mi caso rápidamente y me dio una orientación clara y concreta.",
    author: "Marcela O",
    extra: "Médico Psiquiatra"
  }
};

// Minimalist testimonial component for booking page
function BookingTestimonial({ specialties, reviewCount }: { specialties: string[]; reviewCount?: number }) {
  // Find matching testimonial or fallback to default
  const testimonial = useMemo(() => {
    for (const specialty of specialties) {
      const normalized = specialty.trim();
      if (TESTIMONIALS[normalized]) {
        return TESTIMONIALS[normalized];
      }
    }
    return TESTIMONIALS['Default'];
  }, [specialties]);

  // Don't show generic testimonial for lawyers without real reviews
  if (!reviewCount || reviewCount === 0) return null;

  return (
    <div className="bg-white border border-gray-100 rounded-lg p-4 mb-4">
      <div className="flex items-start gap-3">
        <Quote className="h-4 w-4 text-green-900 flex-shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <p className="text-sm text-gray-700 leading-relaxed">
            {testimonial.quote}
          </p>
          <div className="flex items-center gap-2 mt-2">
            <div className="flex">
              <span className="text-sm text-gray-500 mr-1">5</span>
              <Star className="h-4 w-4 fill-amber-400 text-amber-400 pt-1" />
            </div>
            <span className="text-xs text-gray-500">
              — {testimonial.author}, {testimonial.extra}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

type BusySlot = {
  scheduled_time: string;
  duration: number;
};

// Funciones puras de disponibilidad — definidas fuera del componente para tener
// referencias ESTABLES y no ser nunca dependencias del useEffect de fetchAvailability.
const DAYS_ES = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

function getDayName(date: Date): string {
  return DAYS_ES[date.getDay()];
}

function normalizeDayKey(key: string): string {
  return key.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function getAvailabilityForDay(
  availability: Record<string, unknown> | null,
  dayName: string
): boolean[] | null {
  if (!availability) return null;
  const targetKey = normalizeDayKey(dayName);
  for (const [key, value] of Object.entries(availability)) {
    if (normalizeDayKey(key) === targetKey && Array.isArray(value)) {
      return value as boolean[];
    }
  }
  return null;
}

// Filtros puros en @/lib/bookingAvailability (misma semántica, testeables
// sin arrastrar la página). Import directo arriba; re-export local para
// compatibilidad con importadores existentes.
export { filterSlotsByConfig, hasSurvivingSlotToday };
export type { ConfigSlot } from '@/lib/bookingAvailability';

export default function BookingPage() {
  const { clientSurchargePercent, pricingReady, pricingError } = useBookingPricing();
  const { lawyerId } = useParams<{ lawyerId: string }>();
  const navigate = useNavigate();
  const { user, isAuthenticated } = useAuth();
  const { toast } = useToast();
  const variant = useFeatureFlagVariantKey('booking_button_text');
  const buttonText = variant === 'reserve' ? 'Reserva tu consulta' : 'Agendar y pagar';
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const prefillRef = useRef<{ date?: string; time?: string; duration?: number; applied: boolean }>({ applied: false });

  // Preserve article_slug for attribution (URL is primary, sessionStorage fallback)
  useEffect(() => {
    const urlSlug = searchParams.get('article_slug');
    if (urlSlug) {
      try { sessionStorage.setItem('legalup_article_slug', urlSlug); } catch {}
    } else {
      try {
        // Solo reinyecta la atribución si sigue vigente para esta ruta;
        // un slug viejo de otra navegación no debe reaparecer en la URL.
        const stored = resolveStoredArticleSlug(window.location.pathname, window.location.search);
        if (stored && !searchParams.has('article_slug')) {
          const newParams = new URLSearchParams(searchParams);
          newParams.set('article_slug', stored);
          // Use replace to not add history entry
          setSearchParams(newParams, { replace: true });
        }
      } catch {}
    }
  }, [searchParams, setSearchParams]);
  const summaryRef = useRef<HTMLDivElement>(null);
  const timeSelectionRef = useRef<HTMLDivElement>(null);
  // Guard para disparar booking_page_viewed exactamente una vez cuando la página carga correctamente
  const bookingPageTracked = useRef(false);
  // Ref to access selectedTime inside fetchAvailability without triggering re-runs
  const selectedTimeRef = useRef<string | null>(null);

  const actualLawyerId = useMemo(() => {
    if (!lawyerId) return '';
    return lawyerId.length > 36 ? lawyerId.slice(-36) : lawyerId;
  }, [lawyerId]);

  const [lawyer, setLawyer] = useState<LawyerProfile | null>(null);
  const [lawyerAvailability, setLawyerAvailability] = useState<Record<string, boolean[]> | null | undefined>(undefined);
  // Ref para leer lawyerAvailability dentro de fetchAvailability sin que sea
  // una dependencia reactiva del useEffect (evita re-runs en cada cambio de estado).
  const lawyerAvailabilityRef = useRef<Record<string, boolean[]> | null | undefined>(undefined);
  const availabilityInitialized = useRef(false);
  const [loading, setLoading] = useState(true);
  const [isLoadingSlots, setIsLoadingSlots] = useState(false);
  // Error real de disponibilidad: no se muestran slots inventados.
  const [slotsError, setSlotsError] = useState(false);
  const [slotsRetryKey, setSlotsRetryKey] = useState(0);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [selectedTime, setSelectedTime] = useState<string | null>(null);
  // Keep ref in sync so fetchAvailability can read current value without being a dependency
  useEffect(() => { selectedTimeRef.current = selectedTime; }, [selectedTime]);
  const [duration, setDuration] = useState<60 | 90 | 120>(60);
  const [showPreCheckout, setShowPreCheckout] = useState(false);
  const [availableSlots, setAvailableSlots] = useState<TimeSlot[]>([]);
  // Diagnóstico: grilla vacía con fecha elegida y sin error (una vez por fecha).
  // Solo tras un cómputo real para esa misma fecha (evita falsos positivos
  // del primer render o de estados transitorios).
  const emptyLoggedRef = useRef<string | null>(null);
  const slotCountsRef = useRef({ base: -1, config: -1, busy: -1, final: -1, forKey: '' });
  useEffect(() => {
    if (!selectedDate || isLoadingSlots || slotsError || availableSlots.length > 0) return;
    const key = `${actualLawyerId}:${format(selectedDate, 'yyyy-MM-dd')}:${duration}`;
    if (slotCountsRef.current.forKey !== key) return;
    if (emptyLoggedRef.current === key) return;
    emptyLoggedRef.current = key;
    import('@/utils/errorLogger').then(({ logError }) => {
      logError({
        type: 'booking_empty_slots',
        message: 'Grilla vacía sin error de disponibilidad',
        details: {
          lawyer_id: actualLawyerId,
          date: format(selectedDate, 'yyyy-MM-dd'),
          weekday: selectedDate.getDay(),
          duration,
          hasConfig: !!lawyerAvailabilityRef.current && Object.keys(lawyerAvailabilityRef.current).length > 0,
          configKeys: lawyerAvailabilityRef.current ? Object.keys(lawyerAvailabilityRef.current) : [],
          counts: { ...slotCountsRef.current },
        },
        path: typeof window !== 'undefined' ? window.location.pathname : '',
      }).catch(() => {});
    }).catch(() => {});
  }, [selectedDate, isLoadingSlots, slotsError, availableSlots.length, duration, actualLawyerId]);

  // Fetch lawyer profile
  useEffect(() => {
    async function fetchLawyer() {
      if (!lawyerId) return;

      // Cambio de abogado con la misma instancia (navegación cliente-cliente):
      // invalida selección y config previa para no computar nunca con datos
      // mezclados (fecha de A con config de B = grilla vacía fantasma).
      setSelectedDate(null);
      setSelectedTime(null);
      setAvailableSlots([]);
      setSlotsError(false);
      setLawyerAvailability(undefined);
      lawyerAvailabilityRef.current = undefined;
      emptyLoggedRef.current = null;
      slotCountsRef.current = { base: -1, config: -1, busy: -1, final: -1, forKey: '' };

      // Try the public view first – it only returns data for lawyers with public_listing_enabled = true and not blocked.
      const { data: pubData, error: pubError } = await supabase
        .from('public_profiles')
        .select('availability, first_name, last_name, avatar_url, hourly_rate_clp, bio, pjud_verified, review_count')
        .eq('id', actualId)
        .single();

      if (pubError || !pubData) {
        // Lawyer not in the public view – fall back to a standard business‑hours schedule.
        const standardDay = Array(11).fill(false).map((_, i) => i < 9); // 9:00‑19:00 = 10 slots
        setLawyerAvailability({
          lunes: [...standardDay],
          martes: [...standardDay],
          miercoles: [...standardDay],
          jueves: [...standardDay],
          viernes: [...standardDay],
          sabado: Array(11).fill(false).map((_, i) => i < 5),
          domingo: Array(11).fill(false)
        });
        // Also fill the other state variables with defaults so the component does not error.
        setActualContactFee(contactFeeClp);
        setHasUsedFirstConsultation(false);
        return;
      }

      // Map the public‑view data to the local state variables.
      setLawyerAvailability(pubData.availability ? (typeof pubData.availability === 'string' ? JSON.parse(pubData.availability) : pubData.availability) : null);
      setActualContactFee(pubData.hourly_rate_clp ?? contactFeeClp);
      setHasUsedFirstConsultation(true);
      // Remaining lawyer‑detail state can be filled from the public view as well.
      setLawyerName(`${pubData.first_name || ''} ${pubData.last_name || ''}`.trim() || 'Abogado');
      setLawyerAvatar(pubData.avatar_url || undefined);

      if (pubData.review_count !== undefined) {
        setHasUsedFirstConsultation(true); // keep existing logic
      }

      let parsedAvailability: Record<string, boolean[]> | null = null;
      if (data.availability) {
        try {
          const rawAvailability = typeof data.availability === 'string'
            ? JSON.parse(data.availability)
            : data.availability;

          if (rawAvailability && typeof rawAvailability === 'object') {
            parsedAvailability = rawAvailability as Record<string, boolean[]>;
          }
        } catch (parseError) {
          console.warn('Error parsing lawyer availability config, defaulting to legacy behavior:', parseError);
        }
      }

      setLawyer({ ...data, availability: parsedAvailability ?? data.availability ?? null });
      setLawyerAvailability(parsedAvailability);
      lawyerAvailabilityRef.current = parsedAvailability;
      availabilityInitialized.current = true;
      setLoading(false);
    }

    fetchLawyer();
  }, [lawyerId, actualLawyerId, navigate]);

  useEffect(() => {
    const dateParam = searchParams.get('date');
    const timeParam = searchParams.get('time');
    const durationParam = searchParams.get('duration');

    if (dateParam) {
      prefillRef.current.date = dateParam;
    }
    if (timeParam) {
      prefillRef.current.time = timeParam;
    }
    if (durationParam) {
      const d = Number(durationParam);
      if ([30, 60, 90, 120].includes(d)) {
        prefillRef.current.duration = d as 30 | 60 | 90 | 120;
      }
    }
  }, [searchParams]);

  // F4 booking_page_viewed — canonical (helper only, no duplicate)
  useEffect(() => {
    if (lawyer?.user_id && !bookingPageTracked.current) {
      bookingPageTracked.current = true;
      import('@/lib/bookingFunnel').then(({ trackBookingPageViewed }) => {
        const params = new URLSearchParams(window.location.search);
        const articleSlug = params.get('article_slug') || resolveStoredArticleSlug(window.location.pathname, window.location.search) || (lawyer as any).article_slug || null;
        const utmCampaign = params.get('utm_campaign') || sessionStorage.getItem('utm_campaign') || null;
        trackBookingPageViewed({ lawyer_id: lawyer.user_id, source: 'booking_page', article_slug: articleSlug, cta_location: utmCampaign ? `utm:${utmCampaign}` : undefined });
      });
    }
  }, [lawyer]);

  // Apply deep link prefill once lawyer is loaded and slots are ready
  useEffect(() => {
    if (!lawyer || prefillRef.current.applied) return;

    const { date, time, duration: dur } = prefillRef.current;

    if (dur && [30, 60, 90, 120].includes(dur)) {
      setDuration(dur as 30 | 60 | 90 | 120);
    }

    if (date) {
      const parsedDate = parseISO(date);
      const today = startOfDay(new Date());
      if (!isBefore(parsedDate, today) && parsedDate.getDay() !== 0) {
        setSelectedDate(parsedDate);
      }
    }

    prefillRef.current.applied = true;
  }, [lawyer]);

  // Apply prefill time once slots are loaded
  useEffect(() => {
    if (!availableSlots.length || !prefillRef.current.time) return;

    const prefillTime = prefillRef.current.time;
    const slotExists = availableSlots.some(s => s.time === prefillTime && s.available);

    if (slotExists && !selectedTime) {
      setSelectedTime(prefillTime);
      setTimeout(() => {
        summaryRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 100);
    }
  }, [availableSlots, selectedTime]);

  // Constants mapping indices to hours for availability JSON
  // ManageAvailability.tsx: const HOURS = Array.from({ length: 10 }, (_, i) => 9 + i); // 09:00–20:00
  // ManageAvailability stores boolean array where index 0 = 9:00, index 1 = 10:00, etc.
  const AVAILABILITY_START_HOUR = 9;

  // Generate available time slots for selected date
  useEffect(() => {
    if (!selectedDate) {
      setAvailableSlots([]);
      return;
    }

    // Fetch busy slots from DB
    const fetchAvailability = async () => {
      // 1. Generate base slots
      const baseSlots: TimeSlot[] = [];
      const isSaturday = selectedDate.getDay() === 6;
      const endHour = isSaturday ? 14 : 18;
      const needsExtendedSlot = !isSaturday;

      for (let hour = 9; hour < endHour; hour++) {
        const minutes = duration >= 60 ? [0] : [0, 30];
        for (const minute of minutes) {
          const time = `${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}`;
          baseSlots.push({ time, available: true });
        }
      }

      if (needsExtendedSlot) {
        const extraMinutes = duration >= 60 ? [0] : [0, 30];
        extraMinutes.forEach(minute => {
          const time = `18:${minute.toString().padStart(2, '0')}`;
          baseSlots.push({ time, available: true });
        });
      }

      const applySameDayFilter = (slots: TimeSlot[]) => {
        const now = new Date();
        if (selectedDate.toDateString() !== now.toDateString()) {
          return slots;
        }

        const cutoff = new Date(now.getTime() + 15 * 60 * 1000);

        return slots.filter((slot) => {
          const [slotHour, slotMinute] = slot.time.split(':').map(Number);
          const slotDateTime = new Date(selectedDate);
          slotDateTime.setHours(slotHour, slotMinute, 0, 0);
          return slotDateTime.getTime() >= cutoff.getTime();
        });
      };

      try {
        setIsLoadingSlots(true);

        const { data: busySlots, error } = await supabase
          .rpc('get_lawyer_busy_slots', {
            query_lawyer_id: actualLawyerId,
            query_date: format(selectedDate, 'yyyy-MM-dd')
          });

        if (error) {
          console.error('[BookingPage] RPC error:', error);
          // Sin disponibilidad verificada no se muestran slots: un calendario
          // inventado termina en 409 tras el formulario. Error + reintento.
          setSlotsError(true);
          setAvailableSlots([]);
          if (selectedTimeRef.current) setSelectedTime(null);
          return;
        }

        // Read from ref so that lawyerAvailability is NOT a reactive dep of this effect.
        // If it were a dep, every call to setLawyerAvailability would re-run this effect,
        // creating a loop: fetch -> setLawyerAvailability -> re-run effect -> fetch -> ...
        let availabilityConfig: Record<string, boolean[]> | null = lawyerAvailabilityRef.current ?? null;

        if ((!availabilityConfig || Object.keys(availabilityConfig).length === 0) && actualLawyerId) {
          const { data: profileData } = await supabase
            .from('profiles')
            .select('availability')
            .eq('user_id', actualLawyerId)
            .single();

          if (profileData?.availability) {
            try {
              const rawAvail =
                typeof profileData.availability === 'string'
                  ? JSON.parse(profileData.availability)
                  : profileData.availability;

              if (rawAvail && typeof rawAvail === 'object' && Object.keys(rawAvail).length > 0) {
                availabilityConfig = rawAvail as Record<string, boolean[]>;
                // Sync both state and ref
                setLawyerAvailability(availabilityConfig);
                lawyerAvailabilityRef.current = availabilityConfig;
              }
            } catch (parseError) {
              console.warn('[BookingPage] Error parsing availability config:', parseError);
            }
          }
        }

        const dayName = getDayName(selectedDate);
        
        const dayAvailability = getAvailabilityForDay(availabilityConfig, dayName);
        
        const hasCustomAvailability = availabilityConfig && Object.keys(availabilityConfig).length > 0;

        const configFilteredSlots = filterSlotsByConfig(
          baseSlots,
          dayAvailability,
          Boolean(hasCustomAvailability),
          AVAILABILITY_START_HOUR
        );

        // 4. Fetch busy slots from DB (Bookings) - defined above, now map them
        const bookedTimes = (busySlots as BusySlot[] | null)?.map((slot) => ({
          time: slot.scheduled_time.slice(0, 5),
          duration: slot.duration
        })) || [];
        slotCountsRef.current = {
          base: baseSlots.length,
          config: configFilteredSlots.length,
          busy: bookedTimes.length,
          final: -1,
        };

        // Remove expired pending bookings (>15 min without payment) from busy set
        const { data: expiredPending } = await supabase
          .from('bookings')
          .select('scheduled_time, duration')
          .eq('lawyer_id', actualLawyerId)
          .eq('scheduled_date', format(selectedDate, 'yyyy-MM-dd'))
          .eq('status', 'pending')
          .lt('created_at', new Date(Date.now() - 15 * 60 * 1000).toISOString());

        if (expiredPending) {
          const expiredSet = new Set(
            (expiredPending as { scheduled_time: string }[]).map(b => b.scheduled_time.slice(0, 5))
          );
          // Remove expired entries from bookedTimes
          for (let i = bookedTimes.length - 1; i >= 0; i--) {
            if (expiredSet.has(bookedTimes[i].time)) {
              bookedTimes.splice(i, 1);
            }
          }
        }

        // 5. Collision detection with Bookings
        const finalSlots = configFilteredSlots.map(slot => {          const slotTimeVal = parseInt(slot.time.replace(':', ''));
          const slotEndVal = addMinutesToTime(slotTimeVal, duration);

          const isBlocked = bookedTimes.some((booked) => {
            const bookedStart = parseInt(booked.time.replace(':', ''));
            const bookedEnd = addMinutesToTime(bookedStart, booked.duration);

            // Check overlap: (StartA < EndB) and (EndA > StartB)
            return (slotTimeVal < bookedEnd) && (slotEndVal > bookedStart);
          });

          return { ...slot, available: !isBlocked };
        });

        const filteredSlots = applySameDayFilter(finalSlots);
        slotCountsRef.current = {
          base: baseSlots.length,
          config: configFilteredSlots.length,
          busy: bookedTimes.length,
          final: filteredSlots.length,
          forKey: `${actualLawyerId}:${format(selectedDate, 'yyyy-MM-dd')}:${duration}`,
        };

        // Use ref to avoid selectedTime being a dependency (would cause double-fetch loop)
        if (selectedTimeRef.current && !filteredSlots.some(slot => slot.time === selectedTimeRef.current)) {
          setSelectedTime(null);
        }

        setSlotsError(false);
        setAvailableSlots(filteredSlots);

      } catch (err) {
        console.error('Failed to check availability', err);
        setSlotsError(true);
        setAvailableSlots([]);
        if (selectedTimeRef.current) setSelectedTime(null);
      } finally {
        setIsLoadingSlots(false);
      }
    };

    fetchAvailability();
  // CRÍTICO: getDayName y getAvailabilityForDay son funciones puras a nivel de módulo
  // (referencias estables). lawyerAvailability se lee desde lawyerAvailabilityRef para
  // evitar que el cambio de estado re-ejecute este efecto y cree un loop de fetches.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate, duration, actualLawyerId, slotsRetryKey]);

  // Helper to add minutes to HHMM integer (e.g. 900 + 60 => 1000)
  // This is a bit hacky, cleaner to use Date objects but sufficient for static slots
  const addMinutesToTime = (timeVal: number, minutes: number) => {
    const hours = Math.floor(timeVal / 100);
    const mins = timeVal % 100;
    const date = new Date(2000, 0, 1, hours, mins);
    date.setMinutes(date.getMinutes() + minutes);
    return date.getHours() * 100 + date.getMinutes();
  };

  const getAuthenticatedUserName = () => {
    const metadata = user?.user_metadata || {};
    const fullName = metadata.full_name
      || [metadata.first_name, metadata.last_name].filter(Boolean).join(' ')
      || metadata.name;
    if (fullName && fullName.trim().length > 0) {
      return fullName.trim();
    }
    if (user?.email) {
      return user.email.split('@')[0];
    }
    return 'Cliente LegalUp';
  };

  const handleAuthenticatedCheckout = async (userName: string, userEmail: string) => {
    if (!selectedDate || !selectedTime || !lawyer) return;

    setIsProcessingPayment(true);

    try {
      const { getBookingAttribution } = await import('@/lib/bookingAttribution');
      const attribution = await getBookingAttribution();
      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL}/api/bookings/create`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          lawyer_id: lawyer.user_id,
          user_id: user?.id || undefined,
          user_email: userEmail,
          user_name: userName,
          scheduled_date: format(selectedDate, 'yyyy-MM-dd'),
          scheduled_time: selectedTime,
          duration,
          price: totalPrice,
          experiment_variant: variant || null,
          posthog_distinct_id: attribution.posthog_distinct_id,
          ga_client_id: attribution.ga_client_id,
          ga_session_id: attribution.ga_session_id,
          article_slug: attribution.article_slug,
          utm_source: attribution.utm_source,
          utm_medium: attribution.utm_medium,
          utm_campaign: attribution.utm_campaign,
        })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || data.error || 'Error al crear la reserva');
      }

      // lead_created: Se dispara SOLO después de que la reserva fue creada exitosamente en el servidor.
      // Nunca antes. Representa que el usuario completó el formulario y el backend confirmó la reserva.
      window.gtag?.('event', 'lead_created', {
        lawyer_id: lawyer.user_id,
        duration,
        price: totalPrice
      });

      // Redirect to MercadoPago payment
      if (data.payment_link) {
        // F6 begin_checkout — canonical, solo con preference válida.
        // FASE 1C: vía única trackBeginCheckout (GA4+PostHog). Se elimina el
        // gtag manual legacy que duplicaba `begin_checkout` en GA4 y además
        // enviaba el nombre del abogado en `items` (PII en GA4).
        const { trackBeginCheckout } = await import('@/lib/bookingFunnel');
        trackBeginCheckout({
          booking_id: data.booking_id,
          lawyer_id: lawyer.user_id,
          value: totalPrice,
          currency: 'CLP',
          source: 'booking_page',
          article_slug: (lawyer as any).article_slug || null,
        });

        // Save booking context for PaymentFailure retry
        const fullName = `${lawyer.first_name} ${lawyer.last_name}`;
        const nameSlug = fullName
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '');
        sessionStorage.setItem('mp_booking_redirect', `/booking/${nameSlug}-${lawyer.user_id}?date=${format(selectedDate, 'yyyy-MM-dd')}&time=${selectedTime}&duration=${duration}`);
        sessionStorage.setItem('mp_booking_retry', JSON.stringify({
          bookingId: data.booking_id,
          price: totalPrice,
          lawyerId: lawyer.user_id,
          userEmail: (user.email || '').trim().toLowerCase(),
          userName: getAuthenticatedUserName().trim(),
          attempt: 1,
        }));

        window.location.href = data.payment_link;
      } else {
        throw new Error('No se recibió el link de pago');
      }
    } catch (error) {
      console.error('Error creating booking:', error);
      // Track booking errors so we can diagnose drop-offs between continue_to_checkout and begin_checkout
      window.gtag?.('event', 'booking_error', {
        error_message: error instanceof Error ? error.message : 'unknown',
        lawyer_id: lawyer?.user_id,
        step: 'create_booking'
      });
      toast({
        title: 'Error',
        description: error instanceof Error ? error.message : 'No se pudo crear la reserva',
        variant: 'destructive'
      });
      setIsProcessingPayment(false);
    }
  };

  const availableDates = useMemo(() => {
    const now = new Date();
    const todayStr = format(now, 'yyyy-MM-dd');

    const dates = Array.from({ length: 30 }, (_, i) => addDays(startOfDay(now), i));

    if (!availabilityInitialized.current) return [];

    return dates
      .filter(date => date.getDay() !== 0)
      .filter(date => {
        const isTodayDate = format(date, 'yyyy-MM-dd') === todayStr;

        if (!lawyerAvailability || Object.keys(lawyerAvailability).length === 0) {
          if (isTodayDate) {
            const lastSlot = new Date(date);
            lastSlot.setHours(18, 0, 0, 0);
            return lastSlot.getTime() >= now.getTime() + 15 * 60 * 1000;
          }
          return true;
        }

        const dayName = getDayName(date);
        const dayAvailability = getAvailabilityForDay(lawyerAvailability, dayName);

        if (!Array.isArray(dayAvailability)) return false;

        if (isTodayDate) {
          return hasSurvivingSlotToday(dayAvailability, now);
        }

        return dayAvailability.some(Boolean);
      })
      .filter(date => !isChileanHoliday(date));
  }, [lawyerAvailability, getDayName, getAvailabilityForDay]);

  // Auto-select the first available date when component loads
  useEffect(() => {
    if (availableDates.length > 0 && !selectedDate) {
      setSelectedDate(availableDates[0]);
    }
  }, [availableDates, selectedDate]);

  const handleDateSelect = (date: Date) => {
    import('@/lib/bookingFunnel').then(({ trackBookingStarted }) => trackBookingStarted({ lawyer_id: lawyer?.user_id, source: 'booking_page', article_slug: (lawyer as any)?.article_slug || null }));
    setSelectedDate(date);
    setSelectedTime(null); // Reset time when date changes

    // date_selected: Se dispara cuando el usuario selecciona activamente una fecha en el calendario.
    // Es una acción explícita del usuario, no un efecto secundario de un render.
    window.gtag?.('event', 'date_selected', {
      lawyer_id: lawyer?.user_id,
      selected_date: format(date, 'yyyy-MM-dd')
    });

    // Scroll to time selection on mobile
    if (window.innerWidth < 768) {
      setTimeout(() => {
        timeSelectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
    }
  };

  const handleTimeSelect = (time: string) => {
    import('@/lib/bookingFunnel').then(({ trackBookingStarted }) => trackBookingStarted({ lawyer_id: lawyer?.user_id, source: 'booking_page', article_slug: (lawyer as any)?.article_slug || null }));
    setSelectedTime(time);

    // Booking intent: el usuario ya eligió abogado + fecha + hora concreta.
    // Solo estado local (no bloquea el slot ni crea booking/pago). Reemplaza
    // cualquier intención anterior.
    if (lawyer?.user_id && selectedDate) {
      try {
        const dateStr = format(selectedDate, 'yyyy-MM-dd');
        const fullName = `${lawyer.first_name} ${lawyer.last_name}`;
        const nameSlug = fullName
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '');
        import('@/lib/bookingIntent').then(({ saveBookingIntent, trackBookingIntentEvent }) => {
          const stored = saveBookingIntent({
            lawyerId: lawyer.user_id,
            lawyerName: fullName,
            lawyerSlug: null,
            lawyerPhoto: lawyer.avatar_url || null,
            specialty: lawyer.specialties?.[0] || null,
            appointmentDate: dateStr,
            appointmentTime: time,
            appointmentStart: null,
            durationMinutes: duration,
            appointmentType: 'appointment',
            serviceId: null,
            bookingUrl: `/booking/${nameSlug}-${lawyer.user_id}?date=${dateStr}&time=${time}&duration=${duration}`,
          });
          if (stored) trackBookingIntentEvent('booking_intent_saved', stored);
        });
      } catch {
        // el intent nunca debe romper la selección de horario
      }
    }

    // Scroll to summary section after state updates and renders
    setTimeout(() => {
      summaryRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 100);

    // time_selected: Se dispara cuando el usuario selecciona activamente una hora disponible.
    // Es una acción explícita del usuario. Parámetros estandarizados con el resto del funnel.
    if (lawyer?.user_id && selectedDate) {
      window.gtag?.('event', 'time_selected', {
        lawyer_id: lawyer.user_id,
        selected_date: format(selectedDate, 'yyyy-MM-dd'),
        selected_time: time
      });
    }
  };

  const handleContinue = async () => {
    if (isProcessingPayment) return;

    window.gtag?.('event', 'continue_to_checkout', {
      lawyer_id: lawyer?.user_id,
      duration,
      price: totalPrice,
    });

    posthog.capture('booking_continue_clicked', {
      variant,
      lawyer_id: lawyer?.user_id,
      duration,
      price: totalPrice,
    });

    setShowPreCheckout(true);
  };

  const calculateLawyerFee = () => {
    if (!lawyer) return 0;
    switch (duration) {
      case 30: return Math.round(lawyer.hourly_rate_clp / 2);
      case 60: return lawyer.hourly_rate_clp;
      case 90: return Math.round(lawyer.hourly_rate_clp * 1.5);
      case 120: return lawyer.hourly_rate_clp * 2;
      default: return lawyer.hourly_rate_clp;
    }
  };

  const getClientPriceForDuration = (minutes: 30 | 60 | 90 | 120) =>
    lawyer ? bookingClientTotal(consultationBase(lawyer.hourly_rate_clp, minutes), clientSurchargePercent) : 0;

  const totalPrice = getClientPriceForDuration(duration);

  const BookingSkeleton = () => (
    <div className="space-y-6">
      {/* Lawyer Info Skeleton */}
      <Card>
        <CardContent className="pt-6">
          <div className="flex items-start gap-6">
            <Skeleton className="w-20 h-20 rounded-md" />
            <div className="space-y-2 flex-1">
              <Skeleton className="h-6 w-48" />
              <div className="flex gap-2">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-4 w-20" />
              </div>
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Date and Time Selection Skeleton */}
      <Card>
        <CardContent className="pt-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Date Picker Skeleton */}
            <div>
              <Skeleton className="h-5 w-32 mb-4" />
              <div className="grid grid-cols-3 gap-2 h-64">
                {[1, 2, 3, 4, 5, 6].map((i) => (
                  <Skeleton key={i} className="h-20 rounded-lg" />
                ))}
              </div>
            </div>

            {/* Time Picker Skeleton */}
            <div>
              <Skeleton className="h-5 w-32 mb-4" />
              <div className="grid grid-cols-2 gap-2 h-64">
                {[1, 2, 3, 4, 5, 6].map((i) => (
                  <Skeleton key={i} className="h-12 rounded-lg" />
                ))}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );

  if (pricingError) return <div role="alert">No se pudo verificar el precio. Recarga la página para intentar nuevamente.</div>;

  if (loading || !pricingReady) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Header />
        <div className="py-8 px-4 pt-32">
          <div className="max-w-4xl mx-auto">
            <BookingSkeleton />
          </div>
        </div>
      </div>
    );
  }

  if (!lawyer) {
    return null;
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Header />
      <div className="py-8 px-4 pt-32">
        <div className="max-w-4xl mx-auto">

          {/* Lawyer Info Card */}
          <Card className="mb-6">
            <CardContent className="pt-6">
              <div className="flex flex-col md:flex-row items-start gap-6">
                <div className="flex flex-col items-center gap-2 w-full md:w-1/4">
                  <Avatar className="w-40 h-40 rounded-md">
                    <AvatarImage
                      src={lawyer.avatar_url || ''}
                      alt={`${lawyer.first_name} ${lawyer.last_name}`}
                      className="object-cover"
                    />
                    <AvatarFallback className="bg-green-900 text-green-600 text-xl font-medium">
                      {lawyer.first_name?.[0]}{lawyer.last_name?.[0]}
                    </AvatarFallback>
                  </Avatar>
                  <Badge className="mt-2 px-3 py-1.5 inline-flex items-center justify-center gap-2 bg-green-100 text-green-800">
                    <span className="inline-block h-2.5 w-2.5 rounded-full bg-green-400 animate-pulse"></span>
                    <span>Disponible</span>
                  </Badge>
                  <Badge className="mt-2 mb-2 px-3 py-1.5 inline-flex items-center justify-center gap-2 bg-blue-50 text-blue-700">
                    <div className="p-[2px]">
                      <Globe className="h-3.5 w-3.5" />
                    </div>
                    <span className="text-xs font-medium">
                      Atención online en Chile
                    </span>
                  </Badge>
                </div>
                <div className="flex-1 md:w-3/4">
                  <div className="flex flex-wrap items-center gap-2 mb-2">
                    <h1 className="text-2xl font-bold text-gray-900">
                      {lawyer.first_name} {lawyer.last_name}
                    </h1>
                    {lawyer.pjud_verified && (
                      <Badge variant="secondary" className="bg-blue-50 text-blue-700 flex items-center gap-1">
                        <div className="p-[2px]">
                          <ShieldCheck className="h-3.5 w-3.5" />
                        </div>
                        <span className="text-xs font-medium">
                          Verificado PJUD
                        </span>
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 mb-3">
                    {lawyer.specialties?.map((specialty, index) => (
                      <Badge key={index} variant="secondary">
                        {specialty}
                      </Badge>
                    ))}
                  </div>
                  {lawyer.bio && (
                    <p className="text-gray-600 mb-4 line-clamp-2">{lawyer.bio}</p>
                  )}
                  {/* Testimonial social proof */}
                  <BookingTestimonial specialties={lawyer.specialties} reviewCount={lawyer.review_count} />

                </div>
              </div>
            </CardContent>
          </Card>

          {/* Booking Form */}
          <Card>
            <CardHeader>
              <CardTitle>Habla con un abogado verificado hoy</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              {/* Duration Selection */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Duración:
                </label>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <button
                    onClick={() => setDuration(60)}
                    className={`p-4 border-2 rounded-lg transition-all ${duration === 60
                      ? 'border-green-900 bg-green-50'
                      : 'border-gray-200 hover:border-gray-300'
                      }`}
                  >
                    <div className="flex items-center justify-center gap-2">
                      <Clock className="h-5 w-5" />
                      <span className="font-medium">60 minutos</span>
                    </div>
                    <div className="font-bold text-green-900 mt-1">
                      ${getClientPriceForDuration(60).toLocaleString('es-CL')}
                    </div>
                    <span className="text-green-900 text-xs">Ideal para resolver una duda puntual</span>
                  </button>
                  <button
                    onClick={() => setDuration(90)}
                    className={`p-4 border-2 rounded-lg transition-all ${duration === 90
                      ? 'border-green-900 bg-green-50'
                      : 'border-gray-200 hover:border-gray-300'
                      }`}
                  >
                    <div className="flex items-center justify-center gap-2">
                      <Clock className="h-5 w-5" />
                      <span className="font-medium">90 minutos</span>
                    </div>
                    <div className="font-bold text-green-900 mt-1">
                      ${getClientPriceForDuration(90).toLocaleString('es-CL')}
                    </div>
                    <span className="text-green-900 text-xs">Ideal si necesitas revisar documentos</span>
                  </button>
                  <button
                    onClick={() => setDuration(120)}
                    className={`p-4 border-2 rounded-lg transition-all ${duration === 120
                      ? 'border-green-900 bg-green-50'
                      : 'border-gray-200 hover:border-gray-300'
                      }`}
                  >
                    <div className="flex items-center justify-center gap-2">
                      <Clock className="h-5 w-5" />
                      <span className="font-medium">120 minutos</span>
                    </div>
                    <div className="font-bold text-green-900 mt-1">
                      ${getClientPriceForDuration(120).toLocaleString('es-CL')}
                    </div>
                    <span className="text-green-900 text-xs">Ideal para casos complejos</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Date Selection */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Selecciona una fecha:
                  </label>
                  <div className="grid grid-cols-3 gap-2 max-h-96 overflow-y-auto pr-2">
                    {availableDates.map((date) => (
                      <button
                        key={date.toISOString()}
                        onClick={() => handleDateSelect(date)}
                        className={`p-3 border-2 rounded-lg transition-all text-center ${selectedDate?.toDateString() === date.toDateString()
                          ? 'border-green-900 bg-green-50'
                          : 'border-gray-200 hover:border-gray-300'
                          }`}
                      >
                        <div className="text-xs text-gray-500">
                          {format(date, 'EEE', { locale: es })}
                        </div>
                        <div className="text-lg font-semibold">
                          {format(date, 'd', { locale: es })}
                        </div>
                        <div className="text-xs text-gray-500">
                          {format(date, 'MMM', { locale: es })}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Time Selection */}
                <div ref={timeSelectionRef}>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Selecciona un horario:
                  </label>
                  {selectedDate ? (
                    <>
                      {isLoadingSlots && availableSlots.length === 0 ? (
                        <div className="flex justify-center py-8">
                          <Loader2 className="animate-spin h-8 w-8 text-gray-900" />
                        </div>
                      ) : slotsError ? (
                        <div className="flex flex-col items-center justify-center py-8 px-4 border-2 border-dashed border-gray-200 rounded-lg text-gray-500 bg-gray-50">
                          <AlertTriangle className="h-8 w-8 mb-2 opacity-50" />
                          <p className="font-medium text-center">No pudimos cargar la disponibilidad</p>
                          <p className="text-xs text-center mt-1">Intenta de nuevo para ver las horas reales</p>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="mt-3"
                            onClick={() => { setSlotsError(false); setSlotsRetryKey((k) => k + 1); }}
                          >
                            Reintentar
                          </Button>
                        </div>
                      ) : availableSlots.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-8 px-4 border-2 border-dashed border-gray-200 rounded-lg text-gray-500 bg-gray-50">
                          <Clock className="h-8 w-8 mb-2 opacity-50" />
                          <p className="font-medium text-center">No hay horas disponibles</p>
                          <p className="text-xs text-center mt-1">Intenta seleccionando otra fecha</p>
                        </div>
                      ) : (
                        <div className={`grid grid-cols-2 gap-2 max-h-96 overflow-y-auto pr-2 ${isLoadingSlots ? 'opacity-50 pointer-events-none' : ''}`}>
                          {availableSlots.map((slot) => (
                            <button
                              key={slot.time}
                              onClick={() => handleTimeSelect(slot.time)}
                              disabled={!slot.available || isLoadingSlots}
                              className={`p-3 border-2 rounded-lg transition-all ${selectedTime === slot.time
                                ? 'border-green-900 bg-green-50'
                                : slot.available
                                  ? 'border-gray-200 hover:border-gray-300'
                                  : 'border-gray-100 bg-gray-50 text-gray-400 cursor-not-allowed'
                                }`}
                            >
                              {slot.time}
                            </button>
                          ))}
                        </div>
                      )}
                      <p className="text-sm font-medium text-gray-700 mt-4">Reservaremos este horario durante los próximos 15 minutos mientras completas el pago</p>
                    </>
                  ) : (
                    <div className="h-64 flex flex-col items-center justify-center border-2 border-dashed border-gray-200 rounded-lg text-gray-400 text-sm bg-gray-50">
                      <Calendar className="h-8 w-8 mb-2 opacity-50" />
                      <span>Selecciona una fecha primero</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Summary and Continue */}
              {selectedDate && selectedTime && (
                <div ref={summaryRef} className="border-t pt-6">
                  <div className="bg-gray-50 rounded-lg p-4 space-y-2 mb-4">
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">Fecha:</span>
                      <span className="font-medium">
                        {format(selectedDate, "d 'de' MMMM yyyy", { locale: es })}
                      </span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">Hora:</span>
                      <span className="font-medium">{selectedTime}</span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-600">Duración:</span>
                      <span className="font-medium">{duration} minutos</span>
                    </div>
                    <div className="flex justify-between text-lg font-bold border-t pt-2 mt-2">
                      <span>Total a pagar:</span>
                      <span className="text-green-900">${totalPrice.toLocaleString('es-CL')}</span>
                    </div>
                    {/* <p className="text-xs text-gray-500 text-right">Incluye recargo de plataforma por pago online. Sin cargos ocultos.</p> */}
                  </div>
                </div>
              )}

              {/* Testimonial social proof */}
              {/* <BookingTestimonial specialties={lawyer.specialties} /> */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div className="bg-blue-50 border border-blue-100 rounded-lg p-4">
                  <h3 className="font-medium text-blue-900 mb-3">
                    ¿Qué incluye esta consulta?
                  </h3>

                  <ul className="space-y-2 text-sm text-blue-700">
                    <li>✓ El abogado analizará tu situación</li>
                    <li>✓ Resolverá tus dudas legales</li>
                    <li>✓ Te explicará las alternativas disponibles</li>
                    <li>✓ Recibirás orientación para los próximos pasos</li>
                  </ul>
                </div>
                <div className="border border-gray-100 rounded-lg p-4">
                  <ul className="flex flex-col space-y-2 items-start">
                    <li>
                      <span className="text-green-600 mr-1">✓</span>
                      <span className="text-sm font-bold text-gray-700">Reserva confirmada inmediatamente</span>
                    </li>
                    <li>
                      <span className="text-green-600 mr-1">✓</span>
                      <span className="text-sm font-bold text-gray-700">Videollamada privada</span>
                    </li>
                    <li>
                      <span className="text-green-600 mr-1">✓</span>
                      <span className="text-sm font-bold text-gray-700">Abogado verificado por el Poder Judicial</span>
                    </li>
                    <li>
                      <span className="text-green-600 mr-1">✓</span>
                      <span className="text-sm font-bold text-gray-700">Recibirás el enlace apenas se confirme el pago</span>
                    </li>
                    
                  </ul>
                  <span className="text-xs text-gray-600 mt-2 block">Recibirás los datos de acceso a tu consulta una vez confirmado el pago.</span>
                </div>
              </div>

              <Button
                onClick={handleContinue}
                className="w-full bg-gray-900 hover:bg-green-900 text-sm h-11 py-5"
                disabled={isProcessingPayment || !selectedDate || !selectedTime}
              >
                {isProcessingPayment ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Redirigiendo...
                  </>
                ) : (
                  buttonText
                )}
              </Button>
            </CardContent>
          </Card>
          <PaymentMethods className="mt-0" />
        </div>
        

        {/* Pre-checkout Modal */}
        {showPreCheckout && selectedDate && selectedTime && (() => {
          const articleSlugForCheckout = searchParams.get('article_slug') || resolveStoredArticleSlug(window.location.pathname, window.location.search) || undefined;
          return (
          <PreCheckoutModal
            isOpen={showPreCheckout}
            onClose={() => setShowPreCheckout(false)}
            checkoutData={{
              type: 'appointment',
              lawyer_id: lawyer.user_id,
              lawyer_name: `${lawyer.first_name} ${lawyer.last_name}`,
              scheduled_date: format(selectedDate, 'yyyy-MM-dd'),
              scheduled_time: selectedTime,
              duration,
              price: totalPrice,
              lawyer_photo: lawyer.avatar_url || undefined,
              specialties: lawyer.specialties,
              pjud_verified: lawyer.pjud_verified,
              review_count: lawyer.review_count || 0,
              experiment_variant: variant,
              article_slug: articleSlugForCheckout,
            } as any}
            onSlotTaken={() => {
              setShowPreCheckout(false);
              setSelectedTime(null);
              setSlotsError(false);
              setSlotsRetryKey((k) => k + 1);
            }}
          />
          );
        })()}
      </div>
    </div>
  );
}
