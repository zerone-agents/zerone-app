> 我正在使用 writing-plans skill 创建实施计划。

# HTML 文件预览网页化与源码切换 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `.html` / `.htm` 文件在预览面板中默认以网页渲染，并提供与 Markdown 一致的 Rendered / Source 切换按钮；本地相对 `<img src>` 资源在服务端内联为 base64 data URL。

**Architecture:** 后端在 `src/lib/files.ts` 新增 `readHtmlPreview()` 负责读取 HTML 并内联本地图片；`/api/files/preview` 对 HTML 文件调用该函数；前端将 `.html` / `.htm` 加入可渲染扩展名，复用 `PreviewPanel` 的 Rendered / Source 切换状态。编辑流程完全复用现有 `useFileEdit`。

**Tech Stack:** Next.js App Router, React, TypeScript, `node:test`, Electron Node 运行时。

## Global Constraints

- 所有单元测试使用 `node:test` + `node:assert/strict`，导入路径为相对路径（`../../lib/...`）。
- 单元测试运行命令：`ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/...`。
- 客户端组件（`src/components/`）**不得**导入 `src/lib/files.ts`（含 `fs/promises` 等服务端依赖）。
- 仅内联图片扩展名，禁止读取 HTML 中引用的任意文件。
- 保持 iframe `sandbox=""` 沙箱策略。
- 不修改 `FilePreview` 类型联合；前端以文件扩展名判断渲染方式。
- 所有改动通过 `npm run typecheck`、`npm run lint`、`npm run test:unit`。
- 在 `feat/html-preview-rendered-source-toggle` 分支上提交，最终推送到 GitHub 并开 PR。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `src/lib/files.ts` | 新增 `isHtmlFile()`、`readHtmlPreview()`；本地图片 base64 内联实现。 |
| `src/app/api/files/preview/route.ts` | HTML 文件走 `readHtmlPreview()` 分支；其余文件保持原逻辑。 |
| `src/components/layout/panels/PreviewViews.tsx` | `RENDERABLE_EXTENSIONS` 加入 `.html` / `.htm`；保留 HTML iframe 渲染分支。 |
| `src/components/layout/panels/PreviewPanel.tsx` | 将 Markdown 的 Rendered/Source toggle 扩展为对所有可渲染文件生效；自动切 source 的 banner 只对 Markdown 生效。 |
| `src/__tests__/unit/html-preview.test.ts` | 覆盖 `readHtmlPreview` 的内联、安全、边界场景。 |

---

### Task 1: 服务端 HTML 预览与图片内联

**Files:**
- Create: `src/__tests__/unit/html-preview.test.ts`
- Modify: `src/lib/files.ts`

**Interfaces:**
- Consumes: `isPathSafe`, `getImageMimeType`, `FILE_PREVIEW_MAX_BYTES`, `IMAGE_EXTENSIONS` from `src/lib/files.ts`。
- Produces: `isHtmlFile(filePath: string): boolean` and `readHtmlPreview(filePath: string, baseDir?: string, maxImageBytes?: number): Promise<FilePreview>`。

- [ ] **Step 1: 编写失败测试**

```ts
// src/__tests__/unit/html-preview.test.ts
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { readHtmlPreview } from '../../lib/files';

describe('readHtmlPreview', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-html-preview-'));
  const projectDir = path.join(tmpDir, 'project');
  const siblingDir = path.join(tmpDir, 'sibling');
  const imageData = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  before(() => {
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(siblingDir, { recursive: true });
    fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'assets', 'logo.png'), imageData);
    fs.writeFileSync(path.join(siblingDir, 'secret.png'), imageData);
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('inlines a relative image src as base64 data URL', async () => {
    const htmlPath = path.join(projectDir, 'relative.html');
    fs.writeFileSync(htmlPath, '<img src="assets/logo.png" alt="logo">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.type, 'text');
    assert.ok(preview.content?.includes('data:image/png;base64,'));
    assert.ok(!preview.content?.includes('assets/logo.png'));
  });

  it('keeps absolute http(s) URLs unchanged', async () => {
    const htmlPath = path.join(projectDir, 'external.html');
    fs.writeFileSync(htmlPath, '<img src="https://example.com/img.png">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.content, '<img src="https://example.com/img.png">');
  });

  it('keeps data URLs unchanged', async () => {
    const htmlPath = path.join(projectDir, 'data.html');
    fs.writeFileSync(htmlPath, '<img src="data:image/png;base64,abc">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.content, '<img src="data:image/png;base64,abc">');
  });

  it('does not read non-image extensions', async () => {
    const secretPath = path.join(projectDir, 'secret.txt');
    fs.writeFileSync(secretPath, 'TOP SECRET');
    const htmlPath = path.join(projectDir, 'non-image.html');
    fs.writeFileSync(htmlPath, '<img src="secret.txt">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.content, '<img src="secret.txt">');
  });

  it('keeps original src when image is missing', async () => {
    const htmlPath = path.join(projectDir, 'missing.html');
    fs.writeFileSync(htmlPath, '<img src="assets/missing.png">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.content, '<img src="assets/missing.png">');
  });

  it('keeps original src when image exceeds max byte limit', async () => {
    const htmlPath = path.join(projectDir, 'large.html');
    fs.writeFileSync(htmlPath, '<img src="assets/logo.png">');
    const preview = await readHtmlPreview(htmlPath, projectDir, 1);
    assert.equal(preview.content, '<img src="assets/logo.png">');
  });

  it('blocks path traversal via ../', async () => {
    const htmlPath = path.join(projectDir, 'traversal.html');
    fs.writeFileSync(htmlPath, '<img src="../sibling/secret.png">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.content, '<img src="../sibling/secret.png">');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/html-preview.test.ts
```
Expected: FAIL with `readHtmlPreview is not exported` or `is not a function`。

- [ ] **Step 3: 实现 `isHtmlFile` 与 `readHtmlPreview`**

在 `src/lib/files.ts` 中：

1. 顶部添加 `import os from 'os';`。
2. 在 `getFileLanguage` 附近添加：

```ts
const HTML_IMG_SRC_RE = /<img[^\u003e]+src=["']([^"']+)["'][^\u003e]*>/gi;
const PROTOCOL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function isExternalUrl(href: string): boolean {
  return PROTOCOL_RE.test(href);
}

export function isHtmlFile(filePath: string): boolean {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  return ext === 'html' || ext === 'htm';
}
```

3. 在 `readFilePreview` 之后添加：

```ts
export async function readHtmlPreview(
  filePath: string,
  baseDir?: string,
  maxImageBytes: number = FILE_PREVIEW_MAX_BYTES,
): Promise<FilePreview> {
  const resolvedPath = path.resolve(filePath);

  try {
    await fs.access(resolvedPath);
  } catch {
    throw new Error(`File not found: ${filePath}`);
  }

  const stat = await fs.stat(resolvedPath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${filePath}`);
  }

  const content = await fs.readFile(resolvedPath, 'utf-8');
  const dir = path.dirname(resolvedPath);
  let html = content;

  const matches = [...html.matchAll(HTML_IMG_SRC_RE)];
  for (const match of matches) {
    const fullTag = match[0];
    const src = match[1];
    if (!src || isExternalUrl(src) || src.startsWith('data:')) continue;

    const ext = path.extname(src).replace(/^\./, '').toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext)) continue;

    const imagePath = path.resolve(dir, src);
    const safeBase = baseDir ? path.resolve(baseDir) : os.homedir();
    if (!isPathSafe(safeBase, imagePath)) continue;

    try {
      const imageStat = await fs.stat(imagePath);
      if (!imageStat.isFile()) continue;
      if (maxImageBytes > 0 && imageStat.size > maxImageBytes) continue;

      const buffer = await fs.readFile(imagePath);
      const mimeType = getImageMimeType(imagePath);
      const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
      html = html.replace(fullTag, () => fullTag.replace(src, dataUrl));
    } catch {
      // Preserve original src on any read failure.
    }
  }

  return {
    path: resolvedPath,
    type: 'text',
    content: html,
    language: 'html',
    line_count: content.split('\n').length,
  };
}
```

- [ ] **Step 4: 运行测试确认通过**

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/html-preview.test.ts
```
Expected: 7 passing。

- [ ] **Step 5: 提交**

```bash
git add src/lib/files.ts src/__tests__/unit/html-preview.test.ts
git commit -m "feat(files): readHtmlPreview with local image inlining

- Add isHtmlFile() helper.
- Add readHtmlPreview() that inlines relative <img src> as base64 data URLs.
- Security: only image extensions, path-safe check, skip failures/oversized."
```

---

### Task 2: 在预览 API 中启用 HTML 分支

**Files:**
- Modify: `src/app/api/files/preview/route.ts`

**Interfaces:**
- Consumes: `readHtmlPreview`, `isHtmlFile` from `src/lib/files.ts`。
- Produces: `/api/files/preview?path=...&baseDir=...` returns HTML previews with inlined images。

- [ ] **Step 1: 修改导入与分支逻辑**

在 `src/app/api/files/preview/route.ts` 中：

1. 将导入改为：

```ts
import { readFilePreview, isPathSafe, isRootPath, isImageFile, readImageFile, isPdfFile, readPdfFile, isDocxFile, readDocxFile, isTextFile, getUnsupportedPreview, isHtmlFile, readHtmlPreview, FileTooLargeError } from '@/lib/files';
```

2. 在 `isTextFile` 分支内：

```ts
// Handle supported text files
if (isTextFile(resolvedPath)) {
  if (isHtmlFile(resolvedPath)) {
    const preview = await readHtmlPreview(resolvedPath, baseDir || undefined);
    return NextResponse.json<FilePreviewResponse>({ preview });
  }
  const preview = await readFilePreview(resolvedPath, maxLines);
  return NextResponse.json<FilePreviewResponse>({ preview });
}
```

- [ ] **Step 2: 运行相关测试**

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/files-content-api.test.ts src/__tests__/unit/files-security.test.ts
```
Expected: 全部通过。

- [ ] **Step 3: 提交**

```bash
git add src/app/api/files/preview/route.ts
git commit -m "feat(api): route HTML previews through readHtmlPreview

- Inline local images server-side before returning HTML preview."
```

---

### Task 3: 前端为 HTML 启用 Rendered / Source 切换

**Files:**
- Modify: `src/components/layout/panels/PreviewViews.tsx`
- Modify: `src/components/layout/panels/PreviewPanel.tsx`

**Interfaces:**
- Consumes: `isHtml` from `PreviewViews.tsx`, existing `isRenderable()` and `RenderedView`。
- Produces: `.html` / `.htm` show the same preview/source toggle as Markdown; auto-source banner stays Markdown-only。

- [ ] **Step 1: 将 `.html` / `.htm` 加入可渲染扩展名**

在 `src/components/layout/panels/PreviewViews.tsx` 中：

```ts
/** Extensions that support a rendered preview */
const RENDERABLE_EXTENSIONS = new Set(['.md', '.mdx', '.html', '.htm']);
```

- [ ] **Step 2: 修改 `PreviewPanel` 状态与判断**

在 `src/components/layout/panels/PreviewPanel.tsx` 中：

1. 第 53 行：

```ts
const [renderedViewMode, setRenderedViewMode] = useState<'preview' | 'source'>('preview');
```

2. 第 184 行：

```ts
setRenderedViewMode('preview');
```

3. 第 193-201 行自动切 source 的 effect 改为仅对 Markdown：

```ts
// Auto-switch large markdown to source view to avoid freezing the renderer.
// User can still manually flip back to preview — banner stays as a hint.
useEffect(() => {
  if (!preview || preview.type !== 'text') return;
  if (!isRenderable(filePath)) return;
  if (!(filePath.endsWith('.md') || filePath.endsWith('.mdx'))) return;
  const lineCount = preview.line_count ?? 0;
  if (lineCount > MD_RENDER_LINE_LIMIT) {
    setRenderedViewMode('source');
    setMdAutoSource(true);
  }
}, [preview, filePath]);
```

4. 第 269 行及以后：

```ts
const isRenderableFile = preview?.type === 'text' && isRenderable(filePath);
const isMarkdown = isRenderableFile && (filePath.endsWith('.md') || filePath.endsWith('.mdx'));

const handleRenderedViewModeChange = useCallback(async (mode: 'source' | 'preview') => {
  if (mode === renderedViewMode) return;
  setRenderedViewMode(mode);
  setMdAutoSource(false); // user override — dismiss the auto-switch banner
  if (mode === 'source') {
    try {
      await handleEnterEdit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load file');
    }
  } else {
    resetEditState();
    loadPreview();
  }
}, [renderedViewMode, handleEnterEdit, resetEditState, loadPreview]);
```

5. 第 320 行 toggle 条件：

```tsx
{isRenderableFile && (
  <div className="flex items-center rounded-lg bg-muted/50 p-0.5">
    <Button
      variant="ghost"
      size="sm"
      className={`h-auto px-2 py-1 ${editMode || renderedViewMode === 'source' ? 'bg-primary/10 text-primary' : ''}`}
      onClick={() => handleRenderedViewModeChange('source')}
    >
      <Code size={14} />
    </Button>
    <Button
      variant="ghost"
      size="sm"
      className={`h-auto px-2 py-1 ${!editMode && renderedViewMode === 'preview' ? 'bg-primary/10 text-primary' : ''}`}
      onClick={() => handleRenderedViewModeChange('preview')}
    >
      <Eye size={14} />
    </Button>
  </div>
)}
```

6. 第 482 行 rendered 条件：

```tsx
) : preview.type === 'text' ? (
  isRenderable(filePath) && renderedViewMode === 'preview' ? (
    <RenderedView content={preview.content!} filePath={filePath} baseDir={baseDir} />
  ) : null
) : null
```

- [ ] **Step 3: 检查 lint / typecheck**

```bash
npm run lint
npm run typecheck
```
Expected: 无新增错误（pre-existing 类型缺失可忽略）。

- [ ] **Step 4: 提交**

```bash
git add src/components/layout/panels/PreviewViews.tsx src/components/layout/panels/PreviewPanel.tsx
git commit -m "feat(preview): enable rendered/source toggle for HTML

- Add .html/.htm to RENDERABLE_EXTENSIONS.
- Rename mdViewMode to renderedViewMode and show toggle for all renderable files.
- Keep auto-source banner and fallback Markdown-only."
```

---

### Task 4: 全面验证

- [ ] **Step 1: 运行全量检查**

```bash
npm run typecheck
npm run lint
npm run test:unit
```

- [ ] **Step 2: 如果 lint 或测试发现本功能引入的新问题，立即修复并重新运行**

修复范围仅限于本 feature 引入的 regression；pre-existing 类型缺失不处理。

- [ ] **Step 3: 提交修复（如有）**

```bash
git add -A
git commit -m "fix(preview): address HTML preview review findings"
```

---

## 自审检查

### 1. Spec 覆盖

- ✅ HTML 默认渲染网页：Task 3 将 `.html/.htm` 加入 `RENDERABLE_EXTENSIONS`，默认 `renderedViewMode='preview'`。
- ✅ Rendered / Source 切换：Task 3 修改 `PreviewPanel`，对所有 `isRenderableFile` 显示 toggle。
- ✅ 点击 Edit 进入源码编辑：未改动现有 `useFileEdit` / `EditView` 路径。
- ✅ 本地图片内联：Task 1 `readHtmlPreview` 实现；Task 2 API 接入。
- ✅ 不自动切 HTML 源码：Task 3 自动 source 的 effect 限制为 `.md/.mdx`。
- ✅ 10MB 字节上限：复用 `FILE_PREVIEW_MAX_BYTES`；测试覆盖图片超限时跳过。
- ✅ 安全：仅内联图片扩展名；`isPathSafe` 校验；iframe `sandbox=""` 不变。

### 2. Placeholder 扫描

- 无 "TBD" / "TODO" / "implement later" / "fill in details"。
- 每个步骤包含完整代码或命令。

### 3. 类型一致性

- `readHtmlPreview` 签名在 Task 1、Task 2 中一致。
- `renderedViewMode` 在 Task 3 中替换所有 `mdViewMode` 出现位置。

---

## 执行交接

**Plan complete and saved to `docs/superpowers/plans/2026-07-09-html-preview-rendered-source-toggle.md`. Two execution options:**

**1. Subagent-Driven (recommended)** — 每个 Task 派独立子代理，Task 之间 review，快速迭代。

**2. Inline Execution** — 在当前会话中按 Task 顺序执行，使用 executing-plans 批量推进并设置 review checkpoint。

**Which approach?**
