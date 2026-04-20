# Plan: Fix better-sqlite3 in Electron dev mode (use SqliteCronStorage)

## Context

dev 模式下 Electron 主进程（ABI 143）和 Next.js dev server（系统 Node ABI 137）共用 `node_modules/better-sqlite3`，一个 `.node` 文件无法同时满足两者。用户希望在 dev 模式也使用 `SqliteCronStorage`。

## 方案

`better-sqlite3` 的 `Database` 构造函数支持 `{ nativeBinding: '/path/to.node' }` 选项。在 dev 模式下保留两份 `.node` 文件，Electron 主进程加载 Electron ABI 版，Next.js 使用系统 Node ABI 版。

### 修改文件

#### 1. 新建 `scripts/electron-dev-prepare.mjs`

```
- 备份 node_modules/better-sqlite3/build/Release/better_sqlite3.node → better_sqlite3.node.bak
- 运行 npx electron-rebuild -f -w better-sqlite3
- 复制编译产物到 electron-dev/better_sqlite3_electron.node（项目根目录下）
- 恢复备份：better_sqlite3.node.bak → better_sqlite3.node
```

#### 2. 修改 `src/lib/db.ts`

在 `getDb()` 函数中，检测是否在 Electron 主进程中（`process.type === 'browser'`），如果是则传入 `nativeBinding` 参数指向 `electron-dev/better_sqlite3_electron.node`。

关键代码改动：
```typescript
// getDb() 中 new Database 的调用改为：
const opts: any = {};
if (process.type === 'browser') {
  // Electron 主进程：使用 Electron ABI 编译的 .node 文件
  const electronBinding = path.join(process.cwd(), 'electron-dev', 'better_sqlite3_electron.node');
  opts.nativeBinding = electronBinding;
}
db = new Database(dbPath, opts);
```

#### 3. 修改 `package.json`

`electron:dev` 改为：
```
"electron:dev": "node scripts/electron-dev-prepare.mjs && concurrently -k \"next dev\" \"wait-on http://localhost:3000 && electron .\""
```

#### 4. 添加 `.gitignore`

添加 `electron-dev/` 到 `.gitignore`

### 验证

1. `npm run electron:dev` — 自动准备 + 启动
2. Electron 主进程加载 `electron-dev/better_sqlite3_electron.node`（ABI 143）
3. Next.js API 路由加载 `node_modules/better-sqlite3/build/Release/better_sqlite3.node`（ABI 137）
4. 创建 cron 任务 → 持久化到 `~/.yione/yione.db`
5. 重启后 cron 任务仍然存在


这个问题是语法改错了，需要catch promise格式的返回值