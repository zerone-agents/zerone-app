# HTML 文件预览网页化与源码切换 — 设计稿

- 日期：2026-07-09
- 状态：Draft
- 范围：文件预览面板（PreviewPanel），HTML 文件（`.html` / `.htm`）的渲染预览、源码切换与本地图片资源内联

## 背景

当前 Markdown 文件在预览面板中支持"渲染视图 / 源码视图"切换，并在行数过多时自动切回源码。HTML 文件虽然已在 `PreviewViews` 中实现了一个简单的 iframe 渲染分支，但 `isRenderable()` 只识别 `.md` / `.mdx`，导致 HTML 文件默认仍只展示源码，没有切换入口。同时，HTML 中引用的本地图片在沙箱 iframe 的 `srcDoc` 中无法直接加载。

目标：让 HTML 文件获得与 Markdown 类似的预览体验，默认以网页渲染，并可在渲染与源码之间切换。

## 决策汇总

| 维度 | 决策 | 依据 |
|---|---|---|
| 默认视图 | 打开 HTML 默认显示渲染视图（网页） | 用户明确需求"预览成网页" |
| 切换入口 | 顶部复用 Markdown 的 Rendered / Source 图标按钮 | 与现有 Markdown 交互保持一致 |
| 源码编辑 | 点击 Edit 按钮走现有 `/api/files/content` → `EditView` | 不重复造编辑器，复用现有编辑流程 |
| 大文件行为 | 不新增 HTML 行数自动切源码逻辑 | 用户明确选择；10MB 字节上限继续兜底 |
| 本地图片资源 | 服务端解析 HTML，把 `<img src>` 相对路径内联为 base64 data URL | iframe `srcDoc` 无 origin，无法直接请求本地/raw API 图片 |
| 内联范围 | 仅 `img` 标签的 `src`，仅图片扩展名 | 与 Markdown 图片处理范围一致，避免过度处理 script/css 等 |
| 沙箱策略 | iframe 保持 `sandbox=""` | 禁用脚本、弹窗、表单，保证安全 |
| 文件类型 | 保持 `FilePreview` 返回 `type: 'text'`，前端以文件扩展名判断渲染方式 | 避免修改类型联合；`RenderedView` 已按 `filePath` 分支处理 HTML |

## 数据流

```
用户打开 .html 文件
  ↓
PreviewPanel.tsx 识别 isRenderable(filePath) 为 true
  → 显示 Rendered / Source toggle，默认 Rendered
  → 调用 /api/files/preview?path=...
  ↓
preview/route.ts 检测到 isHtml(resolvedPath)
  → 调用 readHtmlPreview(resolvedPath, baseDir)
  ↓
files.ts 读取 HTML 文本
  → 正则匹配 <img[^>]+src="...">
  → 对本地相对路径的图片执行 base64 内联
  → 返回处理后的 HTML 内容
  ↓
PreviewViews.tsx RenderedView
  → 使用 iframe + srcDoc + sandbox="" 渲染
  → 内联图片直接显示，无需外部请求
```

当用户点击 Source 按钮时，切换为 `TextView` 展示源码；点击 Edit 时进入 `EditView`。

## 改动清单

| 文件 | 改动 | 估行数 |
|---|---|---|
| `src/components/layout/panels/PreviewViews.tsx` | `RENDERABLE_EXTENSIONS` 加入 `.html` / `.htm`；保持 HTML iframe 渲染分支 | ~2 |
| `src/components/layout/panels/PreviewPanel.tsx` | 将 Markdown 的 Rendered/Source toggle 扩展为 HTML 也显示；重命名 `mdViewMode` 为更通用名称；banner 仅对 Markdown 生效 | ~20 |
| `src/lib/files.ts` | 新增 `readHtmlPreview()`；实现 `<img src>` 相对路径 base64 内联；限制图片扩展名 | ~60 |
| `src/app/api/files/preview/route.ts` | HTML 文件走 `readHtmlPreview()` 替代普通 `readFilePreview()` | ~8 |
| `src/__tests__/unit/html-preview.test.ts` | 新增单元测试：相对路径内联、绝对/data URL 不处理、非图片扩展名不读取、图片不存在时保留原 src | ~40 |

**不动的文件**：`src/hooks/useFileEdit.ts`（编辑流程不变）、`src/app/api/files/content/route.ts`（编辑读取继续走此接口）、`src/i18n/*`（已有 `docPreview.htmlPreview` key）。

## 关键实现细节

### `readHtmlPreview` 内联规则

1. 正则匹配 `<img[^>]+src="([^"]+)"` / `src='([^']+)'`。
2. 对匹配到的 `src` 做如下判断：
   - 若以 `http://`、`https://`、`data:`、`#` 开头，**不处理**。
   - 若扩展名不在图片白名单内（`png/jpg/jpeg/gif/webp/svg/ico/bmp/avif`），**不处理**。
   - 解析为相对于 HTML 文件所在目录的绝对路径。
   - 通过 `isPathSafe` 校验是否在 `baseDir` / homeDir 范围内，防止越界读取。
   - 读取文件并转为 `data:image/xxx;base64,…` 替换原 `src`。
3. 单张图片读取失败或超过字节上限时保留原 `src`，不阻断整个预览。
4. 图片文件本身也受 `FILE_PREVIEW_MAX_BYTES` 限制，避免大图片导致内存问题。

### PreviewPanel 状态管理

- 当前 `mdViewMode` 用于 Markdown 切换。为避免不同文件类型状态互相污染，可改为按文件类型分别记忆：`renderedViewModes: Record<'markdown' | 'html', 'preview' | 'source'>`，或者保持单一状态但切换文件时重置为 `'preview'`。
- 实现时优先选择最小改动：保持单一状态 `renderedViewMode: 'preview' | 'source'`，切换文件时重置为 `'preview'`。
- `mdAutoSource` 与 `markdownLargeAutoSource` banner 保持只对 Markdown 生效，HTML 不显示。

### 安全

- iframe 使用 `sandbox=""`，禁止脚本执行、弹窗、表单提交、顶层导航。
- 只内联图片扩展名，不读取 HTML 中引用的任意文件。
- 图片路径仍走 `isPathSafe` 校验。
- 不解析/执行 HTML 中的 `<script>`、`<style>`、`<link>` 等标签。

## 测试策略

新增 `src/__tests__/unit/html-preview.test.ts`，覆盖 `readHtmlPreview` 的以下场景：

1. 相对图片路径被正确内联为 base64 data URL。
2. 绝对 `http://` / `https://` URL 不被改写。
3. `data:image/png;base64,…` URL 不被改写。
4. 非图片扩展名（如 `src="secret.txt"`）不被读取。
5. 引用的图片文件不存在时保留原 `src`。
6. 超出字节上限的图片保留原 `src`。
7. 路径越界（如 `src="/etc/passwd"`）不被读取。

同时运行 `npm run typecheck`、`npm run lint`、`npm run test:unit`，确保不引入新的 pre-existing 之外的问题。

## 验收标准

- [ ] 打开 `.html` / `.htm` 文件默认显示网页渲染视图。
- [ ] 顶部出现与 Markdown 一致的 Rendered / Source 切换按钮。
- [ ] 点击 Source 显示源码，点击 Rendered 返回网页视图。
- [ ] 点击 Edit 进入源码编辑器并保存。
- [ ] HTML 中引用的本地相对图片能在渲染视图中正常显示。
- [ ] 超过 10MB 的 HTML 文件仍返回 413，编辑时弹确认窗。
- [ ] `typecheck`、`lint`、`test:unit` 全部通过。
