import { useSyncExternalStore } from 'react'
import { diffCommands, nextUnreviewed } from './DiffPanel'
import { useStore } from './store'
import { typing } from './util'
import type { Category } from './api'

const mac = /Mac|iPhone|iPad/.test(navigator.platform)
const MOD = mac ? '⌘' : 'Ctrl+'
const ALT = mac ? '⌥' : 'Alt+'
const SHIFT = mac ? '⇧' : 'Shift+'

interface Bind { code: string; mod?: boolean; alt?: boolean; shift?: boolean }
interface Cmd { id: string; title: string; keys: string; binds: Bind[]; global?: boolean; run: () => void }

const S = () => useStore.getState()
const tick = (k: 'reflowTick' | 'fitTick') => S().set({ [k]: S()[k] + 1 })
const toggleCat = (c: Category) => {
  const h = S().prefs.hiddenCats
  S().setPrefs({ hiddenCats: h.includes(c) ? h.filter((x) => x !== c) : [...h, c] })
}
const k = (mod: boolean, alt: boolean, shift: boolean, key: string) => `${mod ? MOD : ''}${alt ? ALT : ''}${shift ? SHIFT : ''}${key}`

function cmd(id: string, title: string, key: string, b: Bind & { global?: boolean }, run: () => void, alias?: Bind): Cmd {
  return { id, title, keys: k(!!b.mod, !!b.alt, !!b.shift, key), binds: alias ? [b, alias] : [b], global: b.global, run }
}

export const COMMANDS: Cmd[] = [
  cmd('open', 'Go to file', 'P', { code: 'KeyP', mod: true, global: true }, () => S().set({ modal: S().modal === 'open' ? null : 'open' })),
  cmd('commands', 'Show all commands', 'P', { code: 'KeyP', mod: true, shift: true, global: true }, () => S().set({ modal: S().modal === 'commands' ? null : 'commands' })),
  cmd('reviewFile', 'Review file / mark read', '↵', { code: 'Enter', mod: true }, () => {
    const { active, selection, review } = S()
    if (selection.length > 1) review(selection)
    else if (active) diffCommands.reviewFile?.()
  }),
  cmd('undo', 'Undo last review', 'Z', { code: 'KeyZ', mod: true }, () => S().undo()),
  cmd('reviewHunk', 'Review current chunk', '↵', { code: 'Enter', mod: true, shift: true }, () => diffCommands.reviewHunk?.()),
  cmd('nextHunk', 'Next chunk', 'F7', { code: 'F7' }, () => diffCommands.nextHunk?.(), { code: 'KeyJ', alt: true }),
  cmd('prevHunk', 'Previous chunk', 'F7', { code: 'F7', shift: true }, () => diffCommands.prevHunk?.(), { code: 'KeyK', alt: true }),
  cmd('nextFile', 'Next unreviewed file', 'F8', { code: 'F8' }, () => nextUnreviewed(1)),
  cmd('prevFile', 'Previous unreviewed file', 'F8', { code: 'F8', shift: true }, () => nextUnreviewed(-1)),
  cmd('inline', 'Toggle side-by-side / inline', 'I', { code: 'KeyI', alt: true }, () => {
    const v = !S().sideBySide
    S().set({ sideBySide: v })
    try { localStorage.setItem('sideBySide', v ? '1' : '0') } catch { /* ignore */ }
  }),
  cmd('wrap', 'Toggle word wrap', 'Z', { code: 'KeyZ', alt: true }, () => {
    const v = !S().wrap
    S().set({ wrap: v })
    try { localStorage.setItem('wrap', v ? '1' : '0') } catch { /* ignore */ }
  }),
  cmd('view', 'Toggle graph / list view', 'G', { code: 'KeyG', alt: true }, () => S().setPrefs({ view: S().prefs.view === 'list' ? 'graph' : 'list' })),
  cmd('attention', 'Only files needing attention', 'A', { code: 'KeyA', alt: true }, () => S().setPrefs({ attention: !S().prefs.attention })),
  cmd('quickwins', 'Quick wins', 'Q', { code: 'KeyQ', alt: true }, () => S().set({ modal: S().modal === 'quickwins' ? null : 'quickwins' })),
  cmd('reviewed', 'Show / hide reviewed files', 'H', { code: 'KeyH', alt: true }, () => S().setPrefs({ showReviewed: !S().prefs.showReviewed })),
  cmd('catMain', 'Toggle source files', '1', { code: 'Digit1', alt: true, shift: true }, () => toggleCat('main')),
  cmd('catTest', 'Toggle test files', '2', { code: 'Digit2', alt: true, shift: true }, () => toggleCat('test')),
  cmd('catDocs', 'Toggle docs', '3', { code: 'Digit3', alt: true, shift: true }, () => toggleCat('docs')),
  cmd('catOther', 'Toggle other files', '4', { code: 'Digit4', alt: true, shift: true }, () => toggleCat('other')),
  cmd('reflow', 'Reflow graph', 'F', { code: 'KeyF', alt: true, shift: true }, () => tick('reflowTick')),
  cmd('fit', 'Fit graph to view', '0', { code: 'Digit0', alt: true }, () => tick('fitTick')),
  cmd('focus', 'Center graph on open file', 'L', { code: 'KeyL', alt: true }, () => S().set({ focusTick: S().focusTick + 1 })),
  cmd('comment', 'Comment at cursor', 'C', { code: 'KeyC', alt: true }, () => diffCommands.comment?.()),
  cmd('askllm', 'Ask LLM: questions to copy', 'L', { code: 'KeyL', alt: true, shift: true }, () => S().set({ modal: S().modal === 'askllm' ? null : 'askllm' })),
  cmd('comments', 'Comments panel', 'C', { code: 'KeyC', alt: true, shift: true }, () => S().set({ drawer: !S().drawer })),
  cmd('range', 'Timeline: back to default range', 'T', { code: 'KeyT', alt: true }, () => diffCommands.resetRange?.()),
  cmd('refresh', 'Check for new commits', 'R', { code: 'KeyR', alt: true, shift: true }, () => S().refresh()),
  cmd('theme', 'Toggle light / dark theme', 'T', { code: 'KeyT', alt: true, shift: true, global: true }, toggleTheme),
  cmd('sessions', 'All sessions', 'S', { code: 'KeyS', alt: true }, () => { location.hash = '#/' }),
  cmd('cables', 'Bundle edges into cables / one curve per edge', '', { code: '' }, () => S().setPrefs({ cables: !S().prefs.cables })),
  cmd('bands', 'Experimental: Show / hide cluster bands', '', { code: '' }, () => S().setPrefs({ bands: !S().prefs.bands })),
  cmd('settings', 'Settings', '', { code: '' }, () => S().set({ modal: S().modal === 'settings' ? null : 'settings' })),
  cmd('help', 'Keyboard shortcuts', '?', { code: 'Slash', shift: true }, () => S().set({ modal: S().modal === 'help' ? null : 'help' })),
]

export function toggleTheme() {
  const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'
  document.documentElement.dataset.theme = t
  try { localStorage.setItem('theme', t) } catch { /* ignore */ }
}

const watchTheme = (cb: () => void) => {
  const obs = new MutationObserver(cb)
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => obs.disconnect()
}
/** The current theme, re-rendering on every toggle (button, shortcut or palette). */
export const useTheme = () => useSyncExternalStore(watchTheme, () => document.documentElement.dataset.theme)

export function onKeyDown(e: KeyboardEvent) {
  const s = S()
  if (e.key === 'Escape') {
    // innermost first: modal, then the graph selection, then the comments drawer
    if (s.modal) { s.set({ modal: null }); e.preventDefault() } else if (s.selection.length) s.set({ selection: [] })
    else if (s.drawer) s.set({ drawer: false })
    return
  }
  const mod = e.metaKey || e.ctrlKey
  // an empty code never matches: palette-only commands are bound to ''
  const c = e.code && COMMANDS.find((x) => x.binds.some((b) => b.code === e.code && !!b.mod === mod && !!b.alt === e.altKey && !!b.shift === e.shiftKey))
  if (!c || (!s.sid && c.id !== 'theme')) return // only the theme toggle works outside a session
  if (typing(e) && !c.global) return
  if (s.modal && c.id !== s.modal && !['open', 'commands', 'help', 'settings', 'quickwins', 'askllm', 'theme', 'undo'].includes(c.id)) return
  e.preventDefault()
  e.stopPropagation()
  c.run()
}
