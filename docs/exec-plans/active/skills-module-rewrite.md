# Skills 模块重写执行计划

## Context

当前 Skills 模块功能臃肿：Marketplace 浏览/安装/卸载、技能编辑器（编辑/预览/分屏）、创建对话框、AI 搜索等。`route.ts` GET handler ~420 行，扫描/去重/SDK 集成全堆在一起，前后端还有大量重复代码。

**目标：精简为只读发现 + 聊天斜杠命令触发。**

## 改造后的设计

### 页面结构（2 个 tab）

**Tab 1: My Skills** — 左侧列表 + 右侧只读预览
- **Installed** 分组：`~/.claude/skills/` 下的技能（SKILL.md 格式）
- **Commands** 分组：`~/.claude/commands/` 下的命令（.md 格式）

**Tab 2: Marketplace** — 保留完整双栏布局外壳，内容显示"即将推出"占位提示

### 核心行为
- 全部只读，不做任何创建/编辑/删除
- 点击技能后右侧显示 Markdown 只读预览（渲染后的内容）
- 客户端简单字符串匹配替代 AI 搜索
- 聊天 `/` 斜杠命令 popover 保持不变（仍调用 `GET /api/skills`）

### 移除的功能
- Marketplace 安装/卸载/搜索 API
- 技能编辑器（编辑/分屏/保存/删除）
- 创建技能对话框
- AI 搜索端点 `/api/skills/search`
- `skills-lock.ts`
- `POST /api/skills`、`PUT/DELETE /api/skills/[name]`

---

## 实施步骤

### Step 1: 提取公共扫描逻辑

**新建**: `src/lib/skill-scanner.ts`

从 `src/app/api/skills/route.ts` 提取纯扫描函数（无 API 依赖）：
- `parseSkillFrontMatter(content)` — 解析 YAML front matter
- `computeContentHash(content)` — SHA1 哈希
- `scanCommandsDir(dir, source, prefix?)` — 扫描 .md 文件（原 `scanDirectory`）
- `scanSkillsDir(dir)` — 扫描 `*/SKILL.md` 格式（原 `scanProjectSkills`/`scanInstalledSkills`）
- `resolveInstalledSkills(agentsSkills, claudeSkills, preferred)` — 去重
- `getPluginCommandsDirs()` — 插件命令目录
- `findSkillFile(name, options?)` — 按名称查找技能
- 路径工具函数：`getGlobalCommandsDir()`、`getProjectCommandsDir()`、`getInstalledSkillsDir()`、`getClaudeSkillsDir()`、`getProjectSkillsDir()`

### Step 2: 重写后端 API

**重写**: `src/app/api/skills/route.ts`

- `GET` handler：调用 `skill-scanner.ts`，扫描所有来源，返回全量列表
  - 扫描：global commands → project commands → project skills → installed skills → plugin commands → SDK commands
  - 去重、SDK 交叉验证逻辑保留
  - **不再过滤掉 project 级技能**（聊天 popover 需要）
- **移除 `POST` handler**

**精简**: `src/app/api/skills/[name]/route.ts`
- 保留 `GET`（改为调用 `findSkillFile()`）
- 移除 `PUT` 和 `DELETE`

**删除**: `src/app/api/skills/search/route.ts`（AI 搜索被客户端简单匹配替代）

### Step 3: 移除 Marketplace API 和依赖

**删除文件**:
- `src/app/api/skills/marketplace/search/route.ts`
- `src/app/api/skills/marketplace/install/route.ts`
- `src/app/api/skills/marketplace/remove/route.ts`
- `src/app/api/skills/marketplace/readme/route.ts`
- `src/lib/skills-lock.ts`（仅被 marketplace search 使用）

### Step 4: 重写前端组件

**删除**（不再需要的组件）:
- `src/components/skills/SkillEditor.tsx`
- `src/components/skills/CreateSkillDialog.tsx`
- `src/components/skills/MarketplaceBrowser.tsx`
- `src/components/skills/MarketplaceSkillCard.tsx`
- `src/components/skills/MarketplaceSkillDetail.tsx`
- `src/components/skills/InstallProgressDialog.tsx`

**重写**: `src/components/skills/SkillsManager.tsx`
- 2 个 tab：`"local"` (My Skills) | `"marketplace"`
- My Skills tab 内有两个分组：Installed（`~/.claude/skills/`）和 Commands（`~/.claude/commands/`）
- 移除创建按钮、搜索框（改用客户端过滤）、编辑/删除功能
- 选中技能后右侧显示只读 Markdown 预览
- Marketplace tab 显示空壳双栏布局 + "即将推出" 占位

**重写**: `src/components/skills/SkillListItem.tsx`
- 移除删除按钮和 hover 交互
- 简化为纯展示：图标 + 名称 + 描述

**新建**: `src/components/skills/SkillPreview.tsx`
- 只读 Markdown 渲染组件（从旧 SkillEditor 的 preview 模式提取）
- 显示技能名称、来源 badge、渲染后的 Markdown 内容、文件路径

**新建**: `src/components/skills/MarketplacePlaceholder.tsx`
- Marketplace 空壳布局（左侧列表区 + 右侧详情区，均显示占位提示）

### Step 5: 更新页面和导航

**修改**: `src/app/skills/page.tsx`
- 保持现有结构（渲染 SkillsManager）

**保留**: `src/components/layout/NavRail.tsx`
- Skills 导航入口保留不变

**修改**: `src/components/chat/SlashCommandPopover.tsx`
- 移除底部的 "Manage Skills" footer 链接（或改为保留，因为 /skills 页面仍存在）

### Step 6: 清理类型和 i18n

**修改**: `src/types/index.ts`
- 移除：`MarketplaceSkill`、`SkillLockFile`、`SkillLockEntry`、`SkillDefinition`
- 保留：`SkillKind`、`PopoverItem`、`CommandBadge`、`PopoverMode` 等

**修改**: `src/i18n/en.ts`、`src/i18n/zh.ts`
- 移除：`skills.createSkill`、`skills.nameRequired`、`skills.nameInvalid`、`skills.skillName`、`skills.scope`、`skills.template`、`skills.blank`、`skills.commitHelper`、`skills.codeReviewer`、`skills.saved`、`skills.save`、`skills.edit`、`skills.preview`、`skills.splitView`、`skills.deleteConfirm`、`skills.placeholder`、`skills.newSkill`、`skills.mySkills`、`skills.noSelected`、`skills.selectOrCreate`
- 移除 marketplace 相关：`skills.marketplaceSearch`、`skills.install`、`skills.installed`、`skills.installing`、`skills.uninstall`、`skills.installs`、`skills.source`、`skills.installedAt`、`skills.installSuccess`、`skills.installFailed`、`skills.marketplaceError`、`skills.marketplaceHint`、`skills.marketplaceHintDesc`、`skills.noReadme`、`skills.searchNoResults`
- 新增：`skills.comingSoon`、`skills.commands`、`skills.installed` (保留，语义变为 tab 内分组名)

### Step 7: 更新测试

**重写**: `src/__tests__/e2e/skills.spec.ts`
- 测试 /skills 页面正确渲染两个 tab
- 测试 My Skills tab 内 Installed 和 Commands 分组显示
- 测试点击技能显示只读预览
- 测试 Marketplace tab 显示占位提示
- 测试无 console 错误

**修改**: `src/__tests__/helpers/`
- 移除废弃 helper（`createSkillButton`、`skillEditorContent`、`skillSaveButton` 等）
- 添加新 helper（`skillPreviewContent` 等）

---

## 文件变更总结

| 操作 | 文件路径 |
|------|----------|
| 新建 | `src/lib/skill-scanner.ts` |
| 新建 | `src/components/skills/SkillPreview.tsx` |
| 新建 | `src/components/skills/MarketplacePlaceholder.tsx` |
| 重写 | `src/app/api/skills/route.ts` |
| 精简 | `src/app/api/skills/[name]/route.ts` |
| 删除 | `src/app/api/skills/search/route.ts` |
| 删除 | `src/app/api/skills/marketplace/` (4 个文件) |
| 删除 | `src/lib/skills-lock.ts` |
| 重写 | `src/components/skills/SkillsManager.tsx` |
| 重写 | `src/components/skills/SkillListItem.tsx` |
| 删除 | `src/components/skills/SkillEditor.tsx` |
| 删除 | `src/components/skills/CreateSkillDialog.tsx` |
| 删除 | `src/components/skills/MarketplaceBrowser.tsx` |
| 删除 | `src/components/skills/MarketplaceSkillCard.tsx` |
| 删除 | `src/components/skills/MarketplaceSkillDetail.tsx` |
| 删除 | `src/components/skills/InstallProgressDialog.tsx` |
| 保留 | `src/app/skills/page.tsx` |
| 修改 | `src/components/chat/SlashCommandPopover.tsx` |
| 修改 | `src/types/index.ts` |
| 修改 | `src/i18n/en.ts`、`src/i18n/zh.ts` |
| 重写 | `src/__tests__/e2e/skills.spec.ts` |
| 修改 | `src/__tests__/helpers/` |

---

## 验证

1. `npm run typecheck` — 类型检查通过
2. `npm run test` — 单元测试通过
3. `npm run test:smoke` — 冒烟测试通过
4. 手动验证：
   - `npm run dev` → 打开 /skills 页面
   - My Skills tab：Installed 分组显示 ~/.claude/skills/ 技能，Commands 分组显示 ~/.claude/commands/ 命令
   - 点击技能 → 右侧只读 Markdown 预览
   - Marketplace tab → 空壳 + 占位提示
   - 聊天输入 `/` → slash command popover 正常工作
   - CDP 验证无 console 错误
5. `npm run test:e2e` — E2E 通过
