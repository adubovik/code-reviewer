// node --experimental-strip-types checks/layout.check.ts
import assert from 'node:assert/strict'
import { cablePath, clusters, curvePath, layout, neighbour, NH, NW } from '../src/layout.ts'

// two independent groups of 4 (a* and b*) used by one shared util: two clusters, split by a fault line
// (clusters of ≤ 3 files are folded into a neighbour, so the groups need 4)
const e = (from: string, to: string) => ({ from, to, cycle: false })
const edges = [e('u', 'a1'), e('a1', 'a2'), e('a1', 'a3'), e('a2', 'a3'), e('a3', 'a4'), e('a2', 'a4'),
  e('u', 'b1'), e('b1', 'b2'), e('b1', 'b3'), e('b2', 'b3'), e('b3', 'b4'), e('b2', 'b4')]
const paths = ['u', 'a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4']
const c = clusters(paths, edges)
assert.equal(c.get('a2'), c.get('a3'))
assert.equal(c.get('b2'), c.get('b3'))
assert.notEqual(c.get('a3'), c.get('b3'))

const split = (spread: number) => {
  const { pos, bands } = layout(paths, edges, spread)
  if (spread >= 0.5) assert.equal(bands.length, 2, 'one band per cluster')
  const ps = [...pos.values()]
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++)
    assert.ok(Math.abs(ps[i].x - ps[j].x) >= NW || Math.abs(ps[i].y - ps[j].y) >= NH, 'boxes overlap')
  return Math.abs(pos.get('a3')!.y - pos.get('b3')!.y)
}
assert.ok(split(3) > split(0) + 100, 'spread must open the gap between clusters')
assert.equal(cablePath(0, 0, 48, 100, { x: 24, y: 0 }), curvePath(0, 0, 48, 100), 'adjacent columns keep one curve')
// cables: a B-spline from the source to the target, level at both ends, bent toward the bundle's tie
const cp = cablePath(0, 0, 400, 200, { x: 200, y: 0 })
assert.ok(cp.startsWith('M 0,0 C 0,0 ') && cp.endsWith(' 400,200'), cp)
const nums = cp.match(/-?[\d.]+/g)!.map(Number), n = nums.length
assert.equal(nums[n - 3], 200, 'arrives level') // the last control point sits at the target's height
assert.ok(cablePath(0, 0, 400, 200, { x: 200, y: 0 }) !== cablePath(0, 0, 400, 200, { x: 200, y: 200 }), 'the tie bends it')
const ys = cablePath(0, 0, 148, 300, { x: 74, y: 900 }).match(/-?[\d.]+/g)!.map(Number).filter((_, i) => i % 2)
assert.ok(ys.every((y, i) => !i || y >= ys[i - 1]), `a tie outside the edge's span doesn't hook it (${ys})`)
// arrow keys: the next box that way, a nearby column before a far row; nothing past the last box
const grid: [string, { x: number; y: number }][] = [['a', { x: 0, y: 0 }], ['b', { x: 0, y: 54 }], ['c', { x: 268, y: 108 }], ['d', { x: 536, y: 0 }]]
const go = (from: string, key: Parameters<typeof neighbour>[1]) => neighbour(grid.find(([p]) => p === from)![1], key, grid)
assert.equal(go('a', 'ArrowDown'), 'b')
assert.equal(go('b', 'ArrowUp'), 'a')
assert.equal(go('a', 'ArrowRight'), 'c', 'next column first, though it is lower')
assert.equal(go('b', 'ArrowDown'), 'c', 'past the end of a column: the nearest box further down')
assert.equal(go('d', 'ArrowRight'), null)
assert.equal(go('c', 'ArrowLeft'), 'b')
console.log('ok')
