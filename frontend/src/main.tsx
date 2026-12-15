import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/editor'
import 'monaco-editor/features/register.all'
import 'monaco-editor/languages/definitions/register.all'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'

// Bundle Monaco locally (no CDN): the app must work offline.
self.MonacoEnvironment = { getWorker: () => new EditorWorker() }
loader.config({ monaco })

// Calmer diff fills than Monaco's defaults, so reviewed/unreviewed cues stay readable.
const calm = (dark: boolean) => ({
  'diffEditor.insertedLineBackground': dark ? '#3fb95014' : '#1a7f370d',
  'diffEditor.insertedTextBackground': dark ? '#3fb95033' : '#1a7f3722',
  'diffEditor.removedLineBackground': dark ? '#f8514914' : '#cf222e0d',
  'diffEditor.removedTextBackground': dark ? '#f8514933' : '#cf222e22',
  // Monaco greys out an expanded "N hidden lines" region; unchanged code should look like any other context.
  'diffEditor.unchangedCodeBackground': '#00000000',
})
monaco.editor.defineTheme('cr-dark', { base: 'vs-dark', inherit: true, rules: [], colors: { 'editor.background': '#1e1e1e', ...calm(true) } })
monaco.editor.defineTheme('cr-light', { base: 'vs', inherit: true, rules: [], colors: calm(false) })
// Monaco's theme is global: follow the app theme even when no editor is mounted (quick-win snippets colorize with it).
const syncTheme = () => monaco.editor.setTheme(document.documentElement.dataset.theme === 'light' ? 'cr-light' : 'cr-dark')
syncTheme()
new MutationObserver(syncTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
