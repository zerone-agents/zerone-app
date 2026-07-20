# Electron Logo and UI Brand Image Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace packaged application and tray icons with Electron's bundled official logo while removing all former product artwork from the UI.

**Architecture:** Treat packaged icons and UI artwork as separate deliverables. First establish a binary asset contract and deterministically derive every platform icon from Electron's bundled `electron.icns`; then establish a structural UI contract, delete the former artwork, and collapse only the layout space dedicated to it. Finish with repository-wide reference, build, and smoke validation before updating the existing Draft PR.

**Tech Stack:** Electron 40, electron-builder, Next.js 16, React 19, Node.js test runner, macOS `sips`, ImageMagick

## Global Constraints

- Use `node_modules/electron/dist/Electron.app/Contents/Resources/electron.icns` as the only icon source.
- Packaged desktop, Dock, and tray icons use Electron artwork.
- The product UI displays no Electron logo and no former product artwork.
- Preserve welcome copy, product name, version, update controls, and functional UI content.
- Remove only layout space dedicated to deleted artwork; do not redesign surrounding screens.
- Delete `public/zerone.png`, `public/Zerone.icns`, `public/Zerone-dark.icns`, and `src/components/chat/ZeroneLogo.tsx` without aliases or placeholders.
- Work on `codex/update-oauth-domain`, update Draft PR #25, and do not create another PR.

---

### Task 1: Replace Packaged and Tray Icon Assets

**Files:**
- Create: `src/__tests__/unit/electron-icon-assets.test.ts`
- Create: `build/icon-dark.icns`
- Modify: `build/icon.icns`
- Modify: `build/icon.png`
- Modify: `build/icon.ico`
- Modify: `build/icon.icon/Assets/icon.png`
- Modify: `build/icon-template.png`
- Modify: `build/icon-tray.png`

**Interfaces:**
- Consumes: Electron's installed `electron.icns` and existing electron-builder paths
- Produces: valid Electron-branded platform assets at every path used by `electron-builder.yml` and `electron/main.ts`

- [ ] **Step 1: Write the failing asset contract test**

Create `src/__tests__/unit/electron-icon-assets.test.ts`:

```typescript
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();
const electronIcon = join(
  root,
  'node_modules/electron/dist/Electron.app/Contents/Resources/electron.icns',
);

test('uses Electron artwork for macOS application icons', () => {
  const expected = readFileSync(electronIcon);
  assert.deepEqual(readFileSync(join(root, 'build/icon.icns')), expected);
  assert.deepEqual(readFileSync(join(root, 'build/icon-dark.icns')), expected);
});

test('keeps every configured platform and tray icon asset', () => {
  const required = [
    'build/icon.png',
    'build/icon.ico',
    'build/icon.icon/icon.json',
    'build/icon.icon/Assets/icon.png',
    'build/icon-template.png',
    'build/icon-tray.png',
  ];

  for (const relativePath of required) {
    assert.equal(existsSync(join(root, relativePath)), true, relativePath);
  }
});

test('uses the same Electron PNG in the icon composer asset', () => {
  assert.deepEqual(
    readFileSync(join(root, 'build/icon.icon/Assets/icon.png')),
    readFileSync(join(root, 'build/icon.png')),
  );
});
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/electron-icon-assets.test.ts
```

Expected: FAIL because `build/icon.icns` differs from Electron's source and `build/icon-dark.icns` does not exist.

- [ ] **Step 3: Generate the Electron platform assets**

Run these commands from the repository root:

```bash
cp node_modules/electron/dist/Electron.app/Contents/Resources/electron.icns build/icon.icns
cp node_modules/electron/dist/Electron.app/Contents/Resources/electron.icns build/icon-dark.icns
sips -s format png node_modules/electron/dist/Electron.app/Contents/Resources/electron.icns --out /tmp/electron-logo-source.png
magick /tmp/electron-logo-source.png -resize 1024x1024 build/icon.png
cp build/icon.png build/icon.icon/Assets/icon.png
magick build/icon.png -define icon:auto-resize=256,128,64,48,32,16 build/icon.ico
magick build/icon.png -resize 32x32 build/icon-tray.png
magick build/icon.png -resize 32x32 -channel RGB -fill black -colorize 100 +channel build/icon-template.png
```

The last command preserves the Electron logo's alpha channel while creating the monochrome macOS template image.

- [ ] **Step 4: Validate binary formats and references**

Run:

```bash
file build/icon.icns build/icon-dark.icns build/icon.png build/icon.ico build/icon.icon/Assets/icon.png build/icon-template.png build/icon-tray.png
identify build/icon.png build/icon.icon/Assets/icon.png build/icon-template.png build/icon-tray.png
rg -n "icon-dark\.icns|icon\.icns|icon\.ico|icon\.png|icon-template\.png|icon-tray\.png|icon\.icon" electron/main.ts electron-builder.yml
```

Expected: both ICNS files are macOS icons; the main and icon-composer PNGs are 1024×1024; ICO is a Windows icon; tray assets are 32×32; every runtime/config reference resolves to one of the generated files.

- [ ] **Step 5: Run the focused test and verify GREEN**

Run the Step 2 command again.

Expected: 3 tests pass.

- [ ] **Step 6: Commit packaged icons**

```bash
git add src/__tests__/unit/electron-icon-assets.test.ts build/icon.icns build/icon-dark.icns build/icon.png build/icon.ico build/icon.icon/Assets/icon.png build/icon-template.png build/icon-tray.png
git commit -m "chore: use Electron application icons"
```

### Task 2: Remove Product Artwork from the UI

**Files:**
- Create: `src/__tests__/unit/brand-image-cleanup.test.ts`
- Modify: `src/components/chat/ChatEmptyState.tsx`
- Modify: `src/components/chat/MessageList.tsx`
- Modify: `src/components/settings/AboutSection.tsx`
- Delete: `src/components/chat/ZeroneLogo.tsx`
- Delete: `public/zerone.png`
- Delete: `public/Zerone.icns`
- Delete: `public/Zerone-dark.icns`

**Interfaces:**
- Consumes: existing chat empty-state and About layouts
- Produces: artwork-free UI with the same product copy and functional controls

- [ ] **Step 1: Write the failing cleanup contract test**

Create `src/__tests__/unit/brand-image-cleanup.test.ts`:

```typescript
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();
const removedAssets = [
  'public/zerone.png',
  'public/Zerone.icns',
  'public/Zerone-dark.icns',
  'src/components/chat/ZeroneLogo.tsx',
];
const uiSources = [
  'src/components/chat/ChatEmptyState.tsx',
  'src/components/chat/MessageList.tsx',
  'src/components/settings/AboutSection.tsx',
];

test('removes former product artwork files', () => {
  for (const relativePath of removedAssets) {
    assert.equal(existsSync(join(root, relativePath)), false, relativePath);
  }
});

test('removes former product artwork from UI sources', () => {
  for (const relativePath of uiSources) {
    const source = readFileSync(join(root, relativePath), 'utf8');
    assert.equal(source.includes('/zerone.png'), false, relativePath);
    assert.equal(source.includes('ZeroneLogo'), false, relativePath);
  }
});
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/brand-image-cleanup.test.ts
```

Expected: FAIL because the four artwork files and `/zerone.png` UI references still exist.

- [ ] **Step 3: Remove chat empty-state artwork**

In `src/components/chat/ChatEmptyState.tsx`:

- remove `import Image from 'next/image';`
- remove both `relative w-24 h-24 mb-4` wrappers and their `<Image>` elements
- leave each welcome `<h1>` as the first visible element, retaining its existing typography and bottom spacing

Resulting welcome block shape:

```tsx
<h1 className="text-2xl font-semibold text-foreground mb-2">
  {t('chat.empty.welcome')}
</h1>
<p className="text-muted-foreground text-sm text-center max-w-md mb-2">
  {t('chat.empty.subtitle')}
</p>
```

- [ ] **Step 4: Remove empty message-list artwork**

In `src/components/chat/MessageList.tsx`:

- remove `import Image from 'next/image';`
- remove the logo comment and `<Image src="/zerone.png" ... />`
- remove the now-artificial `mt-4` from the welcome heading

Result:

```tsx
<h1 className="text-lg font-semibold">{t('chat.empty.welcome')}</h1>
<p className="mt-1 text-sm text-muted-foreground">{t('chat.empty.subtitle')}</p>
```

- [ ] **Step 5: Remove About artwork while preserving identity text**

In `src/components/settings/AboutSection.tsx`:

- remove `import Image from "next/image";`
- remove the logo comment and `<Image>` element
- retain the `Zerone` heading
- change the brand header wrapper from `py-8` to `py-4` so it does not reserve logo-sized space

Result:

```tsx
<div className="flex flex-col items-center justify-center py-4">
  <h2 className="text-[28px] font-semibold">Zerone</h2>
</div>
```

- [ ] **Step 6: Delete the former artwork files**

Delete exactly:

```text
public/zerone.png
public/Zerone.icns
public/Zerone-dark.icns
src/components/chat/ZeroneLogo.tsx
```

- [ ] **Step 7: Run the focused test and reference audit**

Run the Step 2 command again, then:

```bash
audit_status=0
git grep -n -i -E "zerone\.png|Zerone-dark\.icns|Zerone\.icns|ZeroneLogo" -- . \
  ':(exclude)docs/superpowers/plans/2026-07-15-electron-logo-cleanup.md' \
  ':(exclude)docs/superpowers/specs/2026-07-15-electron-logo-cleanup-design.md' \
  ':(exclude)src/__tests__/unit/brand-image-cleanup.test.ts' || audit_status=$?
if [ "$audit_status" -eq 0 ]; then
  echo "Former artwork references remain" >&2
  exit 1
elif [ "$audit_status" -gt 1 ]; then
  exit "$audit_status"
fi
echo "Former artwork reference audit passed"
```

Expected: 2 focused tests pass. The audit exits 0 only when there are no retained source/config/asset references, exits 1 when matches remain, and preserves real `git grep` errors. The current design, implementation plan, and contract test are excluded because they necessarily document or construct the deleted paths.

- [ ] **Step 8: Run UI static checks**

```bash
npm run lint:colors
npm run lint
npm run typecheck
git diff --check
```

Expected: every command exits 0.

- [ ] **Step 9: Commit UI cleanup**

```bash
git add -A -- public src/components/chat src/components/settings/AboutSection.tsx src/__tests__/unit/brand-image-cleanup.test.ts
git commit -m "refactor: remove product artwork from UI"
```

### Task 3: Full Validation and PR Update

**Files:**
- Verify: complete retained working tree
- Update external state: existing Draft PR #25 only

**Interfaces:**
- Consumes: Electron application assets from Task 1 and artwork-free UI from Task 2
- Produces: validated, pushed branch and updated Draft PR

- [ ] **Step 1: Run permanent audits and the complete test suite**

```bash
npm run lint:brand
npm run lint:colors
npm run lint
npm test
```

Expected: all audits pass and at least 714 unit tests pass (709 existing plus 3 icon-contract and 2 artwork-cleanup tests).

- [ ] **Step 2: Build the production application**

```bash
npm run build
```

Expected: Next.js production build succeeds with 74/74 pages and does not open `~/.zerone/zerone.db` or start DreamScheduler.

- [ ] **Step 3: Run serial smoke tests**

```bash
npx playwright test --grep @smoke --workers=1
```

Expected: 5/5 smoke tests pass and the Playwright web server exits cleanly.

- [ ] **Step 4: Verify final assets and repository state**

```bash
file build/icon.icns build/icon-dark.icns build/icon.png build/icon.ico build/icon.icon/Assets/icon.png build/icon-template.png build/icon-tray.png
git status --short --branch
git diff --check origin/codex/update-oauth-domain..HEAD
```

Expected: all icon assets have valid formats, the worktree is clean, and the branch is ahead only by the intentional design and implementation commits.

- [ ] **Step 5: Push and update Draft PR #25**

```bash
git push origin codex/update-oauth-domain
gh pr comment 25 --body "Electron logo cleanup update: packaged application and tray icons now use Electron's bundled official artwork; former product artwork has been removed from the UI and public assets. Final validation: brand/color/ESLint audits passed, 714/714 unit tests passed, production build completed 74/74 pages without runtime database or scheduler side effects, and serial smoke passed 5/5."
gh pr view 25 --json number,url,isDraft,title,headRefName,state
```

Expected: PR #25 receives the implementation/validation update and remains open and draft on `codex/update-oauth-domain`; no second PR is created.
