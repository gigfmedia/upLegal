import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { CheckCircle, ChevronRight } from 'lucide-react';
import { useInView } from 'react-intersection-observer';
import { resolveBlogCtaDestination } from './blogCtaDestinations';
import { persistArticleSlug } from '@/lib/bookingAttribution';
import { track } from '@/lib/track';
import { resolveLegalContext } from '@/data/legalClusters';

interface InArticleCTAProps {
  category?: string;
  message?: string;
  buttonText?: string;
  title?: string;
  targetUrl?: string;
  priceNote?: string;
  badges?: string[];
}

const InArticleCTA: React.FC<InArticleCTAProps> = ({
  category = "Derecho Laboral",
  message,
  buttonText,
  title,
  targetUrl,
  priceNote,
  badges,
}) => {
  const DEFAULT_TITLE = "¿Necesitas resolver tu situación?";
  const DEFAULT_MESSAGE = "Un abogado puede analizar tu caso y orientarte sobre las alternativas disponibles.";
  const DEFAULT_BUTTON = "Consultar con un abogado";
  const DEFAULT_BADGES = ["Agenda según disponibilidad", "Consulta online", "60 minutos", "Precio fijo"];
  const activeBadges = badges ?? DEFAULT_BADGES;
  const resolvedTarget = (() => {
    if (typeof window === 'undefined') {
      return resolveBlogCtaDestination({ category, targetUrl });
    }
    const slug = window.location.pathname.split('/').pop() || '';
    return resolveBlogCtaDestination({ slug, category, targetUrl });
  })();

  const { ref, inView } = useInView({
    triggerOnce: true,
    threshold: 0.5,
  });

  useEffect(() => {
    if (inView) {
      if (typeof window !== 'undefined' && window.gtag) {
        const pagePath = window.location.pathname;
        const articleSlug = pagePath.split('/').pop() || '';
        const legalContext = resolveLegalContext(articleSlug, category);
        window.gtag('event', 'blog_inline_cta_shown', {
          specialty: category,
          category,
          cluster: legalContext.cluster,
          segment: legalContext.segment.id,
          article_slug: articleSlug,
          page_path: pagePath,
          cta_position: 'in_article',
          cta_type: 'in_article',
          destination: resolvedTarget,
        });
      }
    }
  }, [inView, category, resolvedTarget]);

  const handleCTA = () => {
    sessionStorage.setItem('has_commercial_intent', 'true');
    const pagePath = window.location.pathname;
    const articleSlug = pagePath.split('/').pop() || '';
    persistArticleSlug(articleSlug, resolvedTarget, pagePath);
    const legalContext = resolveLegalContext(articleSlug, category);
    track.commercialCTAClicked({
      specialty: category,
      legal_category: category,
      cluster: legalContext.cluster,
      segment: legalContext.segment.id,
      article_slug: articleSlug,
      page_path: pagePath + window.location.search,
      cta_location: 'in_article',
      cta_type: 'in_article',
      destination: resolvedTarget,
    });
  };

  const getButtonText = () => {
    if (buttonText) return buttonText;
    return DEFAULT_BUTTON;
  };

  return (
    <div ref={ref} className="my-10 p-8 border border-gray-200 bg-cream-900 rounded-2xl text-center shadow-sm">
      <h3 className="text-2xl font-bold font-serif text-green-900 mb-2">{title || DEFAULT_TITLE}</h3>
      <p className="text-green-900 mb-4">
        {message || DEFAULT_MESSAGE}
      </p>

      <div className="flex flex-wrap gap-x-6 gap-y-2 mb-5 justify-center">
        {activeBadges.map((badge) => (
          <span key={badge} className="flex items-center gap-1.5 text-sm text-green-900">
            <span className="text-green-600 font-bold">✓</span> {badge}
          </span>
        ))}
      </div>

      {priceNote && (
        <p className="text-sm text-green-900 font-medium mb-5">{priceNote}</p>
      )}

      <Link to={resolvedTarget} onClick={handleCTA} className="inline-block w-full sm:w-auto">
        <Button
          className="bg-green-900 hover:bg-green-700 text-white px-8 h-12 rounded-lg transition-all shadow-md active:scale-95 w-full sm:w-auto font-bold text-base"
        >
          {getButtonText()} →
        </Button>
      </Link>
    </div>
  );
};

export default InArticleCTA;
