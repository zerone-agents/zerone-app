# Remove Feishu Document Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the About page's documentation, service agreement, and privacy policy entries visible while removing their Feishu URLs and all interaction.

**Architecture:** Represent About-page entries as a single ordered union where only the official website item has an `href`. Render items with an `href` as external anchors and render the remaining entries as static rows with the same visual classes.

**Tech Stack:** React 19, TypeScript, node:test, npm scripts

## Global Constraints

- Keep the official website active at `https://agent-use.zerone.life/`.
- Keep the three inactive entries' labels, icons, ordering, spacing, and borders.
- Remove all `zcnndghl2ytk.feishu.cn` URLs from active code.
- Do not add click handlers, keyboard handlers, or navigation to the inactive entries.
- Do not change translations or unrelated Feishu integration code.

---

### Task 1: Make Document Entries Static

**Files:**
- Create: `src/__tests__/unit/about-section-links.test.ts`
- Modify: `src/components/settings/AboutSection.tsx:73-91`

**Interfaces:**
- Consumes: existing translation keys and `Globe`, `Book`, `File`, and `Lock` icon components
- Produces: one active official website anchor and three static About-page rows

- [ ] **Step 1: Write the failing structural test**

Create `src/__tests__/unit/about-section-links.test.ts`:

```typescript
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(
  join(process.cwd(), 'src/components/settings/AboutSection.tsx'),
  'utf-8',
);

describe('AboutSection links', () => {
  it('keeps only the official website as an external link', () => {
    assert.ok(source.includes("href: 'https://agent-use.zerone.life/'"));
    assert.equal(source.includes('zcnndghl2ytk.feishu.cn'), false);
    assert.ok(source.includes("'href' in item"));
  });

  it('renders inactive document entries as static rows', () => {
    assert.ok(source.includes("label: t('settings.documentation')"));
    assert.ok(source.includes("label: t('settings.serviceAgreement')"));
    assert.ok(source.includes("label: t('settings.privacyPolicy')"));
    assert.ok(source.includes('<div key={item.label}'));
  });
});
```

- [ ] **Step 2: Run the focused test and verify it fails**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/about-section-links.test.ts
```

Expected: failure because the Feishu domain remains and the conditional/static-row rendering is absent.

- [ ] **Step 3: Implement conditional external and static entries**

Replace the About-page link list with:

```tsx
{([
  { href: 'https://agent-use.zerone.life/', icon: <Globe size={16} />, label: t('settings.officialWebsite') },
  { icon: <Book size={16} />, label: t('settings.documentation') },
  { icon: <File size={16} />, label: t('settings.serviceAgreement') },
  { icon: <Lock size={16} />, label: t('settings.privacyPolicy') },
] as const).map((item) => {
  const content = (
    <>
      {item.icon}
      {item.label}
    </>
  );
  const className = 'flex items-center gap-3 py-2.5 px-1 text-sm text-foreground opacity-60 hover:opacity-100 transition-opacity border-b border-border/30 last:border-b-0';

  if ('href' in item) {
    return (
      <a
        key={item.href}
        href={item.href}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
      >
        {content}
      </a>
    );
  }

  return (
    <div key={item.label} className={className}>
      {content}
    </div>
  );
})}
```

- [ ] **Step 4: Run the focused test and verify it passes**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/about-section-links.test.ts
```

Expected: 2 tests pass and 0 fail.

- [ ] **Step 5: Run the complete test suite**

Run:

```bash
npm test
```

Expected: exit code 0 with all tests passing.

- [ ] **Step 6: Commit the implementation**

```bash
git add src/components/settings/AboutSection.tsx src/__tests__/unit/about-section-links.test.ts
git commit -m "fix: disable unavailable document links"
```
