# README 双语结构同步 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让英文和中文 README 使用相同章节顺序、能力范围和当前代码事实。

**Architecture:** README 是唯一需要同步的用户文档。中文现有三组能力表、FAQ 和社区章节作为内容基准，英文提供等价翻译；两份都链接到同一份架构文档，并仅描述代码实际实现的本地记忆模型。

**Tech Stack:** Markdown、Git。

## Global Constraints

- 不创建或描述 Assistant Workspace、Onboarding、每日签到或项目根目录 persona 文件。
- 记忆描述必须是 `~/.zerone/memories/` 中的全局 `MEMORY.md`、`USER.md` 和 `.workspaces/` 中按工作目录隔离的记忆。
- 两份 README 的一级章节顺序必须一致。
- 所有相对 Markdown 链接必须指向仓库中存在的文件。

---

### Task 1: 统一英文 README 的章节与内容

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: `README_CN.md` 的章节顺序与能力范围；`ARCHITECTURE.md` 的架构说明链接。
- Produces: 与中文 README 一致的英文用户文档结构。

- [x] **Step 1: 将英文顶级章节重排为共同骨架**

将 `README.md` 组织为 `Features`、`Quick Start`、`First Launch`、`Core Capabilities`、`Platform & Installation`、`Documentation`、`FAQ`、`Community`、`Contributing`、`License`。把现有 `Architecture` 的正文替换为 Documentation 中的架构链接，避免额外的一级章节。

- [x] **Step 2: 加入英文核心能力表**

在 `First Launch` 之后加入 `## Core Capabilities`，创建以下三个小节及等价内容：

```markdown
### Conversation & Coding
### Extensions & Integrations
### Data & Workspace
```

包含模式、推理力度、权限、会话控制、模型切换、分屏、附件、斜杠命令、Provider、MCP、Skills、Bridge、CLI 导入、图片生成、持久记忆、文件浏览、用量分析、本地存储、国际化和主题。

- [x] **Step 3: 加入英文 FAQ 与 Community**

在 Documentation 后加入 `## FAQ`，使用与中文对应的五项：模型调用失败、模型列表为空、`npm run dev` 与 `npm run electron:dev` 的差异、记忆文件位置、Bridge 配置。随后加入 `## Community`，链接 GitHub Issues 和 Discussions。

- [x] **Step 4: 校对当前实现事实**

确认英文 README 仅描述本地全局/用户/工作区记忆，不提及 Assistant Workspace、Onboarding、每日签到或自动创建 `soul.md`、`user.md`、`claude.md`、`memory.md`。

- [x] **Step 5: 验证英文文档**

Run: `git diff --check -- README.md && rg -n -i 'assistant workspace|onboarding|daily check|soul\\.md|user\\.md|claude\\.md' README.md`

Expected: `git diff --check` 无输出；搜索无匹配。

### Task 2: 对齐中文 README 的章节与链接

**Files:**
- Modify: `README_CN.md`

**Interfaces:**
- Consumes: Task 1 定义的共同章节顺序和现有中文内容。
- Produces: 与英文 README 章节顺序一致的中文文档。

- [x] **Step 1: 让中文一级章节顺序匹配英文**

保留中文的 `为什么选择 Zerone`、`快速开始`、`首次使用`、`核心能力`、`平台与安装`、`文档`、`常见问题`、`社区`、`贡献`、`许可证`，并确保它们按共同骨架出现。

- [x] **Step 2: 复核中英文能力表映射**

核对中文的三组能力表与英文的三个小节均覆盖相同能力；用“持久记忆”描述全局、用户和工作区记忆，不加入已移除的工作区 persona 文件机制。

- [x] **Step 3: 验证中文文档**

Run: `git diff --check -- README_CN.md && rg -n -i 'assistant workspace|onboarding|daily check' README_CN.md`

Expected: `git diff --check` 无输出；搜索无匹配。

### Task 3: 交叉验证双语文档

**Files:**
- Modify: `README.md`
- Modify: `README_CN.md`

**Interfaces:**
- Consumes: Task 1 和 Task 2 的双语 README。
- Produces: 可维护的双语章节和链接一致性。

- [x] **Step 1: 检查标题映射**

Run:

```bash
rg '^## ' README.md
rg '^## ' README_CN.md
```

Expected: 两份文件的一级标题数量与顺序一致，语言不同但含义一一对应。

- [x] **Step 2: 检查相对链接**

Run:

```bash
node - <<'NODE'
const fs = require('fs');
const path = require('path');
const files = ['README.md', 'README_CN.md'];
for (const file of files) {
  for (const match of fs.readFileSync(file, 'utf8').matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = match[1].split('#')[0];
    if ((target.startsWith('./') || target.startsWith('../')) && !fs.existsSync(path.resolve(path.dirname(file), target))) {
      throw new Error(`${file}: ${target}`);
    }
  }
}
console.log('All local README links resolve.');
NODE
```

Expected: `All local README links resolve.`

- [x] **Step 3: 检查补丁格式**

Run: `git diff --check -- README.md README_CN.md`

Expected: 无输出且退出码为 0。
