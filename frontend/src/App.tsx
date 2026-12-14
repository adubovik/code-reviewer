import { useEffect, useState } from 'react'
import { Home } from './Home'
import { onKeyDown } from './keys'
import { Session } from './Session'

// Routes: #/  ·  #/s/<id>  ·  #/s/<id>/f/<path>. The session lives in the URL, so every tab is independent.
function parse(hash: string): { sid: number | null; file: string | null } {
  const m = hash.match(/^#\/s\/(\d+)(?:\/f\/(.+))?$/)
  return m ? { sid: Number(m[1]), file: m[2] ? decodeURIComponent(m[2]) : null } : { sid: null, file: null }
}

export default function App() {
  const [route, setRoute] = useState(() => parse(location.hash))
  useEffect(() => {
    const on = () => setRoute((r) => {
      const n = parse(location.hash)
      return n.sid === r.sid ? r : n // file changes inside a session are handled by the store
    })
    window.addEventListener('hashchange', on)
    window.addEventListener('keydown', onKeyDown, true)
    return () => { window.removeEventListener('hashchange', on); window.removeEventListener('keydown', onKeyDown, true) }
  }, [])
  return route.sid ? <Session key={route.sid} sid={route.sid} file={route.file} /> : <Home />
}
