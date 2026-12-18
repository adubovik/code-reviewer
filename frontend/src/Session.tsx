import { ReactFlowProvider } from '@xyflow/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type Category, type Session as S } from './api'
import { DiffPanel, nextUnreviewed } from './DiffPanel'
import { Delta, Graph } from './Graph'
import { Icon, Logo } from './icons'
import { COMMANDS, toggleTheme, useTheme } from './keys'
import { AskLlm, CommentsDrawer, Help, QuickOpen, Settings, Toasts, useAutoRefresh } from './Overlays'
import { QuickWins } from './QuickWins'
import { changeKind, useStore } from './store'
import { plural } from './util'

const CATS: { id: Category; label: string }[] = [
  { id: 'main', label: 'Source' }, { id: 'test', label: 'Tests' }, { id: 'docs', label: 'Docs' }, { id: 'other', label: 'Other' },
]
const keyOf = (id: string) => COMMANDS.find((c) => c.id === id)?.keys ?? ''

export function Session({ sid, file }: { sid: number; file: string | null }) {
  const st = useStore((s) => s.st)
  const modal = useStore((s) => s.modal)
  const drawer = useStore((s) => s.drawer)
  const banner = useStore((s) => s.banner)
  const busy = useStore((s) => s.busy)
  const split = useStore((s) => s.prefs.split)
  const { load, setActive, set, setPrefs } = useStore.getState()
  const body = useRef<HTMLDivElement>(null)
  useAutoRefresh()

  useEffect(() => {
    load(sid).then(() => setActive(file))
    return () => set({ sid: null, st: null, active: null, modal: null, drawer: false })
  }, [sid]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    document.title = st ? `${st.session.title} · CodeReviewer` : 'CodeReviewer'
  }, [st])

  const drag = (e: React.PointerEvent) => {
    const el = body.current
    if (!el) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      const r = el.getBoundingClientRect()
      const v = Math.min(Math.max((ev.clientX - r.left) / r.width, 240 / r.width), 1 - 420 / r.width)
      useStore.setState((s) => ({ prefs: { ...s.prefs, split: v } }))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setPrefs({ split: useStore.getState().prefs.split })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div className="app">
      <Toolbar />
      {st && <FilterBar />}
      {busy > 0 && <div className="progress" />}
      {banner && (
        <div className="banner">
          <span>{banner}</span>
          <button className="btn ghost small" onClick={() => { setPrefs({ showReviewed: false }); set({ banner: null }) }}>Show only what needs review</button>
          <span className="spacer" />
          <button className="icon-btn" aria-label="Dismiss" onClick={() => set({ banner: null })}><Icon name="close" size={14} /></button>
        </div>
      )}
      {!st ? (
        <div className="diff-empty">{busy ? 'Loading session…' : <>Couldn't load this session. <a href="#/">Back to sessions</a></>}</div>
      ) : (
        <div className="body" ref={body}>
          {/* the docked comments drawer takes its width from the graph, not from the code */}
          <section className="graph-panel" style={{ width: drawer ? `max(240px, calc(${split * 100}% - 360px))` : `${split * 100}%` }} aria-label="Dependency graph">
            <ReactFlowProvider><Graph /></ReactFlowProvider>
          </section>
          <div className="splitter" role="separator" aria-orientation="vertical" onPointerDown={drag}
            onDoubleClick={() => setPrefs({ split: 0.42 })} />
          <section className="right-panel" aria-label="Diff">
            <DiffPanel />
            {drawer && <CommentsDrawer />}
          </section>
        </div>
      )}
      {(modal === 'open' || modal === 'commands') && <QuickOpen key={modal} commands={modal === 'commands'} />}
      {modal === 'quickwins' && <QuickWins />}
      {modal === 'help' && <Help />}
      {modal === 'settings' && <Settings />}
      {modal === 'askllm' && <AskLlm />}
      <Toasts />
    </div>
  )
}

function Toolbar() {
  const st = useStore((s) => s.st)
  const comments = useStore((s) => s.comments)
  const busy = useStore((s) => s.busy)
  const theme = useTheme()
  const { set, refresh } = useStore.getState()
  const read = st?.session.kind === 'read'

  // Progress: fully reviewed files, and the share of changed lines already reviewed.
  const files = st?.files ?? []
  const done = files.filter((f) => f.status === 'reviewed').length
  const partial = files.filter((f) => f.status === 'partial').length
  const total = files.reduce((n, f) => n + (read ? f.lines : f.total[0] + f.total[1]), 0)
  const left = files.reduce((n, f) => n + (f.status === 'reviewed' ? 0 : read ? f.lines : f.stat[0] + f.stat[1]), 0)
  const pct = total ? Math.floor(((total - left) / total) * 100) : 0
  const qwHint = files.some((f) => f.status !== 'reviewed' && f.change !== 'A')

  return (
    <header className="toolbar">
      <a href="#/" className="brand" title="All sessions (⌥S)"><Logo /></a>
      {st && <SessionSwitcher s={st.session} />}
      <span className="spacer" />
      <span className="progress-mini" title={`${done} of ${files.length} files ${read ? 'read' : 'fully reviewed'}${partial ? ` · ${partial} partly` : ''} · ${pct}% of ${read ? 'lines' : 'changed lines'}`}>
        <span className="bar"><i style={{ width: `${pct}%` }} /></span>
        <span className="num">{done}/{files.length} files · {pct}% of lines</span>
      </span>
      <button className="btn primary" disabled={!!files.length && done === files.length}
        title={done === files.length ? `All files ${read ? 'read' : 'reviewed'}` : `Next ${read ? 'unread' : 'unreviewed'} file in dependency order (F8)`} onClick={() => nextUnreviewed(1)}>
        Next <Icon name="next" size={14} />
      </button>
      <span className="divider" />
      {(!read || qwHint) && (
        <button className="btn ghost" disabled={!qwHint} title={qwHint ? `Quick wins: renames, comment-only and formatting changes (${keyOf('quickwins')})` : 'No quick wins left'} onClick={() => set({ modal: 'quickwins' })}>
          <Icon name="sparkle" size={14} />Quick wins
        </button>
      )}
      <button className="btn ghost" title={`${read ? 'Notes' : 'Comments'} (${keyOf('comments')})`} onClick={() => set({ drawer: !useStore.getState().drawer })}>
        <Icon name="comment" size={14} />{read ? 'Notes' : 'Comments'}{comments.length > 0 && <span className="count">{comments.length}</span>}
      </button>
      <button className="icon-btn" title={`Go to file (${keyOf('open')})`} aria-label="Go to file" onClick={() => set({ modal: 'open' })}><Icon name="search" /></button>
      <button className={`icon-btn${busy ? ' spin' : ''}`} title={`Check for new commits (${keyOf('refresh')})`} aria-label="Check for new commits" onClick={() => refresh()}><Icon name="refresh" /></button>
      <button className="icon-btn" title={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme (${keyOf('theme')})`} aria-label="Toggle theme"
        onClick={toggleTheme}><Icon name={theme === 'light' ? 'moon' : 'sun'} /></button>
      <button className="icon-btn" title="Settings" aria-label="Settings" onClick={() => set({ modal: 'settings' })}><Icon name="gear" /></button>
      <button className="icon-btn" title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts" onClick={() => set({ modal: 'help' })}><Icon name="help" /></button>
    </header>
  )
}

const CHANGES: { id: string; label: string }[] = [
  { id: 'A', label: 'added' }, { id: 'M', label: 'changed' }, { id: 'R', label: 'renamed' }, { id: 'D', label: 'removed' },
]

/** Second row: what is left to review per category, and what to show. Chips are toggles. */
function FilterBar() {
  const st = useStore((s) => s.st)
  const prefs = useStore((s) => s.prefs)
  const { setPrefs, set } = useStore.getState()
  const read = st?.session.kind === 'read'
  const [q, setQ] = useState(prefs.pathFilter)
  useEffect(() => setQ(prefs.pathFilter), [prefs.pathFilter])
  useEffect(() => {
    const t = setTimeout(() => q !== useStore.getState().prefs.pathFilter && setPrefs({ pathFilter: q }), 200)
    return () => clearTimeout(t)
  }, [q, setPrefs])

  const cats = useMemo(() => {
    const m = new Map<Category, { a: number; r: number; n: number; lines: number }>()
    for (const f of st?.files ?? []) {
      const c = m.get(f.category) ?? { a: 0, r: 0, n: 0, lines: 0 }
      c.n++
      if (f.status !== 'reviewed') { c.a += f.stat[0]; c.r += f.stat[1]; c.lines += f.lines }
      m.set(f.category, c)
    }
    return m
  }, [st])
  const changes = useMemo(() => {
    const m = new Map<string, { n: number; a: number; r: number }>()
    for (const f of st?.files ?? []) {
      const c = m.get(changeKind(f.change)) ?? { n: 0, a: 0, r: 0 }
      c.n++; c.a += f.total[0]; c.r += f.total[1]
      m.set(changeKind(f.change), c)
    }
    return m
  }, [st])
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
  const solo = (c: Category) => {
    const others = CATS.map((x) => x.id).filter((x) => x !== c)
    const isSolo = others.every((o) => prefs.hiddenCats.includes(o)) && !prefs.hiddenCats.includes(c)
    setPrefs({ hiddenCats: isSolo ? [] : others })
  }

  return (
    <div className="filterbar">
      <span className="fb-label">{read ? 'Left to read' : 'Left to review'}</span>
      {CATS.filter((c) => cats.has(c.id)).map((c) => {
        const v = cats.get(c.id)!
        const on = !prefs.hiddenCats.includes(c.id)
        return (
          <button key={c.id} className={`chip${on ? ' on' : ''}`} aria-pressed={on}
            title={`${c.label}: ${v.n} file${v.n === 1 ? '' : 's'} — click to show/hide, Alt+click to show only these`}
            onClick={(e) => (e.altKey ? solo(c.id) : setPrefs({ hiddenCats: toggle(prefs.hiddenCats, c.id) }))}>
            <span className={`dot cat-${c.id}`} />{c.label}
            {read ? <span className="num">{plural(v.lines, 'line')}</span>
              : <span className="num"><Delta a={v.a} r={v.r} /></span>}
          </button>
        )
      })}
      {!read && (
        <>
          <span className="divider" />
          <span className="fb-label">Show</span>
          {CHANGES.filter((c) => changes.has(c.id)).map((c) => {
            const v = changes.get(c.id)!
            const on = !prefs.hiddenChanges.includes(c.id)
            return (
              <button key={c.id} className={`chip${on ? ' on' : ''}`} aria-pressed={on} title={`${v.n} ${c.label} file${v.n === 1 ? '' : 's'} · +${v.a} −${v.r} in total`}
                onClick={() => setPrefs({ hiddenChanges: toggle(prefs.hiddenChanges, c.id) })}>
                <span className={`cbadge c-${c.id}`}>{c.id}</span>{c.label}<span className="count">{v.n}</span>
              </button>
            )
          })}
        </>
      )}
      <span className="divider" />
      <button className={`chip${prefs.showReviewed ? ' on' : ''}`} aria-pressed={prefs.showReviewed}
        title={`Show ${read ? 'read' : 'reviewed'} files (${keyOf('reviewed')})`} onClick={() => setPrefs({ showReviewed: !prefs.showReviewed })}>
        <Icon name="eye" size={14} />{read ? 'read files' : 'reviewed files'}
      </button>
      <button className={`chip${prefs.attention ? ' on attention' : ''}`} aria-pressed={prefs.attention}
        title="Only files that need attention: changed since review, partly reviewed, or whose dependency changed"
        onClick={() => setPrefs({ attention: !prefs.attention })}>⚠ needs attention</button>
      <input className="input small fb-filter" placeholder="Filter path…" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && setQ('')} aria-label="Filter files by path" spellCheck={false} />
      <span className="spacer" />
      <div className="seg" role="group" aria-label="View">
        <button className={prefs.view === 'graph' ? 'on' : ''} onClick={() => setPrefs({ view: 'graph' })}>Graph</button>
        <button className={prefs.view === 'list' ? 'on' : ''} onClick={() => setPrefs({ view: 'list' })}>List</button>
      </div>
      {prefs.view === 'graph' && (
        <label className="fb-spread" title="Vertical spread of the graph: packed ↔ aligned with neighbours">
          <span className="fb-label">Spread</span>
          <input type="range" min={0} max={3} step={0.05} value={prefs.spread} aria-label="Graph vertical spread"
            onChange={(e) => { setPrefs({ spread: +e.target.value }); set({ reflowTick: useStore.getState().reflowTick + 1 }) }} />
        </label>
      )}
    </div>
  )
}

function SessionSwitcher({ s }: { s: S }) {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<S[]>([])
  useEffect(() => {
    if (open) api.sessions().then(setList).catch(() => {})
  }, [open])
  const refs = s.kind === 'review' ? `${s.base_ref} ← ${s.head_ref.replace(/^refs\/pull\/(\d+)\/head$/, '#$1')}` : s.head_ref
  return (
    <div className="switcher" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <button className="switcher-btn" onClick={() => setOpen(!open)} aria-expanded={open} title={s.source}>
        <span className={`badge mode-${s.kind}`}>{s.kind === 'read' ? 'READ' : 'REVIEW'}</span>
        <span className="stitle">{s.title}</span>
        <span className="sref">{refs}</span>
        <Icon name="chevron" size={12} />
      </button>
      {open && (
        <div className="menu">
          {list.map((x) => (
            <a key={x.id} href={`#/s/${x.id}`} className={`menu-item${x.id === s.id ? ' on' : ''}`} onClick={() => setOpen(false)}>
              <span className={`badge mode-${x.kind}`}>{x.kind === 'read' ? 'READ' : 'REVIEW'}</span>{x.title}
            </a>
          ))}
          <a href="#/" className="menu-item" onClick={() => setOpen(false)}><Icon name="plus" size={14} />New session</a>
        </div>
      )}
    </div>
  )
}
