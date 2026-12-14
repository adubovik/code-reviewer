import type { SessionState } from './api'
import { levels } from './layout'

export interface GraphInfo {
  level: Map<string, number>        // L0 = depends on nothing (among changed files)
  deps: Map<string, string[]>       // file -> files it depends on
  users: Map<string, string[]>      // file -> files that use it
  depChanged: Set<string>           // reviewed files whose dependency changed after review
  cycle: Set<string>
}

const cache = new WeakMap<SessionState, GraphInfo>()

export function graphInfo(st: SessionState): GraphInfo {
  const hit = cache.get(st)
  if (hit) return hit
  const deps = new Map<string, string[]>()
  const users = new Map<string, string[]>()
  for (const e of st.edges) {
    deps.set(e.to, [...(deps.get(e.to) || []), e.from])
    users.set(e.from, [...(users.get(e.from) || []), e.to])
  }
  const cycle = new Set(st.edges.filter((e) => e.cycle).flatMap((e) => [e.from, e.to]))
  const level = levels(st.files.map((f) => f.path), st.edges)
  const status = new Map(st.files.map((f) => [f.path, f.status]))
  const depChanged = new Set(st.files.filter((f) => f.status === 'reviewed' &&
    (deps.get(f.path) || []).some((d) => status.get(d) === 'invalidated')).map((f) => f.path))
  const info = { level, deps, users, depChanged, cycle }
  cache.set(st, info)
  return info
}

export const CHANGE_LABEL: Record<string, string> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'copied', T: 'modified' }
