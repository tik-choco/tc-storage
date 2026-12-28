// Which nodes are known to support the hybrid folder key handover. A P-256-only request or grant
// from one of them is refused: it is either a replayed message from before the node was updated,
// or a downgrade.
//
// One storage entry per node, only ever added: a single list would lose entries when two tabs write
// it at the same time, and a size limit would let old entries be pushed out.
const hybridAccessPeerPrefix = 'tc-storage-hybrid-access-peer-v1:'
const observedPeerLimit = 1024

export type HybridAccessPeers = {
  /** A hybrid grant was sent to or opened from the node: remembered permanently. Needs a user's approval, so strangers cannot grow the list. */
  confirm: (nodeId: string) => void
  /** The node sent a valid hybrid request that nobody approved yet: remembered until a reload. */
  observe: (nodeId: string) => void
  has: (nodeId: string) => boolean
}

export function createHybridAccessPeers(): HybridAccessPeers {
  // Confirmed nodes are kept here as well, so that a full storage quota does not lift the
  // protection before a reload.
  const confirmed = new Set<string>()
  const observed = new Set<string>()
  return {
    confirm: (nodeId) => {
      confirmed.add(nodeId)
      try {
        localStorage.setItem(hybridAccessPeerPrefix + nodeId, '1')
      } catch {
        // See `confirmed`.
      }
    },
    observe: (nodeId) => {
      observed.delete(nodeId)
      observed.add(nodeId)
      if (observed.size > observedPeerLimit) observed.delete(observed.values().next().value as string)
    },
    has: (nodeId) => {
      if (confirmed.has(nodeId) || observed.has(nodeId)) return true
      try {
        return localStorage.getItem(hybridAccessPeerPrefix + nodeId) !== null
      } catch {
        return false
      }
    },
  }
}
