import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api'
import { Delta } from './Graph'
import { Icon } from './icons'
import { COMMANDS } from './keys'
import { reveal, useStore, visibleFiles } from './store'
import { GLYPH, ago, formatQuestions, fuzzy, matchPath, plural, splitPath } from './util'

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
        <button className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => set({ drawer: false })}><Icon name="close" /></button>
      </div>
      <div className="drawer-body">
        {!comments.length && <p className="muted pad">No comments yet. Click a line number in the editor (or press ⌥C) to add one.</p>}
        {byFile.map(([path, cs]) => (
          <div key={path} className="dfile">
            <div className="dpath" title={path}>{'\u200E'}{path}{'\u200E'}</div>
            {cs.map((c) => (
              <button key={c.id} className="dcard" onClick={() => { setActive(path, true); if (c.line) set({ jumpTo: { path, line: c.line } }) }}>
                <div className="comment-meta">
                  {c.line ? `L${c.line}` : 'file'} · <span className={`badge ${c.visibility}${c.state === 'published' ? ' published' : ''}`}>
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

/** ⌥⇧L: the questions left for an LLM, numbered, to copy as one prompt — all, or a selection (⇧-click for a range). */
export function AskLlm() {
  const sid = useStore((s) => s.sid)
  const qs = useStore((s) => s.questions)
  const { set, setActive, run, loadComments, toast } = useStore.getState()
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const last = useRef<number | null>(null)    // index of the last ticked box, where a ⇧-click range starts
  const edits = useRef(new Map<number, string>()) // unsaved bodies: saved on blur, and on close (Esc unmounts before blur)
  const save = (id: number) => {
    const body = edits.current.get(id)
    edits.current.delete(id)
    if (body === undefined || !body.trim() || body === qs.find((q) => q.id === id)?.body) return
    run(api.editComment(sid!, id, { body })).then(loadComments)
  }
  useEffect(() => () => [...edits.current.keys()].forEach(save), []) // eslint-disable-line react-hooks/exhaustive-deps

  const live = qs.filter((q) => picked.has(q.id)) // ids of deleted questions drop out
  const tick = (i: number, shift: boolean) => {
    const next = new Set(picked)
    const on = !picked.has(qs[i].id)
    const [a, b] = shift && last.current !== null ? [Math.min(last.current, i), Math.max(last.current, i)] : [i, i]
    for (let k = a; k <= b; k++) {
      if (on) next.add(qs[k].id)
      else next.delete(qs[k].id)
    }
    last.current = i
    setPicked(next)
  }
  const copy = async (only?: Set<number>) => {
    const latest = qs.map((q) => ({ ...q, body: edits.current.get(q.id) ?? q.body }))
    for (const id of [...edits.current.keys()]) save(id)
    await navigator.clipboard.writeText(formatQuestions(latest, only))
    toast(`Copied ${plural(only ? only.size : qs.length, 'question')}`, 'info')
  }
  const copyMain = () => copy(live.length ? new Set(live.map((q) => q.id)) : undefined)
  const remove = async () => {
    await run(Promise.all(live.map((q) => api.deleteComment(sid!, q.id))))
    setPicked(new Set())
    last.current = null
    loadComments()
  }
  const open = (q: (typeof qs)[number]) => {
    set({ modal: null })
    setActive(q.path, true)
    if (!q.ref && q.line) set({ jumpTo: { path: q.path, line: q.line } }) // lines of another version aren't on screen
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && set({ modal: null })}>
      <div className="modal askllm" role="dialog" aria-label="Ask LLM"
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && qs.length) { e.preventDefault(); copyMain() } }}>
        <div className="modal-head">
          <b>Ask LLM</b><span className="muted">{plural(qs.length, 'question')}</span><span className="spacer" />
          <button className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => set({ modal: null })}><Icon name="close" /></button>
        </div>
        <div className="ask-body">
          {!qs.length && (
            <div className="ask-empty">
              <Icon name="sparkle" size={20} />
              <b>No questions yet</b>
              <span className="muted">Select code on either side of a diff, then click <b>Ask LLM</b>.</span>
            </div>
          )}
          {qs.map((q, i) => {
            const [dir, name] = splitPath(q.path)
            const lines = q.end_line && q.end_line !== q.line ? `${q.line ?? 1}–${q.end_line}` : `${q.line ?? 1}`
            return (
              <div key={q.id} className={`ask-q${picked.has(q.id) ? ' on' : ''}`}>
                <input type="checkbox" aria-label={`Select comment #${i + 1}`} checked={picked.has(q.id)}
                  onChange={() => {}} onClick={(e) => tick(i, e.shiftKey)} />
                <div className="ask-main">
                  <div className="ask-head">
                    <span className="ask-n">#{i + 1}</span>
                    <button className="ask-src" title={q.ref ? 'Open the file (these lines are from an older version)' : 'Show in the diff'} onClick={() => open(q)}>
                      <span className="ask-name">{name}<span className="ask-lines">:{lines}</span></span>
                      <span className="pdir">{'\u200E'}{dir}{'\u200E'}</span>
                    </button>
                    {q.ref && <span className="tagpill mono" title={`Lines from ${q.ref}, an older version`}>@ {q.ref.slice(0, 8)}</span>}
                    <span className="spacer" /><span className="ask-ago">{ago(q.created_at)}</span>
                  </div>
                  <textarea rows={Math.min(8, q.body.split('\n').length)} defaultValue={q.body} aria-label={`Comment #${i + 1}`}
                    onChange={(e) => edits.current.set(q.id, e.target.value)} onBlur={() => save(q.id)} />
                </div>
              </div>
            )
          })}
        </div>
        {qs.length > 0 && <div className="ask-foot">
          <button className="btn ghost" onClick={() => setPicked(live.length === qs.length ? new Set() : new Set(qs.map((q) => q.id)))}>
            {live.length === qs.length ? 'Select none' : 'Select all'}
          </button>
          <span className="muted small">{live.length ? `${live.length} selected` : qs.length > 1 && '⇧-click selects a range'}</span>
          <span className="spacer" />
          {live.length > 0 && <>
            <button className="btn danger-ghost" title="Remove the selected questions as outdated" onClick={remove}><Icon name="trash" size={14} />Remove</button>
            <button className="btn ghost" onClick={() => copy()}><Icon name="copy" size={14} />Copy all</button>
          </>}
          <button className="btn primary" onClick={copyMain}>
            <Icon name="copy" size={14} />{live.length ? `Copy ${live.length} selected` : 'Copy all'} <kbd>⌘↵</kbd>
          </button>
        </div>}
      </div>
    </div>
  )
}

const HELP: [string, string[], [string, string][]][] = [
  ['Navigate', ['open', 'commands', 'nextFile', 'prevFile', 'nextHunk', 'prevHunk', 'sessions'], []],
  ['Review', ['reviewFile', 'reviewHunk', 'undo', 'quickwins', 'comment', 'comments', 'askllm'],
    [['Review a chunk', 'click ○ in the gutter'], ['Comment on a line', 'click its line number'], ['Ask an LLM about code', 'select it, then Ask LLM']]],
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
