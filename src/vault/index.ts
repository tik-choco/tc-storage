import { createVault, type EscrowTransport, type VaultController, type VaultView } from '@tik-choco/mistvault'
import type { FileRecord } from '../storage/domain.js'
import { bytesToDataUrl } from '../storage/fileIO.js'
import { createVaultAdapter } from './adapter.js'
import { appRoomConflict } from './host.js'
import { vaultStorage, watchVaultStorage } from './inventory.js'
import { fetchVaultFile, omittedFiles, onDemandParts, vaultDestination } from './onDemand.js'
import { parts } from './parts.js'
import { createVaultTransport } from './transport.js'

// Opening a file joins the same room as the vault session, so both share one reference-counted transport.
let shared: EscrowTransport | undefined
const transport = () => shared ??= createVaultTransport()

const stopWatchingStorage = watchVaultStorage()
const controller = createVault({ storage: vaultStorage(), adapter: createVaultAdapter(onDemandParts(parts)), transport })

const visible = (view: VaultView): VaultView => view.parts.omitted
  ? { ...view, parts: { ...view.parts, omitted: omittedFiles().length } } : view

export const vault: VaultController = {
  ...controller,
  dispose() { stopWatchingStorage(); controller.dispose() },
  getView: () => visible(controller.getView()),
  subscribe: cb => controller.subscribe(view => cb(visible(view))),
  configure(mode, room) {
    // Reject a collision before publishing a custom room to every sibling app.
    if (mode === 'custom' && room && appRoomConflict(room)) return false
    return controller.configure(mode, room)
  },
}

/** Includes files that are too large, so opening one explains where it is. */
export const canLoadVaultFile = () => Boolean(vaultDestination())
export const loadVaultFile = async (file: FileRecord) => bytesToDataUrl(await fetchVaultFile(transport(), file), file.mimeType)
