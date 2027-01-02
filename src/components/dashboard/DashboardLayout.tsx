import { useState, useEffect, Suspense } from 'react';
import { Link, useLocation, useNavigate, Outlet } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { 
  Activity, 
  Briefcase,
  Calendar, 
  FileText, 
  Settings, 
  User, 
  CreditCard,
  MessageSquare,
  MessageCircle,
  Menu,
  X,
  TrendingUp,
  LogOut,
  Heart,
  Sparkles,
  Scale,
  Bell,
  Loader2,
  Inbox,
  Users,
  Plug,
  Receipt,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext/clean/useAuth';
import { supabase } from '@/lib/supabaseClient';
import Header from '@/components/Header';
import { GlobalSearch } from '@/components/lawyer/GlobalSearch';
import { useLegacyAICompat } from '@/hooks/useLegacyAICompat';
import { useProSubscription } from '@/hooks/useProSubscription';
import { useNotifications } from '@/contexts/NotificationContext';

type NavItem = {
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  exact?: boolean;
  badge?: boolean;
  highlightIcon?: boolean;
  aiBadge?: boolean;
};

type UserRole = 'lawyer' | 'client' | undefined;

function DashboardLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout, isLoading } = useAuth();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [userRole, setUserRole] = useState<UserRole>('client');
  const [showServicesBadge, setShowServicesBadge] = useState(false);
  const [navCounts, setNavCounts] = useState<Record<string, number>>({});
  // 4.59C.1: unread notification count from canonical source (same query as
  // the header bell). No badge until resolved; errors resolve to no badge.
  const { unreadCount: notifUnread, isLoading: notifLoading } = useNotifications();
  const notifBadgeFor = (href: string): number | null => {
    if (notifLoading) return null;
    if (
      href !== '/lawyer/notificaciones' &&
      href !== '/dashboard/notificaciones' &&
      href !== '/admin/notifications'
    ) {
      return null;
    }
    return notifUnread > 0 ? notifUnread : null;
  };
  // 4.34H: standalone /lawyer/ai retired from normal navigation. A narrow
  // compatibility entry remains ONLY for owners of orphan legacy workspaces
  // (no linked Case); linked history is reachable canonically via Cases.
  const { data: legacyAICompat } = useLegacyAICompat();
  const { hasProAccess } = useProSubscription();
  const showOrphanAIHistory = legacyAICompat?.hasUnlinkedWorkspaces ?? false;
  
  // Get user role safely.
  // Fuente de verdad: el perfil persistido (profiles.role, fresco vía
  // contexto). La ruta solo desempata sin perfil (p. ej. arranque), y
  // user_metadata/user quedan como último fallback de presentación —
  // nunca como autoridad. Así, páginas compartidas como
  // /dashboard/payment-settings muestran el sidebar que corresponde al
  // usuario real, no el de la ruta que las contiene.
  const getUserRole = (): UserRole => {
    const profileRole = (user as any)?.profile?.role as string | undefined;
    if (profileRole === 'lawyer' || profileRole === 'client') return profileRole;
    if (location.pathname.startsWith('/lawyer')) {
      return 'lawyer';
    }
    if (user?.user_metadata?.role) {
      return user.user_metadata.role as UserRole;
    }
    if (user?.role) {
      return user.role as UserRole;
    }
    return 'client';
  };

  // Update user role when location or user changes
  useEffect(() => {
    setUserRole(getUserRole());
  }, [location.pathname, user]);

  // Prefetch del chunk de AICaseDetail en navegación SPA dentro de /lawyer:
  // se descarga en segundo plano al montar el layout, así al entrar a un caso
  // el Suspense interno resuelve al instante (un solo spinner).
  useEffect(() => {
    if (!location.pathname.startsWith('/lawyer')) return;
    void import('@/pages/lawyer/AICaseDetail').catch(() => {});
  }, [location.pathname]);

  // Check if lawyer has services configured
  useEffect(() => {
    const checkServices = async () => {
      if (!user?.id || !location.pathname.startsWith('/lawyer')) return;
      try {
        const { count } = await supabase
          .from('lawyer_services')
          .select('*', { count: 'exact', head: true })
          .eq('lawyer_user_id', user.id);
        
        // Show badge if there are 0 services
        setShowServicesBadge(count === 0);
      } catch {
        // Silently ignore
      }
    };
    checkServices();
  }, [user?.id, location.pathname]);

  // Sidebar counts for lawyer (tenue gray-100 like command k)
  useEffect(() => {
    const fetchCounts = async () => {
      if (!user?.id || !location.pathname.startsWith('/lawyer')) return;
      try {
        const todayStr = new Date().toISOString().slice(0, 10);
        const [
          clientsRes,
          casesRes,
          citasRes,
          requestsBookingsRes,
          requestsQuotesRes,
          jobsRes,
          servicesRes,
        ] = await Promise.all([
          supabase.from('lawyer_clients').select('id', { count: 'exact', head: true }).eq('lawyer_id', user.id),
          supabase.from('lawyer_cases').select('id', { count: 'exact', head: true }).eq('lawyer_id', user.id),
          supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('lawyer_id', user.id).eq('booking_type', 'appointment').neq('status', 'cancelled').gte('scheduled_date', todayStr),
          supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('lawyer_id', user.id).in('status', ['pending', 'pending_payment']),
          supabase.from('service_quote_requests').select('id', { count: 'exact', head: true }).eq('lawyer_id', user.id).eq('status', 'pending'),
          supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('lawyer_id', user.id).eq('booking_type', 'service'),
          supabase.from('lawyer_services').select('id', { count: 'exact', head: true }).eq('lawyer_user_id', user.id),
        ]);
        setNavCounts({
          '/lawyer/clients': clientsRes.count ?? 0,
          '/lawyer/cases': casesRes.count ?? 0,
          '/lawyer/citas': citasRes.count ?? 0,
          '/lawyer/requests': (requestsBookingsRes.count ?? 0) + (requestsQuotesRes.count ?? 0),
          '/lawyer/jobs': jobsRes.count ?? 0,
          '/lawyer/services': servicesRes.count ?? 0,
        });
      } catch {
        // ignore
      }
    };
    fetchCounts();
  }, [user?.id, location.pathname]);

  // Check authentication + onboarding gate for lawyers (respeta >=70% como satisfecho)
  useEffect(() => {
    const checkAuthAndProfile = async () => {
      if (isLoading) return;

      if (!user) {
        // Replace (no push): un redirect de guard no debe ensuciar el
        // historial (atrás volvería a una home fantasma del parpadeo).
        navigate('/', { replace: true });
        return;
      }

      if (!user.id) {
        console.warn('DashboardLayout: user is present but lacks an id; skipping profile check.');
        return;
      }

      // No gatear onboarding ni dashboard/login routes
      const excludedRoutes = [
        '/dashboard/profile/setup',
        '/dashboard/profile',
        '/lawyer/onboarding',
      ];
      if (excludedRoutes.some((route) => location.pathname.startsWith(route))) {
        return;
      }

      // Solo gatear sección /lawyer (SaaS abogado)
      if (!location.pathname.startsWith('/lawyer')) return;

      try {
        const { data: profile } = await supabase
          .from('profiles')
          .select('id, user_id, role, profile_setup_completed, first_name, last_name, display_name, avatar_url, bio, phone, location, specialties, experience_years, hourly_rate_clp, languages, education, university, rut, bar_association_number, meet_link, updated_at')
          .eq('user_id', user.id)
          .maybeSingle();

        const role = (profile as any)?.role || (user as any)?.user_metadata?.role;
        if (role !== 'lawyer') return;

        // Email must be verified — fuente de verdad: user.email_confirmed_at
        if (!user.email_confirmed_at) {
          // No verificado → enviar a onboarding (allí se muestra blocker "verifica tu correo")
          if (location.pathname !== '/lawyer/onboarding') navigate('/lawyer/onboarding', { replace: true });
          return;
        }

        if ((profile as any)?.profile_setup_completed === true) return;

        // Abogado existente con perfil suficientemente completo (>=70% real) → no forzar onboarding
        // Reutiliza el mismo cálculo que useProfile/calculateProfileCompletion (no inventa otro)
        const { calculateProfileCompletion } = await import('@/utils/profileCompletion');
        const { count: servicesCount } = await supabase
          .from('lawyer_services')
          .select('id', { count: 'exact', head: true })
          .eq('lawyer_user_id', user.id);
        const completion = calculateProfileCompletion({ ...(profile as any), servicesCount: servicesCount ?? 0 });
        if (completion >= 70) return;

        if (location.pathname !== '/lawyer/onboarding') navigate('/lawyer/onboarding', { replace: true });
      } catch (error) {
        console.error('Error checking profile:', error);
      }
    };

    checkAuthAndProfile();
  }, [user, isLoading, navigate, location.pathname]);
  
  // Client navigation items
  const clientNavItems: NavItem[] = [
    { href: '/dashboard', icon: Activity, label: 'Resumen' },
    // { href: '/dashboard/consultations', icon: MessageSquare, label: 'Consultas' },
    { href: '/dashboard/appointments', icon: Calendar, label: 'Citas' },
    { href: '/dashboard/notificaciones', icon: Bell, label: 'Notificaciones' },
    { href: '/dashboard/services', icon: FileText, label: 'Servicios' },
    { href: '/dashboard/favorites', icon: Heart, label: 'Favoritos' },
    { href: '/dashboard/payments', icon: CreditCard, label: 'Pagos' },
    // Temporarily hidden: { href: '/dashboard/messages', icon: MessageCircle, label: 'Mensajes' },
    { href: '/dashboard/profile', icon: User, label: 'Perfil' }
  ];

  // Common navigation items
  const commonItems: NavItem[] = [
    { 
      href: '/dashboard/payment-settings', 
      icon: CreditCard, 
      label: 'Configuración de Pagos',
      exact: true 
    }
  ];

  // Get navigation items based on user role
  const getNavItems = (): NavItem[] => {

    if (userRole === 'lawyer') {
      // Check if we're in admin context
      if (currentPath.startsWith('/admin')) {
        return [
          { href: '/admin/dashboard', icon: Activity, label: 'Dashboard' },
          { href: '/admin/analytics', icon: TrendingUp, label: 'Analíticas' },
          { href: '/admin/empresas', icon: Briefcase, label: 'Empresas' },
          { href: '/admin/solicitudes', icon: FileText, label: 'Solicitudes' },
          { href: '/admin/lawyer-profiles', icon: User, label: 'Abogados' },
          { href: '/admin/reviews', icon: MessageSquare, label: 'Reseñas' },
          { href: '/admin/notifications', icon: Activity, label: 'Notificaciones' },
        ];
      }

      return [
        { href: '/lawyer/dashboard', icon: Activity, label: 'Inicio' },
        { href: '/lawyer/requests', icon: Inbox, label: 'Solicitudes' },
        { href: '/lawyer/jobs', icon: Briefcase, label: 'Trabajos' },
        { href: '/lawyer/clients', icon: Users, label: 'Clientes' },
        { href: '/lawyer/cases', icon: Briefcase, label: 'Casos' },
        { href: '/lawyer/citas', icon: Calendar, label: 'Citas' },
        { href: '/lawyer/earnings', icon: TrendingUp, label: 'Ingresos' },
        // 4.34U: Cases is the primary product entry. A narrow neutral
        // "Historial de casos" compatibility entry appears only for orphan
        // legacy workspaces. No AI product branding in normal navigation.
        ...(showOrphanAIHistory
          ? [{ href: '/lawyer/ai', icon: Scale, label: 'Historial de casos', highlightIcon: false, aiBadge: false }]
          : []),
        { href: '/lawyer/profile', icon: User, label: 'Perfil' },
        { href: '/lawyer/services', icon: FileText, label: 'Servicios', badge: showServicesBadge },
        { href: '/lawyer/notificaciones', icon: Bell, label: 'Notificaciones' },
        { href: '/lawyer/plan', icon: Receipt, label: 'Plan y facturación' },
        { href: '/lawyer/integrations', icon: Plug, label: 'Integraciones' },
        ...commonItems
      ];
    }

    return [
      ...clientNavItems,
      ...commonItems
    ];
  };

  const currentPath = location.pathname;
  const navItems = getNavItems();

  // Grouped navigation for lawyer (single flow, no Marketplace/SaaS split)
  type NavSection = { title: string | null; items: NavItem[] };
  const getLawyerSections = (): NavSection[] => {
    const itemsByHref = new Map(navItems.map(i => [i.href, i]));
    const get = (href: string) => itemsByHref.get(href);
    const without = (hrefs: string[]) => navItems.filter(i => !hrefs.includes(i.href));
    // Build sections in desired order
    const inicio = get('/lawyer/dashboard') ? [get('/lawyer/dashboard')!] : [];
    const captacion = ['/lawyer/requests', '/lawyer/jobs'].map(get).filter(Boolean) as NavItem[];
    const gestion = ['/lawyer/clients', '/lawyer/cases', '/lawyer/citas', '/lawyer/earnings'].map(get).filter(Boolean) as NavItem[];
    const herramientas = ['/lawyer/ai'].map(get).filter(Boolean) as NavItem[];
    const perfil = ['/lawyer/profile', '/lawyer/services', '/lawyer/notificaciones'].map(get).filter(Boolean) as NavItem[];
    const cuenta = ['/lawyer/plan', '/lawyer/integrations', '/dashboard/payment-settings'].map(get).filter(Boolean) as NavItem[];
    // Any remaining items (should be none, but keep for safety)
    const accounted = new Set([...inicio, ...captacion, ...gestion, ...herramientas, ...perfil, ...cuenta].map(i => i.href));
    const remaining = navItems.filter(i => !accounted.has(i.href));
    const sections: NavSection[] = [];
    if (inicio.length) sections.push({ title: null, items: inicio });
    if (captacion.length) sections.push({ title: 'CAPTACIÓN', items: captacion });
    if (gestion.length) sections.push({ title: 'GESTIÓN', items: gestion });
    if (herramientas.length) sections.push({ title: 'HERRAMIENTAS', items: herramientas });
    if (perfil.length) sections.push({ title: 'PERFIL', items: perfil });
    if (cuenta.length) sections.push({ title: 'CUENTA', items: cuenta });
    if (remaining.length) sections.push({ title: null, items: remaining });
    return sections;
  };

  const lawyerSections = userRole === 'lawyer' && !currentPath.startsWith('/admin') ? getLawyerSections() : null;

  // Check if a navigation item is active
  const isActive = (href: string, exact: boolean = false): boolean => {
    if (exact) {
      return currentPath === href;
    }
    // Special case for the dashboard/resumen to prevent it from being active on all routes
    if (href === '/dashboard') {
      return currentPath === href;
    }
    return currentPath.startsWith(href);
  };

  // Handle logout
  const handleLogout = async () => {
    try {
      await logout();
      navigate('/');
    } catch (error) {
      console.error('Error during logout:', error);
    }
  };

  // 4.54A — single account-settings destination per role, pinned above logout.
  // Lawyers: /lawyer/settings ("Configuración de cuenta"). Others keep
  // /dashboard/settings ("Configuración"). One concept, no duplicates.
  const isLawyerSurface = userRole === 'lawyer' && !currentPath.startsWith('/admin');
  const accountSettingsHref = isLawyerSurface ? '/lawyer/settings' : '/dashboard/settings';
  const accountSettingsLabel = isLawyerSurface ? 'Configuración de cuenta' : 'Configuración';

  // Show loading state while checking auth
  if (isLoading) {
    return (
      <div className="min-h-screen bg-background">
        <div className="flex items-center justify-center min-h-screen">
          <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary"></div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-white">
      <Header
        onAuthClick={() => {}}
        centerLogoOnMobile
        noContainer
        hideTopBar
        hideNav
        proBadge={hasProAccess}
        mobileMenuButton={
          <button
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            className="p-2 rounded-md hover:bg-gray-100 transition-colors"
            aria-label={isSidebarOpen ? 'Cerrar menú' : 'Abrir menú'}
          >
            {isSidebarOpen ? (
              <X className="h-6 w-6 text-gray-700" />
            ) : (
              <Menu className="h-6 w-6 text-gray-700" />
            )}
          </button>
        }
      />
      
      <div className="flex-1 pt-16">
        <div className="bg-cream-900 mx-auto">
          <div className="flex">
            {/* Sidebar */}
            {/* Desktop sidebar — scroll auto */}
            <aside className="hidden lg:flex flex-col w-64 shrink-0 bg-white border-r border-gray-200 h-[calc(100vh-4rem)] sticky top-16 overflow-y-auto sidebar-scroll">
              {/* Nav */}
              <nav className="w-full py-4">
                {lawyerSections ? (
                  <div className="space-y-5 px-3">
                    {lawyerSections.map((section) => (
                      <div key={section.title || 'inicio'}>
                        {section.title && (
                          <div className="px-3 pb-1 text-[11px] font-semibold tracking-widest text-gray-400 uppercase">
                            {section.title}
                          </div>
                        )}
                        <ul className="space-y-1">
                          {section.items.map(({ href, icon: Icon, label, exact, badge, highlightIcon, aiBadge }) => (
                            <li key={href}>
                              <Link
                                to={href}
                                className={`group flex items-center px-3 py-2 text-sm font-medium rounded-md ${
                                  isActive(href, exact)
                                    ? 'bg-green-50 text-green-900'
                                    : 'text-gray-700 hover:bg-gray-100'
                                }`}
                                onClick={() => setIsSidebarOpen(false)}
                              >
                                <Icon
                                  className={`mr-3 h-5 w-5 ${
                                    highlightIcon
                                      ? 'text-green-400'
                                      : isActive(href, exact)
                                        ? 'text-green-400'
                                        : 'text-gray-400 group-hover:text-gray-500'
                                  }`}
                                  aria-hidden="true"
                                />
                                <span className="flex flex-1 items-center gap-1.5">
                                  <span>{label}</span>
                                  {aiBadge && (
                                    <span className="inline-flex h-[18.4px] items-center rounded-[5px] border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-px text-[0.6rem] font-semibold leading-none tracking-[0.14em] text-emerald-400 transition-colors group-hover:bg-emerald-400/20">
                                      AI
                                    </span>
                                  )}
                                </span>
                                {navCounts[href] !== undefined && (
                                  <span className="ml-auto bg-gray-100 text-gray-600 text-xs font-medium px-2 py-0.5 rounded-full">
                                    {navCounts[href]}
                                  </span>
                                )}
                                {navCounts[href] === undefined && notifBadgeFor(href) !== null && (
                                  <span
                                    role="status"
                                    aria-label={`Notificaciones, ${notifBadgeFor(href)} sin leer`}
                                    className="ml-auto bg-gray-100 text-gray-600 text-xs font-medium px-2 py-0.5 rounded-full"
                                  >
                                    {(notifBadgeFor(href) as number) > 99 ? '99+' : notifBadgeFor(href)}
                                  </span>
                                )}
                                {badge && navCounts[href] === undefined && (
                                  <span className="ml-auto flex-shrink-0 w-2.5 h-2.5 rounded-full bg-red-500 shadow-sm" />
                                )}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                ) : (
                  <ul className="space-y-1 px-3">
                    {navItems.map(({ href, icon: Icon, label, exact, badge, highlightIcon, aiBadge }) => (
                      <li key={href}>
                        <Link
                          to={href}
                          className={`group flex items-center px-3 py-2 text-sm font-medium rounded-md ${
                            isActive(href, exact)
                              ? 'bg-green-50 text-green-900'
                              : 'text-gray-700 hover:bg-gray-100'
                          }`}
                          onClick={() => setIsSidebarOpen(false)}
                        >
                          <Icon
                            className={`mr-3 h-5 w-5 ${
                              highlightIcon
                                ? 'text-green-400'
                                : isActive(href, exact)
                                  ? 'text-green-400'
                                  : 'text-gray-400 group-hover:text-gray-500'
                            }`}
                            aria-hidden="true"
                          />
                          <span className="flex flex-1 items-center gap-1.5">
                            <span>{label}</span>
                            {aiBadge && (
                              <span className="inline-flex h-[18.4px] items-center rounded-[5px] border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-px text-[0.6rem] font-semibold leading-none tracking-[0.14em] text-emerald-400 transition-colors group-hover:bg-emerald-400/20">
                                AI
                              </span>
                            )}
                          </span>
                          {navCounts[href] !== undefined && (
                            <span className="ml-auto bg-gray-100 text-gray-600 text-xs font-medium px-2 py-0.5 rounded-full">
                              {navCounts[href]}
                            </span>
                          )}
                          {navCounts[href] === undefined && notifBadgeFor(href) !== null && (
                            <span
                              role="status"
                              aria-label={`Notificaciones, ${notifBadgeFor(href)} sin leer`}
                              className="ml-auto bg-gray-100 text-gray-600 text-xs font-medium px-2 py-0.5 rounded-full"
                            >
                              {(notifBadgeFor(href) as number) > 99 ? '99+' : notifBadgeFor(href)}
                            </span>
                          )}
                          {badge && navCounts[href] === undefined && (
                            <span className="ml-auto flex-shrink-0 w-2.5 h-2.5 rounded-full bg-red-500 shadow-sm" />
                          )}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </nav>

              <div className="flex-1 min-h-4" />

              {/* Bottom actions pinned to bottom of sidebar; stays visible while scrolling */}
              <div className="w-full sticky bottom-0 mt-auto border-t bg-white border-gray-200 p-4">
                <ul className="space-y-1">
                  <li>
                    <Link
                      to={accountSettingsHref}
                      className={`flex items-center px-3 py-2 text-sm font-medium rounded-md ${
                        location.pathname === accountSettingsHref
                          ? 'bg-gray-100 text-gray-900'
                          : 'text-gray-700 hover:bg-gray-100'
                      }`}
                    >
                      <Settings className="mr-3 h-5 w-5 text-gray-400" />
                      {accountSettingsLabel}
                    </Link>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="flex w-full items-center px-3 py-2 text-sm font-medium text-red-600 rounded-md hover:bg-red-50"
                    >
                      <LogOut className="mr-3 h-5 w-5" />
                      Cerrar Sesión
                    </button>
                  </li>
                </ul>
              </div>
            </aside>

            {/* Mobile drawer */}
            <aside
              className={`fixed top-16 bottom-0 z-50 w-[90%] max-w-sm bg-white border-r border-gray-200 flex flex-col lg:hidden ${
                isSidebarOpen ? 'translate-x-0' : '-translate-x-full'
              } transition-transform duration-200 ease-in-out`}
            >
              <div className="flex-1 overflow-y-auto py-4">
                <nav>
                  {lawyerSections ? (
                    <div className="space-y-5 px-3">
                      {lawyerSections.map((section) => (
                        <div key={section.title || 'inicio-mobile'}>
                          {section.title && (
                            <div className="px-3 pb-1 text-[11px] font-semibold tracking-widest text-gray-400 uppercase">
                              {section.title}
                            </div>
                          )}
                          <ul className="space-y-1">
                            {section.items.map(({ href, icon: Icon, label, exact, badge, highlightIcon, aiBadge }) => (
                              <li key={href}>
                                <Link
                                  to={href}
                                  className={`group flex items-center px-3 py-2 text-sm font-medium rounded-md ${
                                    isActive(href, exact)
                                      ? 'bg-green-50 text-green-900'
                                      : 'text-gray-700 hover:bg-gray-100'
                                  }`}
                                  onClick={() => setIsSidebarOpen(false)}
                                >
                                  <Icon
                                    className={`mr-3 h-5 w-5 ${
                                      highlightIcon
                                        ? 'text-green-400'
                                        : isActive(href, exact)
                                          ? 'text-green-400'
                                          : 'text-gray-400 group-hover:text-gray-500'
                                    }`}
                                    aria-hidden="true"
                                  />
                                  <span className="flex flex-1 items-center gap-1.5">
                                    <span>{label}</span>
                                    {aiBadge && (
                                      <span className="inline-flex h-[18.4px] items-center rounded-[5px] border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-px text-[0.6rem] font-semibold leading-none tracking-[0.14em] text-emerald-400 transition-colors group-hover:bg-emerald-400/20">
                                        AI
                                      </span>
                                    )}
                                  </span>
                                  {navCounts[href] !== undefined && (
                                    <span className="ml-auto bg-gray-100 text-gray-600 text-xs font-medium px-2 py-0.5 rounded-full">
                                      {navCounts[href]}
                                    </span>
                                  )}
                                  {navCounts[href] === undefined && notifBadgeFor(href) !== null && (
                                    <span
                                      role="status"
                                      aria-label={`Notificaciones, ${notifBadgeFor(href)} sin leer`}
                                      className="ml-auto bg-gray-100 text-gray-600 text-xs font-medium px-2 py-0.5 rounded-full"
                                    >
                                      {(notifBadgeFor(href) as number) > 99 ? '99+' : notifBadgeFor(href)}
                                    </span>
                                  )}
                                  {badge && navCounts[href] === undefined && (
                                    <span className="ml-auto flex-shrink-0 w-2.5 h-2.5 rounded-full bg-red-500 shadow-sm" />
                                  )}
                                </Link>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <ul className="space-y-1 px-3">
                      {navItems.map(({ href, icon: Icon, label, exact, badge, highlightIcon, aiBadge }) => (
                        <li key={href}>
                          <Link
                            to={href}
                            className={`group flex items-center px-3 py-2 text-sm font-medium rounded-md ${
                              isActive(href, exact)
                                ? 'bg-green-50 text-green-900'
                                : 'text-gray-700 hover:bg-gray-100'
                            }`}
                            onClick={() => setIsSidebarOpen(false)}
                          >
                            <Icon
                              className={`mr-3 h-5 w-5 ${
                                highlightIcon
                                  ? 'text-green-400'
                                  : isActive(href, exact)
                                    ? 'text-green-400'
                                    : 'text-gray-400 group-hover:text-gray-500'
                              }`}
                              aria-hidden="true"
                            />
                            <span className="flex flex-1 items-center gap-1.5">
                              <span>{label}</span>
                              {aiBadge && (
                                <span className="inline-flex h-[18.4px] items-center rounded-[5px] border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-px text-[0.6rem] font-semibold leading-none tracking-[0.14em] text-emerald-400 transition-colors group-hover:bg-emerald-400/20">
                                  AI
                                </span>
                              )}
                            </span>
                            {navCounts[href] !== undefined && (
                              <span className="ml-auto bg-gray-100 text-gray-600 text-xs font-medium px-2 py-0.5 rounded-full">
                                {navCounts[href]}
                              </span>
                            )}
                            {navCounts[href] === undefined && notifBadgeFor(href) !== null && (
                              <span
                                role="status"
                                aria-label={`Notificaciones, ${notifBadgeFor(href)} sin leer`}
                                className="ml-auto bg-gray-100 text-gray-600 text-xs font-medium px-2 py-0.5 rounded-full"
                              >
                                {(notifBadgeFor(href) as number) > 99 ? '99+' : notifBadgeFor(href)}
                              </span>
                            )}
                            {badge && navCounts[href] === undefined && (
                              <span className="ml-auto flex-shrink-0 w-2.5 h-2.5 rounded-full bg-red-500 shadow-sm" />
                            )}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </nav>
              </div>
              <div className="border-t border-gray-200 p-4">
                <ul className="space-y-1">
                  <li>
                    <Link
                      to={accountSettingsHref}
                      className={`flex items-center px-3 py-2 text-sm font-medium rounded-md ${
                        location.pathname === accountSettingsHref
                          ? 'bg-gray-100 text-gray-900'
                          : 'text-gray-700 hover:bg-gray-100'
                      }`}
                      onClick={() => setIsSidebarOpen(false)}
                    >
                      <Settings className="mr-3 h-5 w-5 text-gray-400" />
                      {accountSettingsLabel}
                    </Link>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="flex w-full items-center px-3 py-2 text-sm font-medium text-red-600 rounded-md hover:bg-red-50"
                    >
                      <LogOut className="mr-3 h-5 w-5" />
                      Cerrar Sesión
                    </button>
                  </li>
                </ul>
              </div>
            </aside>

            {/* Mobile overlay */}
            {isSidebarOpen && (
              <div
                className="fixed inset-0 z-40 bg-black bg-opacity-50 lg:hidden"
                onClick={() => setIsSidebarOpen(false)}
                aria-hidden="true"
              />
            )}

            {/* Main content */}
            {/* 5.5: main flex-col con min-h exacta (viewport − header fijo).
                En página corta ocupa justo el viewport (footer abajo, sin
                scroll fantasma); en página larga crece con el documento.
                Scroll owner = documento. */}
            <main className="flex min-h-[calc(100vh-4rem)] min-w-0 w-full flex-col">
              {/* 5.5: SIN min-h-screen aquí — el header es fixed h-16 con
                  pt-16 de offset; un min-h-screen interno forzaba
                  viewport+64px y scroll fantasma en páginas cortas.
                  Scroll owner = documento; altura natural del contenido. */}
              <div className="flex-1">
                {/* Suspense interno: el layout (header/sidebar) queda montado
                    mientras carga el chunk lazy de la ruta hija. Así no se
                    "corta" la pantalla ni vuelve el spinner full-screen del
                    Suspense exterior de App.tsx al navegar entre rutas. */}
                <Suspense
                  fallback={
                    <div className="flex min-h-[60vh] items-center justify-center">
                      <Loader2 className="h-8 w-8 animate-spin text-gray-900" aria-hidden="true" />
                    </div>
                  }
                >
                  <Outlet />
                </Suspense>
              </div>
              <p className="text-xs text-gray-400 text-right pr-6 lg:pr-8 pb-4">
                &copy; 2026 LegalUp SpA. Todos los derechos reservados.
              </p>
            </main>
          </div>
        </div>
      </div>

      {/* Búsqueda global — header centro en todas las secciones lawyer */}
      {userRole === 'lawyer' && !currentPath.startsWith('/admin') && <GlobalSearch />}
    </div>
  );
}

export default DashboardLayout;
