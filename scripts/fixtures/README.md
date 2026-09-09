# Isolated packaged macOS acceptance

Run from the repository root after `electron:pack -- --dir --mac --arm64 --publish never`:

```sh
node scripts/smoke-packaged-native.mjs /absolute/path/Zerone.app --chat
```

This opens a real packaged window and terminates its own process when finished. It
does not edit the signed bundle. A debugger pause before the first main-process
statement injects a test-only bootstrap. The bootstrap rejects non-temporary or
unmarked profiles, redirects Electron paths and `os.homedir()`, avoids the user's
shell startup files, and suppresses protocol/shortcut/login-item registration.
Reports, screenshots, logs and the test database remain in the printed temporary
profile for inspection. No real account or provider credential is required.

Without `--chat`, checks exercise the actual preload IPC, persisted keepalive
setting, `powerSaveBlocker.isStarted()` and own-process `pmset` assertions while
four session IDs start/stop and the window hides/restores. These verify lock
policy, not whether macOS chooses to nap the app at a particular instant.

Chat mode additionally replaces authentication/cloud-sync IPC with an in-memory
fixture and the SDK stream factory with controlled input delivered through the
utility process's parent port. Routes, registry, collector, database, WebSockets,
session cache, application shell and message components are production code.
It creates four sessions and 100 historical messages, verifies windowed mounting,
streams ten rounds, switches between sessions eight times, then requires a real
durable reconciliation ACK for every generation and zero remaining power locks.
It delays `stream-status` responses by 300 ms and checks content again after they
arrive: an HTTP reconnect placeholder must never erase already-applied replay.
Switch timings include Playwright/CDP overhead; they are not the 50 ms cached
paint benchmark. This is not full-app CPU, thermal or long-duration leak evidence.

## Bounded stress and memory diagnostics

```sh
node scripts/smoke-packaged-native.mjs /absolute/path/Zerone.app --stress --cycles=24
node scripts/smoke-packaged-native.mjs /absolute/path/Zerone.app --stress --hardware-acceleration
```

Stress mode includes chat smoke, then reuses four sessions for 1–60 cycles
(default 6), appending real history. The first cycle generates 10 MiB of tool
output inside the server process, not inside the inspector expression. Every
cycle checks durable reconciliation, zero retained registry generations, closed
source controllers, and a 64 KiB data-frame bound. Global byte/frame counters are
separate from the bounded diagnostic ring, so large replays cannot evict the
evidence used for those checks.

`stress-samples.json` is updated after each cycle. `stress-report.json` records
renderer heap before/after forced GC, DOM counters, server memory, process CPU
and working sets, and a 10-second completed-chat idle window. CPU percentages in
the derived idle report mean percent of one core, calculated from cumulative CPU
seconds, not Electron's machine-normalized percentage. The final full navigation
to settings discards the renderer's chat caches. Growing persisted history is
intentional; this is a bounded retention test, not proof against all leaks.
The second idle window pauses Web Animations only inside the test renderer as a
diagnostic intervention. The script then navigates away; no product animation
policy is changed. `rendererClickToPaintMs` measures click to marker visibility
through an animation frame, not proof that every large-output fragment has applied.

`--hardware-acceleration` seeds only the isolated profile's existing acceleration
configuration before startup. It does not modify application defaults, the user's
profile, or App Nap. Run comparisons sequentially to avoid concurrent test loads.
OS thermal state, when available, is not a measurement of laptop surface temperature.

The fixture caught a production-only boundary bug: Next instrumentation and route
bundles had separate inventory listener maps and SQLite handles. A new generation
was committed without notifying the already-subscribed renderer. The companion
`stream-inventory-bundle.test.ts` independently evaluates bundled store code and
opens multiple handles (including a symlink) to lock down that boundary.
Repeated native runs also caught a late HTTP status response replacing valid
replay with an empty reconnect placeholder. The subscription hook now rechecks
the current store after the request, rather than trusting its pre-request state.
