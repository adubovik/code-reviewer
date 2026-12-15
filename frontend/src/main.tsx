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
  'diffEditor.insertedTextBackground': dark ? '#3fb9501f' : '#1a7f3718',
  'diffEditor.removedLineBackground': dark ? '#f8514914' : '#cf222e0d',
  'diffEditor.removedTextBackground': dark ? '#f851491f' : '#cf222e18',
  // Monaco greys out an expanded "N hidden lines" region; unchanged code should look like any other context.
  'diffEditor.unchangedCodeBackground': '#00000000',
})
// Brighter comment/keyword tokens keep ≥ 4.5:1 on the add/remove tints, not only on the plain background.
monaco.editor.defineTheme('cr-dark', { base: 'vs-dark', inherit: true, rules: [{ token: 'comment', foreground: '8cbf75' }, { token: 'keyword', foreground: '6cb0e6' }, { token: 'annotation', foreground: 'e89a9a' }, { token: 'comment.doc', foreground: '8cbf75' }], colors: { 'editor.background': '#1e1e1e', ...calm(true) } })
monaco.editor.defineTheme('cr-light', { base: 'vs', inherit: true, rules: [{ token: 'comment', foreground: '006b00' }, { token: 'annotation', foreground: '5f5f5f' }], colors: calm(false) })
// Monaco's theme is global: follow the app theme even when no editor is mounted (quick-win snippets colorize with it).
const syncTheme = () => monaco.editor.setTheme(document.documentElement.dataset.theme === 'light' ? 'cr-light' : 'cr-dark')
syncTheme()
new MutationObserver(syncTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
