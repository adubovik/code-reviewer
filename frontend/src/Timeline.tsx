import type { Point } from './api'
import { ago } from './util'

/** Evenly spaced points (base, commits, review revisions, head) with two handles that snap to them. */
export function Timeline({ points, range, dflt, onChange }: {
  points: Point[]; range: [string, string]; dflt: [string, string]; onChange: (r: [string, string]) => void
}) {
  const ids = points.map((p) => p.id)
  const fi = ids.indexOf(range[0])
  const ti = ids.indexOf(range[1])
  const pct = (i: number) => (points.length < 2 ? 50 : (i / (points.length - 1)) * 100)
  const isDefault = range[0] === dflt[0] && range[1] === dflt[1]

  const pick = (i: number, shift: boolean) => {
    if (shift || (Math.abs(i - fi) < Math.abs(i - ti) && i !== ti) || i < fi) {
      if (i < ti) onChange([ids[i], ids[ti]])
    } else if (i > fi) onChange([ids[fi], ids[i]])
  }

  const key = (which: 0 | 1) => (e: React.KeyboardEvent) => {
    const cur = which ? ti : fi
    const next = e.key === 'ArrowLeft' ? cur - 1 : e.key === 'ArrowRight' ? cur + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : null
    if (next === null) return
    e.preventDefault()
    if (which === 0 && next >= 0 && next < ti) onChange([ids[next], ids[ti]])
    if (which === 1 && next > fi && next < ids.length) onChange([ids[fi], ids[next]])
  }

  return (
    <div className="timeline">
      <div className="tl-track-wrap" style={{ minWidth: points.length * 18 }}>
        <div className="tl-track" />
        <div className="tl-range" style={{ left: `${pct(fi)}%`, width: `${pct(ti) - pct(fi)}%` }} />
        {points.map((p, i) => (
          <button key={p.id} className={`tl-tick k-${p.id === dflt[1] ? 'head' : p.kind}${p.kind === 'review' && !p.complete ? ' partial' : ''}`}
            style={{ left: `${pct(i)}%` }} title={tip(p)} aria-label={tip(p)} tabIndex={-1}
            onClick={(e) => pick(i, e.shiftKey)}>
            {(p.kind !== 'commit' || p.id === dflt[1]) && <span className="tl-label">{p.id === dflt[1] ? 'head' : p.label}</span>}
          </button>
        ))}
        <span className="tl-handle from" role="slider" tabIndex={0} aria-label="Diff from" aria-valuetext={points[fi]?.label}
          aria-valuemin={0} aria-valuemax={ids.length - 1} aria-valuenow={fi} style={{ left: `${pct(fi)}%` }} onKeyDown={key(0)} />
        <span className="tl-handle to" role="slider" tabIndex={0} aria-label="Diff to" aria-valuetext={points[ti]?.label}
          aria-valuemin={0} aria-valuemax={ids.length - 1} aria-valuenow={ti} style={{ left: `${pct(ti)}%` }} onKeyDown={key(1)} />
      </div>
      {!isDefault && <button className="btn ghost small" title="Reset to last review → head (⌥T)" onClick={() => onChange(dflt)}>⟲ default</button>}
    </div>
  )
}

function tip(p: Point): string {
  if (p.kind === 'commit') return `${p.sha?.slice(0, 7)} · ${p.label} · ${p.author} · ${ago(p.time)}`
  if (p.kind === 'review') return `${p.label} · ${p.complete ? 'full review' : 'partial review'} · ${ago(p.time)}`
  if (p.kind === 'base') return p.sha ? `Base (merge-base ${p.sha.slice(0, 7)})` : 'Empty file'
  return `Head${p.sha ? ` ${p.sha.slice(0, 7)}` : ''}`
}
