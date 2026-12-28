# TC Storage CLI

This is a Go TUI/CLI companion for TC Storage. It keeps user content inside a dedicated sandbox directory and stores encrypted TC Storage bundles through a small `mist.Client` interface.

The checked-in implementation includes a local sandbox backend so the CLI can be built and tested without the private mistlib native library. A native mistlib binding should implement `internal/mist.Client` with the same protocol methods:

- `Init(nodeID, config)`
- `JoinRoom(roomID)`
- `SendMessage(targetID, data, method)`
- `StorageAdd(name, data) -> cid`
- `StorageGet(cid) -> bytes`

## Commands

```sh
go test ./...
go run ./cmd/tc-storage --sandbox /tmp/tc-box tui
go run ./cmd/tc-storage --sandbox /tmp/tc-box sandbox-import ./example.txt
go run ./cmd/tc-storage --sandbox /tmp/tc-box put-file example.txt passphrase
go run ./cmd/tc-storage get-file local-... passphrase
```

## Compatibility

- Encrypted storage payloads use the web app format (`src/crypto/crypto.ts`): `AES-GCM`, 16-byte salt, 12-byte IV. The CLI reads `HKDF-SHA256`, which the web app writes today, and the older `PBKDF2-SHA256`. It writes `PBKDF2-SHA256` with `210000` iterations, because `put-file` accepts typed passphrases.
- File bundles use the same JSON field names as `src/storage/domain.ts`.
- `tc-share` URLs are parsed with the same base64url JSON payload shape as `src/share/shareLinks.ts`.
- Folder keys are received with P-256 and ML-KEM-768 combined, or with P-256 alone from older web app versions. See `docs/folder-access-key-exchange.md` in the repository root.
- Share envelope signing payloads are the same text, byte for byte, as in `src/p2p/p2pEnvelope.ts`: strings and numbers as `JSON.stringify` writes them and keys in English collation order. Received messages are checked as they arrived, including fields the CLI does not know.

## Sandbox

All file reads for content operations go through `internal/sandbox`. Relative paths are resolved under the sandbox root and path traversal or absolute paths are rejected. Importing a file copies it into the sandbox first; storing content never reads directly from arbitrary filesystem locations.
