import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { getRelatedArticleLinks, type LegalContext } from '@/data/legalClusters';

interface BlogClusterLinksProps {
  context: LegalContext;
  currentSlug: string;
}

export function BlogClusterLinks({ context, currentSlug }: BlogClusterLinksProps) {
  const related = getRelatedArticleLinks(context.relatedSlugs, currentSlug);
  const landingLabel =
    context.audience === 'arriendo'
      ? 'Ver abogados para arriendo'
      : context.audience === 'familia'
        ? 'Ver abogados de familia'
        : context.audience === 'penal'
          ? 'Ver abogados penalistas'
          : 'Ver abogados civiles';

  if (!context.cluster && related.length === 0) return null;

  return (
    <div className="mt-6 rounded-xl border border-gray-200 bg-gray-50 p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-gray-900">Guías relacionadas</p>
          {related.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
              {related.map((link) => (
                <li key={link.slug}>
                  <Link to={`/blog/${link.slug}`} className="text-green-800 hover:underline">
                    {link.title}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
        {context.landingPath && (
          <Link
            to={context.landingPath}
            className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-green-900 hover:underline"
          >
            {landingLabel}
            <ArrowRight className="h-4 w-4" />
          </Link>
        )}
      </div>
    </div>
  );
}

export default BlogClusterLinks;
