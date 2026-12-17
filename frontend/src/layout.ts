import type { Edge } from './api'

export const NW = 220
export const NH = 44
const GAP = 10
const STEP = NH + GAP
const BALANCE = 0.15 // column-height weight: a file moves into a column ~7 shorter for one extra column of arrow length
export const COL_GAP = 48 // between columns: 3 background grid divisions (16px)
const FAULT = 64     // extra gap between clusters per unit of spread

/** Clusters of files that import each other more than chance (one Louvain pass: each file moves to the neighbouring
 *  cluster with the best modularity gain until nothing moves). Deterministic: files visited in path order. */
export function clusters(paths: string[], edges: Edge[]): Map<string, number> {
  const adj = new Map<string, Map<string, number>>(paths.map((p) => [p, new Map()]))
  for (const e of edges) {
    if (e.from === e.to || !adj.has(e.from) || !adj.has(e.to)) continue
    adj.get(e.from)!.set(e.to, (adj.get(e.from)!.get(e.to) || 0) + 1)
    adj.get(e.to)!.set(e.from, (adj.get(e.to)!.get(e.from) || 0) + 1)
  }
  const deg = new Map(paths.map((p) => [p, [...adj.get(p)!.values()].reduce((a, b) => a + b, 0)]))
  const m2 = [...deg.values()].reduce((a, b) => a + b, 0) // 2m
  const com = new Map(paths.map((p, i) => [p, i]))
  const tot = new Map(paths.map((p, i) => [i, deg.get(p)!]))
  if (!m2) return com
  for (let round = 0, moved = true; moved && round < 20; round++) {
    moved = false
    for (const p of paths) {
      const own = com.get(p)!
      const k = deg.get(p)!
      const links = new Map<number, number>()
      for (const [q, w] of adj.get(p)!) links.set(com.get(q)!, (links.get(com.get(q)!) || 0) + w)
      tot.set(own, tot.get(own)! - k)
      const gain = (c: number) => (links.get(c) || 0) - (tot.get(c)! * k) / m2
      let best = own
      for (const c of links.keys()) if (gain(c) > gain(best) + 1e-9) best = c
      tot.set(best, tot.get(best)! + k)
      if (best !== own) { com.set(p, best); moved = true }
    }
  }
  return com
}

export type Pos = { x: number; y: number }

/** One smooth curve, its handles pulled out by up to half the vertical drop so it runs into the arrowhead level. */
export function curvePath(sx: number, sy: number, tx: number, ty: number): string {
  const off = Math.max((tx - sx) / 2, Math.min(Math.abs(ty - sy) / 2, 120))
  return `M ${sx},${sy} C ${sx + off},${sy} ${tx - off},${ty} ${tx},${ty}`
}

const BETA = 0.85 // how strongly an edge is pulled to its bundle's tie point: 0 = no bundling, 1 = through the tie

/** A bundled edge: a cubic B-spline (smooth everywhere, no corners) from the source through a tie point shared by the
 *  edges of its bundle to the target. The spline leaves and arrives level, so the arrowhead sits on the shaft, and
 *  bends gradually over the whole run instead of at the ends. The tie is straightened toward the edge's own midpoint by
 *  `BETA` (Holten's bundling strength), so bundles are soft and edges stay apart where they fan out. */
export function cablePath(sx: number, sy: number, tx: number, ty: number, tie: { x: number; y: number }): string {
  if (tx - sx <= COL_GAP + 1) return curvePath(sx, sy, tx, ty) // adjacent columns: one gap, nothing to bundle in it
  const d = Math.min((tx - sx) / 3, 160) // how far the spline keeps level at each end
  // the tie's height is clamped to the edge's own span: a monotone control polygon gives a monotone curve (no hooks)
  const ty0 = Math.min(Math.max(tie.y, Math.min(sy, ty)), Math.max(sy, ty))
  const m = { x: BETA * tie.x + (1 - BETA) * (sx + tx) / 2, y: BETA * ty0 + (1 - BETA) * (sy + ty) / 2 }
  const S = { x: sx, y: sy }, T = { x: tx, y: ty }
  const q = [S, S, S, { x: sx + d, y: sy }, m, { x: tx - d, y: ty }, T, T, T] // ends tripled: the spline starts on S, ends on T
  const mix = (ws: number[], ps: { x: number; y: number }[]) => {
    const w = ws.reduce((x, y) => x + y)
    const c = (k: 'x' | 'y') => Math.round(ps.reduce((acc, pt, i) => acc + ws[i] * pt[k], 0) / w * 10) / 10
    return `${c('x')},${c('y')}`
  }
  let path = `M ${sx},${sy}`
  for (let i = 1; i + 2 < q.length; i++) { // each uniform B-spline segment as a Bézier
    const [p1, p2, p3] = [q[i], q[i + 1], q[i + 2]]
    path += ` C ${mix([2, 1], [p1, p2])} ${mix([1, 2], [p1, p2])} ${mix([1, 4, 1], [p1, p2, p3])}`
  }
  return path
}
/** A cluster's horizontal band (graph coordinates), drawn behind its files once the spread separates them. */
export type Band = { top: number; bottom: number; label: string }

/** Longest dependency chain under each file, ignoring edges that close a cycle. L0 = depends on nothing. */
export function levels(paths: string[], edges: Edge[]): Map<string, number> {
  const deps = new Map<string, string[]>()
  for (const e of edges) if (!e.cycle) deps.set(e.to, [...(deps.get(e.to) || []), e.from])
  const level = new Map<string, number>()
  const lv = (p: string): number => {
    const known = level.get(p)
    if (known !== undefined) return known
    level.set(p, 0) // guard
    const l = Math.max(-1, ...(deps.get(p) || []).map(lv)) + 1
    level.set(p, l)
    return l
  }
  for (const p of paths) lv(p)
  return level
}

/** Column per file, starting from its level (leftmost possible) and moving files one at a time to the column in
 *  [rightmost dep + 1, leftmost user − 1] with the lowest cost. Each move strictly lowers the total, so it ends. */
export function columns(paths: string[], edges: Edge[]): Map<string, number> {
  const col = levels(paths, edges)
  const flat = edges.filter((e) => !e.cycle)
  const deps = new Map<string, string[]>()
  const users = new Map<string, string[]>()
  for (const e of flat) {
    deps.set(e.to, [...(deps.get(e.to) || []), e.from])
    users.set(e.from, [...(users.get(e.from) || []), e.to])
  }
  const last = Math.max(...col.values())
  const size = new Array(last + 1).fill(0)
  for (const c of col.values()) size[c]++
  for (let round = 0, moved = true; moved && round < 50; round++) {
    moved = false
    for (const p of paths) {
      const ds = (deps.get(p) || []).map((d) => col.get(d)!)
      const us = (users.get(p) || []).map((u) => col.get(u)!)
      const lo = Math.max(-1, ...ds) + 1
      const hi = Math.min(last + 1, ...us) - 1
      const cur = col.get(p)!
      size[cur]--
      const cost = (c: number) => ds.reduce((s, d) => s + c - d, 0) + us.reduce((s, u) => s + u - c, 0) + BALANCE * 2 * size[c]
      let best = cur
      for (let c = lo; c <= hi; c++) if (cost(c) < cost(best) - 1e-9) best = c
      size[best]++
      if (best !== cur) { col.set(p, best); moved = true }
    }
  }
  // drop columns that ended up empty
  const used = [...new Set(col.values())].sort((a, b) => a - b)
  for (const [p, c] of col) col.set(p, used.indexOf(c))
  return col
}

/** Deterministic layered layout, deps left of dependents. Column: each file may sit anywhere between its
 *  rightmost dependency and leftmost user; we pick columns minimising arrow length + BALANCE·Σ(column size)²,
 *  so a file sits near the side it has more arrows to, without overloading a column.
 *  Order within columns: barycenter sweeps (ties broken by the neighbour set, so files sharing deps/users sit
 *  together), keeping the order with the fewest arrow crossings, then adjacent swaps that remove crossings.
 *  Within a column, files of the same cluster (see `clusters`) stay together. `spread` opens the fault lines:
 *  at 0 every column is packed and pulled toward its neighbours (compact); toward 1 the layout morphs into
 *  horizontal bands, one per cluster and shared by all columns, and the empty space between bands keeps growing
 *  (FAULT·spread) — so a larger spread shows where the change splits into independent parts. Both layouts keep
 *  the same in-column order and ≥ GAP between boxes, so every blend is overlap-free.
 *  Files without edges go in a path-sorted grid below. */
export function layout(paths: string[], edges: Edge[], spread = 0.5): { pos: Map<string, Pos>; order: string[]; bands: Band[] } {
  const set = new Set(paths)
  const es = edges.filter((e) => set.has(e.from) && set.has(e.to) && e.from !== e.to)
  const connected = new Set(es.flatMap((e) => [e.from, e.to]))
  const sorted = [...paths].sort()
  const pos = new Map<string, Pos>()
  const bands: Band[] = []
  let width = 4 * (NW + GAP)
  let bottom = 0
  if (connected.size) {
    const deps = new Map<string, string[]>()
    const users = new Map<string, string[]>()
    const inc = new Map<string, Edge[]>()
    for (const e of es) {
      deps.set(e.to, [...(deps.get(e.to) || []), e.from])
      users.set(e.from, [...(users.get(e.from) || []), e.to])
      if (!e.cycle) for (const p of [e.from, e.to]) inc.set(p, [...(inc.get(p) || []), e])
    }
    const nbrs = (p: string) => [...(deps.get(p) || []), ...(users.get(p) || [])]
    const sig = new Map([...connected].map((p) => [p, `${[...(deps.get(p) || [])].sort()}|${[...(users.get(p) || [])].sort()}`]))
    const cluster = clusters(sorted.filter((p) => connected.has(p)), es)
    // a band per 2-3 files is noise: fold small clusters into the big one they share the most imports with
    const size = new Map<number, number>()
    for (const c of cluster.values()) size.set(c, (size.get(c) || 0) + 1)
    // (repeated, so a file linked only to other small clusters still ends up in a big one)
    for (let moved = true, pass = 0; moved && pass < 5; pass++) {
      moved = false
      for (const [p, c] of [...cluster]) {
        if (size.get(c)! > 3) continue
        const links = new Map<number, number>()
        for (const q of nbrs(p)) { const k = cluster.get(q)!; if (k !== c && size.get(k)! >= size.get(c)!) links.set(k, (links.get(k) || 0) + 1) }
        const to = [...links].sort((a, b) => b[1] - a[1] || size.get(b[0])! - size.get(a[0])! || a[0] - b[0])[0]?.[0]
        if (to === undefined) continue
        cluster.set(p, to); size.set(c, size.get(c)! - 1); size.set(to, size.get(to)! + 1); moved = true
      }
    }
    const col = columns(sorted.filter((p) => connected.has(p)), es)
    const cols: string[][] = []
    for (const p of sorted) if (connected.has(p)) (cols[col.get(p)!] ||= []).push(p)

    // y: packed, each column centred on 0, so columns of different heights are comparable
    const y = new Map<string, number>()
    const pack = (col: string[]) => col.forEach((p, k) => y.set(p, (k - (col.length - 1) / 2) * STEP))
    const mean = (ps: string[], dflt: number) => (ps.length ? ps.reduce((s, n) => s + y.get(n)!, 0) / ps.length : dflt)
    const sweep = (col: string[], by: (p: string) => string[]) => {
      const key = new Map(col.map((p) => [p, mean(by(p), y.get(p)!)]))
      col.sort((a, b) => key.get(a)! - key.get(b)! || sig.get(a)!.localeCompare(sig.get(b)!) || a.localeCompare(b))
      pack(col)
    }

    // Crossings of arrows drawn as straight segments (column, y); cycle edges are drawn as arcs below, skipped.
    const flat = es.filter((e) => !e.cycle)
    const orient = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax))
    const cross = (a: Edge, b: Edge) => {
      if (a.from === b.from || a.from === b.to || a.to === b.from || a.to === b.to) return 0
      const [x1, y1, x2, y2] = [col.get(a.from)!, y.get(a.from)!, col.get(a.to)!, y.get(a.to)!]
      const [x3, y3, x4, y4] = [col.get(b.from)!, y.get(b.from)!, col.get(b.to)!, y.get(b.to)!]
      return orient(x1, y1, x2, y2, x3, y3) * orient(x1, y1, x2, y2, x4, y4) < 0 &&
        orient(x3, y3, x4, y4, x1, y1) * orient(x3, y3, x4, y4, x2, y2) < 0 ? 1 : 0
    }
    // ponytail: O(E²) count, fine for a few hundred edges; sweep-line counting if PRs get much bigger
    const total = () => { let n = 0; for (let i = 0; i < flat.length; i++) for (let j = i + 1; j < flat.length; j++) n += cross(flat[i], flat[j]); return n }
    const local = (ps: string[]) => { const mine = [...new Set(ps.flatMap((p) => inc.get(p) || []))]; let n = 0; for (const a of mine) for (const b of flat) n += cross(a, b); return n }

    cols.forEach(pack)
    let best = cols.map((c) => [...c])
    let bestN = total()
    for (let i = 0; i < 6 && bestN; i++) {
      for (let c = 1; c < cols.length; c++) sweep(cols[c], (p) => deps.get(p) || [])
      for (let c = cols.length - 2; c >= 0; c--) sweep(cols[c], (p) => users.get(p) || [])
      const n = total()
      if (n < bestN) { bestN = n; best = cols.map((c) => [...c]) }
    }
    best.forEach((c, k) => { cols[k] = c; pack(c) })
    for (let round = 0, better = true; better && round < 4; round++) {
      better = false
      for (const col of cols) {
        for (let k = 0; k + 1 < col.length; k++) {
          const [a, b] = [col[k], col[k + 1]]
          const before = local([a, b])
          ;[col[k], col[k + 1]] = [b, a]
          pack(col)
          if (local([a, b]) < before) better = true
          else { [col[k], col[k + 1]] = [a, b]; pack(col) }
        }
      }
    }

    // Keep each cluster contiguous in its column, clusters ordered by where their members sit (stable inside).
    const band = new Map<number, number[]>()
    for (const col of cols) for (const p of col) band.set(cluster.get(p)!, [...(band.get(cluster.get(p)!) || []), y.get(p)!])
    const bandY = new Map([...band].map(([c, ys]) => [c, ys.reduce((a, b) => a + b, 0) / ys.length]))
    for (const col of cols) {
      const at = new Map(col.map((p, k) => [p, k]))
      col.sort((a, b) => bandY.get(cluster.get(a)!)! - bandY.get(cluster.get(b)!)! || cluster.get(a)! - cluster.get(b)! || at.get(a)! - at.get(b)!)
    }

    // compact: each column packed and centred, then pulled halfway toward its neighbours' mean height
    cols.forEach(pack)
    const compact = new Map<string, number>()
    for (const col of cols) {
      const ideal = col.map((p) => mean(nbrs(p), y.get(p)!))
      const fit: number[] = []
      ideal.forEach((v, k) => fit.push(k ? Math.max(v, fit[k - 1] + STEP) : v))
      const shift = ideal.reduce((s, v, k) => s + v - fit[k], 0) / col.length
      col.forEach((p, k) => compact.set(p, y.get(p)! + 0.5 * (fit[k] + shift - y.get(p)!)))
    }
    // banded: one horizontal band per cluster, as tall as its largest share of a column, FAULT·spread apart
    const order = [...bandY.keys()].sort((a, b) => bandY.get(a)! - bandY.get(b)! || a - b)
    const rows = new Map(order.map((c) => [c, Math.max(...cols.map((col) => col.filter((p) => cluster.get(p) === c).length))]))
    const bandTop = new Map<number, number>()
    let h = 0
    for (const c of order) { bandTop.set(c, h); h += rows.get(c)! * STEP + FAULT * spread }
    h -= FAULT * spread + GAP
    const banded = new Map<string, number>()
    for (const col of cols) {
      for (const c of order) {
        const mine = col.filter((p) => cluster.get(p) === c)
        mine.forEach((p, k) => banded.set(p, bandTop.get(c)! + ((rows.get(c)! - mine.length) / 2 + k) * STEP - h / 2))
      }
    }
    const b = Math.min(2 * spread, 1) // bands are fully formed at 0.5; beyond that only the fault lines widen
    cols.forEach((col, c) => col.forEach((p) => pos.set(p, { x: c * (NW + COL_GAP), y: compact.get(p)! + b * (banded.get(p)! - compact.get(p)!) })))
    if (b === 1 && order.length > 1) {
      const deg = (p: string) => nbrs(p).length
      for (const c of order) {
        const mine = [...cluster].filter(([, k]) => k === c).map(([p]) => p)
        const hub = mine.reduce((a, p) => (deg(p) > deg(a) ? p : a))
        bands.push({ top: banded.get(mine.reduce((a, p) => (banded.get(p)! < banded.get(a)! ? p : a)))!, bottom: 0, label: `${hub.split('/').pop()} · ${mine.length} file${mine.length > 1 ? 's' : ''}` })
        bands[bands.length - 1].bottom = Math.max(...mine.map((p) => banded.get(p)!)) + NH
      }
    }
    const top = Math.min(...[...pos.values()].map((v) => v.y))
    for (const v of pos.values()) v.y = Math.round(v.y - top)
    for (const band of bands) { band.top = Math.round(band.top - top); band.bottom = Math.round(band.bottom - top) }
    const xs = [...pos.values()]
    width = Math.max(width, Math.max(...xs.map((v) => v.x)) + NW)
    bottom = Math.max(...xs.map((v) => v.y)) + NH + 40
  }
  const order = [...pos.entries()].sort(([, a], [, b]) => a.x - b.x || a.y - b.y).map(([p]) => p)
  const cols = Math.max(1, Math.floor((width + GAP) / (NW + GAP)))
  let i = 0
  for (const p of sorted) {
    if (connected.has(p)) continue
    pos.set(p, { x: (i % cols) * (NW + GAP), y: bottom + Math.floor(i / cols) * (NH + GAP) })
    order.push(p)
    i++
  }
  return { pos, order, bands }
}

export type Arrow = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'
const DIR: Record<Arrow, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }

/** The box an arrow key moves to: the closest one that way, sideways drift counting double. Boxes within 45° of the
 *  arrow win; past the edge of a column the nearest box further on still does, so a key never dead-ends. */
export function neighbour(from: Pos, key: Arrow, boxes: Iterable<[string, Pos]>): string | null {
  const [ux, uy] = DIR[key]
  let best: string | null = null, bestScore = Infinity
  for (const [p, b] of boxes) {
    const dx = b.x - from.x, dy = b.y - from.y
    const along = dx * ux + dy * uy, across = Math.abs(dx * uy - dy * ux)
    if (along <= 0) continue
    const score = along + 2 * across + (across > along ? 1e6 : 0)
    if (score < bestScore) { best = p; bestScore = score }
  }
  return best
}
