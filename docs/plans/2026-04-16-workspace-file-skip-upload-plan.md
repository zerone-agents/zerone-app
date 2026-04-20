# Workspace 文件跳过上传 — 实现计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** workspace 内的文件附加到对话时，跳过 `.yione-uploads` 复制，直接使用原始路径。

**Architecture:** 在 `FileAttachment` 上增加 `sourcePath` 字段，沿上传链路透传。服务端和 agent-client 检测该字段后跳过写入，UI 展示时区分文件来源使用不同 API 路由。

**Tech Stack:** TypeScript, Next.js App Router, Node.js fs/path

---

### Task 1: 类型扩展 — FileAttachment 增加 sourcePath

**Files:**
- Modify: `src/types/index.ts:533-540`

**Step 1: 给 FileAttachment 接口增加 sourcePath 字段**

在 `src/types/index.ts` 的 `FileAttachment` 接口中，在 `filePath` 字段之后添加：

```typescript
sourcePath?: string; // original workspace path; skip .yione-uploads when present
```

**Step 2: 运行 typecheck 验证**

Run: `npm run typecheck`
Expected: PASS（新字段是可选的，不影响现有代码）

**Step 3: Commit**

```bash
git add src/types/index.ts
git commit -m "feat: add sourcePath field to FileAttachment type"
```

---

### Task 2: 客户端 — FileTreeAttachmentBridge 透传 sourcePath

**Files:**
- Modify: `src/components/ai-elements/prompt-input.tsx:113-120,194-211,374`
- Modify: `src/components/chat/MessageInputParts.tsx:80-101`

**Step 1: 扩展 AttachmentsContext 接口**

在 `src/components/ai-elements/prompt-input.tsx` 的 `AttachmentsContext` 接口（line 113-120）中，修改 `add` 的签名，增加可选的 `sourcePath` 参数：

```typescript
// Before:
add: (files: File[] | FileList) => void;

// After:
add: (files: File[] | FileList, sourcePath?: string) => void;
```

**Step 2: 修改 provider 级别的 add() 函数**

在 `src/components/ai-elements/prompt-input.tsx` 的 `add` 函数（line 194-211）中，接收 `sourcePath` 并将其保存到 attachment item：

```typescript
const add = useCallback((files: File[] | FileList, sourcePath?: string) => {
  const incoming = [...files];
  if (incoming.length === 0) {
    return;
  }

  setAttachmentFiles((prev) => [
    ...prev,
    ...incoming.map((file) => ({
      filename: normalizeAttachmentFilename(file.name, file.type),
      id: nanoid(),
      mediaType: file.type,
      file,
      type: "file" as const,
      url: URL.createObjectURL(file),
      sourcePath,
    })),
  ]);
}, []);
```

注意：`AttachmentItem` 类型是 `FileUIPart & { id: string; file?: File }`（line 374）。`FileUIPart` 来自 `@/types`，`sourcePath` 需要添加到 `FileUIPart` 或直接在 `AttachmentItem` 上扩展。检查 `FileUIPart` 的定义位置：

在 `src/types/index.ts` 中找到 `FileUIPart`，在其上增加 `sourcePath?: string` 字段。

**Step 3: 修改 FileTreeAttachmentBridge 传递 sourcePath**

在 `src/components/chat/MessageInputParts.tsx` 的 `handleAttach`（line 80-101）中，将 `filePath` 传递给 `attachments.add()`：

```typescript
// Before (line 93):
attachments.add([file]);

// After:
attachments.add([file], filePath);
```

**Step 4: 运行 typecheck 验证**

Run: `npm run typecheck`
Expected: PASS

**Step 5: Commit**

```bash
git add src/types/index.ts src/components/ai-elements/prompt-input.tsx src/components/chat/MessageInputParts.tsx
git commit -m "feat: pass sourcePath from FileTreeAttachmentBridge through attachment chain"
```

---

### Task 3: 文件工具 — dataUrlToFileAttachment 透传 sourcePath

**Files:**
- Modify: `src/lib/file-utils.ts:55-91`
- Modify: `src/components/chat/MessageInput.tsx:224-243`

**Step 1: 修改 dataUrlToFileAttachment 签名和返回值**

在 `src/lib/file-utils.ts` 的 `dataUrlToFileAttachment` 函数（line 55）中：

```typescript
// Before:
export async function dataUrlToFileAttachment(
  dataUrl: string,
  filename: string,
  mediaType: string,
): Promise<FileAttachment> {

// After:
export async function dataUrlToFileAttachment(
  dataUrl: string,
  filename: string,
  mediaType: string,
  sourcePath?: string,
): Promise<FileAttachment> {
```

在函数返回值中（line ~88）增加 `sourcePath`：

```typescript
  return {
    id: nanoid(),
    name: normalizedName,
    type: resolvedType,
    size,
    data: base64,
    sourcePath,
  };
```

**Step 2: 修改 MessageInput.tsx 中的 convertFiles 传递 sourcePath**

在 `src/components/chat/MessageInput.tsx` 的 `convertFiles` 函数中，将 attachment 的 `sourcePath` 传递给 `dataUrlToFileAttachment`：

```typescript
// 在 convertFiles 中，需要从 msg.files 中获取 sourcePath
// msg.files 的类型是 (FileUIPart & { id: string })[]
// FileUIPart 已包含 sourcePath 字段

const attachment = await dataUrlToFileAttachment(
  file.url,
  file.filename,
  file.mediaType,
  file.sourcePath,
);
```

**Step 3: 运行 typecheck 验证**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/lib/file-utils.ts src/components/chat/MessageInput.tsx
git commit -m "feat: thread sourcePath through dataUrlToFileAttachment"
```

---

### Task 4: 服务端 — 跳过 workspace 文件上传

**Files:**
- Modify: `src/app/api/chat/route.ts:118-134`
- Reference: `src/lib/permission-policy.ts:54-74` (import `isPathInWorkspace`)

**Step 1: 添加 isPathInWorkspace 导入**

在 `src/app/api/chat/route.ts` 顶部添加 import：

```typescript
import { isPathInWorkspace } from '@/lib/permission-policy';
```

**Step 2: 修改文件上传逻辑**

替换 line 118-134 的文件上传块。对每个文件，先检查 `sourcePath` 是否在 workspace 内：

```typescript
    if (!autoTrigger) {
      if (files && files.length > 0) {
        const workDir = session.working_directory;
        let uploadDir: string | undefined;
        fileMeta = files.map((f) => {
          const normalizedName = normalizeAttachmentFilename(f.name, f.type);
          if (
            f.sourcePath &&
            isPathInWorkspace(f.sourcePath, workDir) &&
            fs.existsSync(f.sourcePath)
          ) {
            const stat = fs.statSync(f.sourcePath);
            return {
              id: f.id,
              name: normalizedName,
              type: f.type,
              size: stat.size,
              filePath: f.sourcePath,
            };
          }
          if (!uploadDir) {
            uploadDir = path.join(workDir, '.yione-uploads');
            if (!fs.existsSync(uploadDir)) {
              fs.mkdirSync(uploadDir, { recursive: true });
            }
          }
          const safeName = path.basename(normalizedName).replace(/[^a-zA-Z0-9._-]/g, '_');
          const filePath = path.join(uploadDir, `${Date.now()}-${safeName}`);
          const buffer = Buffer.from(f.data, 'base64');
          fs.writeFileSync(filePath, buffer);
          return { id: f.id, name: normalizedName, type: f.type, size: buffer.length, filePath };
        });
        savedContent = `<!--files:${JSON.stringify(fileMeta)}-->${displayOverride || content}`;
      }
```

**Step 3: 运行 typecheck 验证**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/app/api/chat/route.ts
git commit -m "feat: skip .yione-uploads for workspace files in chat route"
```

---

### Task 5: Agent 客户端 — getUploadedFilePaths 支持 sourcePath

**Files:**
- Modify: `src/lib/agent-client.ts:117-139`

**Step 1: 修改 getUploadedFilePaths 函数**

在 `src/lib/agent-client.ts` 的 `getUploadedFilePaths` 中，优先使用 `sourcePath`：

```typescript
function getUploadedFilePaths(files: FileAttachment[], workDir: string): string[] {
  const paths: string[] = [];
  let uploadDir: string | undefined;
  for (const file of files) {
    if (file.sourcePath && fs.existsSync(file.sourcePath)) {
      paths.push(file.sourcePath);
    } else if (file.filePath) {
      paths.push(file.filePath);
    } else {
      if (!uploadDir) {
        uploadDir = path.join(workDir, '.yione-uploads');
        if (!fs.existsSync(uploadDir)) {
          fs.mkdirSync(uploadDir, { recursive: true });
        }
      }
      const safeName = path.basename(file.name).replace(/[^a-zA-Z0-9._-]/g, '_');
      const filePath = path.join(uploadDir, `${Date.now()}-${safeName}`);
      const buffer = Buffer.from(file.data, 'base64');
      fs.writeFileSync(filePath, buffer);
      paths.push(filePath);
    }
  }
  return paths;
}
```

**Step 2: 运行 typecheck 验证**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/lib/agent-client.ts
git commit -m "feat: prefer sourcePath in getUploadedFilePaths"
```

---

### Task 6: 文件展示 — 区分 API 路由

**Files:**
- Modify: `src/components/chat/FileAttachmentDisplay.tsx:19-23`

**Step 1: 修改 fileUrl 函数**

workspace 文件不在 `.yione-uploads` 中，需要用 `/api/files/raw` 路由（而非 `/api/uploads`）：

```typescript
function fileUrl(f: FileAttachment): string {
  if (f.data) return `data:${f.type};base64,${f.data}`;
  if (f.filePath) {
    if (f.filePath.includes('.yione-uploads') || f.filePath.includes('.yione-media') || f.filePath.includes('.yione-images')) {
      return `/api/uploads?path=${encodeURIComponent(f.filePath)}`;
    }
    return `/api/files/raw?path=${encodeURIComponent(f.filePath)}`;
  }
  return '';
}
```

**Step 2: 运行 typecheck 验证**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/components/chat/FileAttachmentDisplay.tsx
git commit -m "feat: use /api/files/raw for workspace file display"
```

---

### Task 7: FileUIPart 类型增加 sourcePath

**Files:**
- Modify: `src/types/index.ts` (find `FileUIPart` definition)

**Step 1: 找到 FileUIPart 类型定义，增加 sourcePath 字段**

在 `src/types/index.ts` 中找到 `FileUIPart` 接口，添加：

```typescript
sourcePath?: string;
```

这在 Task 2 Step 2 中已有提及，如果已在 Task 1 中一并处理，则此 Task 可跳过。

**Step 2: 运行 typecheck + lint**

Run: `npm run typecheck && npm run lint`
Expected: PASS

**Step 3: Commit**

```bash
git add src/types/index.ts
git commit -m "feat: add sourcePath to FileUIPart type"
```

---

### Task 8: 最终验证

**Step 1: 完整 typecheck + lint + unit tests**

Run: `npm run test`
Expected: All pass

**Step 2: 手动测试场景**

1. 从文件树附加 workspace 内文件 → 确认 `.yione-uploads` 中无副本，agent 能读取原始文件
2. 从文件选择器附加外部文件 → 确认仍写入 `.yione-uploads`，流程不变
3. 刷新页面 → 确认 workspace 文件和外部文件都能正常显示
