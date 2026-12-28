# Web app and CLI interoperability: test results

Results of the tests described in [folder-access-key-exchange.md](folder-access-key-exchange.md#tests). They apply to the commit below only; after a change to the web app's encryption, signing or key handover, or to `tools/storage-cli`, run them again.

## 2026-12-28

- Commit: `9c36fe541fc95932f3ae733682f15e98af435f5e` (`develop`, no local changes, dependencies from `npm ci`)
- Old version of both sides: web app copy in `tests/fixtures/access-p256`, CLI from commit `b10040b711fa46cfeb2f44c1ae1b6c7ee187799a`
- Node.js 22.22.1, Go 1.27.4, linux/amd64

| Command | Result |
| --- | --- |
| `npm run build` | passed |
| `npm run test` | 396 passed, 0 failed, 0 skipped |
| `go vet ./...` in `tools/storage-cli` | passed |
| `go test -count=1 ./...` in `tools/storage-cli` | 53 tests passed, 0 failed, 1 skipped (`TestInteropFolderShareWithWebApp`, which only the next command runs) |
| `node scripts/folder-access-interop.mjs` | all 4 combinations passed |

The combinations of `scripts/folder-access-interop.mjs`:

| CLI | Web app | Key handover | Content read by the CLI | Changes in both directions | Result |
| --- | --- | --- | --- | --- | --- |
| current | current | method 2 | HKDF and PBKDF2 | yes | passed |
| current | old | method 1 | HKDF and PBKDF2 | yes | passed |
| old | current | method 1 | PBKDF2 | not tested | passed |
| old | old | method 1 | PBKDF2 | not tested | passed |

With the current CLI, folder and file names contain ideographic spaces (U+3000), and each side verified the other's signatures. After the first combination the same owner starts again as the old web app, and the CLI refuses the downgrade.

Where the other requirements are tested:

| Requirement | Tests |
| --- | --- |
| Same signed text for spaces, control characters, null values, key order, numbers and unknown fields | `TestShareEnvelopeVectors`, `tests/cliVectors.test.ts` |
| Changed messages are rejected | `TestShareEnvelopeVectors`, `TestParseSignedEnvelopeCoversEveryField`, `tests/cliVectors.test.ts` |
| Changed grants are rejected | `TestHybridGrantRejectsChanges`, `TestFolderAccessRejectsChangedHybridGrant`, `tests/accessHybrid.test.ts` |
| Current and older encryption | `TestEncryptedPayloadVectors`, `tests/cliVectors.test.ts` |
| No downgrade for known nodes | `TestFolderAccessFallsBackOnlyForUnconfirmedOwners`, `tests/accessHybrid.test.ts` |

Not covered: the peers in `scripts/folder-access-interop.mjs` are connected by a pipe, not by a real P2P connection. Tests that need the native mistlib library (build tag `mistlib_native`) were not run.

To repeat, with Go, Node.js and the full git history:

```sh
git checkout 9c36fe541fc95932f3ae733682f15e98af435f5e
npm ci
npm run build
npm run test
node scripts/folder-access-interop.mjs
cd tools/storage-cli && go vet ./... && go test -count=1 ./...
```
