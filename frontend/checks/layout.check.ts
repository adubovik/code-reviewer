// node --experimental-strip-types checks/layout.check.ts
import assert from 'node:assert/strict'
import { cablePath, clusters, layout, NH, NW } from '../src/layout.ts'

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
// cables: a smooth sweep into the lane in the middle of the gap before the target, a straight stub into the target
const path = cablePath(0, 0, 268, 200)
assert.ok(path.startsWith('M 0,0 C ') && path.endsWith('H 268'), path)
assert.ok(path.includes(`V ${200 - 10}`) && path.includes(`${268 - 24},`), 'rides the lane in the middle of the gap')
assert.ok(!cablePath(0, 50, 268, 55).includes(' V '), 'a nearly level edge skips the lane')
console.log('ok')
