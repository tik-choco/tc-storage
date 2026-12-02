import { createVault, type VaultController } from '@tik-choco/mistvault'
import { createVaultAdapter } from './adapter.js'
import { appRoomConflict } from './host.js'
import { createVaultTransport } from './transport.js'

const controller = createVault({
  adapter: createVaultAdapter(),
  transport: () => createVaultTransport(),
})

export const vault: VaultController = {
  ...controller,
  configure(mode, room) {
    // Reject a collision before publishing a custom room to every sibling app.
    if (mode === 'custom' && room && appRoomConflict(room)) return false
    return controller.configure(mode, room)
  },
}
