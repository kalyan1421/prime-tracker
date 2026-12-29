import { useEffect } from 'react'
import { NavLink, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { FiExternalLink } from 'react-icons/fi'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { ScrollableTabStrip } from '../components/ScrollableTabStrip'
import { ContentProvider } from './context/ContentContext'
import { setSiteOrigin, siteUrl } from './lib/site'
import { LeadsProvider, useLeads } from './admin/LeadsContext'
import DashboardPage from './admin/DashboardPage'
import PropertiesListPage from './admin/PropertiesListPage'
import PropertyEditPage from './admin/PropertyEditPage'
import UnitsAdminPage from './admin/UnitsAdminPage'
import UnitEditPage from './admin/UnitEditPage'
import CoversAdminPage from './admin/CoversAdminPage'
import CapAdminPage from './admin/CapAdminPage'
import CapEditPage from './admin/CapEditPage'
import CapSettingsPage from './admin/CapSettingsPage'
import FeaturedAdminPage from './admin/FeaturedAdminPage'
import FeaturedEditPage from './admin/FeaturedEditPage'
import NewsListPage from './admin/NewsListPage'
import NewsEditPage from './admin/NewsEditPage'
import ContentIndexPage from './admin/ContentIndexPage'
import ContentSectionPage from './admin/ContentSectionPage'
import LeadsPage from './admin/LeadsPage'
import HistoryPage from './admin/HistoryPage'
import { focusRing } from './admin/components/ui'

const TABS = [
  { to: '/website', label: 'Dashboard', end: true },
  { to: '/website/properties', label: 'Properties' },
  { to: '/website/units', label: 'Units' },
  { to: '/website/covers', label: 'Cover images' },
  { to: '/website/cap', label: 'CAP / NNN' },
  { to: '/website/featured', label: 'Featured' },
  { to: '/website/news', label: 'News' },
  { to: '/website/content', label: 'Site content' },
  { to: '/website/leads', label: 'Leads' },
  { to: '/website/history', label: 'History' },
]

function Shell() {
  const { pathname } = useLocation()
  const { newCount } = useLeads()
  const active = TABS.findLast((t) => (t.end ? pathname.replace(/\/$/, '') === t.to : pathname.startsWith(t.to)))?.to ?? ''

  // Opening a property from the foot of the list must not land halfway down its editor.
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])

  return (
    <div>
      <div className="mb-4 flex items-stretch gap-4 border-b border-gray-200">
        <ScrollableTabStrip activeKey={active} className="flex-1">
          {TABS.map((t) => {
            const count = t.to === '/website/leads' ? newCount : 0
            return (
              <NavLink
                key={t.to}
                to={t.to}
                end={t.end}
                role="tab"
                aria-selected={t.to === active}
                className={`relative inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 text-sm font-medium transition-colors ${focusRing} ${
                  t.to === active ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-600 hover:text-gray-900'
                }`}
              >
                {t.label}
                {count > 0 && (
                  <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-amber-700">
                    <span aria-hidden>{count}</span>
                    <span className="sr-only">, {count} new</span>
                  </span>
                )}
              </NavLink>
            )
          })}
        </ScrollableTabStrip>
        <a
          href={siteUrl('/')}
          target="_blank"
          rel="noreferrer"
          className={`hidden shrink-0 items-center gap-1.5 rounded text-sm font-medium text-blue-600 hover:underline sm:inline-flex ${focusRing}`}
        >
          <FiExternalLink className="size-4" aria-hidden />
          View site
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      </div>
      {/* Keyed so a page that fails is left behind by opening another tab. */}
      <ErrorBoundary key={active} section="website editor">
        <Outlet />
      </ErrorBoundary>
    </div>
  )
}

export default function WebsiteApp({ siteUrl: origin }) {
  setSiteOrigin(origin)
  return (
    <ContentProvider>
      <LeadsProvider>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={<DashboardPage />} />
            <Route path="properties" element={<PropertiesListPage />} />
            <Route path="properties/:id" element={<PropertyEditPage />} />
            <Route path="units" element={<UnitsAdminPage />} />
            <Route path="units/new" element={<UnitEditPage />} />
            <Route path="units/:propertyId/:building/:unit" element={<UnitEditPage />} />
            <Route path="covers" element={<CoversAdminPage />} />
            <Route path="cap" element={<CapAdminPage />} />
            <Route path="cap/settings" element={<CapSettingsPage />} />
            <Route path="cap/:id" element={<CapEditPage />} />
            <Route path="featured" element={<FeaturedAdminPage />} />
            <Route path="featured/:id" element={<FeaturedEditPage />} />
            <Route path="news" element={<NewsListPage />} />
            <Route path="news/:id" element={<NewsEditPage />} />
            <Route path="content" element={<ContentIndexPage />} />
            <Route path="content/:section" element={<ContentSectionPage />} />
            <Route path="leads" element={<LeadsPage />} />
            <Route path="history" element={<HistoryPage />} />
            <Route path="*" element={<Navigate to="/website" replace />} />
          </Route>
        </Routes>
      </LeadsProvider>
    </ContentProvider>
  )
}
