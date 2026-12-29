import { Link } from 'react-router-dom'
import { FiArrowRight as ArrowRight, FiExternalLink as ArrowSquareOut, FiHome as Buildings, FiFileText as Newspaper, FiEdit2 as PencilSimple, FiPlus as Plus, FiType as TextAa, FiInbox as Tray } from 'react-icons/fi'
import { useNews, useProperties } from '../context/ContentContext'
import { useAuthStore } from '../../store/authStore'
import { useLeads } from './LeadsContext'
import { useCreatePost, useCreateProperty } from './useCreate'
import { SECTIONS } from './content/sectionEditors'
import { QUICK_EDITS } from './content/sectionMeta'
import { Alert, Badge, Button, Card, PageHeader, Skeleton, StatusPill, focusRing } from './components/ui'
import { timeAgo, useAdminTitle } from './adminUtils'
import { siteUrl } from '../lib/site'

const RECENT_LEADS = 5

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

/**
 * The first screen after sign-in. Ordered by what needs a person: new leads
 * are the only thing in the admin that goes stale while nobody looks, so they
 * lead; then what's unfinished (drafts); then the edits made most often.
 *
 * It used to be three counts, one of them hardcoded — "11 site content
 * sections" when there were 29.
 */
export default function DashboardPage() {
  useAdminTitle('Dashboard')
  const name = useAuthStore((s) => s.user?.name?.split(' ')[0])
  const properties = useProperties()
  const posts = useNews()
  const { leads, newCount, summary, error: leadsError, reload } = useLeads()
  const newProperty = useCreateProperty()
  const newPost = useCreatePost()

  const liveProperties = properties.filter((p) => p.published).length
  const livePosts = posts.filter((p) => p.published).length
  const availableUnits = properties.reduce((n, p) => n + (Number(p.available) || 0), 0)

  const stats = [
    {
      label: 'New leads',
      value: leads ? newCount : null,
      // The server's count: the list holds only the newest page.
      sub: leads ? `${summary?.total ?? leads.length} enquiries in total` : 'Loading…',
      to: '/website/leads?status=new',
      icon: Tray,
      attention: newCount > 0,
    },
    {
      label: 'Properties',
      value: properties.length,
      sub: `${liveProperties} live · ${properties.length - liveProperties} draft · ${availableUnits} units available`,
      to: '/website/properties',
      icon: Buildings,
    },
    {
      label: 'News posts',
      value: posts.length,
      sub: `${livePosts} live · ${posts.length - livePosts} draft`,
      to: '/website/news',
      icon: Newspaper,
    },
    {
      label: 'Site content',
      value: SECTIONS.length,
      sub: 'sections of text and images',
      to: '/website/content',
      icon: TextAa,
    },
  ]

  const drafts = [
    ...properties.filter((p) => !p.published).map((p) => ({ id: p.id, title: p.name, kind: 'Property', to: `/website/properties/${p.id}` })),
    ...posts.filter((p) => !p.published).map((p) => ({ id: p.id, title: p.title, kind: 'Post', to: `/website/news/${p.id}` })),
  ]

  const quickEdits = QUICK_EDITS.map((key) => SECTIONS.find((s) => s.key === key)).filter(Boolean)
  const createError = newProperty.error || newPost.error

  return (
    <div>
      <PageHeader
        title={name ? `${greeting()}, ${name}` : 'Dashboard'}
        description="What needs attention, and shortcuts to what gets edited most."
        actions={
          <>
            <Button icon={Plus} onClick={newProperty.create} disabled={newProperty.creating}>
              {newProperty.creating ? 'Creating…' : 'New property'}
            </Button>
            <Button icon={Plus} onClick={newPost.create} disabled={newPost.creating}>
              {newPost.creating ? 'Creating…' : 'New post'}
            </Button>
          </>
        }
      />

      {createError && (
        <div className="mt-4">
          <Alert>Could not create that draft — {createError}</Alert>
        </div>
      )}

      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((s) => (
          <Link
            key={s.label}
            to={s.to}
            aria-label={s.value === null ? s.label : `${s.label}: ${s.value}. ${s.sub}`}
            className={`group flex flex-col rounded-xl border bg-white p-4 transition-colors hover:border-gray-400 ${focusRing} ${
              s.attention ? 'border-amber-200' : 'border-gray-200'
            }`}
          >
            <span className="flex items-center justify-between">
              <span className="text-xs font-medium text-gray-600">{s.label}</span>
              <s.icon className={`size-5 ${s.attention ? 'text-amber-700' : 'text-gray-500'}`} aria-hidden />
            </span>
            {s.value === null ? (
              <Skeleton className="mt-2 h-8 w-12 rounded-lg" />
            ) : (
              <span className={`font-semibold tabular-nums mt-2 text-2xl ${s.attention ? 'text-amber-700' : 'text-gray-900'}`}>{s.value}</span>
            )}
            <span className="mt-1 text-xs text-gray-500">{s.sub}</span>
          </Link>
        ))}
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <div className="flex items-center justify-between gap-4 border-b border-gray-200 px-5 py-4">
            <h2 className="text-sm font-semibold text-gray-900">Recent leads</h2>
            <Button variant="ghost" size="sm" to="/website/leads" icon={ArrowRight}>
              All leads
            </Button>
          </div>

          {leadsError && !leads && (
            <div className="p-5">
              <Alert action={<Button size="sm" onClick={reload}>Try again</Button>}>Couldn&apos;t load leads — {leadsError}</Alert>
            </div>
          )}

          {!leads && !leadsError && (
            <div className="flex flex-col gap-3 p-5">
              {Array.from({ length: 3 }, (_, i) => (
                <Skeleton key={i} className="h-12 rounded-xl" />
              ))}
            </div>
          )}

          {leads?.length === 0 && (
            <p className="px-5 py-10 text-center text-sm text-gray-500">
              No enquiries yet. Contact and brochure form submissions will appear here.
            </p>
          )}

          {leads?.length > 0 && (
            <ul className="divide-y divide-gray-100">
              {leads.slice(0, RECENT_LEADS).map((l) => (
                <li key={l.id}>
                  <Link
                    to={`/website/leads#lead-${l.id}`}
                    className={`flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-gray-50 ${focusRing}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-gray-900">{l.name}</span>
                        {l.status === 'new' && <Badge tone="ember">New</Badge>}
                      </span>
                      <span className="block truncate text-xs text-gray-500">
                        {l.unitAttributions?.[0] ? `Unit ${l.unitAttributions[0].unitLabel} · ` : ''}
                        {l.owner ? `${l.owner.name} is answering · ` : ''}
                        {l.message || 'No message'}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-gray-500" title={new Date(l.createdAt).toLocaleString()}>
                      {timeAgo(l.createdAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="flex flex-col gap-4 lg:col-span-2">
          <Card>
            <div className="border-b border-gray-200 px-5 py-4">
              <h2 className="text-sm font-semibold text-gray-900">Quick edits</h2>
            </div>
            <ul className="divide-y divide-gray-100">
              {quickEdits.map((s) => (
                <li key={s.key}>
                  <Link
                    to={`/website/content/${s.key}`}
                    className={`flex min-h-12 items-center gap-3 px-5 py-2.5 text-sm text-gray-600 transition-colors hover:bg-gray-50 hover:text-gray-900 ${focusRing}`}
                  >
                    <PencilSimple className="size-4 shrink-0 text-gray-500" aria-hidden />
                    <span className="flex-1">{s.label}</span>
                    <ArrowRight className="size-3.5 text-gray-500" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
            <div className="border-t border-gray-200 px-5 py-3">
              <Button variant="ghost" size="sm" href={siteUrl('/')} target="_blank" rel="noreferrer" icon={ArrowSquareOut}>
                View the live site
              </Button>
            </div>
          </Card>

          <Card>
            <div className="border-b border-gray-200 px-5 py-4">
              <h2 className="text-sm font-semibold text-gray-900">Drafts</h2>
            </div>
            {drafts.length === 0 ? (
              <p className="px-5 py-6 text-sm text-gray-500">Everything is published.</p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {drafts.map((d) => (
                  <li key={`${d.kind}-${d.id}`}>
                    <Link
                      to={d.to}
                      className={`flex min-h-12 items-center gap-3 px-5 py-2.5 transition-colors hover:bg-gray-50 ${focusRing}`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-gray-900">{d.title || 'Untitled'}</span>
                        <span className="text-xs text-gray-500">{d.kind}</span>
                      </span>
                      <StatusPill live={false} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  )
}
