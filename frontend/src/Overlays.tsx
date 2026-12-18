import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api'
import { Delta } from './Graph'
import { Icon } from './icons'
import { COMMANDS } from './keys'
import { reveal, useStore, visibleFiles } from './store'
import { GLYPH, ago, formatForLlm, fuzzy, matchPath, plural, splitPath } from './util'

function Highlight({ text, idx }: { text: string; idx: Set<number> }) {
  return <>{[...text].map((ch, i) => (idx.has(i) ? <b key={i} className="hl">{ch}</b> : ch))}</>
}

/** ⌘P: go to file; ⇧⌘P (or typing ">"): run a command, as in VS Code. */
export function QuickOpen({ commands = false }: { commands?: boolean }) {
  const st = useStore((s) => s.st)
  const prefs = useStore((s) => s.prefs)
  const [q, setQ] = useState(commands ? '>' : '')
  const [i, setI] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.children[i]?.scrollIntoView({ block: 'nearest' }) }, [i]) // keep the keyboard selection visible
  const { set, setActive } = useStore.getState()
  const visible = useMemo(() => new Set(visibleFiles(st, prefs).map((f) => f.path)), [st, prefs])
  const cmd = q.startsWith('>')

  const rows = useMemo(() => {
    if (cmd) {
      const qq = q.slice(1).trim()
      return COMMANDS.filter((c) => !qq || fuzzy(qq, c.title)).slice(0, 50).map((c) => ({ key: c.id, cmd: c, idx: new Set(fuzzy(qq, c.title) || []) }))
    }
    const files = st?.files ?? []
    if (!q) return files.slice(0, 50).map((f) => ({ key: f.path, f, idx: new Set<number>() }))
    return files
      .flatMap((f) => { const m = matchPath(q.trim(), f.path); return m ? [{ f, ...m }] : [] })
      .sort((a, b) => a.score - b.score)
      .filter((x, _, all) => all[0].score >= 4e4 || x.score < 5e4) // a name matched: letters scattered over paths are noise
      .slice(0, 50)
      .map((x) => ({ key: x.f.path, f: x.f, idx: new Set(x.idx) }))
  }, [q, st, cmd])

  const choose = (k: number) => {
    const r = rows[k]
    if (!r) return
    set({ modal: null })
    if ('cmd' in r && r.cmd) { r.cmd.run(); return }
    if ('f' in r && r.f) {
      if (!visible.has(r.f.path)) reveal(r.f.path)
      setActive(r.f.path, true)
    }
  }

  return (
    <div className="scrim top" onMouseDown={(e) => e.target === e.currentTarget && set({ modal: null })}>
      <div className="palette" role="dialog" aria-label="Go to file">
        <div className="palette-input">
          <Icon name="search" />
          <input autoFocus value={q} placeholder="Go to file…  (type > for commands)" onChange={(e) => { setQ(e.target.value); setI(0) }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(rows.length - 1, i + 1)) }
              if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(0, i - 1)) }
              if (e.key === 'Enter') { e.preventDefault(); choose(i) }
              if (e.key === 'Escape') set({ modal: null })
            }} />
        </div>
        <div className="palette-rows" role="listbox" ref={list}>
          {rows.map((r, k) => {
            if ('cmd' in r && r.cmd) {
              return (
                <div key={r.key} role="option" aria-selected={k === i} className={`prow${k === i ? ' on' : ''}`} onMouseEnter={() => setI(k)} onMouseDown={() => choose(k)}>
                  <span className="pname"><Highlight text={r.cmd.title} idx={r.idx} /></span>
                  <span className="spacer" /><Keys keys={r.cmd.keys} />
                </div>
              )
            }
            const f = (r as { f: NonNullable<typeof st>['files'][number] }).f
            const [dir, name] = splitPath(f.path)
            const off = dir.length
            return (
              <div key={r.key} role="option" aria-selected={k === i} className={`prow${k === i ? ' on' : ''}`} onMouseEnter={() => setI(k)} onMouseDown={() => choose(k)}>
                <span className={`glyph st-${f.status}`}>{GLYPH[f.status]}</span>
                <span className={`dot cat-${f.category}`} />
                <span className="pname"><Highlight text={name} idx={new Set([...r.idx].filter((x) => x >= off).map((x) => x - off))} /></span>
                <span className="pdir">{'\u200E'}<Highlight text={dir} idx={r.idx} />{'\u200E'}</span>
                <span className="spacer" />
                {!visible.has(f.path) && <span className="tag">hidden</span>}
                <span className="num"><Delta a={f.stat[0]} r={f.stat[1]} /></span>
              </div>
            )
          })}
          {!rows.length && <div className="prow muted">No matches</div>}
        </div>
      </div>
    </div>
  )
}

export function CommentsDrawer() {
  const st = useStore((s) => s.st)
  const comments = useStore((s) => s.comments)
  const { set, setActive, run, loadComments, toast } = useStore.getState()
  const [summary, setSummary] = useState('')
  const [event, setEvent] = useState('COMMENT')
  const read = st?.session.kind === 'read'
  const isPr = !!st?.session.pr
  const drafts = comments.filter((c) => c.visibility === 'github' && c.state === 'draft')
  const byFile = useMemo(() => {
    const m = new Map<string, typeof comments>()
    for (const c of comments) m.set(c.path, [...(m.get(c.path) || []), c])
    return [...m.entries()]
  }, [comments])

  const publish = async () => {
    if (!confirm(`Publish ${drafts.length} comment(s) to GitHub PR #${st?.session.pr} as one review?`)) return
    const r = await run(api.publish(st!.session.id, summary, event))
    if (r) {
      toast(`Published ${r.published} comment(s)`, 'info', r.url ? { label: 'Open on GitHub', run: () => window.open(r.url) } : undefined)
      setSummary('')
      loadComments()
    }
  }

  return (
    <aside className="drawer" aria-label={read ? 'Notes' : 'Comments'}>
      <div className="modal-head">
        <b>{read ? 'Notes' : 'Comments'}</b>
        <span className="muted">{plural(comments.length, read ? 'note' : 'comment')}{isPr && drafts.length ? ` · ${plural(drafts.length, 'draft')}` : ''}</span>
        <span className="spacer" />
        <button className="btn ghost small" disabled={!comments.length} title="Copy every comment, with its file and lines, as one prompt for an LLM"
          onClick={async () => { await navigator.clipboard.writeText(formatForLlm(comments, st!.head)); toast(`Copied ${plural(comments.length, read ? 'note' : 'comment')} for an LLM`, 'info') }}>
          <Icon name="copy" size={12} />Copy for LLM
        </button>
        <button className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => set({ drawer: false })}><Icon name="close" /></button>
      </div>
      <div className="drawer-body">
        {!comments.length && <p className="muted pad">No comments yet. Click a line number in the editor (or press ⌥C) to add one.</p>}
        {byFile.map(([path, cs]) => (
          <div key={path} className="dfile">
            <div className="dpath" title={path}>{'\u200E'}{path}{'\u200E'}</div>
            {cs.map((c) => (
              <button key={c.id} className="dcard" onClick={() => { setActive(path, true); if (c.line) set({ jumpTo: { path, line: c.line, id: c.id } }) }}>
                <div className="comment-meta">
                  {c.line ? `L${c.line}${c.end_line && c.end_line !== c.line ? `–${c.end_line}` : ''}` : 'file'}{c.ref ? ` @ ${c.ref.slice(0, 8)}` : ''} · <span className={`badge ${c.visibility}${c.state === 'published' ? ' published' : ''}`}>
                    {c.state === 'published' ? 'Published' : c.visibility === 'github' ? 'GitHub draft' : 'Private'}</span> · {ago(c.created_at)}
                </div>
                <div className="comment-body">{c.body}</div>
              </button>
            ))}
          </div>
        ))}
      </div>
      {isPr && (
        <div className="drawer-foot">
          <textarea rows={2} placeholder="Review summary (optional)" value={summary} onChange={(e) => setSummary(e.target.value)} />
          <div className="row">
            <select value={event} onChange={(e) => setEvent(e.target.value)} aria-label="Review type">
              <option value="COMMENT">Comment</option>
              <option value="APPROVE">Approve</option>
              <option value="REQUEST_CHANGES">Request changes</option>
            </select>
            <span className="spacer" />
            <button className="btn primary" disabled={!drafts.length && event !== 'APPROVE' && !summary} onClick={publish}>
              Publish {drafts.length} to GitHub
            </button>
          </div>
          <p className="muted small">Private comments are never published.</p>
        </div>
      )}
    </aside>
  )
}

const HELP: [string, string[], [string, string][]][] = [
  ['Navigate', ['open', 'commands', 'nextFile', 'prevFile', 'nextHunk', 'prevHunk', 'sessions'], []],
  ['Review', ['reviewFile', 'reviewHunk', 'undo', 'quickwins', 'comment', 'comments'],
    [['Review a chunk', 'click ○ in the gutter'], ['Comment on code', 'select it, or click a line number'], ['Show a comment', 'click its highlighted code']]],
  ['Diff', ['inline', 'wrap', 'range'], []],
  ['Graph & filters', ['view', 'attention', 'reviewed', 'catMain', 'catTest', 'catDocs', 'catOther', 'reflow', 'fit', 'focus'],
    [['Pan', 'drag or scroll'], ['Select several files', '⌘-drag, or ⌘/⇧-click'],
      ['Open the next file that way (within the selection)', '← ↑ → ↓']]],
  ['App', ['refresh', 'theme', 'settings', 'help'], [['Close a dialog, clear the selection', 'Esc']]],
]

/** "⌥⇧F" / "Ctrl+Alt+F" → one keycap per key. */
export function Keys({ keys }: { keys: string }) {
  return <span className="keys">{(keys.match(/Ctrl\+|Alt\+|Shift\+|[⌘⌥⇧]|.+$/g) ?? []).map((k, i) => <kbd key={i}>{k.replace(/\+$/, '')}</kbd>)}</span>
}

export const FONT_SIZES = [10, 20] // the diff font's range, px

export function Settings() {
  const set = useStore((s) => s.set)
  const diffFontSize = useStore((s) => s.diffFontSize)
  const setFont = (px: number) => {
    const v = Math.min(FONT_SIZES[1], Math.max(FONT_SIZES[0], px))
    set({ diffFontSize: v })
    try { localStorage.setItem('diffFontSize', String(v)) } catch { /* ignore */ }
  }
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && set({ modal: null })}>
      <div className="modal settings" role="dialog" aria-label="Settings">
        <div className="modal-head"><b>Settings</b><span className="spacer" />
          <button className="icon-btn" aria-label="Close" onClick={() => set({ modal: null })}><Icon name="close" /></button></div>
        <div className="settings-body">
          <label className="settings-row" htmlFor="diff-font">
            <span>Diff font size</span>
            <span className="settings-ctl">
              <button className="icon-btn" aria-label="Smaller" disabled={diffFontSize <= FONT_SIZES[0]} onClick={() => setFont(diffFontSize - 1)}><Icon name="minus" /></button>
              <input id="diff-font" type="range" min={FONT_SIZES[0]} max={FONT_SIZES[1]} step={1} value={diffFontSize} onChange={(e) => setFont(+e.target.value)} />
              <button className="icon-btn" aria-label="Larger" disabled={diffFontSize >= FONT_SIZES[1]} onClick={() => setFont(diffFontSize + 1)}><Icon name="plus" /></button>
              <output className="mono" htmlFor="diff-font">{diffFontSize}px</output>
              <button className="btn ghost" disabled={diffFontSize === 13} onClick={() => setFont(13)}>Reset</button>
            </span>
          </label>
          <pre className="settings-sample mono" style={{ fontSize: diffFontSize }} aria-hidden>{'const answer = 42 // the quick brown fox'}</pre>
        </div>
      </div>
    </div>
  )
}

export function Help() {
  const set = useStore.getState().set
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && set({ modal: null })}>
      <div className="modal help" role="dialog" aria-label="Keyboard shortcuts">
        <div className="modal-head"><b>Keyboard shortcuts</b><span className="spacer" />
          <button className="icon-btn" aria-label="Close" onClick={() => set({ modal: null })}><Icon name="close" /></button></div>
        <div className="help-grid">
          {HELP.map(([title, ids, mouse]) => (
            <section key={title}>
              <h3>{title}</h3>
              {ids.map((id) => COMMANDS.find((c) => c.id === id)!).map((c) => (
                <div key={c.id} className="help-row"><span>{c.title}</span><Keys keys={c.keys} /></div>
              ))}
              {mouse.map(([what, how]) => <div key={what} className="help-row"><span>{what}</span><span className="muted">{how}</span></div>)}
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts)
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span>{t.text}</span>
          {t.action && <button className="btn ghost small" onClick={t.action.run}>{t.action.label}</button>}
        </div>
      ))}
    </div>
  )
}

export function useAutoRefresh() {
  const sid = useStore((s) => s.sid)
  useEffect(() => {
    if (!sid) return
    const tick = () => document.visibilityState === 'visible' && useStore.getState().refresh()
    const t = setInterval(tick, 120_000)
    const onFocus = () => {
      const st = useStore.getState().st
      if (st && Date.now() / 1000 - (st.session.fetched_at || 0) > 60) tick()
    }
    window.addEventListener('focus', onFocus)
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus) }
  }, [sid])
}
