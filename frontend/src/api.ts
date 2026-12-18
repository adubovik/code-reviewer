export type Status = 'pending' | 'partial' | 'reviewed' | 'invalidated'
export type Category = 'main' | 'test' | 'docs' | 'other'
export type Hunk = [number, number, number, number] // [os, oe) anchor lines, [ms, me) head lines, 0-based

export interface Session {
  id: number
  kind: 'read' | 'review'
  source: string
  repo_kind: 'github' | 'local'
  owner: string | null
  name: string | null
  pr: number | null
  base_ref: string | null
  head_ref: string
  title: string
  created_at: number
  opened_at: number
  fetched_at: number | null
  reviewed_files?: number
  partial_files?: number
}

export interface FileInfo {
  path: string
  old_path: string
  change: string
  status: Status
  category: Category
  lang: string | null
  binary: boolean
  stat: [number, number]
  total: [number, number]
  revs: number
  lines: number
}

export interface Edge { from: string; to: string; cycle: boolean }

export interface SessionState {
  session: Session
  head: string
  base: string | null
  files: FileInfo[]
  edges: Edge[]
}

export interface Point {
  id: string
  kind: 'base' | 'commit' | 'review' | 'head'
  label: string
  sha?: string | null
  author?: string
  time: number | null
  hash: string | null
  complete?: boolean
}

export interface FileDetail {
  path: string
  status: Status
  lang: string | null
  binary: boolean
  points: Point[]
  contents: Record<string, string>
  default: [string, string]
  anchor_hash: string
  reviewed_hash: string
  chunks: number            // anchor → head chunks: the file's whole review, whatever range is shown
  head_hash: string
  base_hash: string
  pending: [number, number][]
  has_revs: boolean
}

export interface QuickWin {
  path: string
  kind: string
  key: string
  hunk: Hunk
  old: string
  new: string
  anchor_hash: string
  head_hash: string
  reviewed: boolean
  whole_file: boolean
}

export interface QuickWinGroup { kind: 'rename' | 'comments' | 'imports' | 'whitespace'; key: string; items: QuickWin[] }

export interface Comment {
  id: number
  path: string
  line: number | null        // first line, 1-based; null = file-level note
  end_line: number | null    // last line; null = `line`
  start_col: number | null   // where the range starts on `line` / ends on `end_line`; null = whole lines
  end_col: number | null
  ref: string | null         // commit the lines are from; null = head
  body: string
  visibility: 'private' | 'github'
  state: 'draft' | 'published'
  head_sha: string
  created_at: number
}

export interface HunkAction {
  path: string
  action: 'review' | 'unreview'
  anchor_hash: string
  head_hash: string
  hunks: Hunk[]
}

/** A file's review state before an action (blob hash, null = not reviewed this round) — what ⌘Z restores. */
export interface Snapshot { path: string; hash: string | null }

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!r.ok) {
    const j = await r.json().catch(() => null)
    const d = j?.detail
    throw new Error(typeof d === 'string' ? d : d ? JSON.stringify(d) : `${r.status} ${r.statusText}`)
  }
  return r.json()
}

const s = (id: number) => `/api/sessions/${id}`
const q = encodeURIComponent

export const api = {
  sessions: () => req<Session[]>('GET', '/api/sessions'),
  createSession: (b: { kind: string; source: string; base?: string; head?: string }) =>
    req<{ id: number }>('POST', '/api/sessions', b),
  deleteSession: (id: number) => req('DELETE', s(id)),
  refs: (source: string) =>
    req<{ refs: string[]; default: string; base: string; head: string; prs: { number: number; title: string; headRefName: string; baseRefName: string }[]; pr: number | null }>(
      'GET', `/api/refs?source=${q(source)}`),
  state: (id: number) => req<SessionState>('GET', `${s(id)}/state`),
  refresh: (id: number) => req<SessionState>('POST', `${s(id)}/refresh`),
  file: (id: number, path: string) => req<FileDetail>('GET', `${s(id)}/file?path=${q(path)}`),
  review: (id: number, paths: string[]) => req<{ undo: Snapshot[] }>('POST', `${s(id)}/review`, { paths }),
  unreview: (id: number, paths: string[]) => req('POST', `${s(id)}/unreview`, { paths }),
  hunks: (id: number, items: HunkAction[]) => req<{ undo: Snapshot[] }>('POST', `${s(id)}/hunks`, { items }),
  restore: (id: number, items: Snapshot[]) => req('POST', `${s(id)}/restore`, { items }),
  quickwins: (id: number) => req<QuickWinGroup[]>('GET', `${s(id)}/quickwins`),
  comments: (id: number) => req<Comment[]>('GET', `${s(id)}/comments`),
  addComment: (id: number, c: { path: string; line: number | null; body: string; visibility: string } & Partial<Pick<Comment, 'end_line' | 'start_col' | 'end_col' | 'ref'>>) =>
    req<{ id: number }>('POST', `${s(id)}/comments`, c),
  editComment: (id: number, cid: number, c: { body?: string; visibility?: string }) =>
    req('PATCH', `${s(id)}/comments/${cid}`, c),
  deleteComment: (id: number, cid: number) => req('DELETE', `${s(id)}/comments/${cid}`),
  publish: (id: number, body: string, event: string) =>
    req<{ url: string; published: number }>('POST', `${s(id)}/comments/publish`, { body, event }),
}
