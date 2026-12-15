import { useEffect, useRef, useState } from 'react'
import { api, type Session } from './api'
import { Icon, Logo } from './icons'
import { toggleTheme, useTheme } from './keys'
import { ago, plural } from './util'

type Refs = Awaited<ReturnType<typeof api.refs>>

export function Home() {
  const [sessions, setSessions] = useState<Session[] | null>(null)
  const [filter, setFilter] = useState('')
  const theme = useTheme()
  const reload = () => api.sessions().then(setSessions).catch(() => setSessions([]))
  useEffect(() => { reload(); document.title = 'CodeReviewer' }, [])
  const shown = (sessions ?? []).filter((s) => !filter || `${s.title} ${s.source}`.toLowerCase().includes(filter.toLowerCase()))

  return (
    <div className="home">
      <header className="toolbar">
        <a href="#/" className="brand"><Logo /> CodeReviewer</a>
        <span className="spacer" />
        <button className="icon-btn" title={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme (⌥⇧T)`} aria-label="Toggle theme" onClick={toggleTheme}>
          <Icon name={theme === 'light' ? 'moon' : 'sun'} /></button>
      </header>
      <main className="home-main">
        <NewSession />
        <section className="card">
          <div className="card-head">
            <h2>Sessions</h2>
            <span className="spacer" />
            {!!sessions?.length && <input className="input small" placeholder="Filter…" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter sessions" />}
          </div>
          {sessions && !sessions.length && <p className="muted">No sessions yet. Start one above — paste a GitHub PR link to review it, or a repository to read it.</p>}
          <div className="sessions">
            {shown.map((s) => (
              <div key={s.id} className="srow">
                <a href={`#/s/${s.id}`} className="slink">
                  <span className={`badge mode-${s.kind}`}>{s.kind === 'read' ? 'READ' : 'REVIEW'}</span>
                  <span className="stext">
                    <span className="stitle" title={s.title}>{s.title}</span>
                    <span className="sref">{s.kind === 'review' ? `${s.base_ref} ← ${s.head_ref.replace(/^refs\/pull\/(\d+)\/head$/, '#$1')}` : s.head_ref}</span>
                  </span>
                  <span className="muted">{plural(s.reviewed_files ?? 0, 'file')} {s.kind === 'read' ? 'read' : 'reviewed'}{s.partial_files ? ` · ${s.partial_files} in progress` : ''}</span>
                  <span className="muted">{ago(s.opened_at)}</span>
                </a>
                <button className="icon-btn" title="Delete session" aria-label={`Delete session ${s.title}`}
                  onClick={async () => { if (confirm(`Delete "${s.title}"? This deletes its reviews and unpublished comments.`)) { await api.deleteSession(s.id); reload() } }}>
                  <Icon name="trash" size={14} />
                </button>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  )
}

function NewSession() {
  const [kind, setKind] = useState<'review' | 'read'>('review')
  const [source, setSource] = useState('')
  const [base, setBase] = useState('')
  const [head, setHead] = useState('')
  const [refs, setRefs] = useState<Refs | null>(null)
  const [loadingRefs, setLoadingRefs] = useState(false)
  const [err, setErr] = useState('')       // starting the session failed
  const [srcErr, setSrcErr] = useState('') // the repository couldn't be resolved
  const [busy, setBusy] = useState(false)
  const timer = useRef<number>(0)
  const isPr = /github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(source)

  // Resolve the repo (and branches) shortly after the user stops typing.
  useEffect(() => {
    clearTimeout(timer.current)
    setRefs(null)
    setErr('')
    setSrcErr('')
    const src = source.trim()
    if (!src) return
    if (!(/^(https?:\/\/)?github\.com\//.test(src) || /^[\w.-]+\/[\w.-]+$/.test(src) || src.startsWith('/') || src.startsWith('~'))) {
      timer.current = window.setTimeout(() => setSrcErr('Not a GitHub link, owner/repo, or an absolute path'), 500)
      return
    }
    const tree = src.match(/\/tree\/([^?#]+)/)
    if (tree) { setKind('read'); setHead(tree[1]) }
    if (/\/pull\/\d+/.test(src)) setKind('review')
    timer.current = window.setTimeout(async () => {
      setLoadingRefs(true)
      try {
        const r = await api.refs(src)
        setRefs(r)
        const guess = r.refs.includes('main') ? 'main' : r.refs.includes('master') ? 'master' : r.default
        setBase((b) => b || guess)
        if (!tree) setHead((h) => h || (r.default !== guess ? r.default : '')) // never pre-fill head = base
      } catch (e) {
        setSrcErr((e as Error).message)
      } finally {
        setLoadingRefs(false)
      }
    }, 500)
  }, [source])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr('')
    try {
      const { id } = await api.createSession({ kind, source: source.trim(), base: kind === 'review' && !isPr ? base : undefined, head: isPr ? undefined : head || undefined })
      location.hash = `#/s/${id}`
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const pr = refs?.pr ? refs.prs.find((p) => p.number === refs.pr) : null
  const same = kind === 'review' && !isPr && !!base && base === head
  const blocker = !source.trim() ? 'Enter a repository first' : srcErr ? 'Fix the repository first'
    : kind === 'review' && !isPr && !base ? 'Choose a base branch' : kind === 'review' && !isPr && !head ? 'Choose a head branch' : same ? 'Base and head must differ' : ''
  return (
    <form className="card new-session" onSubmit={submit}>
      <div className="card-head"><h2>New session</h2></div>
      <div className="field">
        <label>Mode</label>
        <div className="seg" role="radiogroup" aria-label="Mode">
          <button type="button" role="radio" aria-checked={kind === 'review'} className={kind === 'review' ? 'on' : ''} onClick={() => setKind('review')}>Review changes</button>
          <button type="button" role="radio" aria-checked={kind === 'read'} className={kind === 'read' ? 'on' : ''} disabled={isPr} onClick={() => setKind('read')}>Read a repository</button>
        </div>
        <span className="muted small">{kind === 'review' ? 'Diff a branch against its base and review it file by file.' : 'Read every file from scratch, like a book — leave notes in the margins.'}</span>
      </div>
      <div className="field">
        <label htmlFor="src">Repository</label>
        <input id="src" className={`input${srcErr ? ' invalid' : ''}`} autoFocus value={source} onChange={(e) => setSource(e.target.value)} spellCheck={false}
          aria-invalid={!!srcErr} aria-describedby="src-hint"
          placeholder="https://github.com/owner/repo/pull/123  ·  owner/repo  ·  /Users/you/code/repo" />
        <span id="src-hint" className={srcErr ? 'error small' : 'muted small'} role={srcErr ? 'alert' : undefined}>
          {srcErr ? srcErr : loadingRefs ? 'Fetching branches… (the first clone of a large repo can take a minute)' :
            pr ? <>PR #{pr.number}: <b>{pr.title}</b> · <code>{pr.baseRefName} ← {pr.headRefName}</code></> :
            refs ? `${refs.refs.length} branches found` : 'A GitHub PR or repo link, owner/repo, or an absolute path to a local git repo under your home folder.'}
        </span>
      </div>
      {!isPr && (
        <div className="field-row">
          {kind === 'review' && (
            <div className="field">
              <label htmlFor="base">Base</label>
              <input id="base" className="input mono" list="refs" value={base} onChange={(e) => setBase(e.target.value)} placeholder="e.g. main" spellCheck={false} />
            </div>
          )}
          <div className="field">
            <label htmlFor="head">{kind === 'review' ? 'Head (feature branch)' : 'Branch'}</label>
            <input id="head" className={`input mono${same ? ' invalid' : ''}`} aria-invalid={same} list="refs" value={head} onChange={(e) => setHead(e.target.value)} placeholder={kind === 'review' ? 'e.g. feature/x' : `e.g. ${refs?.default || 'main'}`} spellCheck={false} />
          </div>
          <datalist id="refs">{refs?.refs.map((r) => <option key={r} value={r} />)}</datalist>
        </div>
      )}
      {same && <p className="error small" role="alert">Base and head are the same branch — choose the feature branch as head.</p>}
      {!isPr && kind === 'review' && !!refs?.prs.length && (
        <div className="field">
          <label>Or pick an open PR</label>
          <div className="prs">
            {refs.prs.slice(0, 8).map((p) => (
              <button type="button" key={p.number} className="btn ghost pr" onClick={() => setSource(`https://github.com/${source.replace(/^(https?:\/\/)?github\.com\//, '').split('/').slice(0, 2).join('/')}/pull/${p.number}`)}>
                #{p.number} {p.title}
              </button>
            ))}
          </div>
        </div>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      <div className="form-foot">
        <span className="spacer" />
        <button className="btn primary big" disabled={busy || !!blocker} title={blocker || undefined}>
          {busy ? 'Opening…' : 'Start session'} <kbd>↵</kbd>
        </button>
      </div>
    </form>
  )
}
