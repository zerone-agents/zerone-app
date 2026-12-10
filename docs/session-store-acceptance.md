# SessionStore 接入验收

## 隔离生产服务验收

```sh
npm run test:session-store:e2e
```

该命令先在临时 HOME 和数据目录中构建生产产物并运行 `electron:compile` 复制桌面服务依赖的静态资源，再启动独立的验收 host。测试不复用本机 3000 端口、开发服务器或用户数据库。host 使用随机本机端口、临时数据库、真实 SessionStore 激活、真实 Next standalone 服务，以及确定性的本机 OpenAI 协议模型 fixture；不会使用真实模型密钥或上传用户会话。

当前自动覆盖：

- `/chat` 返回的 JavaScript 和 CSS 引用全部可读取，响应类型和正文有效；该检查不等同于浏览器渲染。

- HTTP 发起真实 SDK Agent，WebSocket 接收增量；取得 persisted proof，按 generation/token 读回，完成 reconciliation。
- 服务进程重启后读回同一历史，再发送消息，实际模型请求保留上一轮问题和回答。
- 正文直接追加后执行真实 SDK compact，原消息仍可读取；从压缩历史中间 fork，目标没有未来消息或越界摘要，源保持不变。
- 精确版本修订、旧版本拒绝、feedback、搜索均读取 SDK records；fork 保持旧版本，源会话后续模型请求使用修订正文。
- 真实 TodoWrite 工具写入后从 tasks 投影读回，无 `source=sdk` 的 tasks 镜像；中止未结束的模型流，等待 producer 和 journal 结算，再继续对话。
- 图片经真实上传接口写入，再以附件路径发送；SDK 保存的图片可解码，服务重启后历史一致，续聊模型请求包含同一图片数据。
- 上述运行不新增旧 messages 正文或 transcript/todos JSON。

结果输出包含临时验收目录，其中保留 `server.log`、`fixture.log`、`model-requests.jsonl` 和独立数据库，便于排查失败。测试结束关闭 fixture 和服务子进程。构建临时目录自动删除；验收证据目录保留。只在确认不再需要证据后删除输出中列出的目录。

单独复用已有产物进行诊断：

```sh
npx playwright test --config playwright.session-store.config.ts
```

该命令不会重新构建，因此不能作为源码改动后的最终验收命令。

## Bridge 核心执行验收

`src/__tests__/unit/bridge-session-store-integration.test.ts` 在临时数据目录调用实际 `processMessage`，连接随机端口的本机模型服务，不 mock SDK、runtime 或存储。覆盖 App 已有历史进入 bridge 请求、附件和回复落入同一 SDK 会话、下一轮携带原历史、没有旧正文或 tasks 镜像，以及 journal/producer 结算。测试还通过生产投递层和 Telegram 适配器发送 SDK 回复，在 HTTP 边界模拟首次 503、第二次成功。同一投递键重放后累计仍为两次请求，App 历史与投递前逐条一致。外部 Telegram 收件仍待指定测试机器人和目标会话。

## 大历史测量

```sh
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --import ./src/__tests__/unit/setup.ts src/__tests__/fixtures/session-store-performance.ts 10000
```

脚本强制使用测试 setup 创建的临时 HOME/数据库，使用实际带授权 runtime 一次 checkpoint 写入合成记录，然后读取最后 50 条。输出提交耗时、首次及五次重复读取耗时、写入前/后/读取后内存和数据库/WAL 大小；结束清理临时数据。不同规模应分别启动进程，避免上一组内存影响下一组。

2026-10-30 本机独立 10,000 条记录、每条约 1.15 KB 文本：首次提交 1.30 s，最后 50 条首次读取 381 ms、重复读取 368–432 ms。RSS 从写入前约 137 MiB 增至写入后 618 MiB、六次读取后 1,046 MiB；最终 JS heapUsed 约 95 MiB。RSS 不是存活 JS 对象大小，不能据此断言内存泄漏；但当前全历史加载和逐记录投影成本显著，性能门槛尚未通过。该合成数据不包含图片或多分支，也不能代表其最坏情况。

分页优化后，同机独立万条场景首次读取约 28 ms、重复读取 24–30 ms；一次 checkpoint 约 1.24 s。优化将 SQLite 分组元数据和选中页正文放在同一读事务，只物化选中页正文，保留 SDK 原始顺序、修订位置、工具分组和版本游标。游标同时绑定可见分组/运行事件的有序摘要，隐藏、恢复或事件变化时明确要求重载。新等价测试将逐页/定位结果与旧完整投影逐项比较，覆盖隐藏记录、摘要、运行事件及过期游标。

这次 RSS 写入后约 1,041 MiB、读取后约 1,057 MiB，读取阶段增量约 16 MiB；不同进程的写入后 RSS 波动明显，不能把两次总 RSS 直接当作内存优化比率。大批量 checkpoint、图片/多分支和升级备份的峰值内存仍需单独评估；当前结论仅是该合成历史的分页延迟改善。

同一分页 fixture 加 `--image-branches 1000` 可复测含图片的回滚场景。2026-11-02 样本有 1000 条消息，其中 50 条含同一张 197301 字节 PNG。单次 checkpoint 用时 378 ms，从第 501 条回滚并保留旧分支用时 54 ms。读取新分支末页 50 条消息，首次 8.2 ms，随后五次 6.9–7.4 ms。逐次核对末条消息及页内 PNG 的完整 base64。进程峰值 RSS 约 492 MiB，含构造输入、写入、回滚和读回操作。

## 升级备份内存测量

```sh
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --import ./src/__tests__/unit/setup.ts src/__tests__/fixtures/session-store-backup-performance.ts 64
```

参数为 1–256 MiB 合成旧库正文。测试保留未 checkpoint 的 WAL，验证备份原 `user_version`、正文数量及字节数，且原库版本不变；临时数据由 setup 清理。备份落盘校验使用 64 KiB 分块 SHA-256，避免重新分配另一份整库 Buffer。

2026-10-30 本机 64 MiB 样本：优化前后约 378/391 ms，结束时外部 Buffer 约 132/68 MiB；进程峰值 RSS 约 269/241 MiB。256 MiB 样本约 1.33 s，峰值 RSS 约 620 MiB，备份后 RSS 约 385 MiB。峰值包括原生 SQLite 序列化过程，不能只以 JS heap 或结束时 Buffer 判断峰值。当前同步迁移仍需要整库序列化，内存成本随库大小增长；这不是对任意大小数据库或低内存设备的通过声明。

## macOS 桌面升级与失败恢复

2026-11-02 在本地 arm64 测试包中验证了提交 `012adf5`。测试包使用独立应用标识、本机签名和临时数据目录。旧版本代码生成 schema 1000 数据库，包含一条测试聊天。在备份目录位置放置普通文件后，主进程记录 ENOTDIR，桌面显示 Retry / Quit，数据库仍为版本 1000。

移走故障文件，在同一进程点击 Retry。数据库切换到 active，standalone 服务就绪。退出应用并重新启动同一测试包，通过新进程的聊天历史 API 读取 desktop-old，返回一条 user 消息，正文与旧档的 `Frozen desktop history` 相同。

## Hub 共享协议向量

2026-10-30 已核对 Hub PR #233 合并，并从 Hub main 同步 `internal/domain/chat/testdata/sync-v2-vectors.json` 的修正版。App 副本 Git blob 为 `7d1297081f44feed550a473629fb159398116c1d`，SHA-256 为 `046e3ad03bd1c11a86e2a632ffc9fde57db5783b98cc710a3938fc4484dd30f2`，与上游原文字节一致。Unicode 转义用例已作为正常接受向量运行，协议套件 38/38 通过，无 TODO 或本地修补向量。

配置中的 `https://console.zerone.life/api/v2/chat/sync/capabilities` 无认证请求返回 401。生产环境的认证写入仍待验证。

2026-11-02 使用本地 Hub 提交 `1f94833`、独立 MySQL 与普通成员身份验证了同步。App 将 SDK 写入的两条中文消息冻结为版本 2，Hub 接受 PUT 后测试客户端丢弃响应。重开 SQLite 后，协调器通过 GET 确认原提交，累计只发送一次正文 PUT。成员从 Hub 历史接口读回两条消息，角色、顺序和正文与输入一致。App 随后提交删除，Hub 状态接口返回版本 3 的 tombstone。此路径从 App 同步协调器进入。

另在独立 arm64 桌面包（2d13baa）中登录本地 HTTPS Hub 普通成员。从聊天窗口打开旧会话，核对正文，然后进入设置 → 云端同步。首次显示已暂停，旧会话和未来会话均未选中。仅选择旧会话并授权，点击立即同步后状态由等待上传变为已同步。通过同一成员的 Hub 历史 API 读回一条 user 消息，正文为 `Frozen desktop history`。点击暂停后，立即同步按钮禁用。

## 证据边界

这些是实际 HTTP/WebSocket、SDK、SQLite 和进程重启的集成测试，模型是确定性 fixture，尚不代表真实云模型或页面交互通过。

隔离生产服务的浏览器验收已覆盖：发送、刷新续聊、部分回答停止后刷新；文本附件卡片及用户正文在服务重启后保留；图片上传后的缩略图刷新后实际加载成功；TodoWrite 任务在刷新后悬停可见。附件展示仅隐藏与持久化元数据完全匹配的自动提示前缀，SDK 原始正文不变。模型仍为本机 fixture，不等同于真实云模型或打包桌面验收。

本次接入只迁移已有功能。后续 [#220](https://github.com/zerone-agents/zerone-app/issues/220) 的 JSON/Markdown 会话导出见[导出范围与验证说明](session-export.md)，不追溯计入本次迁移验收。Telegram 真实收件由 [#221](https://github.com/zerone-agents/zerone-app/issues/221) 跟踪，仍不在本次验收范围。文件回退已决定不再提供：会话回退仅改变对话，SDK 文件快照生成与清理均关闭，已有文件和快照保持原样。
