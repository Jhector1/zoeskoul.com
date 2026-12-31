# Local performance observations

Historical extraction measurements. For the completed candidate, use qualification.md and measurements/.

Node 23.11.0, PG18 on loopback and synthetic bytes on the same macOS host.
These are component measurements. The catalog is a 100,000-row temporary
table with indexes on id and (folder,id), a 41-row page and 100 folders.
Commit flips one row in autocommit, without production durability costs.
Admission runs owner validation and the capacity calculation. Authorization
uses a stub ownership port. The eight-owner case waits for eight checks and
eight concurrent SQL round trips. These do not time full product requests
or real contested ledger locks.

The adapter signs requests and reads a synthetic 64 KiB fetch response.
First chunk approximates local time to first byte. Thumbnail uses the JPEG
port. Part PUT reuses a 16 MiB buffer, hashing and signing each iteration
with synthetic acknowledgement. Network, scanning, UI and provider latency
are excluded. The RSS delta samples every 5 ms and can miss transient peaks.

Each triple below is p50 / p95 / p99 in milliseconds, nearest rank, after
10 warmups. There are 200 observations per row except 100 for the part.
The first pair is before extraction and after integration. The second
replays both consecutively from archived baseline modules and the candidate.
Use scripts/zoestorage/probe.mts from the workspace root with tsx and a
dedicated disposable cluster at .cache/pg on 127.0.0.1 port 58437, user
storage_test and database zoe_fresh_baseline1. The probe checks the data
directory before creating its temporary table. The initial probe predated
that guard. The measurements use the same hot paths.

| Component | Before | After | Repeat baseline | Repeat candidate |
|---|---:|---:|---:|---:|
| list | 0.715 / 1.176 / 1.861 | 0.8 / 1.152 / 1.451 | 0.827 / 1.521 / 1.992 | 0.818 / 1.239 / 1.606 |
| folder | 0.663 / 0.927 / 1.174 | 0.852 / 1.435 / 2.019 | 0.799 / 1.471 / 1.75 | 0.741 / 1.192 / 1.474 |
| commit | 0.439 / 0.834 / 1.628 | 0.629 / 0.927 / 1.36 | 0.611 / 0.856 / 1.148 | 0.529 / 1.036 / 1.356 |
| admission | 0.0058 / 0.0089 / 0.03913 | 0.00653 / 0.00822 / 0.03209 | 0.00777 / 0.01914 / 0.0426 | 0.00725 / 0.01261 / 0.03113 |
| authorize | 0.00319 / 0.00382 / 0.06938 | 0.0036 / 0.00542 / 0.03456 | 0.00824 / 0.01609 / 0.02662 | 0.00415 / 0.00915 / 0.02535 |
| eightOwners | 1.159 / 3.307 / 14.021 | 1.364 / 3.492 / 7.597 | 1.231 / 4.05 / 9.253 | 1.391 / 6.16 / 15.642 |
| firstChunk | 1.904 / 4.617 / 7.58 | 2.215 / 5.507 / 10.276 | 2.273 / 5.202 / 8.909 | 2.401 / 7.627 / 19.068 |
| thumbnail | 1.841 / 2.601 / 4.16 | 2.164 / 3.627 / 4.368 | 2.069 / 11.285 / 18.041 | 2.158 / 4.832 / 6.877 |
| part16MiB | 156.903 / 169.533 / 192.599 | 168.376 / 190.459 / 215.819 | 167.943 / 180.767 / 191.569 | 169.69 / 183.21 / 195.763 |
| Median part rate in MiB/s | 101.97 | 95.03 | 95.27 | 94.29 |
| Sampled RSS increase in MiB | 108.93 | 103.03 | 108.48 | 108.55 |

First-chunk p99 worsened in both pairs. The second pair also had a higher
eight-owner p99. The low-percentile SQL and thumbnail differences varied
between runs. Median part throughput fell about 7% in the first pair and
1% in the second. These measurements are sensitive to local contention
and sampling. Repeat on a controlled host, profile allocation and event
loop pauses, then exercise real private-network transfers and tenant
contention before setting any latency or memory budget.

## Private service overhead

New signed HTTP endpoints have no corresponding prior endpoint. For 100
requests after 10 warmups, independent Node 22 processes used loopback,
the runtime PG login, persistent nonce claims, before and after entitlement
checks, real digest verification and synthetic tiny object ports. Other
acceptance work was running. Image input took 45.258 / 49.999 / 52.819 ms.
Original verification took 18.114 / 22.926 / 24.543 ms. This includes SQL
and client validation. Do not extrapolate to large originals or add these
numbers to unrelated folder or source requests.

## Editor timing

The existing ZoeAI preview fixture used Chrome, Vite and simulated model
steps. In each mode five measured runs followed warmup. The local median
from write to visible was 108.36 ms before and 28.70 ms after. The remote
AI median was 120.98 ms before and 120.05 ms after. Minimum remaining
overlap after visibility was 480.16 and 476.11 ms for local, 563.79 and
584.16 ms for remote. Each update arrived before the final action without
a document reload. Remote here refers to the AI worker, not a delegated
storage operation. This tests the retained preview path. Five samples
cannot support a tail estimate or an improvement claim. See hmr.json.

## Repeated SigV4 derivation

The private object adapter formerly derived and imported the same daily
SigV4 key for every request, including consecutive range reads. A port now
retains a single non-extractable daily signing key and shares in-progress
key derivation across concurrent requests. UTC date rollover derives a new
key; a new port created with changed credentials starts empty. A failed
derivation is discarded, never used to send a request. No process-global
credential cache, request signature cache, payload hash shortcut, authorization
cache or retry policy is added. This reduces repeated local cryptographic
work on reused ports. It does not establish the cause of the earlier
first-chunk or eight-owner p99 regression. Compare both paths in a controlled
benchmark and retain live-like network acceptance as a separate gate.
