# README 双语结构同步设计

## 目标

让 `README.md` 和 `README_CN.md` 采用相同的章节顺序、能力范围与事实表述；两份文档仅在语言和必要的本地化示例上不同。

## 统一章节

两份 README 都按以下顺序组织：

1. 产品简介与 Features / 为什么选择 Zerone
2. Quick Start / 快速开始
3. First Launch / 首次使用
4. Core Capabilities / 核心能力
5. Platform & Installation / 平台与安装
6. Documentation / 文档
7. FAQ / 常见问题
8. Community / 社区
9. Contributing / 贡献
10. License / 许可证

## 内容映射

- 英文版补齐中文已有的三组能力表、FAQ 与社区链接，并使用等价的英文描述。
- 架构信息保留在英文版的 Documentation 章节，中文也链接到同一份 `ARCHITECTURE.md`；不作为仅英文存在的一级章节。
- 两份文档都描述当前实现的本地记忆：全局记忆、用户偏好和按工作目录隔离的工作区记忆。
- 不描述已移除或未实现的 Assistant Workspace、Onboarding、每日签到，以及项目目录自动创建 persona 文件的行为。
- 安装说明、贡献命令和许可证名称保持等价。

## 验证

- 对比两份 README 的一级与二级标题顺序。
- 检查所有相对 Markdown 链接指向仓库内存在的文件。
- 运行 `git diff --check`。
