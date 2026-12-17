import {
  Background, BackgroundVariant, BaseEdge, Handle, MarkerType, MiniMap, Panel, Position, ReactFlow, SelectionMode,
  useNodesState, useReactFlow, ViewportPortal, type Edge as RFEdge, type EdgeProps, type Node, type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/base.css'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { FileInfo, Status } from './api'
import { graphInfo } from './derive'
import { Icon } from './icons'
import { cablePath, curvePath, layout, neighbour, NH, NW, type Arrow, type Band, type Pos } from './layout'
import { changeKind, useStore, visibleFiles } from './store'
import { GLYPH, fmt, plural, splitPath, statusLabel } from './util'

type Role = 'focus' | 'dep' | 'user' | 'dim' | null
type FileNodeData = { f: FileInfo; active: boolean; cycle: boolean; read: boolean; role: Role; notes: number; level: number; depChanged: boolean }
type FileNode = Node<FileNodeData, 'file'>

/** "+12 −3"; a zero side is muted rather than green/red. */
export function Delta({ a, r }: { a: number; r: number }) {
  return <><span className={a ? 'add' : 'muted'}>+{fmt(a)}</span> <span className={r ? 'del' : 'muted'}>−{fmt(r)}</span></>
}

function Stat({ f, read }: { f: FileInfo; read: boolean }) {
  if (f.binary) return <span className="num muted">binary</span>
  if (read && f.status !== 'invalidated') return <span className="num muted">{plural(f.lines, 'line')}</span>
  return <span className="num"><Delta a={f.stat[0]} r={f.stat[1]} /></span>
}

export function ChangeBadge({ change }: { change: string }) {
  const k = changeKind(change)
  return <span className={`cbadge c-${k}`} title={{ A: 'Added', D: 'Deleted', R: 'Renamed', M: 'Modified' }[k]}>{k}</span>
}

const FileBox = memo(function FileBox({ data, selected }: NodeProps<FileNode>) {
  const { f, active, cycle, read, role, notes, level, depChanged } = data
  const name = splitPath(f.path)[1]
  const [ta, tr] = f.total
  const done = ta + tr ? 1 - (f.stat[0] + f.stat[1]) / (ta + tr) : 0
  return (
    <div className={`node st-${f.status}${active ? ' active' : ''}${selected ? ' selected' : ''}${role ? ` r-${role}` : ''}${f.category === 'test' ? ' test' : ''}`}
      title={`${f.path}\n${statusLabel(f.status, read)}${depChanged ? '\n⚠ A dependency changed after your review' : ''}`}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="stripe">{f.status === 'partial' && <i style={{ height: `${Math.round(done * 100)}%` }} />}</div>
      <div className="node-row">
        <span className={`dot cat-${f.category}`} />
        <span className={`node-name${f.change === 'D' ? ' deleted' : ''}`}>{name}</span>
        {notes > 0 && <span className="node-notes" title={`${notes} comment${notes > 1 ? 's' : ''}`}><Icon name="comment" size={11} />{notes}</span>}
        {cycle && <span className="cycle-dot" title="Part of a dependency cycle" />}
        {depChanged && <span className="warn" title="A dependency changed after your review">⚠</span>}
        <span className="glyph">{GLYPH[f.status]}</span>
      </div>
      <div className="node-row sub">
        {!read && <ChangeBadge change={f.change} />}
        {f.lang && <span className="level" title="Dependency level: L0 depends on no other changed file">L{level}</span>}
        <span className="spacer" />
        <Stat f={f} read={read} />
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  )
})

/** Experimental: a tinted, labelled strip behind each cluster's band (needs a spread ≥ 0.5 to form the bands). */
function ClusterBands({ bands, posRef }: { bands: Band[]; posRef: { current: Map<string, Pos> } }) {
  const right = Math.max(0, ...[...posRef.current.values()].map((p) => p.x)) + NW
  return (
    <ViewportPortal>
      {bands.map((b, i) => (
        <div key={i} className={`cluster-band${i % 2 ? ' alt' : ''}`}
          style={{ transform: `translate(-24px, ${b.top - 20}px)`, width: right + 48, height: b.bottom - b.top + 28 }}>
          <span>{b.label}</span>
        </div>
      ))}
    </ViewportPortal>
  )
}

/** A bundled edge, tied with the rest of its bundle at `data.tie` (see `cablePath`). */
function CableEdge({ sourceX, sourceY, targetX, targetY, style, markerEnd, data }: EdgeProps) {
  const tie = data?.tie as { x: number; y: number } | undefined
  const path = tie ? cablePath(sourceX, sourceY, targetX, targetY, tie) : curvePath(sourceX, sourceY, targetX, targetY)
  return <BaseEdge path={path} style={style} markerEnd={markerEnd} />
}

/** Forward edges. The stock bezier pulls its handles out by only half the horizontal gap, so an edge from far above
 *  into the next column falls almost vertically and turns horizontal under the arrowhead, which then looks bent
 *  off the shaft. Pulling the handles out by up to half the vertical drop gives every edge a visible horizontal
 *  run into the head. */
function FwdEdge({ sourceX, sourceY, targetX, targetY, style, markerEnd }: EdgeProps) {
  return <BaseEdge path={curvePath(sourceX, sourceY, targetX, targetY)} style={style} markerEnd={markerEnd} />
}

/** Cycle edges point right-to-left; arc them through a free lane above or below every box they span (`data.lane`). */
function BackEdge({ sourceX, sourceY, targetX, targetY, style, markerEnd, data }: EdgeProps) {
  const y = (sourceY + targetY) / 2
  const c = y + ((data?.lane as number) - y) / 0.75 // a cubic with equal control heights peaks at 3/4 of the way
  return <BaseEdge path={`M ${sourceX},${sourceY} C ${sourceX + 90},${c} ${targetX - 90},${c} ${targetX},${targetY}`} style={style} markerEnd={markerEnd} />
}

/** y of the closest free horizontal lane (above or below) across all boxes between columns a and b. */
function freeLane(a: Pos, b: Pos, all: Iterable<Pos>): number {
  const lo = Math.min(a.x, b.x) - 40
  const hi = Math.max(a.x, b.x) + NW + 40
  const span = [...all].filter((p) => p.x + NW > lo && p.x < hi)
  const below = Math.max(...span.map((p) => p.y + NH)) + 20
  const above = Math.min(...span.map((p) => p.y)) - 20
  const y = (a.y + b.y) / 2 + NH / 2
  return below - y <= y - above ? below : above
}

const nodeTypes = { file: FileBox }
const edgeTypes = { back: BackEdge, fwd: FwdEdge, cable: CableEdge }
const ARIA = { 'node.a11yDescription.default': 'Click to open the file', 'node.a11yDescription.keyboardDisabled': 'Click to open the file' }
const MINI: Record<Status, string> = { pending: 'var(--st-pending)', partial: 'var(--st-reviewed)', reviewed: 'var(--st-reviewed)', invalidated: 'var(--st-invalid)' }

/** Boxes the user dragged, per session (path -> [x, y]); laid over the computed layout until Reflow. */
const movedKey = () => `pos:${useStore.getState().sid}`
function readMoved(): Record<string, [number, number]> {
  try { return JSON.parse(localStorage.getItem(movedKey()) || '{}') } catch { return {} }
}
function saveMoved(m: Record<string, [number, number]>) {
  try { localStorage.setItem(movedKey(), JSON.stringify(m)) } catch { /* ignore */ }
}

/** Shared by graph and list: deterministic layout of the visible files (reflow only when needed). */
function useLayout() {
  const st = useStore((s) => s.st)
  const prefs = useStore((s) => s.prefs)
  const reflowTick = useStore((s) => s.reflowTick)
  const visible = useMemo(() => visibleFiles(st, prefs), [st, prefs])
  const posRef = useRef<Map<string, Pos>>(new Map())
  const bandsRef = useRef<Band[]>([])
  const lastReflow = useRef(-1)
  useEffect(() => {
    if (!st) return
    const paths = visible.map((f) => f.path)
    // Hiding keeps positions (gaps stay until Reflow); a node without a position (shown again) triggers a reflow.
    if (lastReflow.current !== reflowTick || paths.some((p) => !posRef.current.has(p))) {
      if (lastReflow.current !== -1 && lastReflow.current !== reflowTick) saveMoved({}) // Reflow forgets dragged boxes
      const { pos, order, bands } = layout(paths, st.edges, useStore.getState().prefs.spread)
      for (const [p, [x, y]] of Object.entries(readMoved())) if (pos.has(p)) pos.set(p, { x, y })
      posRef.current = pos
      bandsRef.current = bands
      lastReflow.current = reflowTick
      useStore.getState().set({ order })
    } else {
      const shown = new Set(paths)
      useStore.getState().set({ order: useStore.getState().order.filter((p) => shown.has(p)) })
    }
  }, [st, visible, reflowTick])
  return { st, visible, posRef, bandsRef }
}

export function Graph() {
  const view = useStore((s) => s.prefs.view)
  return (
    <div className="graph-wrap">
      {view === 'list' ? <FileList /> : <FlowGraph />}
      <LegendStrip />
    </div>
  )
}

function FlowGraph() {
  const { st, visible, posRef, bandsRef } = useLayout()
  const showBands = useStore((s) => s.prefs.bands)
  const cables = useStore((s) => s.prefs.cables)
  const active = useStore((s) => s.active)
  const fitTick = useStore((s) => s.fitTick)
  const focusTick = useStore((s) => s.focusTick)
  const comments = useStore((s) => s.comments)
  const order = useStore((s) => s.order)
  const reflowTick = useStore((s) => s.reflowTick)
  const { setActive, set } = useStore.getState()
  const rf = useReactFlow()
  const [hover, setHover] = useState<string | null>(null)
  const [nodes, setNodes, onNodesChange] = useNodesState<FileNode>([])
  // Dragged boxes keep their place (until Reflow); edge routing follows once the drag ends.
  const [moved, setMoved] = useState(0)
  const keepPos = (ns: FileNode[]) => { for (const n of ns) posRef.current.set(n.id, n.position) }
  const savePos = (ns: FileNode[]) => saveMoved({ ...readMoved(), ...Object.fromEntries(ns.map((n) => [n.id, [n.position.x, n.position.y]])) })
  // the store's selection was cleared elsewhere (Esc) -> unselect the nodes too
  const selCount = useStore((s) => s.selection.length)
  useEffect(() => {
    if (!selCount) setNodes((ns) => (ns.some((n) => n.selected) ? ns.map((n) => (n.selected ? { ...n, selected: false } : n)) : ns))
  }, [selCount, setNodes])
  const firstFit = useRef(true)
  const [mini, setMini] = useState(() => { try { return localStorage.getItem('minimap') === '1' } catch { return false } }) // folded by default
  const toggleMini = () => {
    setMini(!mini)
    try { localStorage.setItem('minimap', mini ? '0' : '1') } catch { /* ignore */ }
  }
  const read = st?.session.kind === 'read'
  const info = useMemo(() => (st ? graphInfo(st) : null), [st])
  const notes = useMemo(() => {
    const m = new Map<string, number>()
    for (const c of comments) m.set(c.path, (m.get(c.path) || 0) + 1)
    return m
  }, [comments])

  // Neighbourhood of the hovered (or open) file: its dependencies and its users.
  const focus = hover ?? active
  const roles = useMemo(() => {
    if (!focus || !info) return null
    const m = new Map<string, Role>([[focus, 'focus']])
    for (const d of info.deps.get(focus) || []) m.set(d, 'dep')
    for (const u of info.users.get(focus) || []) if (!m.has(u)) m.set(u, 'user')
    return m
  }, [focus, info])

  useEffect(() => {
    if (!info) return
    setNodes((prev) => {
      const sel = new Set(prev.filter((n) => n.selected).map((n) => n.id))
      return visible.filter((f) => posRef.current.has(f.path)).map((f) => ({
        id: f.path, type: 'file', position: posRef.current.get(f.path)!, width: NW, height: NH,
        selected: sel.has(f.path),
        data: {
          f, active: f.path === active, cycle: info.cycle.has(f.path), read, notes: notes.get(f.path) || 0,
          role: roles ? roles.get(f.path) ?? 'dim' : null, level: info.level.get(f.path) ?? 0, depChanged: info.depChanged.has(f.path),
        },
      }))
    })
  }, [visible, active, info, read, roles, notes, setNodes, reflowTick, posRef, order])

  // Cable ties: forward edges between the same two columns form a bundle, tied halfway between the columns at the mean
  // height of their midpoints. Computed once per layout, not per hover.
  const ties = useMemo(() => {
    const tie = new Map<string, { x: number; y: number }>()
    if (!st || !cables) return tie
    const shown = new Set(visible.map((f) => f.path))
    const groups = new Map<string, { ids: string[]; x: number; ys: number[] }>()
    for (const e of st.edges) {
      const a = posRef.current.get(e.from), b = posRef.current.get(e.to)
      if (!a || !b || a.x >= b.x || !shown.has(e.from) || !shown.has(e.to)) continue
      const g = groups.get(`${a.x}>${b.x}`) ?? { ids: [], x: (a.x + NW + b.x) / 2, ys: [] }
      g.ids.push(`${e.from}>${e.to}`)
      g.ys.push((a.y + b.y) / 2 + NH / 2)
      groups.set(`${a.x}>${b.x}`, g)
    }
    for (const g of groups.values()) {
      const y = g.ys.reduce((s, v) => s + v) / g.ys.length
      for (const id of g.ids) tie.set(id, { x: g.x, y })
    }
    return tie
  }, [st, visible, posRef, order, cables, moved]) // eslint-disable-line react-hooks/exhaustive-deps

  const edges: RFEdge[] = useMemo(() => {
    if (!st) return []
    const shown = new Set(visible.map((f) => f.path))
    const out = st.edges.filter((e) => shown.has(e.from) && shown.has(e.to)).map((e) => {
      const kind = !focus ? null : e.to === focus ? 'dep' : e.from === focus ? 'user' : 'dim'
      const color = e.cycle ? 'var(--edge-cycle)' : kind === 'dep' ? 'var(--edge-dep)' : kind === 'user' ? 'var(--edge-user)' : 'var(--edge)'
      const a = posRef.current.get(e.from)
      const b = posRef.current.get(e.to)
      const on = kind === 'dep' || kind === 'user'
      const back = !!a && !!b && a.x >= b.x
      return {
        id: `${e.from}>${e.to}`, source: e.from, target: e.to, selectable: false,
        type: back ? 'back' : cables ? 'cable' : 'fwd', on,
        data: back ? { lane: freeLane(a, b, posRef.current.values()) } : { tie: ties.get(`${e.from}>${e.to}`) },
        style: { stroke: color, strokeWidth: on || e.cycle ? 1.75 : 1, strokeDasharray: e.cycle ? '4 3' : undefined, opacity: kind === 'dim' ? 0.18 : 1 },
        markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color },
      }
    })
    // the open/hovered file's edges last, so they're drawn over the bundles they run along
    return [...out.filter((e) => !e.on), ...out.filter((e) => e.on)].map(({ on: _, ...e }) => e)
  }, [st, visible, focus, posRef, order, cables, ties, moved]) // eslint-disable-line react-hooks/exhaustive-deps

  const fit = (readable = false) => {
    // Fit the dependency graph itself; the grid of unconnected files (configs, templates…) stays reachable by scrolling.
    const connected = new Set(st?.edges.flatMap((e) => [e.from, e.to]))
    const target = nodes.filter((n) => connected.has(n.id))
    // First view: everything if it stays legible (zoom ≥ 0.6), else the dependency graph; top-aligned, clear of the
    // zoom controls on the left, and starting at the left (dependencies first) when it doesn't fit.
    const { width, height } = document.querySelector('.graph-panel .react-flow')!.getBoundingClientRect()
    const L = 56, T = 24
    const zoomFor = (b: { width: number; height: number }) => Math.min(1, ((width - L - 16) / b.width), (height - 2 * T) / b.height)
    const all = rf.getNodesBounds(nodes)
    const b = !target.length || (readable && zoomFor(all) >= 0.6) ? all : rf.getNodesBounds(target)
    const z = readable ? Math.max(0.6, zoomFor(b)) : zoomFor(b) // Fit (⌥0) shows the whole dependency graph, however small
    const x = b.width * z <= width - L ? L + (width - L - b.width * z) / 2 : L
    rf.setViewport({ x: x - b.x * z, y: T - b.y * z, zoom: z })
  }

  /** Centre the box at `p` at the current zoom, if it's (partly) out of view. */
  const show = (p: Pos) => {
    const box = document.querySelector('.graph-panel .react-flow')!.getBoundingClientRect()
    const { x, y, zoom } = rf.getViewport()
    const sx = p.x * zoom + x, sy = p.y * zoom + y
    if (sx < 0 || sy < 0 || sx + NW * zoom > box.width || sy + NH * zoom > box.height) rf.setCenter(p.x + NW / 2, p.y + NH / 2, { zoom })
  }

  // Arrow keys open the next box that way (only among the selected ones, while several are); the diff editor and text
  // fields keep their arrows.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState()
      const t = e.target as HTMLElement
      if (!e.key.startsWith('Arrow') || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || s.modal) return
      if (t !== document.body && !t.closest('.graph-panel')) return
      e.preventDefault()
      const pool = (s.selection.length > 1 ? s.selection : s.order).filter((p) => posRef.current.has(p))
      const from = s.active && posRef.current.get(s.active)
      const next = from ? neighbour(from, e.key as Arrow, pool.map((p) => [p, posRef.current.get(p)!])) : pool[0]
      if (!next) return
      s.setActive(next)
      show(posRef.current.get(next)!)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [posRef]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (nodes.length && firstFit.current) {
      firstFit.current = false
      setTimeout(() => {
        fit(true)
        // an open file outside that view gets centred at the same zoom
        const a = useStore.getState().active
        const p = a && posRef.current.get(a)
        if (p) show(p)
      }, 50)
    }
  }, [nodes.length]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (fitTick) fit()
  }, [fitTick]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!focusTick) return
    requestAnimationFrame(() => {
      const a = useStore.getState().active
      const p = a && posRef.current.get(a)
      if (p) rf.setCenter(p.x + NW / 2, p.y + NH / 2, { zoom: Math.max(rf.getZoom(), 1) })
    })
  }, [focusTick, rf, posRef])

  if (!st) return null
  return (
    <ReactFlow<FileNode>
      nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={onNodesChange}
      onNodeClick={(e, n) => { if (!e.shiftKey && !e.metaKey && !e.ctrlKey) setActive(n.id) }}
      onNodeMouseEnter={(_, n) => setHover(n.id)} onNodeMouseLeave={() => setHover(null)}
      onSelectionChange={({ nodes: sel }) => set({ selection: sel.map((n) => n.id) })}
      onNodeDrag={(_, __, ns) => keepPos(ns)} onNodeDragStop={(_, __, ns) => { keepPos(ns); savePos(ns); setMoved((m) => m + 1) }}
      nodeDragThreshold={4} snapToGrid snapGrid={[16, 16]} nodesConnectable={false} edgesFocusable={false}
      disableKeyboardA11y // arrow keys would move a selected box without saving it
      panOnDrag selectionKeyCode={['Meta', 'Control']} panOnScroll selectionMode={SelectionMode.Partial} // drag pans or moves a box; ⌘-drag selects
      multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
      minZoom={0.05} maxZoom={2.5} onlyRenderVisibleElements ariaLabelConfig={ARIA}
      proOptions={{ hideAttribution: true }} deleteKeyCode={null}
      elevateEdgesOnSelect={false} // edges stay under the boxes (whose translucent fill dims them), even the open file's
    >
      <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="var(--border-strong)" />
      {showBands && <ClusterBands bands={bandsRef.current} posRef={posRef} />}
      {visible.length === 0 && <EmptyFilters />}
      <SelectionBar />
      <Panel position="bottom-left" className="graph-controls">
        <button className="icon-btn" title="Zoom in" aria-label="Zoom in" onClick={() => rf.zoomIn()}><Icon name="plus" /></button>
        <button className="icon-btn" title="Zoom out" aria-label="Zoom out" onClick={() => rf.zoomOut()}><Icon name="minus" /></button>
        <button className="icon-btn" title="Fit to view (⌥0)" aria-label="Fit to view" onClick={() => fit()}><Icon name="fit" /></button>
        <button className="icon-btn" title="Reflow graph (⌥⇧F)" aria-label="Reflow graph" onClick={() => set({ reflowTick: reflowTick + 1 })}><Icon name="reflow" /></button>
        <button className={`icon-btn${mini ? ' on' : ''}`} title={mini ? 'Hide minimap' : 'Show minimap'} aria-label="Minimap" aria-pressed={mini} onClick={toggleMini}><Icon name="map" /></button>
      </Panel>
      {mini && (
        <MiniMap pannable zoomable position="bottom-right" className="graph-minimap" maskColor="var(--minimap-mask)"
          nodeColor={(n) => MINI[(n.data as FileNodeData).f.status]} nodeStrokeWidth={0} />
      )}
    </ReactFlow>
  )
}

function EmptyFilters() {
  const reset = () => useStore.getState().setPrefs({ hiddenCats: [], hiddenPaths: [], showReviewed: true, hiddenChanges: [], attention: false, pathFilter: '' })
  return (
    <Panel position="top-center" className="graph-empty">
      All files are hidden by filters. <button className="btn ghost" onClick={reset}>Show all</button>
    </Panel>
  )
}

/** Same files, as a list in review (topological) order — handy for big PRs. */
function FileList() {
  const { st, visible } = useLayout()
  const active = useStore((s) => s.active)
  const order = useStore((s) => s.order)
  const read = st?.session.kind === 'read'
  if (!st) return null
  const info = graphInfo(st)
  const idx = new Map(order.map((p, i) => [p, i]))
  const rows = [...visible].sort((a, b) => (idx.get(a.path) ?? 1e9) - (idx.get(b.path) ?? 1e9))
  return (
    <div className="file-list" role="listbox" aria-label="Files in review order">
      {!rows.length && <p className="muted pad">All files are hidden by filters.</p>}
      {rows.map((f) => {
        const [dir, name] = splitPath(f.path)
        return (
          <div key={f.path} role="option" aria-selected={f.path === active} className={`frow st-${f.status}${f.path === active ? ' on' : ''}`}
            onClick={() => useStore.getState().setActive(f.path)} title={f.path}>
            <span className="glyph">{GLYPH[f.status]}</span>
            {!read && <ChangeBadge change={f.change} />}
            <span className="level">{f.lang ? `L${info.level.get(f.path) ?? 0}` : ''}</span>
            <span className={`dot cat-${f.category}`} />
            <span className={`fname${f.change === 'D' ? ' deleted' : ''}`}>{name}</span>
            <span className="fdir">{`‎${dir}‎`}</span>
            {info.depChanged.has(f.path) && <span className="warn" title="A dependency changed after your review">⚠</span>}
            <Stat f={f} read={read} />
          </div>
        )
      })}
    </div>
  )
}

function LegendStrip() {
  const st = useStore((s) => s.st)
  const graph = useStore((s) => s.prefs.view !== 'list')
  const read = st?.session.kind === 'read'
  const counts = useMemo(() => {
    const c: Record<Status, number> = { pending: 0, partial: 0, reviewed: 0, invalidated: 0 }
    for (const f of st?.files ?? []) c[f.status]++
    return c
  }, [st])
  if (!st) return null
  const dc = graphInfo(st).depChanged.size
  const kinds = new Set(st.files.map((f) => changeKind(f.change)))
  return (
    <div className="legend-strip">
      {(['pending', 'partial', 'reviewed', 'invalidated'] as const).filter((s) => s !== 'invalidated' || counts[s]).map((s) => (
        <span key={s} className={`lg st-${s}`}><span className="glyph">{GLYPH[s]}</span>{statusLabel(s, read).toLowerCase()} {counts[s]}</span>
      ))}
      {dc > 0 && <span className="lg"><span className="warn">⚠</span>dependency changed {dc}</span>}
      {!read && <><span className="sep" />
      {(['A', 'M', 'R', 'D'] as const).filter((k) => kinds.has(k)).map((k) => (
        <span key={k} className="lg"><span className={`cbadge c-${k}`}>{k}</span>{{ A: 'added', M: 'modified', R: 'renamed', D: 'deleted' }[k]}</span>
      ))}</>}
      <span className="sep" />
      <span className="lg"><span className="lg-box" />source</span>
      <span className="lg"><span className="lg-box test" />test</span>
      {graph && <><span className="sep" />
      <span className="lg edge-lg"><svg width="20" height="8"><path d="M0 4h14" stroke="var(--edge-dep)" strokeWidth="1.75" /><path d="M14 1l5 3-5 3z" fill="var(--edge-dep)" /></svg>deps</span>
      <span className="lg edge-lg"><svg width="20" height="8"><path d="M0 4h14" stroke="var(--edge-user)" strokeWidth="1.75" /><path d="M14 1l5 3-5 3z" fill="var(--edge-user)" /></svg>users</span>
      {graphInfo(st).cycle.size > 0 && <span className="lg edge-lg"><svg width="20" height="8"><path d="M0 4h14" stroke="var(--edge-cycle)" strokeDasharray="3 2" /><path d="M14 1l5 3-5 3z" fill="var(--edge-cycle)" /></svg>cycle</span>}</>}
    </div>
  )
}

function SelectionBar() {
  const selection = useStore((s) => s.selection)
  const read = useStore((s) => s.st?.session.kind === 'read')
  const rf = useReactFlow()
  if (selection.length < 2) return null
  const { review, unreview, setPrefs, prefs } = useStore.getState()
  const clear = () => rf.setNodes((ns) => ns.map((n) => ({ ...n, selected: false })))
  return (
    <Panel position="top-center" className="sel-bar">
      <span>{selection.length} selected</span>
      <button className="btn primary" onClick={() => review(selection)}><Icon name="check" size={14} />{read ? 'Mark read' : 'Review'}</button>
      <button className="btn ghost" title="Undo the latest review of each selected file" onClick={() => unreview(selection)}><Icon name="undo" size={14} />Reset</button>
      <button className="btn ghost" onClick={() => { setPrefs({ hiddenPaths: [...prefs.hiddenPaths, ...selection] }); clear() }}>Hide</button>
      <button className="icon-btn" aria-label="Clear selection" title="Clear selection (Esc)" onClick={clear}><Icon name="close" size={14} /></button>
    </Panel>
  )
}
