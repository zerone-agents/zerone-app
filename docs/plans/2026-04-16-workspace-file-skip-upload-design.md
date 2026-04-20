# Workspace 文件跳过上传优化

## 背景

当前对话中附加文件时，所有文件都会被复制到 `.yione-uploads/` 目录。对于 workspace 外部的文件这是合理的（保留副本），但对于 workspace 内的文件是多余且困扰的：
- 创建不必要的文件副本
- `.yione-uploads/` 中的副本可能和原始文件不同步
- 浪费磁盘空间

## 目标

当附加的文件位于当前 workspace 中时，跳过 `.yione-uploads` 复制，直接使用原始路径。UI 展示保持一致（统一附件胶囊样式）。仅修改桌面端聊天流程。

## 方案

在 `FileAttachment` 类型上增加 `sourcePath?: string` 字段，沿上传链路透传。服务端检查 `sourcePath` 是否在 workspace 内，是则跳过复制。

## 改动点

### 1. 类型变更 — `src/types/index.ts`

`FileAttachment` 增加：
```typescript
sourcePath?: string;  // 原始 workspace 路径，存在时跳过 .yione-uploads
```

### 2. 客户端 Bridge — `src/components/chat/MessageInputParts.tsx`

`FileTreeAttachmentBridge` 附加文件时，保留原始 `filePath`：
- `AttachmentItem` 类型增加 `sourcePath?: string`
- `AttachmentsContext.add()` 支持 `sourcePath` 参数
- fetch 完成后 `add()` 时传入原始路径

### 3. 文件工具 — `src/lib/file-utils.ts`

`dataUrlToFileAttachment()` 接收 `sourcePath` 参数，透传到返回的 `FileAttachment`。

### 4. 服务端上传逻辑 — `src/app/api/chat/route.ts`

写入 `.yione-uploads` 前检查：
- `file.sourcePath` 存在
- `isPathInWorkspace(file.sourcePath, workDir)` 为 true
- 文件实际存在

满足条件 → `filePath = file.sourcePath`，跳过写入。
否则 → 走现有上传流程。

`fileMeta` 和 `fileAttachments` 均使用原始路径。

### 5. Agent 客户端 — `src/lib/agent-client.ts`

`getUploadedFilePaths()` 中：
- `file.sourcePath` 存在且文件可达 → 直接用 `sourcePath`
- 否则 → 走现有逻辑

### 6. 文件展示 — `src/components/chat/FileAttachmentDisplay.tsx`

`fileUrl()` 函数需区分来源：
- `filePath` 在 `.yione-uploads` 中 → `/api/uploads?path=`（现有）
- `filePath` 不在 `.yione-uploads` 中 → `/api/files/raw?path=`（workspace 原始文件）

## 不改动

- Bridge 路径（`conversation-engine.ts`）
- 数据库 schema
- 现有外部文件上传流程

## 向后兼容

`sourcePath` 是可选字段，不存在时所有逻辑走原路径，完全向后兼容。
