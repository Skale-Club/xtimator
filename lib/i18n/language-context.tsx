'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  DEFAULT_UI_LANGUAGE,
  parseUiLanguage,
  UI_LANGUAGE_BOOTSTRAP_ATTRIBUTE,
  UI_LANGUAGE_STORAGE_KEY,
  type Language,
} from './locale-config'
import {
  persistStoredUiLanguage,
  persistUiLanguageCookie,
  readStoredUiLanguage,
  readUiLanguageCookie,
} from './locale-preference'

export type { Language } from './locale-config'

interface LanguageContextValue {
  language: Language
  setLanguage: (language: Language) => void
  scope?: 'app' | 'document'
}

interface UnpersistedPreference {
  cookie: Language | null
  storage: Language | null
}

const keepLanguage = () => {}
const LanguageContext = createContext<LanguageContextValue>({
  language: DEFAULT_UI_LANGUAGE,
  setLanguage: keepLanguage,
})

// Operator-only surfaces keep using the app language inside estimate scopes.
const AppLanguageContext = createContext<Language>(DEFAULT_UI_LANGUAGE)
const ServerPreferenceContext = createContext(false)

export function LanguageProvider({
  initialLanguage,
  staticEnglish = false,
  onPreferencePersisted,
  children,
}: {
  initialLanguage: Language | null
  staticEnglish?: boolean
  onPreferencePersisted?: () => void
  children: React.ReactNode
}) {
  // Complete RSC refreshes can carry older props after a language selection.
  // Initialize only at mount. In this document explicit changes and storage
  // events are the two sources of updates thereafter.
  const mountLocale = useRef({ initialLanguage, staticEnglish })
  const [preference, setPreference] = useState(initialLanguage ?? DEFAULT_UI_LANGUAGE)
  const [hasServerPreference, setHasServerPreference] = useState(initialLanguage !== null)
  const preferenceRef = useRef(preference)
  const language = staticEnglish ? DEFAULT_UI_LANGUAGE : preference
  const refreshCallback = useRef(onPreferencePersisted)
  const refreshQueued = useRef(false)
  const preferenceChannel = useRef<BroadcastChannel | null>(null)
  const unpersistedPreference = useRef<UnpersistedPreference | null>(null)
  const lastPreferenceRevision = useRef(0)

  useLayoutEffect(() => {
    refreshCallback.current = onPreferencePersisted
  }, [onPreferencePersisted])

  const queueRefresh = useCallback(() => {
    if (!refreshCallback.current || refreshQueued.current) return
    refreshQueued.current = true
    // Invalidate the router's prefetched RSC data before another browser event
    // can navigate with the old locale. Changes in the same turn refresh once.
    queueMicrotask(() => {
      if (!refreshQueued.current) return
      refreshQueued.current = false
      refreshCallback.current?.()
    })
  }, [])

  const applyPreference = useCallback((language: Language, hasServerPreference: boolean) => {
    preferenceRef.current = language
    setPreference(language)
    setHasServerPreference(hasServerPreference)
  }, [])

  const setLanguage = useCallback((language: Language) => {
    if (!parseUiLanguage(language)) return
    const previousPreference = preferenceRef.current
    const previousCookie = readUiLanguageCookie()
    const persisted = previousCookie === language || persistUiLanguageCookie(language)
    persistStoredUiLanguage(language)
    unpersistedPreference.current = persisted
      ? null
      : { cookie: previousCookie, storage: readStoredUiLanguage() }
    applyPreference(language, persisted)
    if (persisted && (previousCookie !== language || previousPreference !== language)) {
      queueRefresh()
    }
    const revision = Math.max(Date.now(), lastPreferenceRevision.current + 1)
    lastPreferenceRevision.current = revision
    preferenceChannel.current?.postMessage({ language, revision, cookie: persisted ? language : previousCookie })
  }, [applyPreference, queueRefresh])

  useLayoutEffect(() => {
    if (mountLocale.current.initialLanguage !== null) return
    const existing = readUiLanguageCookie()
    const stored = existing ?? readStoredUiLanguage()
    if (!stored) return

    // A direct legacy navigation normally migrates in the head bootstrap
    // before hydration. This path also covers client navigation and blocked cookies.
    const persisted = existing !== null || persistUiLanguageCookie(stored)
    // The external preference must be committed before revealing the legacy frame.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    applyPreference(stored, persisted)
    if (persisted && !mountLocale.current.staticEnglish && stored !== DEFAULT_UI_LANGUAGE) queueRefresh()
  }, [applyPreference, queueRefresh])

  useLayoutEffect(() => {
    const root = document.documentElement
    root.lang = language
    if (language === preferenceRef.current || staticEnglish) {
      root.removeAttribute(UI_LANGUAGE_BOOTSTRAP_ATTRIBUTE)
    }
  }, [language, staticEnglish])

  useEffect(() => {
    const syncPreference = (externalLanguage?: Language, externalCookie?: Language | null) => {
      const cookieLanguage = readUiLanguageCookie()
      const fallback = unpersistedPreference.current
      const verifiedExternalChoice = externalLanguage && (
        externalCookie === cookieLanguage || (fallback && cookieLanguage === fallback.cookie)
      )
      // A failed cookie write can leave the older preference readable. A focus
      // or pageshow event alone is not evidence of a new user choice.
      if (fallback && cookieLanguage === fallback.cookie && !verifiedExternalChoice) return
      const latest = verifiedExternalChoice
        ? externalLanguage
        : cookieLanguage ?? readStoredUiLanguage() ?? externalLanguage
      const persisted = cookieLanguage !== null && latest === cookieLanguage
      unpersistedPreference.current = !persisted && latest
        ? { cookie: cookieLanguage, storage: readStoredUiLanguage() }
        : null
      if (!latest || latest === preferenceRef.current) {
        setHasServerPreference(persisted)
        if (persisted && fallback) queueRefresh()
        return
      }
      applyPreference(latest, persisted)
      if (persisted) queueRefresh()
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== UI_LANGUAGE_STORAGE_KEY && event.key !== null) return
      const fallback = unpersistedPreference.current
      const externalLanguage = parseUiLanguage(event.newValue)
      if (fallback && externalLanguage && fallback.storage !== externalLanguage && readStoredUiLanguage() === externalLanguage) {
        syncPreference(externalLanguage)
      } else {
        syncPreference()
      }
    }
    const onFocus = () => syncPreference()
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') syncPreference()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('focus', onFocus)
    window.addEventListener('pageshow', onFocus)
    document.addEventListener('visibilitychange', onVisibilityChange)
    try {
      if (typeof BroadcastChannel === 'function') {
        const channel = new BroadcastChannel('xtimator:ui-language')
        channel.addEventListener('message', (event: MessageEvent) => {
          const value = event.data as { language?: unknown; revision?: unknown; cookie?: unknown } | null
          const language = parseUiLanguage(value?.language)
          const revision = value?.revision
          if (!language || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision <= lastPreferenceRevision.current) return
          lastPreferenceRevision.current = revision
          syncPreference(language, parseUiLanguage(value?.cookie))
        })
        preferenceChannel.current = channel
      }
    } catch {
      // Storage and focus events also synchronize tabs.
    }
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pageshow', onFocus)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      preferenceChannel.current?.close()
      preferenceChannel.current = null
      refreshQueued.current = false
    }
  }, [applyPreference, queueRefresh])

  const value = useMemo(() => ({ language, setLanguage, scope: 'app' as const }), [language, setLanguage])
  return (
    <AppLanguageContext.Provider value={language}>
      <ServerPreferenceContext.Provider value={hasServerPreference}>
        <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>
      </ServerPreferenceContext.Provider>
    </AppLanguageContext.Provider>
  )
}

/** Use a document locale independently of the app preference. */
export function ScopedLanguageProvider({
  language,
  setLanguage = keepLanguage,
  children,
}: {
  language: Language
  setLanguage?: (language: Language) => void
  children: React.ReactNode
}) {
  const value = useMemo(() => ({ language, setLanguage, scope: 'document' as const }), [language, setLanguage])
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>
}

export function useLanguage() {
  return useContext(LanguageContext)
}

export function useAppLanguage() {
  return useContext(AppLanguageContext)
}

/** Defer locale-dependent server data while a persisted choice refreshes it. */
export function RequestLocaleContent({
  language,
  children,
}: {
  language: Language | null
  children: React.ReactNode
}) {
  const appLanguage = useAppLanguage()
  const hasServerPreference = useContext(ServerPreferenceContext)
  return hasServerPreference && (language ?? DEFAULT_UI_LANGUAGE) !== appLanguage ? null : children
}
