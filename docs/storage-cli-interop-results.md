# Web app, CLI and tc-vrm-viewer interoperability: test results

Results of the tests described in [folder-access-key-exchange.md](folder-access-key-exchange.md#tests). They apply to the commits named in each section only; after a change to the web app's encryption, signing or key handover, or to `tools/storage-cli`, run them again.

## Results in CI

[`ci.yml`](../.github/workflows/ci.yml) runs on every push to `develop`: `npm ci`, the build, `npm run test`, `go vet`, `go test` and `scripts/folder-access-interop.mjs`. It publishes nothing. Runs, with their logs: [CI on `develop`](https://github.com/tik-choco/tc-storage/actions/workflows/ci.yml?query=branch%3Adevelop).

The summary of a successful run names the commit and these four combinations, the same as in the tables below; `p256` is the old version:

```text
CLI current, web app current: passed
CLI current, web app p256: passed
CLI p256, web app current: passed
CLI p256, web app p256: passed
```

First run, 2026-12-28 (UTC): [run 52336275080](https://github.com/tik-choco/tc-storage/actions/runs/52336275080), successful.

- Commit: `02c341dd9fca2193a11d0de770ba9e0f690262f0` (`develop`)
- Node.js 22.24.0, Go 1.27.5, linux/amd64
- `npm run test`: 396 passed, 0 failed, 0 skipped
- `go vet ./...` passed; `go test`: 53 tests passed, 0 failed, 1 skipped (run by the next command)
- `node scripts/folder-access-interop.mjs`: all 4 combinations passed; the output of this step ends with the four lines above

The tests that need tc-vrm-viewer are not part of this workflow. The sections below are results from local runs.

## 2026-12-29: key handover, with tc-vrm-viewer

- tc-storage: `1057d9cabaf6c98e599655ebb89f3157afe97d0e` (`develop`; only documentation changed afterwards)
- tc-vrm-viewer: `435cea01095448cdf297cd8d11ce4ea03521d0e3` (`develop`)
- Old versions: as in the section below. Node.js 22.22.1, Go 1.27.4, linux/amd64, dependencies from `npm ci`

| Command | Result |
| --- | --- |
| `npm run build` (includes the type check) | passed |
| `npm run test` | 396 passed, 0 failed, 0 skipped |
| `go vet ./...` and `go test -count=1 ./...` in `tools/storage-cli` | 53 tests passed, 0 failed, 1 skipped (run by the next command) |
| `node scripts/folder-access-interop.mjs` | all 4 combinations passed |
| in tc-vrm-viewer: `node scripts/folder-access-interop.mjs <tc-storage checkout>` | 4 passed |
| in tc-vrm-viewer: `node --test dist-test/tests/folderAccessHybrid.test.js` | 10 passed |

The handover in each direction:

| Requester | Approver | Method | Tested by |
| --- | --- | --- | --- |
| current web app | current web app | 2 | `tests/accessHybrid.test.ts` |
| old web app | current web app | 1 | `tests/accessHybrid.test.ts` |
| current web app | old web app | 1 | `tests/accessHybrid.test.ts` |
| current tc-vrm-viewer | current web app | 2 | script in tc-vrm-viewer |
| current tc-vrm-viewer | old web app | 1 | script in tc-vrm-viewer |

An old tc-vrm-viewer was not connected.

**Same format as tc-vrm-viewer.** The version, suite, labels, key lengths, transcript order and key derivation are the same code in both repositories; tc-vrm-viewer leaves out the approver's side. Its `tests/fixtures/folderAccessV2.json` is byte-identical to `folder-access-v2.json` here, and both apps open both examples in it. Both use `@noble/post-quantum` 0.8.1.

**Refused in these tests:** grants with a changed ciphertext, iv, P-256 key, ML-KEM ciphertext, version, suite or type, also when signed again; method 1 requests and grants from known nodes, also after a restart; a method 1 answer while the method 2 request is held back.

**First contact.** With an old version on either side, the first handover uses P-256 alone, and a requester accepts it without a warning. Protection against a downgrade by the owner's side starts after the first method 2 handover. See [Limits](folder-access-key-exchange.md#limits).

Not covered: a real P2P connection and real browsers.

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
