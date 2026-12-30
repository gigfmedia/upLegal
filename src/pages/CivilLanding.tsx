import { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { Helmet } from 'react-helmet-async';
import { ArrowRight, CheckCircle2 } from "lucide-react";

import Header from "@/components/Header";
import { LawyerCard, type Lawyer } from "@/components/LawyerCard";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { AuthModal } from "@/components/AuthModal";

const CIVIL_TOPICS = [
  { label: "Desalojo y arriendo", to: "/blog/como-desalojar-a-un-familiar-de-mi-casa-chile-2026" },
  { label: "Garantía de arriendo", to: "/blog/no-devuelven-garantia-arriendo-chile-2026" },
  { label: "Pagaré y juicio ejecutivo", to: "/blog/pagare-chile-2026" },
  { label: "Herencia y posesión efectiva", to: "/blog/herencia-posesion-efectiva-chile-2026" },
  { label: "Incumplimiento de contrato", to: "/blog/incumplimiento-contrato-servicios-chile-2026" },
];

const CivilLanding = () => {
  const [lawyers, setLawyers] = useState<Lawyer[]>([]);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const { user } = useAuth();
  const cardsRef = useRef<HTMLDivElement>(null);

  const scrollToCards = () => {
    if (typeof window !== 'undefined' && window.gtag) {
      window.gtag('event', 'click_cta_hero_civil');
    }
    cardsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  useEffect(() => {
    if (typeof window !== 'undefined' && window.gtag) {
      window.gtag('event', 'view_civil_landing');
    }
  }, []);

  useEffect(() => {
    const fetchLawyers = async () => {
      setIsLoading(true);
      try {
        const { searchLawyers } = await import('@/pages/api/search-lawyers');
        const response = await searchLawyers({
          specialty: "Derecho Civil",
          page: 1,
          pageSize: 15,
          orderBy: 'review_count',
          orderDirection: 'desc'
        });

        if (response?.error) {
          setLoadError(response.error);
          setLawyers([]);
          return;
        }
        setLoadError(null);
        const results = response?.lawyers || [];

        const completeResults = results.filter((lawyer) => {
          return Boolean(
            lawyer.hourly_rate_clp > 0 &&
            lawyer.bio && lawyer.bio.trim() !== '' &&
            lawyer.specialties && lawyer.specialties.length > 0 &&
            lawyer.location && lawyer.location.trim() !== ''
          );
        });

        completeResults.sort((a, b) => (b.review_count || 0) - (a.review_count || 0));
        setLawyers(
          completeResults.slice(0, 9).map((lawyer) => ({
            id: lawyer.id,
            user_id: lawyer.user_id,
            name: `${lawyer.first_name || ''} ${lawyer.last_name || ''}`.trim() || 'Abogado',
            display_name: lawyer.display_name,
            first_name: lawyer.first_name,
            last_name: lawyer.last_name,
            specialties: lawyer.specialties,
            rating: Number(lawyer.rating) || 0,
            reviews: lawyer.review_count || 0,
            location: lawyer.location,
            cases: Number(lawyer.cases) || 0,
            hourlyRate: lawyer.hourly_rate_clp,
            consultationPrice: Math.round(lawyer.hourly_rate_clp * 0.5),
            image: lawyer.avatar_url || '',
            bio: lawyer.bio || '',
            verified: Boolean(lawyer.verified ?? lawyer.pjud_verified),
            pjud_verified: lawyer.pjud_verified,
            availability: {
              availableToday: false,
              availableThisWeek: false,
              quickResponse: false,
              emergencyConsultations: false,
            },
            experience_years: lawyer.experience_years,
            review_count: lawyer.review_count,
          }))
        );
      } catch (error) {
        console.error("Error fetching civil lawyers:", error);
        setLoadError('No pudimos cargar los abogados civiles. Intenta nuevamente.');
      } finally {
        setIsLoading(false);
      }
    };

    fetchLawyers();
  }, [reloadToken]);

  const pjudVerifiedCount = lawyers.filter((lawyer) => lawyer.pjud_verified).length;

  const faqs = [
    {
      question: "¿Qué casos atiende un abogado civil?",
      answer: "Un abogado civil puede revisar contratos, cobro de deudas, pagarés y juicios ejecutivos, herencias y posesión efectiva, responsabilidad civil, negligencia médica y conflictos de arriendo o propiedad. La estrategia depende de los documentos y plazos de tu caso."
    },
    {
      question: "¿Puedo agendar una consulta si no tengo todos los documentos?",
      answer: "Sí. Puedes contar tu situación y los antecedentes que tengas disponibles. En la consulta el abogado te indicará qué documentos conviene reunir y qué alternativas existen."
    },
    {
      question: "¿Los abogados de esta página son especialistas en arriendo?",
      answer: "Los perfiles publicados declaran especialidad en Derecho Civil y pueden atender consultas de arriendo y propiedad. Actualmente no hay perfiles publicados con especialidad exclusiva en Derecho Inmobiliario; revisa la especialidad declarada de cada abogado antes de reservar."
    },
    {
      question: "¿Cómo funciona la consulta online y el pago?",
      answer: "Eliges un abogado, revisas su tarifa y reservas una consulta online de 60 minutos. El precio final se muestra al reservar e incluye el recargo de la plataforma. El pago se procesa mediante Mercado Pago."
    }
  ];

  return (
    <div className="min-h-screen bg-white pt-[104px]">
      <Helmet>
        <title>Abogado Civil en Chile | Deudas, Contratos y Arriendo | LegalUp</title>
        <meta name="description" content="Encuentra abogados en Derecho Civil para deudas, pagarés, contratos, herencias y conflictos de arriendo. Revisa su verificación y especialidad, y agenda online." />
        <link rel="canonical" href="https://legalup.cl/abogado-civil" />
        <script type="application/ld+json">
          {JSON.stringify({
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "LegalService",
                "name": "Abogado Civil en Chile",
                "description": "Abogados en Derecho Civil para deudas, contratos, herencias y conflictos de arriendo.",
                "url": "https://legalup.cl/abogado-civil",
                "areaServed": "CL",
                "provider": { "@type": "Organization", "name": "LegalUp", "url": "https://legalup.cl" }
              },
              {
                "@type": "FAQPage",
                "mainEntity": faqs.map((faq) => ({
                  "@type": "Question",
                  "name": faq.question,
                  "acceptedAnswer": { "@type": "Answer", "text": faq.answer }
                }))
              }
            ]
          })}
        </script>
      </Helmet>

      <Header onAuthClick={() => setShowAuthModal(true)} />

      <div className="bg-white">
        <div className="px-3 pt-3 sm:px-6 sm:pt-6">
          <div className="overflow-hidden rounded-[28px] bg-cream-900 pt-20 pb-16 sm:rounded-[40px] lg:pt-32 lg:pb-24">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
              <div className="flex flex-col items-center text-center mx-auto">
                <span className="border border-gray-900 bg-gray-900 rounded-full p-1 text-sm text-white mb-8 max-w-3xl mx-auto w-fit px-2 mt-4 flex items-center gap-2">
                  Derecho Civil
                </span>
                <h1 className="text-4xl md:text-5xl font-bold font-serif text-green-900 mb-6 leading-tight">
                  Encuentra un abogado civil en Chile
                </h1>
                <p className="text-m sm:text-xl text-green-900 mb-8 max-w-3xl mx-auto">
                  Deudas, pagarés, contratos, herencias y conflictos de arriendo o propiedad. Compara perfiles con especialidad declarada, revisa su verificación y tarifa, y agenda una consulta online.
                </p>
                <p className="text-sm font-semibold text-green-900 mb-12">Consulta online de 60 minutos · Precio y disponibilidad visibles al reservar</p>
                <div className="flex flex-col items-center gap-3 mb-4">
                  <Button
                    size="lg"
                    className="bg-gray-900 hover:bg-green-900 text-white h-14 px-8 mb-4 text-lg font-semibold w-full sm:w-auto shadow-lg hover:shadow-xl transition-all"
                    onClick={scrollToCards}
                  >
                    Ver abogados civiles
                    <ArrowRight className="ml-2 h-5 w-5" />
                  </Button>
                  <p className="text-sm text-gray-500 font-medium flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-green-500" />
                    {pjudVerifiedCount > 0 ? `${pjudVerifiedCount} abogados verificados por el PJUD` : 'Perfiles con especialidad declarada en Derecho Civil'}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <section className="bg-white">
        <div className="px-3 py-3 sm:px-6 sm:py-6">
          <div ref={cardsRef} className="overflow-hidden rounded-[28px] bg-muted sm:rounded-[40px] scroll-mt-20">
            <div className="max-w-7xl mx-auto py-16 sm:py-24 px-4 sm:px-6">
              <div className="mb-12 text-center">
                <h2 className="text-3xl font-bold text-gray-900 mb-4">Abogados en Derecho Civil</h2>
                <p className="text-gray-600 max-w-2xl mx-auto">
                  Perfiles con especialidad declarada en Derecho Civil. No hay abogados con especialidad exclusiva en Derecho Inmobiliario publicados actualmente.
                </p>
              </div>

              {isLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                  {[1, 2, 3, 4, 5, 6].map((i) => (
                    <div key={i} className="bg-gray-50 rounded-2xl h-96 animate-pulse border border-gray-100" />
                  ))}
                </div>
              ) : loadError ? (
                <div className="text-center">
                  <p className="text-gray-600 mb-4">{loadError}</p>
                  <Button onClick={() => setReloadToken((value) => value + 1)}>Reintentar</Button>
                </div>
              ) : lawyers.length === 0 ? (
                <p className="text-center text-gray-600">Por ahora no hay abogados civiles publicados. Revisa la búsqueda general para ver otros perfiles.</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                  {lawyers.map((lawyer) => (
                    <LawyerCard
                      key={lawyer.id}
                      lawyer={lawyer}
                      user={user}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="py-16 sm:py-20 bg-white">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl font-bold text-gray-900 mb-6">¿Qué problema civil necesitas revisar?</h2>
          <p className="text-gray-600 mb-8">
            Muchos conflictos civiles tienen plazos y requisitos probatorios que conviene revisar con anticipación. Estas guías explican el proceso y te ayudan a preparar tu consulta.
          </p>
          <div className="flex flex-wrap gap-3">
            {CIVIL_TOPICS.map((topic) => (
              <Link
                key={topic.to}
                to={topic.to}
                className="inline-flex items-center gap-1.5 rounded-full border border-green-200 bg-green-50 px-4 py-2 text-sm font-medium text-green-900 hover:bg-green-100"
              >
                {topic.label}
                <ArrowRight className="h-4 w-4" />
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="py-16 bg-gray-50">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl font-bold text-gray-900 mb-8 text-center">Preguntas frecuentes</h2>
          <div className="space-y-4">
            {faqs.map((faq) => (
              <div key={faq.question} className="rounded-2xl border border-gray-200 bg-white p-6">
                <h3 className="text-lg font-bold text-gray-900 mb-2">{faq.question}</h3>
                <p className="text-gray-600 leading-relaxed">{faq.answer}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="bg-white">
        <div className="px-3 py-3 sm:px-6 sm:py-6">
          <div className="overflow-hidden rounded-[28px] bg-green-900 text-white sm:rounded-[40px] scroll-mt-20">
            <div className="max-w-4xl mx-auto py-16 sm:py-24 px-4 sm:px-6 lg:px-8 text-center">
              <h2 className="text-3xl font-bold font-serif text-green-600 mb-6">
                ¿Necesitas revisar un caso civil?
              </h2>
              <p className="text-xl text-white mb-10">
                Compara abogados verificados, revisa su especialidad y agenda una consulta según disponibilidad.
              </p>
              <Button
                size="lg"
                className="bg-white text-green-900 hover:bg-gray-100 h-14 px-10 text-lg font-bold shadow-lg hover:shadow-xl transition-all"
                onClick={scrollToCards}
              >
                Ver abogados civiles
              </Button>
            </div>
          </div>
        </div>
      </section>

      <AuthModal
        isOpen={showAuthModal}
        onClose={() => setShowAuthModal(false)}
        mode={authMode}
        onModeChange={setAuthMode}
      />
    </div>
  );
};

export default CivilLanding;
