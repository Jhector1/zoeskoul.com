# Local performance qualification

Each latency cell shows p50 / p95 / p99 in milliseconds for one run. Measurements use Node 23.11.0 and PostgreSQL 18.3 on the same macOS host. The application test suite used Node 22. Synthetic byte ports and loopback are the only provider substitutes. Local CPU, scheduler and database contention vary across runs. Do not use these measurements to promise a provider SLO.

## V1H1 repeated mixed workload

The following six pairs used the identical updated apps/zoestorage/load.mts harness against the e46ff481b publication checkpoint and the candidate. Both used the same stopped and restarted synthetic storage_retire database, port 58436 and Node 23.11.0. Each process warmed up three batches and measured 100. Each batch held two 4 MiB publication reads, two 1 MiB parts, one Mail PUT and one Mail inventory operation until both 64 KiB AI reads entered. The process verified bytes, exercised ten cancellations and drained. All twelve runs ended with zero busy connections and streams. Peak connections were six and peak queued count two. No resource or admission limit changed.

| Pair | First | Checkpoint AI p99 ms | Candidate AI p99 ms | Checkpoint / candidate MiB/s |
| --- | --- | ---: | ---: | ---: |
| 1 | checkpoint | 375.318 | 120.719 | 36.5 / 50.9 |
| 2 | candidate | 130.883 | 188.750 | 53.9 / 51.1 |
| 3 | checkpoint | 234.163 | 130.428 | 51.1 / 63.0 |
| 4 | candidate | 88.088 | 68.819 | 74.6 / 77.2 |
| 5 | checkpoint | 76.190 | 73.516 | 79.0 / 86.5 |
| 6 | candidate | 68.354 | 72.516 | 84.9 / 85.8 |

Median run p99 was 109.486 ms at the checkpoint and 97.118 ms for the candidate. The candidate was slower in pairs 2 and 6. Both versions ran faster later in the experiment. Each run's p99 depends on only a few samples. It is sensitive to the host's changing conditions.

The candidate's slower AI response in each batch correlated with maximum event-loop delay at 0.823 and total batch time at 0.825 across 600 batches. For the checkpoint those correlations were 0.765 and 0.892. The median maximum loop delay was 33 ms for the candidate and 74.5 ms among its 12 slowest AI batches. Checkpoint values were 36 and 143.5 ms. Shared-process scheduling and CPU contention are plausible contributors. This experiment cannot separate the client, hashing, server and host scheduler or establish provider latency. Keep a controlled Linux run with separate load generation, real private transport and the approved limits as an external gate.

The raw reports under measurements/h1 record [batch duration, maximum event-loop delay, first completed AI duration, second completed AI duration] in rounded milliseconds and full run percentiles. Run `python3 scripts/zoestorage/latency.py` to recompute the comparison. The checkpoint and candidate use the same instrumented harness. For the checkpoint place the current harness in an isolated archive of the checkpoint with its own storage packages. Pass checkpoint or candidate followed by 100. Use only the disposable fixture documented in the harness.

## Original integration parent and candidate

The archived a51a11155 component implementations and the candidate used the same scripts/zoestorage/probe.mts workload. The probe verifies the local PG data directory, uses a temporary indexed 100,000-row catalog and mock ownership, and signs local synthetic requests. See performance.md for fixture construction. Two runs per version in the order shown, 200 measurements after warmup for each operation and 100 per 16 MiB part. These direct adapter components stayed unchanged through the transport-only optimizations.

| Operation | base1 | final1 | final2 | base2 |
| --- | --- | --- | --- | --- |
| list | 0.5265 / 1.631 / 2.893 | 0.372 / 0.4888 / 0.5766 | 0.4614 / 0.9071 / 1.405 | 0.4681 / 0.6664 / 0.9285 |
| folder | 0.6913 / 2.892 / 4.349 | 0.4224 / 0.5342 / 0.607 | 0.449 / 0.6122 / 1.074 | 0.4343 / 0.6032 / 1.528 |
| commit | 0.3366 / 1.381 / 3.592 | 0.2508 / 0.3987 / 0.6815 | 0.3069 / 0.545 / 2.203 | 0.3191 / 0.5754 / 1.391 |
| admission | 0.00334 / 0.01132 / 0.06154 | 0.00405 / 0.00469 / 0.00658 | 0.00437 / 0.0078 / 0.01913 | 0.0041 / 0.00502 / 0.01925 |
| authorize | 0.00183 / 0.00928 / 0.04266 | 0.00221 / 0.00243 / 0.01603 | 0.0024 / 0.003 / 0.01671 | 0.00225 / 0.00243 / 0.00424 |
| eightOwners | 0.9259 / 4.46 / 9.157 | 0.6505 / 1.496 / 5.178 | 0.9373 / 6.12 / 8.582 | 0.8378 / 2.122 / 2.612 |
| firstChunk | 1.03 / 5.516 / 9.409 | 0.6313 / 0.8981 / 1.395 | 0.6055 / 1.317 / 2.009 | 1.312 / 2.557 / 2.971 |
| thumbnail | 0.9519 / 1.791 / 5.399 | 0.5927 / 0.9005 / 1.531 | 0.6759 / 1.235 / 3.281 | 1.458 / 2.619 / 4.114 |
| part16MiB | 96.46 / 122.1 / 154.6 | 102.7 / 126.2 / 221.4 | 103.4 / 116.4 / 164.7 | 117.4 / 188.8 / 260.5 |

| Run | Median part MiB/s | Sampled RSS increase MiB |
| --- | ---: | ---: |
| base1 | 165.87 | 105.3 |
| final1 | 155.78 | 96.1 |
| final2 | 154.71 | 105.3 |
| base2 | 136.25 | 102.9 |

The baseline part medians varied from 96.5 to 117.4 ms and the candidate was 102.7 to 103.4 ms. One candidate eight-owner p95 reached 6.12 ms and its paired repeat was 1.50 ms. A standalone database round trip has no remote storage dependency. Both the spread in that probe and the background load argue against inferring small trends from one run.

## Private gateway under load

The parent did not contain the streaming HTTP service. For this comparison the nearest executable reference is e46ff481b. The final comparison archives that service and its storage client and core, and runs the same load.mts in each process. The candidate includes the extra durable PostgreSQL write fence and single-frame handling. Use an isolated rehearsal database storage_retire from scripts/zoestorage/rehearse.sh. After the rehearsal stops, restart only its synthetic cluster on loopback port 58436 with the same generated password, set PGPASSWORD and STORAGE_FIXTURE_ROOT locally, and run apps/zoestorage/node_modules/.bin/tsx apps/zoestorage/load.mts candidate 100. Use checkpoint as the label in the archived copy, keeping its package links within the archive. Stop that cluster on exit. Keep fixture secrets outside all reports.

The gateway, signed HTTP clients, nonces, part validation, SQL round trips, dispatch and acknowledgement run in process against PostgreSQL. The fixture replaces production part rows with a typed SQL projection and substitutes in-memory provider, Mail ticket, AI and publication ports. Authorization with restricted roles is exercised separately. Each batch holds two 4 MiB publication reads, two 1 MiB part uploads, a 32 KiB Mail persistence request and one inventory request until two 64 KiB foreground AI reads enter. One hundred measured batches follow three warmups. Each run has 200 observations per paired operation and 100 per Mail operation. Response headers approximate time to first byte. First chunk measures the first delivered application bytes. Publication includes complete client hash verification. Ten additional canceled reads exercise abort and connection cleanup. The small cancellation sample gives descriptive maxima only.

| Operation | checkpoint5 | candidate5 | candidate6 | checkpoint6 |
| --- | --- | --- | --- | --- |
| responseHeaders | 65.36 / 113.4 / 139.5 | 61.85 / 105.6 / 125.2 | 63.63 / 105.8 / 121.5 | 85.77 / 140.3 / 164.5 |
| firstChunk | 65.48 / 113.5 / 139.6 | 61.97 / 105.8 / 125.3 | 63.73 / 105.9 / 121.6 | 85.83 / 140.4 / 164.6 |
| mailPut | 65.66 / 109.1 / 135.3 | 65.2 / 116.3 / 145.1 | 68.29 / 110.7 / 117.9 | 88.27 / 142.1 / 151.5 |
| ai | 42.15 / 75.48 / 81.35 | 40.8 / 78.75 / 101.5 | 44.52 / 78.4 / 87.52 | 52.76 / 95.83 / 100.6 |
| mailInventory | 67.81 / 112.6 / 129 | 67.1 / 117.7 / 146.3 | 70.36 / 112 / 121.2 | 90.87 / 143.9 / 153.5 |
| part | 89.03 / 144.8 / 167.8 | 83.74 / 144.3 / 166.1 | 87.23 / 133.8 / 143.3 | 114.3 / 176 / 201.1 |
| publication | 143.5 / 212.3 / 242.5 | 138.4 / 216.4 / 241.8 | 125.3 / 188.8 / 212.4 | 156.9 / 243.7 / 274.2 |
| cancel | 3.468 / 14.05 / 14.05 | 3.814 / 21.74 / 21.74 | 3.663 / 25.64 / 25.64 | 7.771 / 11.29 / 11.29 |

| Run | Combined payload MiB/s | CPU s | Peak RSS MiB | Peak DB clients / 10 | Sampled waiting | Drain ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| checkpoint5 | 63.86 | 19.35 | 153.12 | 6 | 2 | 3000 |
| candidate5 | 65.19 | 19.30 | 139.67 | 6 | 2 | 2997 |
| candidate6 | 68.18 | 19.18 | 143.67 | 6 | 2 | 3001 |
| checkpoint6 | 54.37 | 21.98 | 146.99 | 6 | 2 | 2997 |

Combined throughput divides 1,000 MiB of Build data by elapsed batch time. CPU and peak process RSS cover the client and server together. Waiting is sampled at pool acquisition. All runs ended with zero outstanding streams and zero checked-out clients. The server took about three seconds to drain after cancellation, including connection close time. No concurrency, pool or timeout limit was raised.

## Investigation

The earlier mixed1 and mixed2 probes against prior1 and prior2 simulated part handling with two additional fence calls. The second comparison showed 94.8 versus 37.5 ms median part time. Each standalone SQL round trip could wait behind publication traffic in the same event loop. The service now inserts and acknowledges evidence inside its two mandatory authorization queries, still on opposite sides of provider I/O. Each is an independent autocommit statement. The follow-up used the real part validation path, synthetic authorized rows and a real SQL fence. The raw candidate1 through candidate4 and checkpoint1 through checkpoint4 results preserve that intermediate step. In particular candidate3 and candidate4 showed slower tails even with the additional round trips removed.

Inspection found redundant part snapshots and whole-frame copies. The client now hashes its own single private frame and the server fills one bounded buffer after checking the route limit. The final two candidates delivered 65.2 and 68.2 MiB/s, with part p50 of 83.7 and 87.2 ms. Both admitted every foreground request under full background concurrency. Tail parity is unresolved. Even where the median was close, AI p99 reached 101.5 ms versus 81.3 ms in the first paired run. In the other pair AI p99 was 87.5 versus 100.6 ms. Keep this as a performance gate for a controlled deployment-shaped host. The synthetic service run does not measure production network, provider or separate client/container performance.

## Editor visibility

The original Chrome/Vite traces in hmr.json and the new measurements/hmr-final.json use the synthetic AI preview harness, one warmup then five observations per mode. Median write-to-visible moved from 108.36 to 29.68 ms with local AI and 120.98 to 88.65 ms with the isolated worker. All observed changes appeared before the last action without a full reload. HMR does no storage HTTP. Five samples per mode cannot establish tail parity or a speedup.
