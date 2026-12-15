import { useMonaco } from '@monaco-editor/react'
import { useEffect, useMemo, useState } from 'react'
import { api, type HunkAction, type QuickWin, type QuickWinGroup } from './api'
import { Delta } from './Graph'
import { Icon } from './icons'
import { useTheme } from './keys'
import { useStore } from './store'
import { GLYPH, monacoLang, plural, splitPath } from './util'

const TITLES: Record<string, string> = { comments: 'Comments & docs only', imports: 'Import changes only', whitespace: 'Whitespace / formatting only' }
const HINT: Record<string, string> = {
  rename: 'One identifier swapped for a new one everywhere in the file', comments: 'Only comments or docstrings changed',
  imports: 'Only import lines changed', whitespace: 'Only whitespace or line breaks changed',
}
const KIND: Record<string, string> = { rename: 'Rename', comments: 'Docs', imports: 'Imports', whitespace: 'Format' }

function actions(items: QuickWin[], action: 'review' | 'unreview'): HunkAction[] {
  const by = new Map<string, HunkAction>()
  for (const i of items.filter((x) => (action === 'review') !== x.reviewed)) {
    const a = by.get(i.path) ?? { path: i.path, action, anchor_hash: i.anchor_hash, head_hash: i.head_hash, hunks: [] }
    a.hunks.push(i.hunk)
    by.set(i.path, a)
  }
  return [...by.values()]
}

interface Dir { name: string; path: string; dirs: Dir[]; files: string[] }

/** Folder tree of the given paths, with single-child folder chains compacted ("a/b/c") as in VS Code's Explorer. */
function buildTree(paths: string[]): Dir {
  const root: Dir = { name: '', path: '', dirs: [], files: [] }
  for (const p of paths) {
    let d = root
    const parts = p.split('/')
    for (const part of parts.slice(0, -1)) {
      let next = d.dirs.find((x) => x.name === part)
      if (!next) d.dirs.push(next = { name: part, path: `${d.path}${part}/`, dirs: [], files: [] })
      d = next
    }
    d.files.push(p)
  }
  const compact = (d: Dir): Dir => {
    while (d.dirs.length === 1 && !d.files.length && d.path) d = { ...d.dirs[0], name: `${d.name}/${d.dirs[0].name}` }
    return { ...d, dirs: d.dirs.map(compact).sort((x, y) => x.name.localeCompare(y.name)), files: d.files.sort() }
  }
  return compact(root)
}


export function QuickWins() {
  const sid = useStore((s) => s.sid)!
  const st = useStore((s) => s.st)
  const read = st?.session.kind === 'read'
  const { run, hunks, review, set, setActive } = useStore.getState()
  const [groups, setGroups] = useState<QuickWinGroup[] | null>(null)
  const [hideDone, setHideDone] = useState(false)
  const [scope, setScope] = useState<string | null>(null) // file path, or folder path ending in "/"
  const [closed, setClosed] = useState<Set<string>>(new Set()) // collapsed tree rows (both panels)

  const reload = () => run(api.quickwins(sid)).then((g) => g && setGroups(g))
  useEffect(() => { reload() }, [sid, st]) // eslint-disable-line react-hooks/exhaustive-deps -- st changes after every review, ⌘Z included

  const status = useMemo(() => new Map(st?.files.map((f) => [f.path, f.status])), [st])
  const all = useMemo(() => groups?.flatMap((g) => g.items) ?? [], [groups])
  const pending = all.filter((i) => !i.reviewed)
  // lines that reviewing everything here takes off the review: + head side, − anchor side of each pending chunk
  const closes = pending.reduce((n, { hunk: [os, oe, ms, me] }) => [n[0] + me - ms, n[1] + oe - os], [0, 0])
  const left = useMemo(() => {
    const m = new Map<string, number>()
    for (const i of all) m.set(i.path, (m.get(i.path) || 0) + (i.reviewed ? 0 : 1))
    return m
  }, [all])
  const tree = useMemo(() => buildTree([...left.keys()]), [left])
  const inScope = (p: string) => !scope || p === scope || (scope.endsWith('/') && p.startsWith(scope))

  const doAct = async (items: QuickWin[], action: 'review' | 'unreview') => {
    const a = actions(items, action)
    if (a.length) await hunks(a) // reloads st, which reloads the groups
  }
  const close = () => set({ modal: null })
  const toggle = (k: string) => setClosed((c) => { const n = new Set(c); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const isOpen = (k: string) => !closed.has(k)
  const groupKeys = groups?.map((g) => `g:${g.kind}:${g.key}`) ?? []
  const allCollapsed = groupKeys.length > 0 && groupKeys.every((k) => closed.has(k))

  const dirCount = (d: Dir): number => d.files.reduce((n, f) => n + (left.get(f) || 0), 0) + d.dirs.reduce((n, x) => n + dirCount(x), 0)
  const renderDir = (d: Dir, depth: number): React.ReactNode => (
    <>
      {d.dirs.map((x) => {
        const k = `d:${x.path}`
        const n = dirCount(x)
        return (
          <div key={k} role="treeitem" aria-expanded={isOpen(k)}>
            <div className={`tree-row${scope === x.path ? ' on' : ''}`} style={{ paddingLeft: 4 + depth * 12 }} title={x.path}
              onClick={() => setScope(scope === x.path ? null : x.path)}>
              <button className={`twist${isOpen(k) ? ' open' : ''}`} aria-label={isOpen(k) ? 'Collapse' : 'Expand'} onClick={(e) => { e.stopPropagation(); toggle(k) }}><Icon name="chevron" size={12} /></button>
              <span className="tree-name dir">{x.name}</span>
              {n > 0 && <span className="count">{n}</span>}
            </div>
            {isOpen(k) && <div role="group">{renderDir(x, depth + 1)}</div>}
          </div>
        )
      })}
      {d.files.map((p) => {
        const s = status.get(p) ?? 'pending'
        const n = left.get(p) || 0
        return (
          <div key={p} role="treeitem" className={`tree-row${scope === p ? ' on' : ''}`} style={{ paddingLeft: 4 + depth * 12 + 16 }} title={p}
            onClick={() => setScope(scope === p ? null : p)}>
            <span className={`glyph st-${s}`}>{GLYPH[s]}</span>
            <span className={`tree-name${n ? '' : ' muted'}`}>{splitPath(p)[1]}</span>
            {n > 0 && <span className="count">{n}</span>}
          </div>
        )
      })}
    </>
  )

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal qw" role="dialog" aria-label="Quick wins">
        <div className="modal-head">
          <Icon name="sparkle" />
          <b>Quick wins</b>
          <span className="muted">{groups ? `${plural(pending.length, 'chunk')} left · ${plural(left.size, 'file')}` : 'Analyzing…'}</span>
          {pending.length > 0 && <span className="num qw-closes" title="Lines you take off the review by approving every quick win">closes <Delta a={closes[0]} r={closes[1]} /></span>}
          <span className="spacer" />
          <button className="btn ghost small" disabled={!groupKeys.length} onClick={() => setClosed(allCollapsed ? new Set() : new Set(groupKeys))}>{allCollapsed ? 'Expand all' : 'Collapse all'}</button>
          <label className="check"><input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} /> Hide reviewed</label>
          <button className="btn primary" disabled={!pending.length} onClick={() => doAct(all, 'review')}><Icon name="check" size={14} />{read ? 'Mark' : 'Review'} all {pending.length}</button>
          <button className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={close}><Icon name="close" /></button>
        </div>
        {groups && groups.length === 0 ? (
          <div className="diff-empty"><p>No low-hanging fruit in this diff. Everything here needs a real look.</p></div>
        ) : (
          <div className="qw-body">
            <div className="qw-tree" role="tree" aria-label="Files with quick wins">
              <div className={`tree-row${scope === null ? ' on' : ''}`} onClick={() => setScope(null)}>
                <span className="tree-name">All files</span>{pending.length > 0 && <span className="count">{pending.length}</span>}
              </div>
              {renderDir(tree, 0)}
            </div>
            <div className="qw-right" role="tree" aria-label="Quick wins by group">
              {scope && <div className="qw-scope">Showing <code>{scope}</code> <button className="link" onClick={() => setScope(null)}>Show all</button></div>}
              {groups?.map((g) => {
                const items = g.items.filter((i) => inScope(i.path) && (!hideDone || !i.reviewed))
                if (!items.length) return null
                const gk = `g:${g.kind}:${g.key}`
                const gLeft = items.filter((i) => !i.reviewed).length
                const byFile = new Map<string, QuickWin[]>()
                for (const i of items) byFile.set(i.path, [...(byFile.get(i.path) || []), i])
                return (
                  <section key={gk} className="qw-group" role="treeitem" aria-expanded={isOpen(gk)}>
                    <header onClick={() => toggle(gk)}>
                      <button className={`twist${isOpen(gk) ? ' open' : ''}`} aria-label={isOpen(gk) ? 'Collapse group' : 'Expand group'}><Icon name="chevron" size={14} /></button>
                      <Tick items={items} onAct={doAct} what="group" />
                      <span className={`qw-kind k-${g.kind}`} title={HINT[g.kind]}>{KIND[g.kind]}</span>
                      {g.kind === 'rename' ? <span>{g.key.split(', ').map((pair) => {
                        const [a, b] = pair.split('→')
                        return <code key={pair} className="rename"><span className="del">{a}</span> → <span className="add">{b}</span></code>
                      })}</span> : <span>{TITLES[g.kind]}</span>}
                      <span className="muted">{plural(items.length, 'chunk')} · {plural(byFile.size, 'file')}{gLeft && gLeft < items.length ? ` · ${gLeft} left` : ''}</span>
                      <span className="spacer" />
                      <span onClick={(e) => e.stopPropagation()}>
                        {gLeft > 0
                          ? <button className="btn qw-act" title={`${read ? 'Mark read' : 'Review'} every chunk in this group`} onClick={() => doAct(items, 'review')}><Icon name="check" size={14} />{read ? 'Mark' : 'Review'} all {gLeft}</button>
                          : <button className="btn ghost small" onClick={() => doAct(items, 'unreview')}><Icon name="undo" size={12} />Undo group</button>}
                      </span>
                    </header>
                    {isOpen(gk) && [...byFile.entries()].map(([path, fi]) => {
                      const fk = `f:${gk}|${path}`
                      const [dir, name] = splitPath(path)
                      const s = status.get(path) ?? 'pending'
                      const fLeft = fi.filter((i) => !i.reviewed).length
                      return (
                        <div key={path} className="qw-filesec" role="treeitem" aria-expanded={isOpen(fk)}>
                          <div className="qw-filehead" onClick={() => toggle(fk)}>
                            <button className={`twist${isOpen(fk) ? ' open' : ''}`} aria-label={isOpen(fk) ? 'Collapse file' : 'Expand file'}><Icon name="chevron" size={12} /></button>
                            <Tick items={fi} onAct={doAct} what="file's chunks in this group" />
                            <b>{name}</b><span className="muted qw-dir">{`\u200E${dir}\u200E`}</span>
                            <span className="muted">{plural(fi.length, 'chunk')}</span>
                            <button className="icon-btn tiny" title="Open in the diff" aria-label="Open in the diff" onClick={(e) => { e.stopPropagation(); close(); setActive(path, true) }}><Icon name="next" size={12} /></button>
                            <span className="spacer" />
                            <span onClick={(e) => e.stopPropagation()}>
                              {fi[0].whole_file && s !== 'reviewed'
                                ? <button className="btn ghost small" title="Every change in this file is a quick win" onClick={async () => { await review([path]); reload() }}><Icon name="check" size={12} />Review file</button>
                                : fLeft > 0
                                  ? <button className="btn ghost small" onClick={() => doAct(fi, 'review')}><Icon name="check" size={12} />Review {plural(fLeft, 'chunk')}</button>
                                  : <button className="btn ghost small" onClick={() => doAct(fi, 'unreview')}><Icon name="undo" size={12} />Undo</button>}
                            </span>
                          </div>
                          {isOpen(fk) && fi.map((i) => (
                            <div key={i.hunk.join(':')} role="treeitem" className={`qw-chunk${i.reviewed ? ' done' : ''}`}>
                              {i.reviewed ? (
                                <div className="qw-done">✓ Reviewed · lines {i.hunk[2] + 1}–{Math.max(i.hunk[2] + 1, i.hunk[3])} · <button className="link" onClick={() => doAct([i], 'unreview')}>Undo</button></div>
                              ) : (
                                <>
                                  <button className="icon-btn qw-check" title="Review this chunk" aria-label="Review this chunk" onClick={() => doAct([i], 'review')}><Icon name="check" size={14} /></button>
                                  <ColorDiff item={i} />
                                </>
                              )}
                            </div>
                          ))}
                        </div>
                      )
                    })}
                  </section>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** ○ / ◐ / ✓ for a set of chunks; click reviews the rest, or undoes them all when everything is reviewed. */
function Tick({ items, onAct, what }: { items: QuickWin[]; onAct: (i: QuickWin[], a: 'review' | 'unreview') => void; what: string }) {
  const done = items.filter((i) => i.reviewed).length
  const state = done === 0 ? 'none' : done === items.length ? 'all' : 'some'
  return (
    <button className={`qw-tick ${state}`} aria-label={state === 'all' ? `Undo this ${what}` : `Review this ${what}`}
      title={state === 'all' ? `All reviewed — click to undo this ${what}` : `Click to review this ${what} (${items.length - done} left)`}
      onClick={(e) => { e.stopPropagation(); onAct(items, state === 'all' ? 'unreview' : 'review') }}>
      {state === 'all' ? '✓' : ''}
    </button>
  )
}

/** Unified diff of one chunk, syntax-highlighted by Monaco's colorizer (no editor instance needed). */
function ColorDiff({ item }: { item: QuickWin }) {
  const monaco = useMonaco()
  const theme = useTheme() // token classes depend on the active Monaco theme
  const [html, setHtml] = useState<[string[], string[]] | null>(null)
  useEffect(() => {
    if (!monaco) return
    const lang = monacoLang(item.path)
    const split = (s: string) => s.split(/<br\/?>/).filter((_, i, a) => i < a.length - 1 || a[i] !== '')
    Promise.all([monaco.editor.colorize(item.old.replace(/\n$/, ''), lang, {}), monaco.editor.colorize(item.new.replace(/\n$/, ''), lang, {})])
      .then(([o, n]) => setHtml([item.old ? split(o) : [], item.new ? split(n) : []]))
  }, [monaco, item, theme])
  const [os, , ms] = item.hunk
  if (!html) return <pre className="cdiff">{item.old}{item.new}</pre>
  return (
    <div className="cdiff">
      {html[0].map((l, k) => <div key={`o${k}`} className="cl del"><span className="ln">{os + k + 1}</span><span className="sg">−</span><span dangerouslySetInnerHTML={{ __html: l }} /></div>)}
      {html[1].map((l, k) => <div key={`n${k}`} className="cl add"><span className="ln">{ms + k + 1}</span><span className="sg">+</span><span dangerouslySetInnerHTML={{ __html: l }} /></div>)}
    </div>
  )
}
