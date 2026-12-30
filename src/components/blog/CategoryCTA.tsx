import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import type { BlogTopic } from './blogConversionConfig';
import { resolveBlogCtaDestination } from './blogCtaDestinations';
import { track } from '@/lib/track';
import { clusterFromCtaCategory, resolveLegalContext } from '@/data/legalClusters';

interface CategoryCTAProps {
  category: 'laboral' | 'arriendo' | 'familia' | 'penal' | 'consumidor' | 'civil';
  topic?: BlogTopic;
}

const CategoryCTA: React.FC<CategoryCTAProps> = ({ category, topic }) => {
  const familyLanding = resolveBlogCtaDestination({ category: 'Derecho de Familia' });
  const content = {
    laboral: {
      title: '¿Necesitas ayuda con un tema laboral?',
      description: 'Un abogado laboral puede revisar tu caso, calcular indemnizaciones y ayudarte a demandar dentro del plazo legal.',
      link: '/abogado-laboral',
      linkText: 'Revisar mi caso con un abogado',
    },
    arriendo: {
      title: '¿Tienes problemas con un arriendo o desalojo?',
      description: 'Protege tu propiedad o tus derechos como arrendatario con la ayuda de abogados que atienden casos de arriendo y propiedad.',
      link: '/abogado-arriendo',
      linkText: 'Revisar mi caso con un abogado',
    },
    familia: {
      title: '¿Necesitas ayuda con tu caso familiar?',
      description: 'Compara abogados especializados en derecho de familia y agenda una consulta online.',
      link: familyLanding,
      linkText: 'Revisar mi caso con un abogado',
    },
    penal: {
      title: '¿Enfrentas una situación penal?',
      description: 'Cada minuto cuenta. Obtén una defensa técnica sólida o recibe asesoría para interponer querellas criminales.',
      link: '/abogado-penal',
      linkText: 'Revisar mi caso con un abogado',
    },
    consumidor: {
      title: '¿Tienes un problema como consumidor?',
      description: 'Un abogado especializado en derecho del consumidor puede ayudarte a presentar reclamos, exigir garantías y defender tus derechos.',
      link: '/search?specialty=Derecho%20de%20Consumidor',
      linkText: 'Revisar mi caso con un abogado',
    },
    civil: {
      title: '¿Tienes un pagaré, una deuda o un juicio ejecutivo?',
      description: 'Un abogado civil puede revisar tu caso, explicar tus opciones legales y ayudarte a defender tus derechos o recuperar lo que te deben.',
      link: '/abogado-civil',
      linkText: 'Revisar mi caso con un abogado',
    },
  };

  const topicOverrides: Partial<Record<BlogTopic, { description: string; link: string; linkText: string }>> = {
    divorcio: {
      description: 'Compara abogados especializados en divorcio unilateral y mutuo acuerdo, y agenda una consulta online.',
      link: '/abogado-divorcio-unilateral',
      linkText: 'Revisar mi caso con un abogado',
    },
    pension: {
      description: 'Un abogado de familia puede ayudarte a demandar, aumentar, rebajar o cobrar pensiones de alimentos.',
      link: '/abogado-pension-alimentos',
      linkText: 'Revisar mi caso con un abogado',
    },
    finiquito: {
      description: 'Revisa tu finiquito con un abogado laboral antes de firmar y asegúrate de cobrar todo lo que te corresponde.',
      link: '/abogado-finiquito',
      linkText: 'Revisar mi finiquito con un abogado',
    },
    despido: {
      description: 'Evalúa si tu despido fue legal y qué indemnizaciones te corresponden con un abogado laboral verificado.',
      link: '/abogado-despido-injustificado',
      linkText: 'Revisar mi caso con un abogado',
    },
    arriendo: {
      description: 'Encuentra abogados especializados en contratos, desalojos, cobro de rentas y la ley Devuélveme mi Casa.',
      link: '/abogado-arriendo',
      linkText: 'Revisar mi caso con un abogado',
    },
    penal: {
      description: 'Encuentra abogados penalistas verificados para defensa o querella criminal.',
      link: '/abogado-penal',
      linkText: 'Revisar mi caso con un abogado',
    },
    familia: {
      description: 'Compara abogados especializados en cuidado personal, visitas, mediación y conflictos familiares.',
      link: familyLanding,
      linkText: 'Revisar mi caso con un abogado',
    },
  };

  const base = content[category];
  if (!base) return null;

  const override = topic ? topicOverrides[topic] : undefined;
  const activeContent = override ? { ...base, ...override } : base;

  const handleClick = () => {
    try {
      const pagePath = window.location.pathname;
      const articleSlug = pagePath.split('/').pop() || '';
      const legalContext = resolveLegalContext(articleSlug, category);
      track.commercialCTAClicked({
        article_slug: articleSlug,
        page_path: pagePath + window.location.search,
        legal_category: category,
        specialty: category,
        cluster: clusterFromCtaCategory(category),
        segment: legalContext.segment.id,
        destination: activeContent.link,
        cta_type: 'category',
        cta_location: 'category_cta',
      });
    } catch { /* tracking best-effort */ }
  };

  return (
    <div className="bg-green-50 border border-green-200 rounded-2xl p-8 mt-12 mb-4 shadow-sm">
      <div className="flex flex-col gap-6">
        <div className="flex-1 text-center md:text-left">
          <h3 className="text-xl font-bold text-green-900 mb-2">{activeContent.title}</h3>
          <p className="text-green-900 mb-6 leading-relaxed">{activeContent.description}</p>
          <Link
            to={activeContent.link}
            onClick={handleClick}
            className="inline-flex items-center gap-2 bg-gray-900 text-white px-8 py-3 rounded-md font-bold hover:bg-green-900 transition-all group"
          >
            {activeContent.linkText}
            <ArrowRight className="h-5 w-5 group-hover:translate-x-1 transition-transform" />
          </Link>
        </div>
      </div>
    </div>
  );
};

export default CategoryCTA;
