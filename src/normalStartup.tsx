import { render } from 'preact'
import { App } from './app.js'
import { registerServiceWorker } from './pwa.js'
import { writeAppManifest } from './storage/appManifest.js'
import { BUS_VERSION } from './storage/sharedBus.js'
import { applyThemePreference, loadThemePreference } from './storage/theme.js'
import { watchVaultLinks } from './vault/link.js'

export function startNormalApp(root: HTMLElement) {
  const stopWatchingVaultLinks = watchVaultLinks()
  import.meta.hot?.dispose(stopWatchingVaultLinks)
  applyThemePreference(loadThemePreference())
  // Dynamic startup can complete after the window's load event.
  registerServiceWorker()
  render(<App />, root)
  writeAppManifest({
    app: 'tc-storage',
    busVersion: BUS_VERSION,
    publishes: ['drive-index', 'pdf-viewer-inbox', 'note-inbox'],
    consumes: ['translations-inbox', 'folder-export', 'storage-drive-inbox', 'note-doc-index', 'town-backup', 'books-backup', 'vrsns2-space-inbox'],
    reads: [],
  })
}
