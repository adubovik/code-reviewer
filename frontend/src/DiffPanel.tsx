import { DiffEditor, Editor, type Monaco } from '@monaco-editor/react'
import type * as M from 'monaco-editor'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, type Comment, type FileDetail, type Hunk } from './api'
import { Delta } from './Graph'
import { Icon } from './icons'
import { graphInfo } from './derive'
import { useTheme } from './keys'
import { changeKind, useStore } from './store'
import { Timeline } from './Timeline'
import { GLYPH, monacoLang, plural, questionSource, splitPath, statusLabel, versionRef } from './util'

type Ed = M.editor.ICodeEditor

/** Commands the global keymap can call on the open diff. */
export const diffCommands: Partial<Record<'nextHunk' | 'prevHunk' | 'reviewHunk' | 'reviewFile' | 'comment' | 'resetRange', () => void>> = {}

const EDITOR_OPTS: M.editor.IStandaloneEditorConstructionOptions = {
  readOnly: true, minimap: { enabled: false }, fontSize: 13, lineHeight: 20, scrollBeyondLastLine: false,
  fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace', renderLineHighlight: 'none',
  glyphMargin: false, folding: false, automaticLayout: true, domReadOnly: true, stickyScroll: { enabled: false },
  lineDecorationsWidth: 28, // the diff's +/− sits centred here, clear of the line number and the code
}

function toHunk(c: M.editor.ILineChange): Hunk {
  const o = c.originalEndLineNumber === 0 ? [c.originalStartLineNumber, c.originalStartLineNumber] : [c.originalStartLineNumber - 1, c.originalEndLineNumber]
  const m = c.modifiedEndLineNumber === 0 ? [c.modifiedStartLineNumber, c.modifiedStartLineNumber] : [c.modifiedStartLineNumber - 1, c.modifiedEndLineNumber]
  return [o[0], o[1], m[0], m[1]]
}

function overlaps(a: [number, number], b: [number, number]) {
  const lo = Math.max(a[0], b[0])
  const hi = Math.min(a[1], b[1])
  return lo < hi || ((a[0] === a[1] || b[0] === b[1]) && lo <= hi)
}

/** Map a modified-side line number to the original side using the diff's hunks. */
function modToOrig(line: number, hunks: Hunk[]): number {
  let delta = 0
  for (const [os, oe, ms, me] of hunks) {
    if (ms >= line) break
    delta += oe - os - (me - ms)
  }
  return Math.max(0, line + delta)
}

/** Gutter line that carries a chunk's glyph: its first added line, or for a pure deletion the line right after it
 *  (where inline mode shows the removed lines), or the last line when the deletion is at the end. */
function glyphLine(h: Hunk, lines: number): number {
  return h[3] > h[2] ? h[2] + 1 : Math.max(1, Math.min(lines, h[2] + 1))
}

// Monaco's text layer sits above view zones, so clicks are routed via editor.onMouseDown -> zone id -> onClick.
interface Zone { after: number; origAfter?: number; height: number; node: HTMLElement; onClick?: (e: MouseEvent) => void }

function applyZones(ed: Ed | null, ids: string[], zones: { after: number; height: number; node: HTMLElement }[]): string[] {
  if (!ed) return []
  const out: string[] = []
  ed.changeViewZones((acc) => {
    ids.forEach((id) => acc.removeZone(id))
    for (const z of zones) out.push(acc.addZone({ afterLineNumber: z.after, heightInPx: z.height, domNode: z.node, suppressMouseDown: false }))
  })
  return out
}

export function DiffPanel() {
  const sid = useStore((s) => s.sid)
  const active = useStore((s) => s.active)
  const fileTick = useStore((s) => s.fileTick)
  const sideBySide = useStore((s) => s.sideBySide)
  const wrap = useStore((s) => s.wrap)
  const read = useStore((s) => s.st?.session.kind === 'read')
  const isPr = useStore((s) => !!s.st?.session.pr)
  const info = useStore((s) => s.st?.files.find((f) => f.path === s.active))
  const comments = useStore((s) => s.comments)
  const questions = useStore((s) => s.questions)
  const { review, unreview, hunks: hunkAction, run, loadComments, set } = useStore.getState()

  const [d, setD] = useState<FileDetail | null>(null)
  const [range, setRange] = useState<[string, string] | null>(null)
  const [changes, setChanges] = useState<Hunk[]>([])
  const [cur, setCur] = useState(0)
  const [composer, setComposer] = useState<{ line: number | null; end?: number | null; ref?: string | null; id?: number; body: string; visibility: string } | null>(null)
  const theme = useTheme()
  const [ready, setReady] = useState(false) // Monaco shows undecorated text until its first diff; cover it
  const [editorWidth, setEditorWidth] = useState(0) // re-measure comment zones when the editor is resized
  const modRef = useRef<Ed | null>(null)
  const origRef = useRef<Ed | null>(null)
  const zoneIds = useRef<{ mod: string[]; orig: string[] }>({ mod: [], orig: [] })
  const decoIds = useRef<M.editor.IEditorDecorationsCollection | null>(null)
  const zoneClicks = useRef(new Map<string, (e: MouseEvent) => void>())
  const chunkClick = useRef<(line: number) => void>(() => {})
  const ask = useRef<(ed: Ed, side: 'from' | 'to') => void>(() => {})

  useEffect(() => setReady(false), [active])

  // load file detail
  useEffect(() => {
    if (!sid || !active) { setD(null); return }
    let stale = false
    run(api.file(sid, active)).then((r) => {
      if (stale || !r) return
      setD((prev) => {
        // the server's default (from the last review) applies when a file is opened; while it stays open, the range
        // the user is in is kept, so a chunk just reviewed dims in place instead of vanishing
        setRange((rg) => (prev?.path === r.path && rg && rg.every((id) => r.points.some((p) => p.id === id)) ? rg : r.default))
        if (prev?.path !== r.path) { setCur(0); setComposer(null) }
        return r
      })
    })
    return () => { stale = true }
  }, [sid, active, fileTick, run])

  const pts = useMemo(() => new Map(d?.points.map((p) => [p.id, p])), [d])
  const from = range && pts.get(range[0])
  const to = range && pts.get(range[1])
  // The left side is frozen while the file stays open on the same start point: reviewing a chunk updates the
  // review revision in place, and re-feeding Monaco new text would make the chunk vanish and drop its folding.
  // a comment opened from the drawer may sit in a folded region (e.g. on lines already reviewed): show the whole
  // file until the range or file changes, and centre the line
  const jumpTo = useStore((s) => s.jumpTo)
  const [unfold, setUnfold] = useState(false)
  useEffect(() => setUnfold(false), [active, range?.[0], range?.[1]])
  useEffect(() => {
    if (!jumpTo || jumpTo.path !== active || !ready) return
    setUnfold(true)
    requestAnimationFrame(() => requestAnimationFrame(() => modRef.current?.revealLineInCenter(jumpTo.line)))
    useStore.getState().set({ jumpTo: null })
  }, [jumpTo, active, ready])
  // (keyed by the loaded file, not `active`: while the next file loads, `d` is still the previous one, and range ids
  // like "base" repeat across files — keying by `active` froze the previous file's text under the new file's key)
  const frozen = useRef<{ key: string; text: string } | null>(null)
  const fromKey = `${d?.path}|${range?.[0]}`
  if (d && d.path === active && from?.hash && frozen.current?.key !== fromKey) frozen.current = { key: fromKey, text: d.contents[from.hash] ?? '' }
  const original = (frozen.current?.key === fromKey ? frozen.current.text : '') ?? ''
  const modified = (to?.hash && d?.contents[to.hash]) ?? ''
  const lastRev = d && [...d.points].reverse().find((p) => p.kind === 'review')
  // chunks can be reviewed from the anchor (reviewed ones dimmed, click to undo) or from the latest review (default)
  const reviewMode = !!d && !!from && !!to && to.hash === d.head_hash &&
    (from.hash === d.anchor_hash || from.hash === d.reviewed_hash || from.id === lastRev?.id)
  const atHead = !!d && to?.hash === d.head_hash
  const plain = !!d && original === '' && modified !== '' && from?.kind === 'base'
  const fileComments = useMemo(() => [...comments, ...questions].filter((c) => c.path === active && !c.ref), [comments, questions, active])

  // Chunks with unreviewed lines. Monaco and the server (difflib) can place the same pure deletion a line or two
  // apart, so a pending range that overlaps no chunk belongs to the nearest one (the server matches the same way).
  const pendingChunks = useMemo(() => {
    const out = new Set<number>()
    for (const p of d?.pending ?? []) {
      const hit = changes.flatMap((h, i) => (overlaps(p, [h[2], h[3]]) ? [i] : []))
      if (!hit.length && changes.length) {
        const gap = (h: Hunk) => Math.max(p[0] - h[3], h[2] - p[1])
        const i = changes.reduce((b, h, j) => (gap(h) < gap(changes[b]) ? j : b), 0)
        if (gap(changes[i]) <= 3) hit.push(i)
      }
      hit.forEach((i) => out.add(i))
    }
    return out
  }, [d, changes])
  const reviewed = useCallback((i: number) => !!d && !pendingChunks.has(i), [d, pendingChunks])

  const act = useCallback((i: number, action: 'review' | 'unreview') => {
    if (!d || !active || !changes[i]) return
    hunkAction([{ path: active, action, anchor_hash: d.anchor_hash, head_hash: d.head_hash, hunks: [changes[i]] }])
  }, [d, active, changes, hunkAction])

  // comment view zones + chunk glyphs
  useEffect(() => {
    const mod = modRef.current
    if (!mod || !d) return
    const zones: Zone[] = []
    if (atHead) {
      const li = mod.getLayoutInfo()
      const width = li.contentWidth - li.verticalScrollbarWidth
      const byLine = new Map<number, Comment[]>()
      for (const c of fileComments) {
        const at = c.end_line ?? c.line // a question sits under the lines it asks about
        if (at) byLine.set(at, [...(byLine.get(at) || []), c])
      }
      for (const [line, cs] of byLine) {
        const node = document.createElement('div') // Monaco owns this node's size and position
        const box = document.createElement('div')  // ours: as wide as the visible code, not the scroll width
        box.className = 'comment-zone'
        box.style.width = `${width}px`
        node.append(box)
        for (const c of cs) {
          const card = document.createElement('div')
          card.className = 'comment-card'
          const meta = document.createElement('div')
          meta.className = 'comment-meta'
          meta.textContent = c.visibility === 'llm' ? `Ask LLM · ${questionSource(c).split(':').pop()}`
            : c.state === 'published' ? 'Published' : c.visibility === 'github' ? 'GitHub draft' : 'Private'
          const body = document.createElement('div')
          body.className = 'comment-body'
          body.textContent = c.body
          card.append(meta, body)
          box.append(card)
        }
        // measure the wrapped cards off-screen at the real width, so the zone never overlaps the next code line
        box.style.cssText += ';position:absolute;visibility:hidden'
        document.body.append(box)
        const height = box.offsetHeight + 2
        box.style.position = ''
        box.style.visibility = ''
        node.append(box)
        zones.push({
          after: line, origAfter: modToOrig(line, changes), height, node, onClick: (e) => {
            const cards = [...node.querySelectorAll('.comment-card')]
            const k = Math.max(0, cards.findIndex((el) => el.getBoundingClientRect().bottom >= e.clientY))
            const c = cs[k]
            setComposer({ line: c.line, end: c.end_line, ref: c.ref, id: c.id, body: c.body, visibility: c.visibility })
          },
        })
      }
    }
    zoneIds.current.mod = applyZones(mod, zoneIds.current.mod, zones)
    zoneClicks.current = new Map(zoneIds.current.mod.flatMap((id, k) => (zones[k].onClick ? [[id, zones[k].onClick!]] : [])))
    zoneIds.current.orig = applyZones(sideBySide && !plain ? origRef.current : null, zoneIds.current.orig,
      zones.map((z) => ({ after: z.origAfter ?? z.after, height: z.height, node: document.createElement('div') })))
    // one glyph per chunk in the gutter (click to review / undo); reviewed chunks are dimmed
    const chunks = reviewMode && !plain
    mod.updateOptions({ glyphMargin: chunks })
    const decos: M.editor.IModelDeltaDecoration[] = []
    if (chunks) changes.forEach((h, i) => {
      const done = reviewed(i)
      const line = glyphLine(h, mod.getModel()?.getLineCount() ?? 1)
      const verb = read ? 'mark read' : 'review'
      decos.push({
        range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
        options: {
          glyphMarginClassName: `cr-chunk${done ? ' done' : ''}${i === cur ? ' current' : ''}`,
          glyphMarginHoverMessage: { value: `Chunk ${i + 1}/${changes.length} · +${h[3] - h[2]} −${h[1] - h[0]} — ${done ? `${read ? 'read' : 'reviewed'}, click to undo` : `click to ${verb} (⌘⇧↵)`}` },
        },
      })
      const span = h[3] > h[2] ? { startLineNumber: h[2] + 1, endLineNumber: h[3] } : { startLineNumber: line, endLineNumber: line }
      if (done && h[3] > h[2]) decos.push({ range: { ...span, startColumn: 1, endColumn: 1 }, options: { isWholeLine: true, inlineClassName: 'cr-reviewed-text' } })
    })
    if (!decoIds.current) decoIds.current = mod.createDecorationsCollection(decos)
    else decoIds.current.set(decos)
  }, [changes, d, reviewMode, plain, cur, reviewed, act, fileComments, atHead, sideBySide, wrap, read, editorWidth])

  const onDiffMount = (editor: M.editor.IStandaloneDiffEditor, monaco: Monaco) => {
    modRef.current = editor.getModifiedEditor()
    origRef.current = editor.getOriginalEditor()
    // Monaco 0.58 sets wordWrapOverride2 'off' on the left editor while it's hidden (inline view, incl. the moment
    // useInlineViewWhenSpaceIsLimited kicks in during mount) and never clears it, so the left pane stopped wrapping
    const orig = editor.getOriginalEditor()
    orig.onDidLayoutChange((l) => {
      const want = l.contentWidth > 0 ? 'inherit' : 'off' // hidden: just its gutter is laid out
      if (orig.getRawOptions().wordWrapOverride2 !== want) orig.updateOptions({ wordWrapOverride2: want })
    })
    zoneIds.current = { mod: [], orig: [] }
    decoIds.current = null
    editor.onDidUpdateDiff(() => { setChanges((editor.getLineChanges() || []).map(toHunk)); setReady(true) })
    hookEditor(editor.getModifiedEditor(), monaco)
    askButton(orig, monaco, 'from')
    askButton(editor.getModifiedEditor(), monaco, 'to')
  }
  const onPlainMount = (editor: M.editor.IStandaloneCodeEditor, monaco: Monaco) => {
    modRef.current = editor
    origRef.current = null
    zoneIds.current = { mod: [], orig: [] }
    decoIds.current = null
    setChanges([])
    setReady(true)
    hookEditor(editor, monaco)
    askButton(editor, monaco, 'to')
  }
  // "Ask LLM" floats under a selection, on either side of the diff
  const askButton = (ed: Ed, monaco: Monaco, side: 'from' | 'to') => {
    const node = document.createElement('button')
    node.className = 'btn primary ask-pop'
    node.textContent = 'Ask LLM'
    node.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); ask.current(ed, side) } // before Monaco clears the selection
    let at: M.IPosition | null = null
    const widget: M.editor.IContentWidget = {
      getId: () => `ask-llm-${side}`, getDomNode: () => node,
      getPosition: () => at && { position: at, preference: [monaco.editor.ContentWidgetPositionPreference.BELOW, monaco.editor.ContentWidgetPositionPreference.ABOVE] },
    }
    ed.addContentWidget(widget)
    ed.onDidChangeCursorSelection((e) => { at = e.selection.isEmpty() ? null : e.selection.getEndPosition(); ed.layoutContentWidget(widget) })
  }
  const hookEditor = (ed: Ed, monaco: Monaco) => {
    ed.onDidLayoutChange((l) => setEditorWidth(l.contentWidth))
    ed.onMouseDown((e) => {
      if (e.target.type === monaco.editor.MouseTargetType.CONTENT_VIEW_ZONE || e.target.type === monaco.editor.MouseTargetType.GUTTER_VIEW_ZONE) {
        const fn = zoneClicks.current.get((e.target as M.editor.IMouseTargetViewZone).detail.viewZoneId)
        if (fn) { e.event.preventDefault(); fn(e.event.browserEvent) }
        return
      }
      if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && e.target.position) {
        chunkClick.current(e.target.position.lineNumber)
        return
      }
      if (e.target.type === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS && e.target.position) {
        setComposer({ line: e.target.position.lineNumber, body: '', visibility: lastVisibility() })
      }
    })
  }

  chunkClick.current = (line) => {
    if (!reviewMode) return
    const n = modRef.current?.getModel()?.getLineCount() ?? 1
    const i = changes.findIndex((h) => glyphLine(h, n) === line)
    if (i >= 0) { setCur(i); act(i, reviewed(i) ? 'unreview' : 'review') }
  }

  ask.current = (ed, side) => {
    const s = ed.getSelection()
    const p = side === 'from' ? from : to
    if (!s || s.isEmpty() || !p || !d) return
    // a drag down to the start of the next line selects whole lines: that next line isn't part of it
    const end = s.endColumn === 1 && s.endLineNumber > s.startLineNumber ? s.endLineNumber - 1 : s.endLineNumber
    setComposer({ line: s.startLineNumber, end, ref: versionRef(p, d.head_hash), body: '', visibility: 'llm' })
    ed.setPosition(s.getStartPosition()) // collapse the selection: hides the button
  }

  // hunk navigation
  const reveal = useCallback((i: number) => {
    const h = changes[i]
    if (!h || !modRef.current) return
    setCur(i)
    modRef.current.revealLineInCenter(Math.max(1, h[2]))
  }, [changes])

  useEffect(() => {
    diffCommands.nextHunk = () => reveal(Math.min(changes.length - 1, cur + 1))
    diffCommands.prevHunk = () => reveal(Math.max(0, cur - 1))
    diffCommands.reviewHunk = () => {
      if (!reviewMode) return
      const i = changes.findIndex((_, j) => j >= cur && !reviewed(j))
      if (i < 0) return
      act(i, 'review')
      const next = changes.findIndex((_, j) => j > i && !reviewed(j))
      if (next >= 0) reveal(next)
      else setCur(i)
    }
    diffCommands.reviewFile = () => { if (active && atHead && d?.status !== 'reviewed') review([active]) }
    diffCommands.comment = () => {
      const pos = modRef.current?.getPosition()
      const n = modRef.current?.getModel()?.getLineCount() ?? 1
      // Monaco reports line 1 when nothing was clicked: use the current chunk instead
      const line = pos && (pos.lineNumber > 1 || !changes[cur]) ? pos.lineNumber : changes[cur] ? glyphLine(changes[cur], n) : null
      setComposer({ line, body: '', visibility: lastVisibility() })
    }
    diffCommands.resetRange = () => d && setRange(d.default)
  })

  // Stable identity: @monaco-editor/react re-applies `options` whenever the object changes, which would reset the
  // glyph margin the chunk effect turned on (e.g. on every theme toggle).
  const fontSize = useStore((s) => s.diffFontSize)
  const plainOpts = useMemo(() => ({ ...EDITOR_OPTS, fontSize, lineHeight: Math.round(fontSize * 1.54), wordWrap: wrap ? 'on' as const : 'off' as const }), [wrap, fontSize])
  const diffOpts = useMemo(() => ({
    ...plainOpts, renderSideBySide: sideBySide, diffWordWrap: 'inherit' as const, originalEditable: false, ignoreTrimWhitespace: false,
    renderOverviewRuler: true, useInlineViewWhenSpaceIsLimited: true, renderSideBySideInlineBreakpoint: 640, // inline only when really cramped
    hideUnchangedRegions: { enabled: !unfold, contextLineCount: 3, minimumLineCount: 5, revealLineCount: 20 },
  }), [plainOpts, sideBySide, unfold])

  if (!active) return <EmptyDiff />
  // never mount the editor on the previous file's detail: Monaco would fold the old text, then get the new one in place
  if (!d || d.path !== active || !range || !from || !to) return <div className="diff-panel"><div className="diff-empty">Loading…</div></div>

  const status = info?.status ?? d.status
  const [dir, name] = splitPath(active)
  // In the default range the header shows the server's "left to review" (same as the graph node); elsewhere Monaco's diff.
  const [added, removed] = reviewMode && info ? info.stat
    : [changes.reduce((n, h) => n + h[3] - h[2], 0), changes.reduce((n, h) => n + h[1] - h[0], 0)]
  const statsReady = (reviewMode && !!info) || ready
  // progress over the file's whole review (anchor → head), the same whichever range is on screen
  const total = d.chunks
  const done = Math.max(0, total - d.pending.length)
  const lang = monacoLang(active)
  const llm = composer?.visibility === 'llm'
  const saveComment = async () => {
    if (!composer || !sid || !composer.body.trim()) return
    if (composer.visibility !== 'llm') try { localStorage.setItem('commentVisibility', composer.visibility) } catch { /* ignore */ }
    if (composer.id) await run(api.editComment(sid, composer.id, { body: composer.body, visibility: composer.visibility }))
    else await run(api.addComment(sid, { path: active, line: composer.line, end_line: composer.end ?? undefined, ref: composer.ref, body: composer.body, visibility: composer.visibility }))
    setComposer(null)
    loadComments()
  }

  return (
    <div className="diff-panel">
      <div className="diff-head">
        <div className="dh-title">
          <div className="dh-line">
            {/* priority order: what's dropped first when narrow comes last */}
            <b className={`dh-name${info?.change === 'D' ? ' deleted' : ''}`} title={active}>{name}</b>
            {!d.binary && (plain ? <span className="num muted">{plural(modified.split('\n').length - (modified.endsWith('\n') ? 1 : 0), 'line')}</span>
              : <span className="num" title={reviewMode ? 'Left to review in this file' : 'Changes in the selected range'}>
                {statsReady ? <Delta a={added} r={removed} /> : <span className="muted">…</span>}
              </span>)}
            <span className={`pill st-${status}`}>{GLYPH[status]} {status === 'partial' && total ? `${done}/${total}` : statusLabel(status, read)}</span>
            {info && !read && <span className={`tagpill c-${changeKind(info.change)}`}>{CHANGE_TAG[changeKind(info.change)]}</span>}
            {info && <span className="tagpill">{CAT_LABEL[info.category]}</span>}
          </div>
          <div className="dh-line sub" title={active}>
            <span className="dh-path">{`‎${dir}${name}‎`}</span>
            <button className="icon-btn tiny" title="Copy path" aria-label="Copy path" onClick={() => navigator.clipboard?.writeText(active)}><Icon name="copy" size={12} /></button>
            {info && info.old_path !== info.path && <span className="muted">renamed from {info.old_path}</span>}
          </div>
        </div>
        <span className="spacer" />
        {!plain && (
          <div className="seg" role="group" aria-label="Diff layout">
            <button className={sideBySide ? 'on' : ''} title="Side by side (⌥I)" onClick={() => setSideBySide(true)}><Icon name="split" size={14} /><span className="lbl">Split</span></button>
            <button className={!sideBySide ? 'on' : ''} title="Inline (⌥I)" onClick={() => setSideBySide(false)}><Icon name="inline" size={14} /><span className="lbl">Inline</span></button>
          </div>
        )}
        <button className={`btn ghost toggle${wrap ? ' on' : ''}`} aria-pressed={wrap} title="Toggle word wrap (⌥Z)" onClick={() => toggleWrap()}>Wrap</button>
        <button className="btn ghost" title="Questions for an LLM (⌥⇧L) — select code to add one" onClick={() => set({ modal: 'askllm' })}>
          <Icon name="sparkle" size={14} /><span className="lbl">Ask LLM</span>{questions.length > 0 && <span className="count">{questions.length}</span>}
        </button>
        <button className="btn ghost" title="Add a comment at the cursor (⌥C) — or click a line number" onClick={() => diffCommands.comment?.()}><Icon name="comment" size={14} /><span className="lbl">{read ? 'Note' : 'Comment'}</span></button>
        {d.has_revs && <button className="btn ghost" title="Undo the latest review of this file" onClick={() => unreview([active])}><Icon name="undo" size={14} /><span className="lbl">Undo</span></button>}
        <button className="btn primary" disabled={!atHead || status === 'reviewed'}
          title={!atHead ? 'Move the right handle to head to review' : status === 'reviewed' ? 'Already reviewed' : `${read ? 'Mark read' : 'Mark reviewed'} (⌘↵)`}
          onClick={() => review([active])}>
          <Icon name="check" size={14} />{status === 'reviewed' ? (read ? 'Read' : 'Reviewed') : read ? 'Mark read' : 'Mark reviewed'}
        </button>
      </div>
      {d.points.length > 2 || d.has_revs ? (
        <div className="diff-sub">
          <Timeline points={d.points} range={range} dflt={d.default} onChange={setRange} />
          {!reviewMode && <span className="browse-note">Browsing history — chunk review is available in the default range</span>}
        </div>
      ) : null}
      {composer && (
        <div className="composer">
          <div className="composer-head">
            {llm ? <>{composer.id ? 'Edit question' : 'Ask LLM'} · <code>{questionSource({ id: 0, path: active, line: composer.line, end_line: composer.end ?? null, ref: composer.ref ?? null, body: '' })}</code></>
              : <>{composer.id ? 'Edit comment' : 'New comment'} {composer.line ? `· line ${composer.line}` : '· file note'}</>}
            {!llm && !atHead && composer.line && <span className="warn"> · lines refer to the head version</span>}
          </div>
          <textarea autoFocus rows={3} value={composer.body} placeholder={llm ? 'Your question about these lines…' : read ? 'A note in the margin…' : 'Leave a comment…'}
            onChange={(e) => setComposer({ ...composer, body: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); saveComment() }
              if (e.key === 'Escape') { e.stopPropagation(); setComposer(null) }
            }} />
          <div className="composer-foot">
            {isPr && !llm && (
              <div className="seg" role="group" aria-label="Visibility">
                <button className={composer.visibility === 'private' ? 'on' : ''} onClick={() => setComposer({ ...composer, visibility: 'private' })}>Private</button>
                <button className={composer.visibility === 'github' ? 'on' : ''} onClick={() => setComposer({ ...composer, visibility: 'github' })}>GitHub</button>
              </div>
            )}
            <span className="spacer" />
            {composer.id && <button className="btn danger-ghost" onClick={async () => { await run(api.deleteComment(sid!, composer.id!)); setComposer(null); loadComments() }}><Icon name="trash" size={14} />Delete</button>}
            <button className="btn ghost" onClick={() => setComposer(null)}>Cancel</button>
            <button className="btn primary" disabled={!composer.body.trim()} onClick={saveComment}>{isPr && composer.visibility === 'github' ? 'Save draft' : 'Save'} <kbd>⌘↵</kbd></button>
          </div>
        </div>
      )}
      <div className="editor-wrap">
        {!ready && !d.binary && <div className="editor-cover">Computing diff…</div>}
        {d.binary ? (
          <div className="diff-empty">Binary or very large file — the diff can't be shown. You can still {read ? 'mark it read' : 'review it'}.</div>
        ) : plain ? (
          <Editor key={`p:${active}`} value={modified} language={lang} theme={theme === 'light' ? 'cr-light' : 'cr-dark'}
            options={plainOpts} onMount={onPlainMount} />
        ) : (
          <DiffEditor key={`d:${d.path}:${range[0]}:${range[1]}`} /* a new range = fresh models, so Monaco re-folds */ original={original} modified={modified} language={lang}
            theme={theme === 'light' ? 'cr-light' : 'cr-dark'} onMount={onDiffMount} options={diffOpts} />
        )}
      </div>
      <DepsBar path={active} />
      {reviewMode && !plain && changes.length > 0 && (
        <div className="diff-foot">
          <span>{done}/{plural(total, 'chunk')} {read ? 'read' : 'reviewed'}</span>
          <span className="hint"><kbd>F7</kbd>/<kbd>⇧F7</kbd> chunks · click ○ or <kbd>⌘⇧↵</kbd> review chunk · <kbd>⌘↵</kbd> review file · <kbd>F8</kbd> next file</span>
        </div>
      )}
    </div>
  )

  function toggleWrap() {
    set({ wrap: !wrap })
    try { localStorage.setItem('wrap', wrap ? '0' : '1') } catch { /* ignore */ }
  }

  function setSideBySide(v: boolean) {
    set({ sideBySide: v })
    try { localStorage.setItem('sideBySide', v ? '1' : '0') } catch { /* ignore */ }
  }
}

const CHANGE_TAG: Record<string, string> = { A: 'new file', D: 'deleted', R: 'renamed', M: 'modified' }
const CAT_LABEL: Record<string, string> = { main: 'source', test: 'test', docs: 'docs', other: 'other' }

/** Jump straight to what this file depends on and to what uses it. */
function DepsBar({ path }: { path: string }) {
  const st = useStore((s) => s.st)
  if (!st) return null
  const gi = graphInfo(st)
  const status = new Map(st.files.map((f) => [f.path, f.status]))
  const deps = gi.deps.get(path) || []
  const users = gi.users.get(path) || []
  if (!deps.length && !users.length) return null
  const chip = (p: string) => (
    <button key={p} className={`dep-chip st-${status.get(p)}`} title={p} onClick={() => useStore.getState().setActive(p, true)}>
      <span className="glyph">{GLYPH[status.get(p) ?? 'pending']}</span>{splitPath(p)[1]}
    </button>
  )
  return (
    <div className="deps-bar">
      {deps.length > 0 && <div className="deps-row"><span className="fb-label dep">Depends on</span>{deps.map(chip)}</div>}
      {users.length > 0 && <div className="deps-row"><span className="fb-label user">Used by</span>{users.map(chip)}</div>}
    </div>
  )
}

function lastVisibility() {
  try { return useStore.getState().st?.session.pr ? localStorage.getItem('commentVisibility') || 'private' : 'private' } catch { return 'private' }
}

function EmptyDiff() {
  const st = useStore((s) => s.st)
  const comments = useStore((s) => s.comments)
  if (!st) return <div className="diff-panel" />
  const read = st.session.kind === 'read'
  const left = st.files.filter((f) => f.status !== 'reviewed').length
  const drafts = comments.filter((c) => c.visibility === 'github' && c.state === 'draft').length
  return (
    <div className="diff-panel">
      <div className="diff-empty">
        {st.files.length === 0 ? (
          <p>Nothing to review — <code>{st.session.base_ref}</code> and <code>{st.session.head_ref}</code> have identical content.</p>
        ) : left === 0 ? (
          <>
            <p className="big">✓ All {st.files.length} files {read ? 'read' : 'reviewed'}</p>
            {drafts > 0 && <button className="btn primary" onClick={() => useStore.getState().set({ drawer: true })}>Publish {plural(drafts, 'draft comment')}…</button>}
            <a className="btn ghost" href="#/">Back to sessions</a>
          </>
        ) : (
          <>
            <p>Select a file on the graph, press <kbd>⌘P</kbd> to search, or <kbd>F8</kbd> to start with the least-dependent file.</p>
            <button className="btn ghost" onClick={() => nextUnreviewed(1)}><Icon name="next" size={14} />Next {read ? 'unread' : 'unreviewed'} (F8)</button>
          </>
        )}
      </div>
    </div>
  )
}

/** F8 / ⇧F8: walk unreviewed files in graph (topological) order. */
export function nextUnreviewed(dir: 1 | -1) {
  const { st, order, active, setActive } = useStore.getState()
  if (!st) return
  const status = new Map(st.files.map((f) => [f.path, f.status]))
  const todo = order.filter((p) => status.get(p) !== 'reviewed')
  if (!todo.length) return
  const i = active ? order.indexOf(active) : -1
  const pick = dir > 0
    ? todo.find((p) => order.indexOf(p) > i) ?? todo[0]
    : [...todo].reverse().find((p) => order.indexOf(p) < i) ?? todo[todo.length - 1]
  setActive(pick, true)
}
