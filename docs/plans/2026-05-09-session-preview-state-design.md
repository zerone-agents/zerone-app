# 持久化文件预览框打开状态（跟随 Session）

## 背景

当前文件预览框的打开状态（`previewOpen`）和预览文件路径（`previewFile`）保存在 React state 中，仅文件路径通过 `yione:preview-file` 持久化到 localStorage。切换 session 时预览状态会重置，无法恢复到各 session 独立的预览状态。

## 目标

- 每个 session 独立保存预览框的打开状态
- 切换 session 时自动恢复到该 session 上次的状态
- 最小改动，遵循现有持久化模式

## 方案

采用 **localStorage 方案**：将预览状态 key 改为 session 级别。

| 数据项 | 旧 key | 新 key |
|--------|--------|--------|
| 预览框打开状态 | 无（state only） | `yione:preview-open:{sessionId}` |
| 预览文件路径 | `yione:preview-file` | `yione:preview-file:{sessionId}` |

## 核心变更

### 1. `AppShell.tsx`

- **初始化**：`previewOpen` 和 `previewFile` 从当前 `sessionId` 对应的 key 读取
- **写入**：`setPreviewOpen` / `setPreviewFile` 持久化到 session-specific key
- **监听 sessionId 变化**：`useEffect` 切换 session 时加载对应预览状态
- **清理**：session 删除时移除对应 localStorage keys

### 2. 边界情况

- **新 session**：无数据，默认关闭
- **路由切换**：改为加载目标 session 的预览状态，而非强制关闭
- **已删除 session**：数据残留，低概率问题，可接受

## 不做的

- 不修改数据库 schema（无 migration）
- 不新增 API 路由
- 不改变预览面板 UI 组件
