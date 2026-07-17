# Cron 测试隔离设计

## 目标

确保 Cron API 的单元测试不会创建真实隐藏会话、访问本机开发服务器或调用模型。

## 根因

`CronService.fireNow()` 直接引用 `executeHeadless()`。执行 API 路由的单测会调用
`fireNow()`，其异步执行器通过 HTTP 访问 `127.0.0.1:3000`。当开发应用运行时，该请求
落到真实服务和真实用户数据库，而非测试临时数据库。

## 方案

`CronService` 接受可选的 headless executor 依赖，默认保持生产用的
`executeHeadless`。测试创建 service 时注入不发网络请求的 stub。测试断言 stub 收到
任务与 execution ID，并确认执行记录仍可通过 API 读取。

## 约束

- 不改变生产调度、Cron 存储或真实执行器的行为。
- 不删除已经误创建的隐藏 session。
- 不依赖运行中的 Next/Electron 服务。
