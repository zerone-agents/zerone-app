# Unit Test Database Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ensure every standard or direct unit-test run uses an isolated temporary Yi-One data directory instead of `~/.yione/yione.db`.

**Architecture:** A focused test helper installs a temporary `YIONE_DATA_DIR` only when the caller has not supplied one and returns an ownership-aware cleanup callback. A preloaded setup module invokes it for each test process, while the previously unsafe test imports the setup explicitly for direct execution safety.

**Tech Stack:** TypeScript, Node.js `node:test`, Electron Node runtime, `tsx`, `fs`, `os`, `path`.

## Global Constraints

- Do not change production database path resolution.
- Preserve caller-provided `YIONE_DATA_DIR` values and never delete those directories.
- Cleanup of bootstrap-owned temporary directories is best-effort on process exit.
- Keep real SQLite integration coverage; do not replace database calls with mocks.

---

### Task 1: Add test database isolation bootstrap

**Files:**
- Create: `src/__tests__/unit/test-data-dir.ts`
- Create: `src/__tests__/unit/test-data-dir.test.ts`
- Create: `src/__tests__/unit/setup.ts`
- Modify: `src/__tests__/unit/stale-default-provider.test.ts`
- Modify: `package.json`
- Modify: `.husky/pre-commit`

**Interfaces:**
- Produces: `installTestDataDir(env?: NodeJS.ProcessEnv): () => void`
- Consumes: Node process environment and filesystem temporary-directory APIs.

- [x] **Step 1: Write the failing helper tests**

Create `test-data-dir.test.ts` with two `node:test` cases. The first passes an empty environment object, asserts that `installTestDataDir` assigns an existing directory under `os.tmpdir()`, calls cleanup, and asserts the directory was removed. The second passes `{ YIONE_DATA_DIR: callerDir }`, calls cleanup, and asserts the value and directory are preserved. Import the helper using `./test-data-dir` so the initial run fails because the module does not exist.

- [x] **Step 2: Run the focused test and verify RED**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/test-data-dir.test.ts
```

Expected: FAIL with module resolution failure for `./test-data-dir`.

- [x] **Step 3: Implement the minimal helper**

Create `test-data-dir.ts` using `fs.mkdtempSync(path.join(os.tmpdir(), 'yione-unit-'))`. If `env.YIONE_DATA_DIR` is already set, return a no-op cleanup. Otherwise assign the created directory and return a cleanup that deletes the environment key only if it still points to that directory, then removes the directory recursively with `force: true`.

- [x] **Step 4: Run the focused test and verify GREEN**

Run the Step 2 command again.

Expected: 2 tests pass with no failures.

- [x] **Step 5: Add the bootstrap and runner integration**

Create `setup.ts`:

```typescript
import { installTestDataDir } from './test-data-dir';

const cleanupTestDataDir = installTestDataDir();

process.on('exit', cleanupTestDataDir);
```

Add `import './setup';` after Node/framework imports in `stale-default-provider.test.ts`. Add `--import ./src/__tests__/unit/setup.ts` before the unit-test glob in both the `test:unit` package script and `.husky/pre-commit` test command.

- [x] **Step 6: Verify the unsafe test in isolation**

Run:

```bash
env -u YIONE_DATA_DIR ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/stale-default-provider.test.ts
```

Expected: all tests pass and database logs point to a path below the operating-system temporary directory.

- [x] **Step 7: Verify the complete change**

Record `stat` metadata for `~/.yione/yione.db` if it exists, run `npm run test:unit` and `npm run typecheck`, then record the metadata again. Expected: both commands succeed and the user database size and modification timestamp are unchanged.

- [x] **Step 8: Commit the implementation**

```bash
git add src/__tests__/unit/test-data-dir.ts src/__tests__/unit/test-data-dir.test.ts src/__tests__/unit/setup.ts src/__tests__/unit/stale-default-provider.test.ts package.json .husky/pre-commit
git commit -m "fix: isolate unit test databases"
```
