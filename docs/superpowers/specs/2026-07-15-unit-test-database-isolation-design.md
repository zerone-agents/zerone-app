# Unit Test Database Isolation Design

## Problem

Unit tests that call the real `better-sqlite3` data layer must never open or
mutate the user's `~/.yione/yione.db`. Most database tests already set
`YIONE_DATA_DIR` themselves, but the test runner provides no safe default and
`stale-default-provider.test.ts` currently falls back to the user data directory.

## Design

Add a unit-test bootstrap that runs before test files and assigns a unique
temporary directory to `YIONE_DATA_DIR` when the caller has not explicitly set
one. Each test process owns its bootstrap directory and removes it on exit.
Tests that intentionally replace `YIONE_DATA_DIR` remain supported.

Update every unit-test entry point, including the Electron-backed npm script and
the pre-commit hook, to load this bootstrap. Directly isolate
`stale-default-provider.test.ts` as well, so running that file through a custom
command remains safe without depending solely on the standard runner.

Production database connection behavior remains unchanged. The safety mechanism
belongs to test infrastructure and does not introduce test-only branches into
runtime code.

## Failure Handling

Bootstrap setup should fail loudly if a temporary directory cannot be created.
Cleanup is best-effort during process exit so a cleanup error cannot mask a test
failure. A caller-provided `YIONE_DATA_DIR` is never deleted by the bootstrap.

## Verification

- Add a focused regression test for bootstrap behavior: it installs a temporary
  data directory when none exists and preserves a caller-provided directory.
- Run that test once before implementation and confirm the expected failure.
- Run the focused database isolation tests after implementation.
- Run the full unit suite and `npm run typecheck`.
- Compare the metadata of `~/.yione/yione.db` before and after the full unit run,
  when that file exists, to verify it was not touched.

## Non-goals

- Replacing real SQLite integration tests with mocks.
- Changing production database path resolution.
- Refactoring existing per-file temporary database setup beyond the unsafe test.
