import type { Edge } from './api'

export const NW = 220
export const NH = 44
const GAP = 10
const STEP = NH + GAP
const BALANCE = 0.15 // column-height weight: a file moves into a column ~7 shorter for one extra column of arrow length

export type Pos = { x: number; y: number }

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
 *  `spread` blends each column between packed and centred (0) and every box pulled toward its neighbours (1);
 *  both keep the order and at least GAP between boxes, so any blend is overlap-free. Above 1 the whole graph is
 *  stretched (vertically by `spread`, columns a bit wider): columns are centred on 0, so gaps only grow.
 *  Files without edges go in a path-sorted grid below. */
export function layout(paths: string[], edges: Edge[], spread = 0.5): { pos: Map<string, Pos>; order: string[] } {
  const set = new Set(paths)
  const es = edges.filter((e) => set.has(e.from) && set.has(e.to) && e.from !== e.to)
  const connected = new Set(es.flatMap((e) => [e.from, e.to]))
  const sorted = [...paths].sort()
  const pos = new Map<string, Pos>()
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

    const t = Math.min(spread, 1)
    const stretch = Math.max(spread, 1)
    const colX = (c: number) => c * (NW + Math.round(56 + 24 * t + 40 * (stretch - 1)))
    cols.forEach((col, c) => {
      // pulled toward neighbours: ideal = their mean height, pushed down to keep the gap, then re-centred
      const ideal = col.map((p) => mean(nbrs(p), y.get(p)!))
      const fit: number[] = []
      ideal.forEach((v, k) => fit.push(k ? Math.max(v, fit[k - 1] + STEP) : v))
      const shift = ideal.reduce((s, v, k) => s + v - fit[k], 0) / col.length
      col.forEach((p, k) => pos.set(p, { x: colX(c), y: stretch * (y.get(p)! + t * (fit[k] + shift - y.get(p)!)) }))
    })
    const top = Math.min(...[...pos.values()].map((v) => v.y))
    for (const v of pos.values()) v.y = Math.round(v.y - top)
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
  return { pos, order }
}
