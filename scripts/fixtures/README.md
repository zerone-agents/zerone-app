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

The fixture caught a production-only boundary bug: Next instrumentation and route
bundles had separate inventory listener maps and SQLite handles. A new generation
was committed without notifying the already-subscribed renderer. The companion
`stream-inventory-bundle.test.ts` independently evaluates bundled store code and
opens multiple handles (including a symlink) to lock down that boundary.
Repeated native runs also caught a late HTTP status response replacing valid
replay with an empty reconnect placeholder. The subscription hook now rechecks
the current store after the request, rather than trusting its pre-request state.
