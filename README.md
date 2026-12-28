# TC Storage

TC Storage is a local-first web app for keeping, organizing, sharing, and syncing files from the browser.

The app provides a drive-like interface for files and folders.

## Features

- Upload multiple files into folders.
- Create nested folders and move files or folders by drag and drop.
- Search files and folders.
- Switch between list view and tile view.
- Preview supported files before downloading them.
- Rename, download, share, or delete individual files.
- Select and delete multiple items.

## Sharing

- Share individual files with a generated share URL.
- Share folders with encrypted folder links.
- Show share links as QR codes.
- Receive pending folder shares and save them into the workspace.

The folder key is sent to an approved person with P-256 and ML-KEM-768 combined.
[docs/folder-access-key-exchange.md](docs/folder-access-key-exchange.md) describes the method, how it works with older versions, and its limits.

## Sending Large Files

"Send device files" transfers files directly to another device without adding them to TC Storage.

- Files are read, encrypted, sent, and written to disk in small pieces, so memory use does not grow with the file size.
- If the connection drops, the transfer continues from the last received piece as long as both pages stay open. Reloading or closing either page ends the transfer.
- Every file is checked with SHA-256 before it is released to the receiver.
- The receiver needs enough free disk space. Without disk access, the limit is 200 MiB.
- Files added to a TC Storage folder are still processed in memory and are limited to 280 MiB each.

`scripts/handoff-large.mjs` checks this path in real browsers with synthetic files.
[docs/transfer-speed.md](docs/transfer-speed.md) records measured speeds and what limits them.

## Folder Sync

- Sync shared folder changes with connected peers.
- See which peers are connected for shared folders and files.

## Mistlib And Peer Sync Privacy

Mistlib WASM is provided by the pinned `@tik-choco/mistlib` npm dependency.
Install with `npm ci`; development and production builds no longer fetch or build a separate mistlib source repository.

- Peer sync is used to discover connected devices and exchange sync messages.
- File and folder data is not stored on a server.
- File and folder data is encrypted and transferred between peers.
- Signaling and room services do not receive plaintext file contents.

## Privacy

- The app uses local browser storage for the workspace state.
- Files and shared folders are handled with encryption keys.
- Each local user has a DID-based identity.
- Production builds include a Content Security Policy that blocks inline scripts, `eval`, plugins, and scripts from other origins.

## Copyright And Acceptable Use

- Do not upload, store, sync, or share content that infringes copyright or other rights.
- Users are responsible for ensuring that they have the necessary rights and permissions for the files they use.
- Share URLs, QR codes, and file keys only with intended recipients.
- Local browser data can be removed by browser or site-data cleanup, so keep backups of important files.

## Disclaimer

This software is provided as is. The developers and contributors are not responsible for user content, copyright infringement, data loss, unauthorized access, misuse, or damages caused by use of this app.
