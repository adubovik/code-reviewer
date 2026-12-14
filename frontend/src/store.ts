import { create } from 'zustand'
import { api, type Category, type Comment, type FileInfo, type HunkAction, type SessionState } from './api'
import { graphInfo } from './derive'

export interface Toast { id: number; text: string; kind: 'error' | 'info'; action?: { label: string; run: () => void } }

interface UiPrefs {
  hiddenCats: Category[]; showReviewed: boolean; hiddenPaths: string[]; split: number
  hiddenChanges: string[]; attention: boolean; pathFilter: string; view: 'graph' | 'list'
  spread: number             // graph vertical spread: 0 packed … 1 pulled toward neighbours … 3 stretched ×3
}

interface Store {
  sid: number | null
  st: SessionState | null
  active: string | null
  busy: number
  toasts: Toast[]
  comments: Comment[]
  prefs: UiPrefs
  sideBySide: boolean
  wrap: boolean
  selection: string[]
  order: string[]            // visible files in graph (topological) order, for F8
  reflowTick: number
  fitTick: number
  focusTick: number          // center graph on active node
  fileTick: number           // bump to reload the open diff
  modal: null | 'open' | 'quickwins' | 'help' | 'sessions'
  drawer: boolean
  banner: string | null

  load(sid: number): Promise<void>
  refresh(): Promise<void>
  setActive(path: string | null, focus?: boolean): void
  setPrefs(p: Partial<UiPrefs>): void
  review(paths: string[]): Promise<void>
  unreview(paths: string[]): Promise<void>
  hunks(items: HunkAction[]): Promise<void>
  loadComments(): Promise<void>
  toast(text: string, kind?: Toast['kind'], action?: Toast['action']): void
  run<T>(p: Promise<T>): Promise<T | undefined>
  set(p: Partial<Store>): void
}

const DEFAULT_PREFS: UiPrefs = {
  hiddenCats: [], showReviewed: true, hiddenPaths: [], split: 0.42, hiddenChanges: [], attention: false, pathFilter: '', view: 'graph', spread: 0.5,
}

function readPrefs(sid: number): UiPrefs {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(`ui:${sid}`) || '{}') }
  } catch {
    return DEFAULT_PREFS
  }
}

function readBool(key: string, dflt: boolean) {
  try {
    const v = localStorage.getItem(key)
    return v === null ? dflt : v === '1'
  } catch {
    return dflt
  }
}

let toastId = 0

export const useStore = create<Store>((set, get) => ({
  sid: null, st: null, active: null, busy: 0, toasts: [], comments: [], prefs: DEFAULT_PREFS,
  sideBySide: readBool('sideBySide', true), wrap: readBool('wrap', false), selection: [], order: [], reflowTick: 0, fitTick: 0, focusTick: 0,
  fileTick: 0, modal: null, drawer: false, banner: null,

  set: (p) => set(p),

  async run(p) {
    set((s) => ({ busy: s.busy + 1 }))
    try {
      return await p
    } catch (e) {
      get().toast(String((e as Error).message || e))
      return undefined
    } finally {
      set((s) => ({ busy: s.busy - 1 }))
    }
  },

  async load(sid) {
    if (get().sid !== sid) set({ sid, st: null, prefs: readPrefs(sid), selection: [], comments: [], banner: null })
    const st = await get().run(api.state(sid))
    if (st && get().sid === sid) set({ st })
    get().loadComments()
  },

  async refresh() {
    const { sid, st: old } = get()
    if (!sid) return
    const st = await get().run(api.refresh(sid))
    if (!st || get().sid !== sid) return
    if (old && st.head !== old.head) {
      const was = new Map(old.files.map((f) => [f.path, f.status]))
      const inval = st.files.filter((f) => f.status === 'invalidated' && was.get(f.path) !== 'invalidated').length
      const added = st.files.filter((f) => !was.has(f.path)).length
      set({ banner: `↻ New commits on ${st.session.head_ref} · ${inval} reviewed file${inval === 1 ? '' : 's'} changed` +
        (added ? ` · ${added} new file${added === 1 ? '' : 's'}` : '') })
    }
    set((s) => ({ st, fileTick: s.fileTick + 1 }))
  },

  setActive(path, focus = false) {
    set((s) => ({ active: path, focusTick: focus ? s.focusTick + 1 : s.focusTick }))
    const sid = get().sid
    if (sid) history.replaceState(null, '', `#/s/${sid}${path ? `/f/${encodeURIComponent(path)}` : ''}`)
  },

  setPrefs(p) {
    const prefs = { ...get().prefs, ...p }
    set({ prefs })
    try {
      localStorage.setItem(`ui:${get().sid}`, JSON.stringify(prefs))
    } catch { /* private mode */ }
  },

  async review(paths) {
    const sid = get().sid!
    if ((await get().run(api.review(sid, paths))) === undefined) return
    await get().load(sid)
    set((s) => ({ fileTick: s.fileTick + 1 }))
  },

  async unreview(paths) {
    const sid = get().sid!
    if ((await get().run(api.unreview(sid, paths))) === undefined) return
    await get().load(sid)
    set((s) => ({ fileTick: s.fileTick + 1 }))
  },

  async hunks(items) {
    const sid = get().sid!
    if ((await get().run(api.hunks(sid, items))) === undefined) return
    await get().load(sid)
    set((s) => ({ fileTick: s.fileTick + 1 }))
  },

  async loadComments() {
    const sid = get().sid
    if (!sid) return
    const comments = await get().run(api.comments(sid))
    if (comments && get().sid === sid) set({ comments })
  },

  toast(text, kind = 'error', action) {
    const id = ++toastId
    set((s) => ({ toasts: [...s.toasts, { id, text, kind, action }] }))
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 8000 : 5000)
  },
}))

export function visibleFiles(st: SessionState | null, prefs: UiPrefs): FileInfo[] {
  if (!st) return []
  const hidden = new Set(prefs.hiddenPaths)
  const q = prefs.pathFilter.trim().toLowerCase()
  const { depChanged } = graphInfo(st)
  return st.files.filter((f) => !prefs.hiddenCats.includes(f.category) && !hidden.has(f.path) &&
    !prefs.hiddenChanges.includes(changeKind(f.change)) && (!q || f.path.toLowerCase().includes(q)) &&
    (prefs.showReviewed || f.status !== 'reviewed') &&
    (!prefs.attention || f.status === 'invalidated' || f.status === 'partial' || depChanged.has(f.path)))
}

/** A (added) / D (deleted) / R (renamed) / M (everything else) */
export function changeKind(c: string): string {
  return c === 'A' || c === 'D' || c === 'R' ? c : 'M'
}

/** Make a file visible (un-hide its category/path/reviewed filter) — used by quick open. */
export function reveal(path: string) {
  const { st, prefs, setPrefs } = useStore.getState()
  const f = st?.files.find((x) => x.path === path)
  if (!f) return
  setPrefs({
    hiddenPaths: prefs.hiddenPaths.filter((p) => p !== path),
    hiddenCats: prefs.hiddenCats.filter((c) => c !== f.category),
    showReviewed: prefs.showReviewed || f.status !== 'reviewed',
    hiddenChanges: prefs.hiddenChanges.filter((c) => c !== changeKind(f.change)),
    pathFilter: prefs.pathFilter && !f.path.toLowerCase().includes(prefs.pathFilter.toLowerCase()) ? '' : prefs.pathFilter,
    attention: false,
  })
}

export const isRead = () => useStore.getState().st?.session.kind === 'read'
