# @lobehub/ui Markdown 集成 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace all streamdown markdown rendering with @lobehub/ui's `<Markdown>` component, gaining per-character fade-in animation and RAF-based stream smoothing.

**Architecture:** Swap the core `MarkdownContent` component from streamdown to @lobehub/ui `<Markdown>`, thread the `animated` prop through the streaming pipeline, add scoped antd ConfigProvider for theming, then remove all streamdown code and dependencies.

**Tech Stack:** @lobehub/ui ^5.15.6, antd ^6.1.1, react-markdown (bundled), marked (bundled), remend (bundled)

**Design spec:** `docs/superpowers/specs/2026-05-31-lobehub-markdown-integration-design.md`

---

## File Map

| Action | File | Responsibility |
|--------|------|----------------|
| Modify | `package.json` | Add @lobehub/ui + antd peer deps, remove streamdown |
| Create | `src/components/layout/AntdProvider.tsx` | Scoped antd ConfigProvider for lobehub/ui theme |
| Modify | `src/components/layout/AppShell.tsx` | Wrap with AntdProvider |
| Rewrite | `src/components/ui/markdown-content.tsx` | Streamdown → lobehub/ui Markdown wrapper |
| Rename + Modify | `src/lib/streamdown-helpers.tsx` → `src/lib/markdown-helpers.tsx` | Remove safeRehypePlugins, remove data-streamdown attrs |
| Delete | `src/lib/streamdown-code.ts` | No longer needed |
| Modify | `src/components/ai-elements/message.tsx` | Add animated prop to MessageResponse |
| Modify | `src/components/chat/StreamingMessage.tsx` | Pass isStreaming as animated |
| Modify | `src/components/layout/panels/PreviewViews.tsx` | Update import path |
| Modify | `src/components/skills/SkillPreview.tsx` | Update import path |
| Modify | `src/app/globals.css` | Remove all streamdown CSS |

---

### Task 1: Install @lobehub/ui and peer dependencies

**Files:**
- Modify: `package.json`

- [ ] **Step 1: Install packages**

Run:
```bash
npm install @lobehub/ui antd @lobehub/fluent-emoji @lobehub/icons
```

- [ ] **Step 2: Verify install succeeded**

Run:
```bash
node -e "require('@lobehub/ui')" 2>/dev/null && echo "OK" || echo "FAIL"
```
Expected: `OK`

- [ ] **Step 3: Commit**

```bash
git add package.json package-lock.json
git commit -m "chore: add @lobehub/ui and antd peer dependencies"
```

---

### Task 2: Create scoped antd ConfigProvider

lobehub/ui's Markdown uses antd-style for CSS-in-JS, which reads from antd's ConfigProvider theme context. We create a scoped provider to avoid polluting global styles.

**Files:**
- Create: `src/components/layout/AntdProvider.tsx`
- Modify: `src/components/layout/AppShell.tsx`

- [ ] **Step 1: Create AntdProvider**

Create `src/components/layout/AntdProvider.tsx`:

```tsx
'use client';

import { ConfigProvider } from 'antd';

export function AntdProvider({ children }: { children: React.ReactNode }) {
  return (
    <ConfigProvider
      theme={{
        hashed: false,
        cssVar: true,
        token: {
          colorBgContainer: 'transparent',
          colorText: 'var(--foreground)',
          colorTextSecondary: 'var(--muted-foreground)',
          colorPrimary: 'var(--primary)',
          colorBorder: 'var(--border)',
          borderRadius: 6,
        },
      }}
    >
      {children}
    </ConfigProvider>
  );
}
```

- [ ] **Step 2: Wrap AppShell with AntdProvider**

In `src/components/layout/AppShell.tsx`, add import and wrap the root JSX:

Add import at top (after existing imports):
```tsx
import { AntdProvider } from './AntdProvider';
```

Wrap the `<PanelContext.Provider>` with `<AntdProvider>`:

Change:
```tsx
return (
    <PanelContext.Provider value={panelContextValue}>
```
To:
```tsx
return (
  <AntdProvider>
    <PanelContext.Provider value={panelContextValue}>
```

And close it — change the last `</PanelContext.Provider>` to:
```tsx
    </PanelContext.Provider>
  </AntdProvider>
```

- [ ] **Step 3: Verify build still passes**

Run:
```bash
npm run typecheck
```
Expected: No errors related to antd or AntdProvider.

- [ ] **Step 4: Commit**

```bash
git add src/components/layout/AntdProvider.tsx src/components/layout/AppShell.tsx
git commit -m "feat: add scoped antd ConfigProvider for lobehub/ui theming"
```

---

### Task 3: Rename streamdown-helpers and remove streamdown-specific code

**Files:**
- Rename: `src/lib/streamdown-helpers.tsx` → `src/lib/markdown-helpers.tsx`

- [ ] **Step 1: Create new file `src/lib/markdown-helpers.tsx`**

```tsx
import type { ComponentType, ReactNode } from "react";

const PROTOCOL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

export function isExternalUrl(href: string | undefined): boolean {
  if (!href) return false;
  return PROTOCOL_RE.test(href);
}

interface LinkProps
  extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  node?: import("hast").Element | undefined;
}

function SafeLink({ href, children, ...props }: LinkProps) {
  if (isExternalUrl(href)) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-primary underline"
        {...props}
      >
        {children as ReactNode}
      </a>
    );
  }
  return (
    <span className="underline" {...props}>
      {children as ReactNode}
    </span>
  );
}
SafeLink.displayName = "SafeLink";

interface ImgProps
  extends React.ImgHTMLAttributes<HTMLImageElement> {
  node?: import("hast").Element | undefined;
}

function NoDownloadImg({ ...props }: ImgProps) {
  return (
    <span className="inline-block">
      <img
        className="max-w-full rounded-[4px]"
        alt=""
        {...props}
      />
    </span>
  );
}
NoDownloadImg.displayName = "NoDownloadImg";

export { SafeLink, NoDownloadImg };
export type SafeLinkComponent = ComponentType<LinkProps>;
```

Note: `safeRehypePlugins` removed, `data-streamdown="image"` removed from NoDownloadImg.

- [ ] **Step 2: Delete old file**

Run:
```bash
rm src/lib/streamdown-helpers.tsx
```

- [ ] **Step 3: Commit**

```bash
git add src/lib/markdown-helpers.tsx src/lib/streamdown-helpers.tsx
git commit -m "refactor: rename streamdown-helpers to markdown-helpers, remove streamdown artifacts"
```

---

### Task 4: Rewrite MarkdownContent with @lobehub/ui

**Files:**
- Rewrite: `src/components/ui/markdown-content.tsx`

- [ ] **Step 1: Rewrite markdown-content.tsx**

```tsx
'use client';

import type { ComponentProps } from 'react';
import Markdown from '@lobehub/ui';
 import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import { extractFrontmatter, FrontmatterTable } from '@/lib/frontmatter-render';
import { cn } from '@/lib/utils';

const rehypePlugins: import('unified').PluggableList = [rehypeRaw, [rehypeSanitize, {}]];

function normalizeListBlankLines(md: string): string {
  const parts = md.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part, i) => (i % 2 === 0 ? part.replace(/\n{2,}(?=\d+\.)/g, '\n') : part))
    .join('');
}

const BASE_CLASS = '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_ul]:pl-3 [&_ol]:pl-3 [&_p]:mb-4 [&_li_p]:mb-0';

export interface MarkdownContentProps {
  variant?: 'full' | 'simple';
  animated?: boolean;
  streamSmoothingPreset?: 'realtime' | 'balanced' | 'silky';
  className?: string;
  components?: ComponentProps<typeof Markdown>['components'];
  children: string;
}

export function MarkdownContent({
  children,
  variant = 'full',
  animated,
  streamSmoothingPreset,
  className,
  components,
}: MarkdownContentProps) {
  const raw = typeof children === 'string' ? children : '';
  const content = normalizeListBlankLines(raw);
  const frontmatter = extractFrontmatter(content);

  return (
    <>
      {frontmatter && <FrontmatterTable pairs={frontmatter.pairs} />}
      <Markdown
        className={cn(BASE_CLASS, className)}
        variant="chat"
        enableStream
        animated={animated}
        streamSmoothingPreset={streamSmoothingPreset}
        enableLatex={variant === 'full'}
        enableMermaid={variant === 'full'}
        fullFeaturedCodeBlock
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {frontmatter ? frontmatter.body : content}
      </Markdown>
    </>
  );
}
```

- [ ] **Step 2: Verify typecheck passes**

Run:
```bash
npm run typecheck
```
Expected: No errors in markdown-content.tsx. If `@lobehub/ui` import doesn't resolve correctly, check the export path — it may need `import { Markdown } from '@lobehub/ui'` (named) instead of default import.

- [ ] **Step 3: Fix import if needed**

If the default import fails, change to named import:
```tsx
import { Markdown } from '@lobehub/ui';
```

- [ ] **Step 4: Commit**

```bash
git add src/components/ui/markdown-content.tsx
git commit -m "feat: rewrite MarkdownContent to use @lobehub/ui with streaming animation"
```

---

### Task 5: Update MessageResponse to pass animated prop

**Files:**
- Modify: `src/components/ai-elements/message.tsx`

- [ ] **Step 1: Add animated prop to MessageResponse**

In `src/components/ai-elements/message.tsx`, change the `MessageResponseProps` type and component.

Change `MessageResponseProps` (around line 319):
```tsx
export type MessageResponseProps = ComponentProps<typeof MarkdownContent>;
```
To:
```tsx
export interface MessageResponseProps {
  children: string;
  className?: string;
  animated?: boolean;
}
```

Change the `MESSAGE_RESPONSE_COMPONENTS` (around line 321-325) to use react-markdown's component signature:
```tsx
const MESSAGE_RESPONSE_COMPONENTS = {
  p: ({ children, className, ...props }: React.ComponentProps<'div'> & { node?: unknown }) => (
    <div className={className} {...props}>{children}</div>
  ),
};
```

Change `MessageResponse` component (around line 327-338):
```tsx
export const MessageResponse = memo(
  ({ className, children, animated }: MessageResponseProps) => {
    return (
      <div className={cn("mt-2 size-full", className)}>
        <MarkdownContent variant="full" className="size-full" animated={animated} components={MESSAGE_RESPONSE_COMPONENTS}>
          {children}
        </MarkdownContent>
      </div>
    );
  },
  (prevProps, nextProps) => prevProps.children === nextProps.children && prevProps.animated === nextProps.animated
);
```

- [ ] **Step 2: Verify typecheck**

Run:
```bash
npm run typecheck
```
Expected: No errors.

- [ ] **Step 3: Commit**

```bash
git add src/components/ai-elements/message.tsx
git commit -m "feat: pass animated prop through MessageResponse for streaming animation"
```

---

### Task 6: Wire animated prop from StreamingMessage

**Files:**
- Modify: `src/components/chat/StreamingMessage.tsx`

- [ ] **Step 1: Update renderTextBlock to pass animated**

In `src/components/chat/StreamingMessage.tsx`, change the `renderTextBlock` function (around line 134-145):

```tsx
function renderTextBlock(block: StreamingBlock, isStreaming: boolean): React.ReactNode {
  const content = block.content;
  const blockKey = block.id;

  const stripped = content.trim();
  if (!stripped) return null;

  return <MessageResponse key={isStreaming ? `${blockKey}-pre` : blockKey} animated={isStreaming}>{stripped}</MessageResponse>;
}
```

- [ ] **Step 2: Verify typecheck**

Run:
```bash
npm run typecheck
```

- [ ] **Step 3: Commit**

```bash
git add src/components/chat/StreamingMessage.tsx
git commit -m "feat: wire animated prop from StreamingMessage to enable streaming fade-in"
```

---

### Task 7: Update remaining consumers — import paths

**Files:**
- Modify: `src/components/layout/panels/PreviewViews.tsx`
- Modify: `src/components/skills/SkillPreview.tsx`
- Modify: `src/components/chat/ToolCallBlock.tsx`
- Modify: `src/components/chat/PermissionSubComponents.tsx`
- Modify: `src/components/cron/CronTaskHistory.tsx`

- [ ] **Step 1: Update PreviewViews.tsx**

In `src/components/layout/panels/PreviewViews.tsx`, change the import on line 8:

```tsx
import { SafeLink, NoDownloadImg } from '@/lib/streamdown-helpers';
```
To:
```tsx
import { SafeLink, NoDownloadImg } from '@/lib/markdown-helpers';
```

- [ ] **Step 2: Update SkillPreview.tsx**

In `src/components/skills/SkillPreview.tsx`, change the import on line 4:

```tsx
import { SafeLink, NoDownloadImg } from "@/lib/streamdown-helpers";
```
To:
```tsx
import { SafeLink, NoDownloadImg } from "@/lib/markdown-helpers";
```

- [ ] **Step 3: Verify ToolCallBlock.tsx and PermissionSubComponents.tsx need no changes**

These files only import `MarkdownContent` (not streamdown-helpers), so they should already work with the rewritten component. Verify they have no streamdown references:

Run:
```bash
grep -n "streamdown" src/components/chat/ToolCallBlock.tsx src/components/chat/PermissionSubComponents.tsx
```
Expected: No output.

- [ ] **Step 4: Verify CronTaskHistory.tsx needs no changes**

Run:
```bash
grep -n "streamdown" src/components/cron/CronTaskHistory.tsx
```
Expected: No output.

- [ ] **Step 5: Verify typecheck**

Run:
```bash
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add src/components/layout/panels/PreviewViews.tsx src/components/skills/SkillPreview.tsx
git commit -m "refactor: update import paths from streamdown-helpers to markdown-helpers"
```

---

### Task 8: Clean up globals.css — remove all streamdown CSS

**Files:**
- Modify: `src/app/globals.css`

- [ ] **Step 1: Remove `@source` directive**

Delete line 5:
```css
@source "../../node_modules/streamdown/dist/*.js";
```

- [ ] **Step 2: Remove `[data-streamdown="link"]` rule**

Delete lines 226-228:
```css
  [data-streamdown="link"] {
    cursor: pointer;
  }
```

- [ ] **Step 3: Remove all remaining `[data-streamdown="*"]` rules**

Delete everything from line 306 to line 356 (end of file):
```css
[data-streamdown="code-block-header"] {
  padding: 0.25rem 0.5rem;
}

[data-streamdown="code-block"] {
  border-radius: 4px;
}

[data-streamdown="code-block-download-button"] {
  display: none;
}

[data-streamdown="code-block-body"] {
  padding: 12px;
}

[data-streamdown="code-block-body"].text-sm {
  font-size: 12px;
}

[data-streamdown="code-block-body"] code > span::before {
  display: none;
}

[data-streamdown="table-wrapper"] > div:first-child {
  display: none;
}

[data-streamdown="heading-1"] {
  font-size: 24px;
}

[data-streamdown="heading-2"] {
  font-size: 20px;
}

[data-streamdown="heading-3"] {
  font-size: 18px;
}

[data-streamdown="heading-4"] {
  font-size: 16px;
}

[data-streamdown="heading-5"] {
  font-size: 14px;
}

[data-streamdown="heading-6"] {
  font-size: 12px;
}
```

- [ ] **Step 4: Commit**

```bash
git add src/app/globals.css
git commit -m "chore: remove all streamdown CSS rules from globals.css"
```

---

### Task 9: Delete streamdown-code.ts and remove streamdown packages

**Files:**
- Delete: `src/lib/streamdown-code.ts`
- Modify: `package.json`

- [ ] **Step 1: Delete streamdown-code.ts**

Run:
```bash
rm src/lib/streamdown-code.ts
```

- [ ] **Step 2: Remove streamdown packages from package.json**

Run:
```bash
npm uninstall streamdown @streamdown/cjk @streamdown/code @streamdown/math @streamdown/mermaid
```

- [ ] **Step 3: Commit**

```bash
git add -A
git commit -m "chore: remove streamdown and @streamdown/* packages"
```

---

### Task 10: Final verification — zero streamdown references

- [ ] **Step 1: Search for any remaining streamdown references**

Run:
```bash
grep -rn "streamdown\|@streamdown\|data-streamdown" src/ --include="*.ts" --include="*.tsx" --include="*.css"
```
Expected: No output.

- [ ] **Step 2: Search package.json**

Run:
```bash
grep -n "streamdown" package.json
```
Expected: No output.

- [ ] **Step 3: Full build**

Run:
```bash
npm run build
```
Expected: Build succeeds.

- [ ] **Step 4: Typecheck**

Run:
```bash
npm run typecheck
```
Expected: No errors.

- [ ] **Step 5: Lint**

Run:
```bash
npm run lint
```
Expected: No errors related to markdown/streamdown.

- [ ] **Step 6: Commit verification results (if any fixes needed)**

If any fixes were needed during verification:
```bash
git add -A
git commit -m "fix: resolve remaining streamdown references"
```

---

## Post-implementation checklist (manual, not in plan)

After all tasks complete, manually verify:

1. Start dev server (`npm run dev`) and open a chat
2. Send a message that triggers a streaming response — verify per-character fade-in animation
3. Verify completed blocks don't re-animate on scroll
4. Verify LaTeX renders (`$E=mc^2$` and `$$\sum_{i=1}^{n}$$`)
5. Verify code blocks have syntax highlighting and copy button
6. Verify reasoning/thinking blocks render correctly
7. Verify tool call blocks render input/output correctly
8. Verify file preview (.md files) renders correctly
9. Verify SkillPreview renders correctly
10. Verify antd styles don't leak into non-chat areas (nav rail, settings, etc.)
