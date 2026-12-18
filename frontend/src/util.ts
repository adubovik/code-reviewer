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
  if (t.closest('.monaco-editor')) return false // all editors are read-only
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

type Question = Pick<Comment, 'id' | 'path' | 'line' | 'end_line' | 'ref' | 'body'>

/** "path:12-18 @ <ref>": where a question points, as an LLM with the repo checked out can find it. */
export const questionSource = (q: Question) =>
  `${q.path}:${q.line ?? 1}${q.end_line && q.end_line !== q.line ? `-${q.end_line}` : ''}${q.ref ? ` @ ${q.ref}` : ''}`

/** The questions as one prompt. Numbers stay those of the full list, so a copied subset still matches the screen. */
export function formatQuestions(qs: Question[], only?: Set<number>): string {
  return qs.flatMap((q, i) => (only && !only.has(q.id) ? [] : [`Comment #${i + 1}:\n${questionSource(q)}\n${q.body.trim()}`])).join('\n\n')
}

/** The git ref to cite for lines of the version at `p`; null when it is the PR branch's latest version (no ref needed). */
export function versionRef(p: Point, headHash: string): string | null {
  // TODO(you): see the request in the chat
  void p; void headHash
  return null
}
