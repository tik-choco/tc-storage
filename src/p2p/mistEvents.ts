/**
 * Event ids delivered by mistlib's `register_event_callback`, mirroring the
 * `MistEvent` enum of @tik-choco/mistlib 0.8. Kept as plain constants so callers
 * do not have to statically import the WASM bridge (it is loaded lazily);
 * mistEvents.test.ts asserts they match the installed package.
 * Note: 0.8 renumbered these (0.7 used PeerConnected=5 / PeerDisconnected=6).
 */
export const MistEventId = {
  Raw: 0,
  PeerConnected: 2,
  PeerDisconnected: 3,
} as const
