# Transfer speed

Measured on 2026-12-26 after a report of about 200 KB/s on 5 GHz Wi-Fi.

## Cause

The released version (protocol 1) sends 8 chunks (120 KiB) and then waits for an acknowledgement.
Each wait takes about three round trips, so speed depends on latency rather than bandwidth.
At a 200 ms round trip it gives 0.2 MiB/s, which matches the report. A plain `RTCDataChannel`
using the same send-and-wait pattern, without this app or mistlib, gives the same 0.17-0.20 MiB/s.

## Limits of the 5 GHz comparison

Both Chromium instances ran on one machine in an isolated container. We applied delay and
packet loss to the loopback interface with `netem`. Traffic stayed on that machine, so the
test could not measure a 5 GHz Wi-Fi link between two devices. The 200 ms round trip was
a test setting. Matching the reported speed does not establish what caused it on that network.

The planned follow-up is to transfer the same file before and after the change on the
reporter's devices and 5 GHz network. The actual round trip time, packet loss, WebRTC
connection path and whether the updated sender reaches 2,000 KB/s remain unverified.

## Changes

- Two current versions (protocol 2) already use a 960 KiB window, acknowledged every 16 chunks.
- A current sender now keeps 24 chunks (360 KiB) in flight to a protocol 1 receiver. The receiver
  still acknowledges every 8 chunks. Released receivers fail when 32 frames are queued, so the
  window must stay below that.
- A protocol 1 sender remains slow until it is updated. The receiver cannot change this.

## Results

MiB/s, quick handoff, Chromium to Chromium, saved file verified with SHA-256.
Ranges are repeated runs.

| Round trip | old → old | current → old, before | current → old, after | current → current |
| --- | --- | --- | --- | --- |
| 10 ms | 3.4 | 3.5-3.6 | 17.5-17.6 | 16-20 |
| 50 ms | 0.7 | 0.8 | 2.5-4.5 | 3.9-6.5 |
| 200 ms | 0.2 | 0.2 | 0.9 | 0.7-2.6 |
| 10 ms, 1% loss | 1.0 | 0.9-1.0 | 1.2-1.4 | 1.3 |

Old to current gives 3.5 at 10 ms and 0.2 at 200 ms.

## What limits it now

| Round trip | Plain data channel, continuous | mistlib `storage_get` (sharing and sync) |
| --- | --- | --- |
| 10 ms | 16-35 | 15.1 |
| 50 ms | 2.3-4.6 | 3.3 |
| 200 ms | 0.5-1.0 | 1.2 |
| 10 ms, 1% loss | 1.2-1.5 | 1.3 |

- The app and mistlib are close to what one browser data channel delivers. Windows of 128 and 256
  chunks were not consistently faster than 64.
- Saving through OPFS costs little (14.0 against 16.1 MiB/s). With the CPU slowed down 6 times,
  current versions still reach 5.1 MiB/s.
- Shared files are base64 encoded twice, so about 1.8 times the file size is transferred.
- mistlib is configured with STUN servers only, so a TURN relay is not involved.

## Measuring again

`scripts/handoff-large.mjs` runs two browsers on one machine. Run it in a container with its own
network namespace and `NET_ADMIN`, and add latency before starting it:

```sh
ip route add default dev eth0   # WebRTC finds no address without a default route
tc qdisc add dev lo root netem delay 100ms limit 20000   # 200 ms round trip
SIZE_MB=20 DIST=dist RECEIVER_DIST=/path/to/old/dist node scripts/handoff-large.mjs
```
