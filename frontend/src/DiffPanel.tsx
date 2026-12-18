import { DiffEditor, Editor, type Monaco } from '@monaco-editor/react'
import type * as M from 'monaco-editor'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api, type Comment, type FileDetail, type Hunk } from './api'
import { Delta } from './Graph'
import { Icon } from './icons'
import { graphInfo } from './derive'
import { useTheme } from './keys'
import { changeKind, useStore } from './store'
import { Timeline } from './Timeline'
import { GLYPH, ago, monacoLang, plural, splitPath, statusLabel, versionRef } from './util'

type Ed = M.editor.ICodeEditor
type Side = 'orig' | 'mod'
type Span = Pick<Comment, 'line' | 'end_line' | 'start_col' | 'end_col'>
/** A comment being written (no id) or edited, on one side of the diff. */
type Draft = Span & Pick<Comment, 'ref' | 'body' | 'visibility'> & { side: Side; id?: number }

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

/** A span's exact range in `ed`; whole lines when it has no columns. */
function rangeOf(ed: Ed, c: Span): M.IRange {
  const end = c.end_line ?? c.line ?? 1
  return { startLineNumber: c.line ?? 1, startColumn: c.start_col ?? 1, endLineNumber: end, endColumn: c.end_col ?? ed.getModel()?.getLineMaxColumn(end) ?? 1 }
}

const inRange = (r: M.IRange, l: number, col: number) =>
  (l > r.startLineNumber || (l === r.startLineNumber && col >= r.startColumn)) && (l < r.endLineNumber || (l === r.endLineNumber && col <= r.endColumn))

let zoneSeq = 0

/** Put `host` between two lines of `ed`, after line `after`: a view zone keeps the room, and `host` sits in an overlay
 *  widget on top of it, as Monaco's text layer would swallow clicks and keys inside the zone itself. */
function attachZone(ed: Ed, after: number, host: HTMLElement): () => void {
  const id = `cr-zone-${++zoneSeq}`
  host.className = 'line-zone'
  host.style.top = '-100000px' // until Monaco places the zone
  const place = () => {
    const l = ed.getLayoutInfo()
    host.style.left = `${l.contentLeft}px`
    host.style.width = `${l.contentWidth - l.verticalScrollbarWidth}px`
  }
  place()
  const widget: M.editor.IOverlayWidget = { getId: () => id, getDomNode: () => host, getPosition: () => null }
  ed.addOverlayWidget(widget)
  const zone: M.editor.IViewZone = {
    afterLineNumber: after, heightInPx: host.offsetHeight, domNode: document.createElement('div'),
    onDomNodeTop: (top) => { host.style.top = `${top}px` }, // -1e6 while scrolled out or folded away
  }
  let zid = ''
  ed.changeViewZones((a) => { zid = a.addZone(zone) })
  const ro = new ResizeObserver(() => {
    if (host.offsetHeight === zone.heightInPx) return
    zone.heightInPx = host.offsetHeight
    ed.changeViewZones((a) => a.layoutZone(zid))
  })
  ro.observe(host)
  const sub = ed.onDidLayoutChange(place)
  return () => {
    ro.disconnect()
    sub.dispose()
    try {
      ed.changeViewZones((a) => a.removeZone(zid))
      ed.removeOverlayWidget(widget)
    } catch { /* the editor went first (a new range remounts it), taking its zones with it */ }
  }
}

/** React content between two lines of an editor. */
function LineZone({ ed, after, children }: { ed: Ed; after: number; children: ReactNode }) {
  const [host] = useState(() => document.createElement('div'))
  useLayoutEffect(() => attachZone(ed, after, host), [ed, after, host])
  return createPortal(children, host)
}

/** Gutter line that carries a chunk's glyph: its first added line, or for a pure deletion the line right after it
 *  (where inline mode shows the removed lines), or the last line when the deletion is at the end. */
function glyphLine(h: Hunk, lines: number): number {
  return h[3] > h[2] ? h[2] + 1 : Math.max(1, Math.min(lines, h[2] + 1))
}

export function DiffPanel() {
  const sid = useStore((s) => s.sid)
  const active = useStore((s) => s.active)
  const fileTick = useStore((s) => s.fileTick)
  const sideBySide = useStore((s) => s.sideBySide)
  const wrap = useStore((s) => s.wrap)
  const fontSize = useStore((s) => s.diffFontSize)
  const read = useStore((s) => s.st?.session.kind === 'read')
  const isPr = useStore((s) => !!s.st?.session.pr)
  const info = useStore((s) => s.st?.files.find((f) => f.path === s.active))
  const comments = useStore((s) => s.comments)
  const { review, unreview, hunks: hunkAction, run, loadComments, set } = useStore.getState()

  const [d, setD] = useState<FileDetail | null>(null)
  const [range, setRange] = useState<[string, string] | null>(null)
  const [changes, setChanges] = useState<Hunk[]>([])
  const [cur, setCur] = useState(0)
  const [composer, setComposer] = useState<Draft | null>(null)
  const [open, setOpen] = useState<Set<number>>(new Set()) // comments shown under their code (else just highlighted)
  const [eds, setEds] = useState<{ orig: Ed | null; mod: Ed } | null>(null)
  const theme = useTheme()
  const [ready, setReady] = useState(false) // Monaco shows undecorated text until its first diff; cover it
  const modRef = useRef<Ed | null>(null)
  const origRef = useRef<Ed | null>(null)
  const decoIds = useRef<M.editor.IEditorDecorationsCollection | null>(null)
  const cmtDecos = useRef(new Map<Ed, M.editor.IEditorDecorationsCollection>())
  const chunkClick = useRef<(line: number) => void>(() => {})
  const cmtClick = useRef<(side: Side, line: number, col: number) => void>(() => {})
  const draft = useRef<(side: Side, s: M.IRange) => void>(() => {})
  const paneRefs = useRef<Record<Side, string | null | undefined>>({ orig: undefined, mod: undefined })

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
        if (prev?.path !== r.path) { setCur(0); setComposer(null); setOpen(new Set()) }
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
    const id = jumpTo.id
    if (id) setOpen((o) => new Set(o).add(id))
    const c = id && comments.find((x) => x.id === id)
    const ed = c && c.ref !== paneRefs.current.mod && c.ref === paneRefs.current.orig ? origRef.current : modRef.current
    requestAnimationFrame(() => requestAnimationFrame(() => ed?.revealLineInCenter(jumpTo.line)))
    useStore.getState().set({ jumpTo: null })
  }, [jumpTo, active, ready]) // eslint-disable-line react-hooks/exhaustive-deps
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
  // Each side shows the comments left on its version: null = head, a sha = that commit, undefined = a review
  // snapshot, which takes none (its lines aren't in git). In the inline view only the right side is shown.
  const refs: Record<Side, string | null | undefined> = {
    mod: d && to ? versionRef(to, d.head_hash) : undefined,
    orig: d && from && !plain && sideBySide ? versionRef(from, d.head_hash) : undefined,
  }
  paneRefs.current = refs
  const paneOf = (c: Comment): Side | null => (c.ref === refs.mod ? 'mod' : c.ref === refs.orig ? 'orig' : null)
  const shown = comments.flatMap((c) => { const side = c.path === active && paneOf(c); return side ? [{ c, side }] : [] })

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

  // chunk glyphs
  useEffect(() => {
    const mod = modRef.current
    if (!mod || !d) return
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
  }, [changes, d, reviewMode, plain, cur, reviewed, act, read, sideBySide, wrap, fontSize, unfold]) // new options reset the glyph margin

  // commented code is highlighted; a click on it shows the comment underneath
  useEffect(() => {
    if (!eds) return
    const ruler = getComputedStyle(document.documentElement).getPropertyValue('--cmt').trim() // Monaco wants a colour, not a var()
    for (const side of ['orig', 'mod'] as const) {
      const ed = eds[side]
      if (!ed) continue
      const decos: M.editor.IModelDeltaDecoration[] = shown.filter((x) => x.side === side && x.c.line).map(({ c }) => ({
        range: rangeOf(ed, c),
        options: { className: `cr-cmt${open.has(c.id) ? ' open' : ''}`, inlineClassName: 'cr-cmt-text', lineNumberClassName: 'cr-cmt-ln', zIndex: 1, // over the diff's own text fills
          overviewRuler: { color: ruler, position: 7 as M.editor.OverviewRulerLane /* Full */ }, hoverMessage: { value: open.has(c.id) ? 'Click to hide the comment' : 'Click to show the comment' } },
      }))
      if (composer?.side === side && !composer.id) decos.push({ range: rangeOf(ed, composer), options: { className: 'cr-cmt open', zIndex: 1 } })
      let coll = cmtDecos.current.get(ed)
      if (!coll) cmtDecos.current.set(ed, coll = ed.createDecorationsCollection())
      coll.set(decos)
    }
  })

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
    decoIds.current = null
    editor.onDidUpdateDiff(() => { setChanges((editor.getLineChanges() || []).map(toHunk)); setReady(true) })
    hookEditor(editor.getModifiedEditor(), monaco, 'mod')
    hookEditor(orig, monaco, 'orig')
    setEds({ orig, mod: editor.getModifiedEditor() })
  }
  const onPlainMount = (editor: M.editor.IStandaloneCodeEditor, monaco: Monaco) => {
    modRef.current = editor
    origRef.current = null
    decoIds.current = null
    setChanges([])
    setReady(true)
    hookEditor(editor, monaco, 'mod')
    setEds({ orig: null, mod: editor })
  }
  const hookEditor = (ed: Ed, monaco: Monaco, side: Side) => {
    const T = monaco.editor.MouseTargetType
    ed.onMouseDown((e) => {
      if (side === 'mod' && e.target.type === T.GUTTER_GLYPH_MARGIN && e.target.position) {
        chunkClick.current(e.target.position.lineNumber)
        return
      }
      if (e.target.type === T.GUTTER_LINE_NUMBERS && e.target.position) {
        const l = e.target.position.lineNumber
        draft.current(side, { startLineNumber: l, startColumn: 1, endLineNumber: l, endColumn: 1 })
      }
    })
    ed.onMouseUp((e) => {
      if (e.target.type === T.CONTENT_TEXT && e.target.position && ed.getSelection()?.isEmpty())
        cmtClick.current(side, e.target.position.lineNumber, e.target.position.column)
    })
    // "Comment" floats under a selection
    const node = document.createElement('button')
    node.className = 'btn primary cmt-pop'
    node.textContent = 'Comment'
    node.title = 'Comment on the selection (⌥C)'
    node.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); const s = ed.getSelection(); if (s) draft.current(side, s) } // before Monaco clears the selection
    let at: M.IPosition | null = null
    const widget: M.editor.IContentWidget = {
      getId: () => `cmt-pop-${side}`, getDomNode: () => node,
      getPosition: () => at && { position: at, preference: [monaco.editor.ContentWidgetPositionPreference.BELOW, monaco.editor.ContentWidgetPositionPreference.ABOVE] },
    }
    ed.addContentWidget(widget)
    ed.onDidChangeCursorSelection((e) => {
      at = e.selection.isEmpty() || paneRefs.current[side] === undefined ? null : e.selection.getEndPosition()
      ed.layoutContentWidget(widget)
    })
  }

  draft.current = (side, s) => {
    const ed = side === 'orig' ? origRef.current : modRef.current
    const ref = paneRefs.current[side]
    if (!ed || !d) return
    if (ref === undefined) {
      useStore.getState().toast('This side shows one of your reviews, which is not a commit: comment on a commit or the head instead', 'info')
      return
    }
    // a drag down to the start of the next line selects whole lines: that next line isn't part of it
    const end = s.endColumn === 1 && s.endLineNumber > s.startLineNumber ? s.endLineNumber - 1 : s.endLineNumber
    const max = ed.getModel()?.getLineMaxColumn(end) ?? 1
    const endCol = end < s.endLineNumber ? max : s.endColumn
    const whole = s.startColumn === 1 && (endCol === max || (s.startLineNumber === s.endLineNumber && s.startColumn === s.endColumn))
    setComposer({ side, line: s.startLineNumber, end_line: end, start_col: whole ? null : s.startColumn, end_col: whole ? null : endCol,
      ref, body: '', visibility: ref === null ? lastVisibility() : 'private' })
    requestAnimationFrame(() => ed.setPosition({ lineNumber: s.startLineNumber, column: s.startColumn })) // hides "Comment"
  }

  cmtClick.current = (side, line, col) => {
    const ed = side === 'orig' ? origRef.current : modRef.current
    if (!ed) return
    const hits = shown.filter((x) => x.side === side && x.c.line && inRange(rangeOf(ed, x.c), line, col)).map((x) => x.c.id)
    if (!hits.length) return
    const show = !hits.every((id) => open.has(id))
    setOpen((o) => { const n = new Set(o); hits.forEach((id) => (show ? n.add(id) : n.delete(id))); return n })
  }

  chunkClick.current = (line) => {
    if (!reviewMode) return
    const n = modRef.current?.getModel()?.getLineCount() ?? 1
    const i = changes.findIndex((h) => glyphLine(h, n) === line)
    if (i >= 0) { setCur(i); act(i, reviewed(i) ? 'unreview' : 'review') }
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
      const side: Side = origRef.current?.hasTextFocus() ? 'orig' : 'mod'
      const s = (side === 'orig' ? origRef.current : modRef.current)?.getSelection()
      if (!s) return
      // Monaco reports line 1 when nothing was clicked: use the current chunk instead
      const l = s.isEmpty() && s.startLineNumber === 1 && changes[cur] ? glyphLine(changes[cur], modRef.current?.getModel()?.getLineCount() ?? 1) : 0
      draft.current(side, l ? { startLineNumber: l, startColumn: 1, endLineNumber: l, endColumn: 1 } : s)
    }
    diffCommands.resetRange = () => d && setRange(d.default)
  })

  // Stable identity: @monaco-editor/react re-applies `options` whenever the object changes, which would reset the
  // glyph margin the chunk effect turned on (e.g. on every theme toggle).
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
  const saveComment = async () => {
    if (!composer || !sid || !composer.body.trim()) return
    const { side: _, id, ...c } = composer
    if (c.ref === null) try { localStorage.setItem('commentVisibility', c.visibility) } catch { /* ignore */ }
    const r = id ? await run(api.editComment(sid, id, { body: c.body, visibility: c.visibility })) : await run(api.addComment(sid, { ...c, path: active }))
    if (r === undefined) return // failed: keep what was typed
    if (r && typeof r === 'object' && 'id' in r) setOpen((o) => new Set(o).add(r.id as number))
    setComposer(null)
    loadComments()
  }
  const deleteComment = async (id: number) => {
    if ((await run(api.deleteComment(sid!, id))) === undefined) return
    if (composer?.id === id) setComposer(null)
    loadComments()
  }
  // under each commented range: its open comments, and the composer where it was opened
  const zones = new Map<string, { side: Side; after: number; items: ReactNode[] }>()
  const zoneAt = (side: Side, after: number) => {
    const k = `${side}:${after}`
    if (!zones.has(k)) zones.set(k, { side, after, items: [] })
    return zones.get(k)!.items
  }
  // scroll a new composer into view: it opens under the selection, which may be at the bottom of the editor
  const revealZone = (side: Side, line: number) => {
    const ed = side === 'orig' ? origRef.current : modRef.current
    if (!ed) return
    const bottom = line < (ed.getModel()?.getLineCount() ?? 0) ? ed.getTopForLineNumber(line + 1) : ed.getScrollHeight()
    const h = ed.getLayoutInfo().height
    if (bottom > ed.getScrollTop() + h) ed.setScrollTop(bottom - h)
  }
  const composerEl = composer && (
    <InlineComposer key="composer" draft={composer} read={read} github={isPr && composer.ref === null} onChange={setComposer}
      onShown={() => revealZone(composer.side, composer.end_line ?? composer.line ?? 0)}
      onSave={saveComment} onCancel={() => setComposer(null)} onDelete={composer.id ? () => deleteComment(composer.id!) : undefined} />
  )
  for (const { c, side } of shown) {
    if (!c.line || open.has(c.id) || composer?.id === c.id)
      zoneAt(side, c.end_line ?? c.line ?? 0).push(composer?.id === c.id ? composerEl : (
        <CommentCard key={c.id} c={c} onEdit={() => setComposer({ side, ...c })} onDelete={() => deleteComment(c.id)}
          onHide={c.line ? () => setOpen((o) => { const n = new Set(o); n.delete(c.id); return n }) : undefined} />
      ))
  }
  if (composer && !composer.id) zoneAt(composer.side, composer.end_line ?? composer.line ?? 0).push(composerEl)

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
        <button className="btn ghost" title="Comment on the selection or the cursor's line (⌥C) — or select code, or click a line number" onClick={() => diffCommands.comment?.()}><Icon name="comment" size={14} /><span className="lbl">{read ? 'Note' : 'Comment'}</span></button>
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
        {eds && ready && [...zones].map(([k, z]) => eds[z.side] && (
          <LineZone key={k} ed={eds[z.side]!} after={z.after}><div className="cmt-zone">{z.items}</div></LineZone>
        ))}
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

/** A comment shown under its code, with edit / delete. */
function CommentCard({ c, onEdit, onDelete, onHide }: { c: Comment; onEdit: () => void; onDelete: () => void; onHide?: () => void }) {
  const end = c.end_line ?? c.line
  const where = !c.line ? 'File' : `L${c.line}${end !== c.line ? `–${end}` : ''}`
  return (
    <div className="comment-card">
      <div className="comment-meta">
        <span className={`badge ${c.visibility}${c.state === 'published' ? ' published' : ''}`}>{c.state === 'published' ? 'Published' : c.visibility === 'github' ? 'GitHub draft' : 'Private'}</span>
        <span>{where} · {ago(c.created_at)}</span>
        <span className="spacer" />
        {c.state !== 'published' && <button className="icon-btn tiny" title="Edit" aria-label="Edit comment" onClick={onEdit}><Icon name="pencil" size={12} /></button>}
        <button className="icon-btn tiny" title="Delete" aria-label="Delete comment" onClick={onDelete}><Icon name="trash" size={12} /></button>
        {onHide && <button className="icon-btn tiny" title="Hide (click the highlighted code to show it again)" aria-label="Hide comment" onClick={onHide}><Icon name="close" size={12} /></button>}
      </div>
      <div className="comment-body">{c.body}</div>
    </div>
  )
}

function InlineComposer({ draft, read, github, onChange, onShown, onSave, onCancel, onDelete }: {
  draft: Draft; read: boolean; github: boolean; onChange: (d: Draft) => void; onShown: () => void; onSave: () => void; onCancel: () => void; onDelete?: () => void
}) {
  const ta = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { ta.current?.focus(); onShown() }, []) // eslint-disable-line react-hooks/exhaustive-deps -- once on the page (autoFocus runs before LineZone puts it there)
  return (
    <div className="composer inline">
      <textarea ref={ta} rows={3} value={draft.body} placeholder={read ? 'A note in the margin…' : 'Leave a comment…'} aria-label="Comment"
        onChange={(e) => onChange({ ...draft, body: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); onSave() }
          if (e.key === 'Escape') { e.stopPropagation(); onCancel() }
        }} />
      <div className="composer-foot">
        {github && (
          <div className="seg" role="group" aria-label="Visibility">
            <button className={draft.visibility === 'private' ? 'on' : ''} onClick={() => onChange({ ...draft, visibility: 'private' })}>Private</button>
            <button className={draft.visibility === 'github' ? 'on' : ''} onClick={() => onChange({ ...draft, visibility: 'github' })}>GitHub</button>
          </div>
        )}
        <span className="composer-actions">
          {onDelete && <button className="btn danger-ghost" onClick={onDelete}><Icon name="trash" size={14} />Delete</button>}
          <button className="btn ghost" onClick={onCancel}>Cancel</button>
          <button className="btn primary" disabled={!draft.body.trim()} onClick={onSave}>{github && draft.visibility === 'github' ? 'Save draft' : 'Save'} <kbd>⌘↵</kbd></button>
        </span>
      </div>
    </div>
  )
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

function lastVisibility(): Comment['visibility'] {
  try { return useStore.getState().st?.session.pr && localStorage.getItem('commentVisibility') === 'github' ? 'github' : 'private' } catch { return 'private' }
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
