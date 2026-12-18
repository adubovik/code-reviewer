import type { Comment, Point, Status } from './api'

export const GLYPH: Record<Status, string> = { pending: '○', partial: '◐', reviewed: '✓', invalidated: '↻' }

export function statusLabel(s: Status, read: boolean): string {
  if (read) return { pending: 'Unread', partial: 'Partly read', reviewed: 'Read', invalidated: 'Changed since read' }[s]
  return { pending: 'Pending', partial: 'Partly reviewed', reviewed: 'Reviewed', invalidated: 'Changed since review' }[s]
}

export const plural = (n: number, word: string) => `${fmt(n)} ${word}${n === 1 ? '' : 's'}`

export const fmt = (n: number) => (n >= 10000 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString('en-US'))

export function splitPath(p: string): [string, string] {
  const i = p.lastIndexOf('/')
  return i < 0 ? ['', p] : [p.slice(0, i + 1), p.slice(i + 1)]
}

export function ago(t: number | null | undefined): string {
  if (!t) return ''
  const s = Date.now() / 1000 - t
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

const EXT: Record<string, string> = {
  py: 'python', pyi: 'python', java: 'java', kt: 'kotlin', kts: 'kotlin', js: 'javascript', mjs: 'javascript',
  jsx: 'javascript', ts: 'typescript', tsx: 'typescript', json: 'json', md: 'markdown', mdx: 'markdown',
  yml: 'yaml', yaml: 'yaml', xml: 'xml', html: 'html', css: 'css', scss: 'scss', sh: 'shell', bash: 'shell',
  go: 'go', rs: 'rust', rb: 'ruby', sql: 'sql', gradle: 'java', toml: 'ini', ini: 'ini', properties: 'ini',
  c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', scala: 'scala', swift: 'swift', php: 'php',
  dockerfile: 'dockerfile', http: 'http',
}

export function monacoLang(path: string): string {
  const name = path.split('/').pop()!.toLowerCase()
  if (name === 'dockerfile') return 'dockerfile'
  if (name === 'makefile') return 'shell'
  return EXT[name.split('.').pop() || ''] || 'plaintext'
}

/** Is the user typing in a real text field (not Monaco's read-only editor)? */
export function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  if (!t) return false
  if (t.closest('.monaco-editor') && !t.closest('.line-zone')) return false // editors are read-only; our zones in them aren't
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable
}

export function fuzzy(q: string, text: string): number[] | null {
  const ql = q.toLowerCase()
  const tl = text.toLowerCase()
  const idx: number[] = []
  let j = 0
  for (let i = 0; i < tl.length && j < ql.length; i++) if (tl[i] === ql[j]) { idx.push(i); j++ }
  return j === ql.length ? idx : null
}

/** Quick-open match, lower score first: exact file name, name prefix, substring of the name, fuzzy in the name,
 *  then anywhere in the path. Shorter names win ties. `idx` are character positions in `path` to highlight. */
export function matchPath(q: string, path: string): { idx: number[]; score: number } | null {
  const ql = q.toLowerCase()
  const off = path.lastIndexOf('/') + 1
  const name = path.slice(off).toLowerCase()
  const run = (at: number) => [...ql].map((_, k) => at + k)
  const at = name.indexOf(ql)
  if (at >= 0) return { idx: run(off + at), score: (name.replace(/\.[^.]*$/, '') === ql ? 0 : at === 0 ? 1 : 2) * 1e4 + name.length }
  const m = fuzzy(ql, name)
  if (m) return { idx: m.map((i) => off + i), score: 3e4 + (m[m.length - 1] - m[0]) * 10 + name.length }
  const pa = path.toLowerCase().indexOf(ql)
  if (pa >= 0) return { idx: run(pa), score: 4e4 + path.length }
  const f = fuzzy(ql, path)
  return f && { idx: f, score: 5e4 + f[f.length - 1] - f[0] }
}

/** The commit to cite for lines of the version at `p`: null for the PR head's content, a sha for any other commit,
 *  undefined for a review snapshot (content of your own making, not in git, so its lines can't be commented on). */
export const versionRef = (p: Point, headHash: string): string | null | undefined =>
  p.hash === headHash ? null : p.sha ?? undefined

type Cited = Pick<Comment, 'path' | 'line' | 'end_line' | 'ref' | 'head_sha' | 'body'>

/** "path:12-18 @ <sha>". A head comment cites the head it was left on once newer commits moved its lines. */
export function commentSource(c: Cited, head: string): string {
  const ref = c.ref ?? (c.head_sha !== head ? c.head_sha : null)
  const lines = c.line ? `:${c.line}${c.end_line && c.end_line !== c.line ? `-${c.end_line}` : ''}` : ''
  return `${c.path}${lines}${ref ? ` @ ${ref}` : ''}`
}

/** All comments as one prompt for an LLM. */
export const formatForLlm = (cs: Cited[], head: string) =>
  cs.map((c, i) => `Comment #${i + 1}:\n${commentSource(c, head)}\n${c.body.trim()}`).join('\n\n')
