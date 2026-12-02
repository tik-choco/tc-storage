Per-folder escrow uses the portable core exported by `@tik-choco/mistvault` for key derivation, encrypted blobs, signed heads, wire messages, and the client. The local vector fixture checks byte-for-byte compatibility. Folder checkpoints, immutable content packs, two-phase pack deletion, and the provider-pinned Mist transport belong to tc-storage.

Joining an app room with the same ID as an escrow room is a misconfiguration: the controller reports the collision and Custom mode warns. The broker retires escrow membership before acquiring app membership and quarantines its peers until app membership is verified.

Drive-index CID format: `tc-storage/drive-index/encrypted/1`. CID bytes are JSON containing the AES-256-GCM envelope from `encryptJson` (HKDF-SHA-256 key derivation); the decrypted payload is the existing `DriveIndexMeta` v1 schema. The random `indexKey`, format, count and updatedAt are carried only in the same-origin `drive-index` shared-bus metadata. File passphrases never appear in plaintext CID bytes.

Deploy the updated tc-travel reader (decrypt-before-parse and HKDF support) **before tc-storage** in this rollout. Old tc-travel builds cannot read this encrypted index; this compatibility break is accepted by the orchestrator. Do not restore plaintext key publication.

## Workspace recovery and compatibility

A Distributed vault restore replaces an active folder key when both keys have a publication CID and the incoming publication's `lastCid` stamp is strictly newer. The stamp compares the timestamp first and the node ID second. The restore checks the captured in-memory and stored keys again before writing. Unpublished local keys and legacy conflicts with unknown provenance keep their active key.

For manual recovery on the same device, the origin's localStorage entry `tc-storage:vault-key-selections-v3` records the former CID, stamp and key under `previous`. Its entry name identifies the folder and destination publication. The restore writes this record before updating the snapshot so it can retry an interrupted rotation. The personal vault exports only the selected key for the current publication.

The full workspace keeps a suppressed parent edge in `requestedParentId`, governed by the `parentId` stamp. Shared-folder checkpoints and bundles project a visible subtree. The recipient keeps its own placement for an existing shared root.

Folder change fingerprints and new content packs use UTF-16 code-unit order. A peer can compare a legacy folder fingerprint with reordered rows. Checkpoint fingerprints are local change detectors. Existing packs verify against their stored signed heads, digests and segment offsets.

Updated peers authenticate envelopes with code-unit ordering. When the historical v1 serializer orders fields differently, the sender also supplies a v1 signature over the complete envelope for older readers. Legacy signatures have no locale tag. Updated readers try their original locale and the English and Czech field orders. An older reader still depends on its own v1 collation for incoming messages.
