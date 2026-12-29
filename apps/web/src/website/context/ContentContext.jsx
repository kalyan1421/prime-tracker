import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api'
import { Alert, Button, Skeleton } from '../admin/components/ui'

const ContentContext = createContext(null)

/**
 * Everything the screens edit: page text, properties and news, drafts included.
 *
 * `builtIn` is the text and data the website itself carries for anything nobody has saved. An
 * editor is seeded with the stored section over it, and a save stores only what differs from it.
 * `versions` says when each section was last saved, so a save can tell that someone else's came first.
 */
export function ContentProvider({ children }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)

  const load = useCallback(async () => {
    const [builtIn, versions, properties, news] = await Promise.all([
      api.get('/admin/content/built-in'),
      api.get('/admin/content/versions'),
      api.get('/admin/properties'),
      api.get('/admin/news'),
    ])
    // After the versions, never before: text read first and dated second could carry a date newer
    // than itself, and a save from it would then overwrite someone else's without a warning.
    const content = await api.get('/admin/content')
    setData({ builtIn, versions, content, properties, news })
  }, [])

  const start = useCallback(() => {
    setError(null)
    load().catch(setError)
  }, [load])
  useEffect(start, [start])

  const value = useMemo(() => {
    if (!data) return null
    const defaults = (section) => data.builtIn.sections[section] ?? {}
    return {
      ...data,
      defaults,
      getSection: (section) => ({ ...defaults(section), ...(data.content[section] ?? {}) }),
      categories: ['All', ...new Set(data.properties.map((p) => p.category))],
      refetch: load,
    }
  }, [data, load])

  if (error && !value) {
    return (
      <Alert action={<Button size="sm" onClick={start}>Try again</Button>}>
        The website&apos;s content could not be loaded, so editing is paused: {error.message}
      </Alert>
    )
  }
  if (!value) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
    )
  }
  return <ContentContext.Provider value={value}>{children}</ContentContext.Provider>
}

function useContentContext() {
  const ctx = useContext(ContentContext)
  if (!ctx) throw new Error('useContent* hooks must be used within <ContentProvider>')
  return ctx
}

/** The section as edited: what is stored, over the website's built-in text. */
export const useSection = (section) => useContentContext().getSection(section)
/** Only what is stored, so an editor can say whether the section was ever saved. */
export const useStoredSection = (section) => useContentContext().content[section] ?? null
export const useSectionDefaults = (section) => useContentContext().defaults(section)
export const useSectionVersion = (section) => useContentContext().versions[section] ?? null
export const useBuiltInInfo = (slug) => useContentContext().builtIn.propertyInfo[slug]
export const useProperties = () => useContentContext().properties
export const useCategories = () => useContentContext().categories
export const useNews = () => useContentContext().news
export const useContentRefetch = () => useContentContext().refetch
