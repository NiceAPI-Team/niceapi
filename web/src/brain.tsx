import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  defaultProfile,
  defaultSite,
  describe,
  type Session,
  type RawState,
  type SiteInfo,
  type State,
  type Role,
  type User,
} from './data'

let csrf = ''
export class ApiError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number,
  ) {
    super(message)
  }
}
export const headers = () => ({ 'x-niceapi': '1', 'x-csrf-token': csrf, 'content-type': 'application/json' })
export async function api<T>(
  path: string,
  data?: unknown,
  signal?: AbortSignal,
  extra?: Record<string, string>,
): Promise<T> {
  const r = await fetch('/api/' + path, {
    method: data == null ? 'GET' : 'POST',
    headers: { ...headers(), ...extra },
    body: data == null ? undefined : JSON.stringify(data),
    signal,
    cache: 'no-store',
  })
  const val = await r.json().catch(() => {
    throw new ApiError(
      r.status === 502 || r.status === 503
        ? '服务正在恢复，请稍后再试。'
        : '服务返回了无法识别的响应，请刷新后重试。',
      'bad_response',
      r.status,
    )
  })
  if (!r.ok) {
    if (r.status === 401 && val.error?.code === 'unauthorized')
      window.dispatchEvent(new Event('nice-expired'))
    throw new ApiError(val.error?.message || '请求失败', val.error?.code || 'unknown', r.status)
  }
  return val as T
}
export const errorText = (e: unknown) =>
  e instanceof ApiError
    ? e.message
    : e instanceof Error && e.message !== 'Failed to fetch'
      ? e.message
      : '连接失败，请检查服务是否可用'
export function useLoad<T>(path: string | null, version = 0) {
  const [res, set] = useState<{ path: string; data?: T; error?: string }>({ path: '' })
  const [n, force] = useState(0)
  useEffect(() => {
    if (!path) return
    const ctl = new AbortController()
    api<T>(path, undefined, ctl.signal)
      .then((data) => {
        if (!ctl.signal.aborted) set({ path, data })
      })
      .catch((e) => {
        if (!ctl.signal.aborted) set({ path, error: errorText(e) })
      })
    return () => ctl.abort()
  }, [path, version, n])
  return {
    data: path === res.path ? res.data : undefined,
    error: path === res.path ? res.error : undefined,
    reload: () => force((v) => v + 1),
  }
}
type Popup = { kind: string; id?: string; value?: string }
type Toast = { id: number; text: string; error: boolean }
// Preserve shared Alpha.2 invitation links and common console bookmarks.
const legacy: Record<string, string> = {
  site: '',
  guide: 'docs',
  desk: 'work/home',
  home: 'work/home',
  wallet: 'work/wallet',
  profile: 'work/profile',
  rewards: 'work/rewards',
  usage: 'quota',
  console: 'work/home',
}
const currentPath = () => {
  const path = location.hash.replace(/^#\/?/, '').slice(0, 640)
  if (path.startsWith('ref/')) return 'enroll/' + path.slice(4)
  if (path.startsWith('wallet/return/')) return 'work/wallet'
  return Object.hasOwn(legacy, path) ? legacy[path] : path
}
export const roleStart = (role: Role | null, view = 'home') =>
  (role === 'admin' ? 'admin' : 'work') + '/' + view
const accountRole = (user?: User | null, demo = false): Role | null =>
  user?.role === 'admin'
    ? 'admin'
    : user?.role === 'viewer' || (demo && user?.name === '北辰设计')
      ? 'team'
      : user
        ? 'self'
        : null
function useBrain() {
  const [path, setPath] = useState(currentPath),
    [navOpen, setNav] = useState(false),
    [slim, collapse] = useState(false)
  const [session, setSession] = useState<Session>({
    demo: false,
    user: null,
    setup: false,
    zone: '',
    version: '',
  })
  const [publicSite, setPublic] = useState<SiteInfo>({ name: '', intro: '', notice: '', models: [] })
  const [raw, setRaw] = useState<RawState | null>(null),
    [projectId, switchProject] = useState('')
  const [ready, setReady] = useState(false),
    [failure, setFailure] = useState(''),
    [popup, show] = useState<Popup | null>(null)
  const [theme, setTheme] = useState('system'),
    [osDark, setOsDark] = useState(() => matchMedia('(prefers-color-scheme:dark)').matches)
  const [toasts, setToasts] = useState<Toast[]>([]),
    tick = useRef(0),
    loadId = useRef(0),
    [epoch, bump] = useState(0)
  const note = useCallback((text: string, error = false) => {
    const id = ++tick.current
    setToasts((v) => [
      ...v.filter((x) => x.text !== text || x.error !== error).slice(-2),
      { id, text, error },
    ])
    window.setTimeout(() => setToasts((v) => v.filter((t) => t.id !== id)), error ? 5300 : 2700)
  }, [])
  const dismiss = useCallback(() => show(null), [])
  const pop = useCallback((kind: string, id?: string, value?: string) => {
    setNav(false)
    show({ kind, id, value })
  }, [])
  const go = useCallback(
    (to: string) => {
      dismiss()
      setNav(false)
      if (currentPath() !== to) location.hash = '/' + to
      setPath(to)
      window.scrollTo({ top: 0, behavior: 'instant' })
    },
    [dismiss],
  )
  const [base, view = 'home', target = ''] = path.split('/')
  const privatePage = ['admin', 'work', 'console', 'team', 'user'].includes(base)
  const user = raw?.user || session.user,
    role = accountRole(user, session.demo),
    isAdmin = role === 'admin',
    inAdmin = isAdmin && base === 'admin',
    readOnly = user?.role === 'viewer'
  const workspace = (v = 'home') => go(roleStart(role, v))
  const access = (v: string, preferred?: Role) => {
    if (user) {
      workspace(v)
    } else pop('login', v, preferred)
  }
  const projects = raw?.projects || [],
    profile = raw?.profile || defaultProfile
  const current =
    projects.find((p) => p.id === projectId) ||
    projects.find((p) => p.id === profile.project) ||
    projects.find((p) => p.id === user?.project) ||
    projects[0]
  const modelList = privatePage && raw ? raw.models : publicSite.models
  // Align the display to server time without polling. The gateway always
  // performs its own decision at admission and can reject a stale estimate.
  const adjustedClock = useRef(0)
  const [, refreshBand] = useState(0)
  const timed = modelList.some((m) => m.rate.schedule || m.rate.agreement?.expires)
  useEffect(() => {
    if (!timed) return
    let handle = 0
    const schedule = () => {
      window.clearTimeout(handle)
      handle = window.setTimeout(
        () => {
          refreshBand((n) => n + 1)
          schedule()
        },
        60020 - ((Date.now() + adjustedClock.current) % 60000),
      )
    }
    const wake = () => {
      if (!document.hidden) {
        refreshBand((n) => n + 1)
        schedule()
      }
    }
    schedule()
    document.addEventListener('visibilitychange', wake)
    return () => {
      window.clearTimeout(handle)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [timed, raw?.clock, publicSite.clock])
  const now = Date.now() + adjustedClock.current
  const s: State = {
    clock: 0,
    date: '',
    zone: session.zone,
    maxBody: 0,
    viewerId: '',
    hasReview: false,
    hasRequests: false,
    ...raw,
    project: current?.id || 'default',
    projects,
    keys: raw?.keys || [],
    demo: session.demo,
    user,
    profile,
    desk: raw?.desk || null,
    site: raw?.site || defaultSite,
    rewards: raw?.rewards || null,
    depositQueue: raw?.depositQueue || 0,
    channels: raw?.channels || [],
    health: raw?.health || {},
    users: raw?.users || [],
    models: modelList.map((m) => describe(m, now)),
    settings: {
      site: publicSite.name || 'NiceAPI',
      notice: publicSite.notice || '',
      bulletins: publicSite.bulletins,
      headline: publicSite.intro || '让每一次调用，都更好',
      enablePlugins: true,
      showStatus: !!session.statusPage,
      publicModels: publicSite.models.length > 0,
      publicPrice: true,
    },
  }
  const dark = theme === 'dark' || (theme !== 'light' && osDark)
  const toggleTheme = () => setTheme(dark ? 'light' : 'dark')
  const load = useCallback(async (given?: Session) => {
    const id = ++loadId.current
    const [ss, site] = await Promise.all([given || api<Session>('session'), api<SiteInfo>('site')])
    if (id !== loadId.current) return
    const state = ss.user ? await api<RawState>('state') : null
    if (id !== loadId.current) return
    csrf = ss.csrf || ''
    adjustedClock.current = (state?.clock || site.clock || Date.now()) - Date.now()
    setSession(ss)
    setRaw(state)
    setPublic(site)
    setTheme(state?.profile.theme || 'system')
    setReady(true)
    setFailure('')
    switchProject('')
    bump((n) => n + 1)
    return state
  }, [])
  const reload = useCallback(async () => {
    const id = ++loadId.current
    const [state, site] = await Promise.all([
      api<RawState>('state'),
      session.user?.role === 'admin' ? api<SiteInfo>('site').catch(() => null) : null,
    ])
    if (id === loadId.current) {
      if (site) setPublic(site)
      adjustedClock.current = state.clock - Date.now()
      setRaw(state)
      bump((n) => n + 1)
    }
  }, [session.user?.role])
  const syncSite = async () => setPublic(await api<SiteInfo>('site'))
  const login = async (path: string, data: unknown, next = 'home') => {
    const ss = await api<Session>(path, data)
    const nextState = await load(ss)
    const r = accountRole(ss.user, ss.demo)
    const pref = nextState?.profile.start || ''
    if (
      next === 'home' &&
      [
        'home',
        'keys',
        'models',
        'logs',
        ...(ss.user?.role !== 'viewer' ? ['play'] : []),
        ...(r === 'admin' ? ['health', 'routing', 'finance'] : ['wallet']),
      ].includes(pref)
    )
      next = pref
    const dest = next === 'start' ? (r === 'admin' ? 'home' : 'start') : next
    const page = dest.split('/')[0]
    const shared = [
      'home',
      'profile',
      'wallet',
      'rewards',
      'logs',
      'models',
      'play',
      'batch',
      'lab',
      'keys',
      'start',
      'trace',
      'usage',
    ]
    const allowed = r === 'admin' || shared.includes(page) || (page === 'duties' && !!ss.user?.delegation)
    go(roleStart(r, allowed ? dest : 'home'))
  }
  const logout = async () => {
    try {
      await api('logout', {})
      setRaw(null)
      go('')
      await load()
    } catch (e) {
      note(errorText(e), true)
    }
  }
  const copy = async (value: string, success = '已复制到剪贴板') => {
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      const el = document.createElement('textarea')
      const focus = document.activeElement
      let ok = false
      try {
        el.value = value
        el.readOnly = true
        el.style.position = 'fixed'
        el.style.opacity = '0'
        ;(document.querySelector('[role=dialog]') || document.body).append(el)
        el.select()
        ok = document.execCommand('copy')
      } catch {
        // An embedded browser may disallow programmatic clipboard access.
      } finally {
        el.remove()
        if (focus instanceof HTMLElement) focus.focus({ preventScroll: true })
      }
      if (!ok) {
        if (popup?.kind === 'secret') note('浏览器未允许复制，请选中密钥后手动复制。', true)
        else pop('copy', value)
        return false
      }
    }
    note(success)
    return true
  }
  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = dark ? 'dark' : 'light'
    root.classList.toggle('dark', dark)
    root.dataset.motion = profile.motion === false ? 'reduce' : 'normal'
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0c101c' : '#ffffff')
  }, [dark, profile.motion])
  useEffect(() => {
    load().catch((e) => setFailure(errorText(e)))
    const scheme = matchMedia('(prefers-color-scheme:dark)'),
      sync = () => setOsDark(scheme.matches)
    const change = () => {
      setPath(currentPath())
      setNav(false)
      dismiss()
      window.scrollTo(0, 0)
    }
    const expired = () => {
      setRaw(null)
      csrf = ''
      setSession((s) => ({ ...s, user: null }))
      note('登录已过期，请重新登录', true)
    }
    scheme.addEventListener('change', sync)
    window.addEventListener('hashchange', change)
    window.addEventListener('nice-expired', expired)
    return () => {
      scheme.removeEventListener('change', sync)
      window.removeEventListener('hashchange', change)
      window.removeEventListener('nice-expired', expired)
    }
  }, [dismiss, load, note])
  useEffect(() => {
    if (!ready) return
    if (!privatePage) document.title = (s.settings.site || 'NiceAPI') + ' · ' + s.settings.headline
    if (!user && (privatePage || base === 'login'))
      pop('login', target ? view + '/' + target : view, inAdmin || base === 'admin' ? 'admin' : 'self')
    if (user && privatePage && (base === 'admin') !== isAdmin) {
      const shared = ['profile', 'wallet', 'rewards', 'logs', 'models', 'play', 'batch', 'lab', 'keys']
      go(roleStart(role, shared.includes(view) ? view + (target ? '/' + target : '') : 'home'))
    }
  }, [
    path,
    ready,
    user?.id,
    privatePage,
    base,
    role,
    isAdmin,
    inAdmin,
    go,
    pop,
    s.settings.headline,
    s.settings.site,
    target,
    view,
  ])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && privatePage && user) {
        e.preventDefault()
        if (!popup) pop('search')
      }
      if (e.key === 'Escape' && !popup) setNav(false)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [popup, privatePage, user, pop])
  return {
    s,
    session,
    user,
    role,
    profile,
    current,
    ready,
    failure,
    load,
    reload,
    syncSite,
    setBulletins: (id: string, bulletins: NonNullable<RawState['bulletins']>) =>
      setRaw((v) =>
        v?.viewerId === id && (!v.bulletins || v.bulletins.clock <= bulletins.clock)
          ? { ...v, bulletins }
          : v,
      ),
    epoch,
    base,
    view,
    target,
    path,
    privatePage,
    inAdmin,
    isAdmin,
    readOnly,
    navOpen,
    setNav,
    slim,
    collapse,
    theme,
    setTheme,
    dark,
    toggleTheme,
    go,
    workspace,
    access,
    pop,
    popup,
    dismiss,
    login,
    logout,
    copy,
    toasts,
    note,
    switchProject,
  }
}
const Site = createContext<ReturnType<typeof useBrain> | null>(null)
export function Provider({ children }: { children: ReactNode }) {
  return <Site.Provider value={useBrain()}>{children}</Site.Provider>
}
export function useSite() {
  const ctx = useContext(Site)
  if (!ctx) throw new Error('NiceAPI context')
  return ctx
}
export function useAction() {
  const { reload, note } = useSite(),
    [busy, setBusy] = useState(false),
    [error, fail] = useState(''),
    lock = useRef(false)
  const run = async (fn: () => Promise<void>, message = '', refresh = true) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    fail('')
    try {
      await fn()
      if (message) note(message)
      if (refresh) await reload()
    } catch (e) {
      fail(errorText(e))
      note(errorText(e), true)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return { busy, run, error, fail }
}
