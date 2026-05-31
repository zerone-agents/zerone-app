# @lobehub/ui Markdown 集成设计

## 目标

将项目所有 Markdown 渲染从 `streamdown` 切换到 `@lobehub/ui` 的 `<Markdown>` 组件，获得：

1. **逐字 fade-in 动画** — 流式输出时每个字符渐入，视觉体验更平滑
2. **平滑缓冲控制** — RAF 帧循环 CPS 控制，避免 chunk 到达时的渲染抖动
3. **块级动画状态机** — settled 块自动切换静态渲染，避免已完成块重复动画开销

## 依赖变更

### 新增

| 包 | 版本 | 说明 |
|---|---|---|
| `@lobehub/ui` | ^5.15.6 | Markdown 组件 + 流式渲染引擎 |
| `antd` | ^6.1.1 | peer dep，用于主题 CSS 变量 |
| `@lobehub/fluent-emoji` | ^4.0.0 | peer dep |
| `@lobehub/icons` | ^5.0.0 | peer dep |

### 移除

| 包 | 说明 |
|---|---|
| `streamdown` | 被 @lobehub/ui 内部的 react-markdown + marked 替代 |
| `@streamdown/cjk` | 被 @lobehub/ui 内部的 remark-cjk-friendly 替代 |
| `@streamdown/code` | 被 @lobehub/ui 内部的 Shiki 代码高亮替代 |
| `@streamdown/math` | 被 @lobehub/ui 内部的 remark-math + rehype-katex 替代 |
| `@streamdown/mermaid` | 被 @lobehub/ui 内部的 Mermaid 支持替代 |

### 保留

| 包 | 说明 |
|---|---|
| `motion` ^12.33.0 | 已有，满足 peer dep |
| `react-syntax-highlighter` | `src/lib/theme/code-themes.ts` 中的 Prism/HLJS 主题映射，独立 CodeBlock 组件使用 |
| `shiki` ^3.22.0 | 需升级到 ^4（lobehub/ui 要求）。独立 CodeBlock 组件（code-block.tsx）直接使用 Shiki API，需验证兼容性 |
| `markdown-it` ^14.1.1 | bridge/IM 系统，不受影响 |

## 架构

### 组件映射

```
旧（streamdown）                        新（@lobehub/ui）
─────────────────                        ─────────────────
<Streamdown>                        →    <Markdown>
  plugins: { cjk, code, math }           enableStream={true}
  rehypePlugins: [raw, sanitize]         enableLatex
  components: { p→div, SafeLink }        enableMermaid
                                         fullFeaturedCodeBlock
                                         variant="chat"
                                         components={...}
                                         rehypePlugins={[raw, sanitize]}
```

### 文件改动清单

#### 核心改动

1. **`src/components/ui/markdown-content.tsx`** — 重写
   - 从 `<Streamdown>` 切换到 lobehub/ui `<Markdown>`
   - 保留 `variant` prop 语义（full = 启用 LaTeX/Mermaid，simple = 仅基础）
   - 保留 `normalizeListBlankLines` 预处理
   - 保留 `extractFrontmatter` + `FrontmatterTable`
   - 新增 `animated` 和 `streamSmoothingPreset` props（透传给 lobehub/ui）

2. **`src/lib/streamdown-helpers.tsx`** — 保留 SafeLink / NoDownloadImg
   - 移除 `safeRehypePlugins` 导出（改为在 markdown-content.tsx 中内联配置）
   - SafeLink / NoDownloadImg 仍通过 `components` prop 传入

3. **`src/lib/streamdown-code.ts`** — 删除
   - @lobehub/ui 内置 Shiki 代码高亮，不再需要自定义 safeCode wrapper

#### 消费方改动

4. **`src/components/ai-elements/message.tsx`** — 调整 MessageResponse
   - 传入 `animated` prop 以启用流式动画
   - 调整 `components` 覆盖格式适配 react-markdown 的 Components 类型
   - 可能需要调整 memo 比较逻辑（lobehub/ui 内部已有优化）

5. **`src/components/chat/StreamingMessage.tsx`** — 传递流式状态
   - `renderTextBlock` 需将 `isStreaming` 传给 `MessageResponse` 的 `animated` prop

6. **`src/components/ai-elements/reasoning.tsx`** — 适配新 MarkdownContent API
   - ReasoningContent 传入 `animated` 如果需要流式 reasoning 动画

7. **其他消费方**（简单改动）：
   - `src/components/chat/ToolCallBlock.tsx` — `variant="simple"` 不变
   - `src/components/chat/PermissionSubComponents.tsx` — `variant="simple"` 不变
   - `src/components/layout/panels/PreviewViews.tsx` — `variant="full"` 不变
   - `src/components/skills/SkillPreview.tsx` — `variant="simple"` 不变
   - `src/components/cron/CronTaskHistory.tsx` — `variant="simple"` 不变

#### 主题配置

8. **新增 antd 主题 Provider**
   - 在 app layout 或 chat layout 层添加 `<ConfigProvider>` 
   - 配置 antd 主题以匹配现有 Tailwind 设计系统（色值、圆角、字体大小等）
   - Scope 到仅包裹 chat 区域，避免影响全局样式

#### Streamdown 完整清理

确保零残留引用，以下为所有涉及的文件和具体位置：

9. **删除文件：**
   - `src/lib/streamdown-code.ts` — safeCode wrapper，整体删除

10. **重写文件：**
    - `src/lib/streamdown-helpers.tsx` — 移除 `safeRehypePlugins` 导出；移除 NoDownloadImg 中的 `data-streamdown="image"` 属性；保留 SafeLink 和 NoDownloadImg 组件本身
    - `src/components/ui/markdown-content.tsx` — 整体重写为 lobehub/ui Markdown wrapper，不再 import 任何 streamdown 包

11. **更新 import 路径（消费方）：**
    - `src/components/skills/SkillPreview.tsx:4` — `import { SafeLink, NoDownloadImg } from "@/lib/streamdown-helpers"` → 重命名为 `@/lib/markdown-helpers`
    - `src/components/layout/panels/PreviewViews.tsx:8` — 同上

12. **CSS 清理（`src/app/globals.css`）：**
    - 第 5 行：删除 `@source "../../node_modules/streamdown/dist/*.js";`
    - 第 226-228 行：删除 `[data-streamdown="link"] { cursor: pointer; }`
    - 第 306-356 行：删除所有 `[data-streamdown="code-block-*"]`、`[data-streamdown="table-wrapper"]`、`[data-streamdown="heading-*"]` 样式规则
    - 这些 CSS 规则将替换为 lobehub/ui 自身的样式或自定义覆盖

13. **文件重命名：**
    - `src/lib/streamdown-helpers.tsx` → `src/lib/markdown-helpers.tsx`（消除文件名中的 streamdown 遗留）

14. **package.json 移除 5 个依赖：**
    - `streamdown`
    - `@streamdown/cjk`
    - `@streamdown/code`
    - `@streamdown/math`
    - `@streamdown/mermaid`

15. **验证零残留：**
    - 全局搜索 `streamdown`、`@streamdown`、`data-streamdown` 确保无遗漏引用
    - `npm run build` 通过（无未解析的 import）

### MarkdownContent 新 API

```tsx
interface MarkdownContentProps {
  variant?: 'full' | 'simple';
  animated?: boolean;              // 新增：启用流式动画
  streamSmoothingPreset?: 'realtime' | 'balanced' | 'silky';  // 新增
  className?: string;
  components?: Record<string, React.ComponentType>;
  children: string;
}
```

### 流式接入方式

现有数据流不变：`StreamingMessage` 将 `StreamingBlock[]` 中 text block 的 `content` 字符串传给 `MessageResponse`。

新增：`isStreaming` 状态通过 `animated` prop 传给 lobehub/ui Markdown。

```
StreamingMessage
  └─ renderTextBlock(block, isStreaming)
       └─ <MessageResponse animated={isStreaming}>
            └─ <MarkdownContent variant="full" animated={isStreaming}>
                 └─ <Markdown variant="chat" animated={isStreaming}>
                      {content}  ← 追加式字符串，lobehub/ui 内部处理平滑+动画
                    </Markdown>
                  </MarkdownContent>
                </MessageResponse>
```

lobehub/ui 内部流程：
1. `useSmoothStreamContent` — CPS 控制的平滑输出
2. `remend` — 不完整 markdown 规范化
3. `marked.lexer` — 块级拆分
4. `useStreamQueue` — 块状态机（queued → streaming → animating → settled）
5. `rehypeStreamAnimated` — 逐字 fade-in CSS 动画

## 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| antd CSS 影响全局样式 | 中 | ConfigProvider scope 到 chat 区域；antd v6 支持 CSS-in-JS 模式可精确控制 |
| shiki 版本冲突（我们 ^3 vs lobehub ^4） | 中 | 统一升级到 shiki ^4；需验证独立 CodeBlock 组件（code-block.tsx）的 Shiki API 调用兼容性（getHighlighter → codeToHast 等可能有 breaking change） |
| bundle 体积增大 | 中 | @lobehub/ui 是 ESM + tree-shakeable；仅 import Markdown 可减小影响 |
| lobehub/ui CodeBlock 样式与主题不匹配 | 中 | 通过 `fullFeaturedCodeBlock={false}` + 自定义 `components.pre/code` 控制 |
| lobehub/ui 内部依赖过多（dnd-kit, emoji-mart 等） | 中 | Next.js tree-shaking 应能去除未使用的代码；如不行考虑 fork Markdown 组件 |
| SafeLink/NoDownloadImg 兼容性 | 低 | 通过 `components` prop 传入即可，react-markdown 支持自定义所有元素 |

## 不变的部分

- **bridge/IM markdown-it 系统** — 完全独立，不受影响
- **独立 CodeBlock 组件** (`src/components/ai-elements/code-block.tsx`) — 用于非 markdown 场景的独立代码展示，保留
- **ToolCallBlock** — 处理结构化数据，内部用 `variant="simple"` 的 MarkdownContent 渲染工具输入/输出
- **Reasoning 组件** — 结构不变，仅 MarkdownContent 内部实现改变
- **frontmatter 渲染** — `extractFrontmatter` + `FrontmatterTable` 逻辑保留

## 验证标准

1. 流式消息出现逐字 fade-in 动画
2. 流式输出不抖动（balanced 预设下 CPS 稳定）
3. 已完成的块不重复执行动画
4. LaTeX `$...$` 和 `$$...$$` 正常渲染
5. Mermaid 图表正常渲染
6. 代码块有语法高亮 + 复制按钮
7. 非流式场景（历史消息、文件预览等）无动画开销
8. antd 样式不影响现有 Tailwind 组件
9. bundle 体积增量 < 500KB (gzip)
