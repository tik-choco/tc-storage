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

- At the time of the browser measurements, two protocol 2 peers used a 960 KiB window, acknowledged every 16 chunks.
- In the browser measurements the sender kept 24 chunks (360 KiB) in flight to a protocol 1 receiver. The receiver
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

## Protocol 2 follow-up: separating ACK and send waits

New senders advertise `ack: 8` in the link. A new receiver then acknowledges every 8 chunks
(120 KiB) and the final partial group. Earlier protocol 2 senders require ACKs every 16 chunks,
so links without this capability retain that interval. Earlier receivers ignore the field and
their ACKs still match the new sender's checkpoints. Protocol 1 keeps its existing behavior.

Run the in-process experiment from the project root after installing dependencies:

```sh
HANDOFF_FLOW=1 npx vitest run --dir scripts scripts/handoff-flow.test.ts
```

The test runs the encrypted sender and receiver with an in-memory sink and compares every
byte of the same 4 MiB + 73 byte file. Each direction has a rate-limited FIFO with 100 ms
one-way propagation and no loss. The 48-chunk case changes the window constant in the test.
The 16-chunk baseline omits the new link field.

- Speed covers the first data send call through processing the last data ACK.
- ACK wait counts time with a full window and more data to send, ending when the sender
  processes an advancing ACK. The link can still be draining queued frames during this wait.
- Send wait counts time blocked on space in the simulated transmit queue. The production
  mistlib call enqueues asynchronously and exposes no equivalent drain timing.
- Peak counts admitted plaintext bytes still awaiting acknowledgement.

| Rate (MiB/s) | Queue (KiB) | Window (chunks) | ACK interval | MiB/s | ACK wait (ms) | Send wait (ms) | Peak (KiB) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 4 | 1024 | 48 | 16 | 2.44 | 1335 | 0 | 720 |
| 4 | 1024 | 64 | 16 | 3.04 | 1000 | 0 | 960 |
| 4 | 1024 | 64 | 8 | 3.32 | 891 | 0 | 960 |
| 1 | 1024 | 48 | 16 | 0.95 | 3664 | 0 | 720 |
| 1 | 1024 | 64 | 16 | 0.95 | 3430 | 0 | 960 |
| 1 | 1024 | 64 | 8 | 0.95 | 3313 | 0 | 960 |
| 4 | 120 | 48 | 16 | 2.45 | 852 | 501 | 720 |
| 4 | 120 | 64 | 16 | 3.05 | 501 | 533 | 960 |
| 4 | 120 | 64 | 8 | 3.32 | 681 | 247 | 960 |

With a 64-chunk window, the first 16 chunks take about 59 ms to serialize at 4 MiB/s.
Adding 200 ms of propagation exceeds the roughly 235 ms needed to drain the whole window.
An ACK after 8 chunks can return before the queue empties. This costs 35 ACKs per test
file instead of 18. With the small queue, ACK wait increases while send wait decreases
by more, as each ACK now releases a smaller burst. At 1 MiB/s the link stays busy either way.

These are sample wall-clock measurements. The model omits browser scheduling, SCTP congestion
control and disk I/O. It cannot predict the gain on a particular Wi-Fi connection.


## Protocol 1 follow-up (in-process simulation only)

Run `HANDOFF_LEGACY=1 npx vitest run --dir scripts scripts/handoff-flow.test.ts`.
The experiment uses the same 4 MiB + 73 byte input, 4 MiB/s FIFO and 200 ms RTT as above.
It emulates released peers using the protocol 1 path in the current code. A legacy receiver
ignores the link capabilities and returns an empty ACCEPT. A legacy sender omits both fields
and uses an 8-chunk window. The test checks every ACK position and every output byte.
The earlier 0.9 MiB/s result used Chromium and netem, so the baseline here is a fresh run
with the 24-chunk window in this model.

Receive speed runs from the first data send through the receiver's sink finish, including
checksum verification and the file and transfer completion messages. This adds about 300 ms
after the last data ACK at this RTT. Write time sums sink calls and overlaps sender waits.
The slow sink requests a 6 ms delay on every write. Queue size is per direction.

| Direction | Queue (KiB) | Sink | Window | Receive MiB/s | Receive ms | ACK wait ms | Send wait ms | Write ms |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| New → old | 1024 | memory | 24 | 1.294 | 3090 | 2518 | 0 | 2 |
| New → old | 1024 | memory | 31 | 1.427 | 2803 | 2229 | 0 | 0 |
| New → old | 120 | memory | 24 | 1.293 | 3093 | 2469 | 51 | 2 |
| New → old | 120 | memory | 31 | 1.426 | 2805 | 2154 | 75 | 0 |
| New → old | 1024 | slow | 24 | 1.176 | 3402 | 2817 | 0 | 1677 |
| New → old | 1024 | slow | 31 | 1.378 | 2904 | 2314 | 0 | 1675 |
| Old → new | 1024 | memory | 8 | 0.477 | 8381 | 7806 | 0 | 2 |
| New → new (before) | 1024 | memory | 64 | 2.653 | 1508 | 935 | 0 | 0 |
| New → new (after) | 1024 | memory | 64 | 2.649 | 1510 | 933 | 0 | 0 |

With 24 chunks, the entire fourth ACK group waits for the first ACK. With 31, seven
of its eight chunks can already be in transit. This saves about 26 ms of serialization
per such stall at 4 MiB/s. Peak unacknowledged data rises from 360 to 465 KiB, still
below the 32-frame limit even if the receiver stalls. The ACK interval stays at eight.
The smaller queue adds 24 ms of send wait while saving 315 ms of ACK wait. Slow writes
delay ACKs, but the larger window keeps the sink busy for more of the transfer.

Both new-to-new runs reached 3.32 MiB/s through the last ACK. The test allows 10% timing
variation for the receive speed comparison. These simulation samples exclude browser and
Wi-Fi effects and do not count toward measured performance targets.
