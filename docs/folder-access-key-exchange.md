# Folder key handover

When someone opens a folder share link, their app asks the owner for the folder key. After the approval the owner's app sends the key, encrypted for that one request. This document specifies the encryption, how versions work together, and what is not protected.

Implementations: the web app (`src/app/appAccessActions.ts`, `src/crypto/accessGrantHybrid.ts`) and, as the requester only, `tools/storage-cli` (`internal/app/folder_share.go`, `internal/protocol/accessgrant_hybrid.go`). tc-vrm-viewer implements the requester side in its own repository (`src/storage/accessGrantHybrid.ts`), with the same wire format and test vectors.

## Methods

| Method | Messages | Key agreement |
| --- | --- | --- |
| 1 | `folder-access-request`, `folder-access-grant` | P-256 |
| 2 | `folder-access-request-v2`, `folder-access-grant-v2` | P-256 and ML-KEM-768 |

With method 1, someone who records the messages today can read the folder key once a large quantum computer can break P-256. With method 2 they would have to break ML-KEM-768 as well.

Every message is signed with the sender's Ed25519 DID key, as before. `folder-access-denied` is the same for both methods.

## Method 2

The version is `2` and the suite is `tc-storage/folder-access/p256-mlkem768-hkdfsha256-aes256gcm`. Both messages carry them as `accessVersion` and `accessSuite`; any other value is ignored. A change to the inputs, their order or the algorithms needs a new suite name.

`parts(a, b, ...)` below is the concatenation of all values, each preceded by its length in bytes as a 32-bit big-endian number. Text is UTF-8, the version is the text `2`, and keys and ciphertexts are raw bytes.

**Request.** The requester creates a P-256 and an ML-KEM-768 key pair for this request and keeps them in memory only. The request has the fields of method 1, but `accessPublicKey` is a P-256 key that is not used for method 1 (uncompressed point, 65 bytes, base64url), and these are new or different:

- `accessKemPublicKey`: ML-KEM-768 public key (1184 bytes, base64url)
- `requestId`: `access-v2.` followed by the base64url form of `SHA-256(parts("tc-storage/folder-access/request-id", version, suite, P-256 public key, ML-KEM public key))`

**Grant.** The approver creates a P-256 key pair, encapsulates to the ML-KEM key, and computes:

```
transcript = SHA-256(parts("tc-storage/folder-access/grant", version, suite,
                           roomId, folderId, folderKeyHash, requestId,
                           requester DID, approver DID,
                           requester P-256 key, requester ML-KEM key,
                           approver P-256 key, ML-KEM ciphertext))
info       = parts("tc-storage/folder-access/grant", version, suite, transcript)
key        = HKDF-SHA-256(secret = ML-KEM secret || P-256 secret, salt = empty, info, 32 bytes)
ciphertext = AES-256-GCM(key, random 12-byte iv, {"key": folder key}, additional data = info)
```

The version, the suite and everything in the transcript are therefore part of both the key derivation and the authentication. The grant carries `accessGrantPublicKey` and `accessGrantKemCipherText` (base64url), and `accessGrantIv` and `accessGrantCipherText` (base64).

`tools/storage-cli/internal/protocol/testdata/folder-access-v2.json` has one example made by each implementation. Its private keys are derived from the dummy text in `requester`, as described in the tests.

## Working with older versions

The requester sends a method 2 request and a method 1 request at the same time, with the same `requestId`.

| Requester | Approver | Result |
| --- | --- | --- |
| new | new | Method 2. The approver ignores the method 1 request. |
| new | old | Method 1. The old version ignores the unknown message type. |
| old | new | Method 1, unless the requester is known to support method 2. |

There is no fallback after a timeout, because anyone who can hold back messages could force one. Method 1 messages have no new fields, because mistl and older versions of the CLI reject signed messages with fields they do not know.

Existing data stays valid: folder keys, share links, pending shares and earlier approvals are neither changed nor converted.

## Downgrade protection

1. **First contact.** The `requestId` of the method 1 request starts with `access-v2.`, and the signature covers it. A new approver never answers such a request with method 1. If the method 2 request is held back, nothing is handed over until a resend arrives.
2. **Known nodes.** The approver remembers the requester's DID when it sends a method 2 grant, and the requester remembers the approver's DID when it has opened one. From then on they refuse method 1 requests and grants from it, and a requester no longer offers method 1 to that owner. The approver shows a message when it refuses a request. A node with a pending method 2 request is treated the same way until a reload.

The web app stores one `localStorage` entry per node, `tc-storage-hybrid-access-peer-v1:<DID>`. The CLI stores one file per node in `hybrid-access-peers` next to `state.json`. Entries are never removed automatically. To accept an old version of a node again, delete its entry.

## Limits

- **First contact with an old version uses P-256 alone.** The requester cannot tell beforehand which version the owner runs, and it accepts a method 1 grant from an owner it does not know to support method 2. The same holds the other way around. Update both sides before sharing a folder that must stay secret for long.
- **Requests from before an update can be replayed** until the first method 2 handover with that node. An approver then answers with method 1, to the P-256 key in the old request.
- **The memory of known nodes belongs to one browser profile or CLI data directory.** Clearing the site data, or using another device, starts again at first contact. If the browser storage is full, the entry lasts only until a reload.
- **Keys already handed over with method 1 stay exposed to later decryption.** The folder key does not change with the update, and there is no way to replace the key of an existing folder. A new folder gets a new key only outside of shared folders; a folder created inside a shared folder uses the key of that folder.
- **With shared approval, one old approver is enough** for the key to be sent with method 1 as well. Old approvers also do not recognize a method 2 grant from someone else, so the answered request stays in their list.
- **Method 2 protects the confidentiality of the key only.** Signatures, and with them the downgrade protection, still rely on Ed25519.
- **A DID stands for all apps that use it.** tc-vrm-viewer shares its DID and its memory of known nodes with the web app when both run on the same origin. It supports method 2 since its commit `c4f3c3f`; older versions send only method 1 requests. After a method 2 handover from the web app, owners refuse the requests of such an older tc-vrm-viewer with that DID. Release tc-vrm-viewer with method 2 before, or together with, this version.

## Tests

- `npm run test` covers new and old web versions in both directions, changed grants, held-back and replayed requests, and downgrades (`tests/accessHybrid.test.ts`). The old side is a copy of the last method 1 version in `tests/fixtures/access-p256`.
- `go test ./...` in `tools/storage-cli` covers the CLI as the requester: owners with either method, changed grants, and downgrades after a restart.
- `node scripts/folder-access-interop.mjs` connects the web app and the CLI, each in the new and the old version, and downloads a shared file. The current CLI reads content in today's HKDF encryption and in the older PBKDF2 encryption; the old CLI gets PBKDF2 only. With the current CLI the script also exchanges folder and file changes in both directions, with ideographic spaces in the names. The script needs Go and the git history, and takes about 20 seconds.
- `node scripts/folder-access-interop.mjs <tc-storage checkout>` in tc-vrm-viewer connects its import panel to this app, in the new and the old version, with changed grants, held-back requests and downgrades.
- `tests/cliVectors.test.ts` and `internal/protocol/web_vectors_test.go` in the CLI check the same signed messages and encrypted payloads.

The last recorded results are in [storage-cli-interop-results.md](storage-cli-interop-results.md), including those with tc-vrm-viewer. Except for those, the tests above also run in CI on every push to `develop`.
