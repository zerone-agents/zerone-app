# 登录窗口 + OAuth 认证集成

> 创建时间：2026-03-20
> 最后更新：2026-03-20

## 状态

| Phase | 内容 | 状态 | 备注 |
|-------|------|------|------|
| Phase 0 | 基础设施：`auth.ts` + `config.ts` + Token 管理 + DB Schema | ✅ 已完成 | |
| Phase 1 | 登录窗口：`auth-window.ts` + OAuth 流程 + 响应拦截 | ✅ 已完成 | |
| Phase 2 | 启动流程改造：`main.ts` 改造 + 网络检查 + Token 验证 | ✅ 已完成 | |
| Phase 3 | 用户状态集成：API + 前端显示 + i18n | ✅ 已完成 | |
| Phase 4 | 完善功能：登出、Token 过期处理、自动刷新 | ✅ 已完成 | |

## 决策日志

- **2026-03-20**: 确定使用 Electron 内嵌窗口完成 OAuth 认证
- **2026-03-20**: 确定响应拦截方案：CDP 优先 + 页面文本 fallback
- **2026-03-20**: 确定使用 safeStorage 加密存储 Token
- **2026-03-20**: 确定租户参数应用内置、后端地址单一固定
- **2026-03-20**: 确认 Casdoor 地址由后端管理，客户端无需硬编码

## 需求概述

| 项目 | 内容 |
|------|------|
| 场景 | 企业/团队多用户 |
| 认证方式 | Casdoor OAuth 2.0 |
| Token 格式 | JWT |
| 网络要求 | 必须联网启动 |
| 流程 | 登录前置 |

## 后端 API 集成

```
Base URL: http://192.168.100.100:8080 (占位符，可配置)
Tenant:   {TENANT_ID} (占位符，可配置)

GET  /api/v1/auth/login?redirect_uri={uri}&tenant={tenant}
     → 重定向到 Casdoor 登录页

GET  /api/v1/auth/callback?code=xxx&state=xxx
     → 返回 AuthResponse (JSON)

POST /api/v1/auth/refresh
     → Body: { refresh_token, client_id }
     → 返回 AuthResponse

GET  /api/v1/auth/userinfo
     → Headers: Authorization: Bearer {access_token}
     → 返回 UserInfo

POST /api/v1/auth/logout
     → Headers: Authorization: Bearer {access_token}
     → Body: { refresh_token }
```

## 数据结构

```typescript
// AuthResponse
interface AuthResponse {
  success: boolean;
  data: {
    access_token: string;
    refresh_token: string;
    id_token: string;
    token_type: 'Bearer';
    expires_in: number;
    service_endpoint: string;
    user: UserInfo;
  };
}

// UserInfo
interface UserInfo {
  id: string;
  username: string;
  email: string;
  display_name: string;
  tenant_id: string;
  org_id: string;
  roles: string[];
  permissions: string[];
}
```

## OAuth 流程

```
┌─────────────────────────────────────────────────────────────┐
│  Electron 登录窗口 (BrowserWindow)                           │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  1. 加载后端登录入口                                         │
│     GET {BACKEND}/api/v1/auth/login                         │
│         ?redirect_uri=/api/v1/auth/callback                 │
│         &tenant={TENANT}                                    │
│                                                             │
│  2. 后端 302 重定向到 Casdoor                                │
│     → Casdoor 登录页                                        │
│                                                             │
│  3. 用户在 Casdoor 完成认证                                  │
│                                                             │
│  4. Casdoor 重定向回后端                                     │
│     → {BACKEND}/api/v1/auth/callback?code=xxx&state=xxx     │
│                                                             │
│  5. 后端返回 AuthResponse (JSON)                            │
│                                                             │
│  6. Electron 拦截响应 (CDP + 页面文本 fallback)              │
│                                                             │
│  7. 关闭登录窗口 → 启动主应用                                │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

## 启动流程

```
app.whenReady()
    │
    ├─► 检查网络连接
    │       └─ 失败 → 显示错误窗口，退出
    │
    ├─► 检查本地 Token (safeStorage)
    │       └─ 无 Token → 创建登录窗口
    │
    ├─► 验证 Token: GET /api/v1/auth/userinfo
    │       ├─ 成功 → 启动 Server → 创建主窗口
    │       └─ 失败 → 尝试刷新 Token
    │               ├─ 刷新成功 → 启动 Server → 创建主窗口
    │               └─ 刷新失败 → 创建登录窗口
    │
    └─► 登录窗口
            → OAuth 流程
            → 存储 tokens (safeStorage)
            → 存储 user (SQLite)
            → 关闭登录窗口
            → 启动 Server → 创建主窗口
```

## 文件改动清单

### 新增文件

| 文件 | 用途 |
|------|------|
| `electron/config.ts` | 认证配置（后端 URL、tenant、超时等） |
| `electron/auth.ts` | Token 管理、safeStorage 封装、验证/刷新逻辑 |
| `electron/auth-window.ts` | 登录窗口创建、OAuth 流程、响应拦截 |
| `src/app/api/auth/route.ts` | Token 状态查询 API |
| `src/app/api/auth/user/route.ts` | 获取当前用户信息 API |

### 修改文件

| 文件 | 改动 |
|------|------|
| `electron/main.ts` | 启动流程改造、网络检查、登录窗口集成 |
| `electron/preload.ts` | 暴露 `auth` API |
| `src/lib/db.ts` | 新增 `users` 表 + CRUD |
| `src/types/electron.d.ts` | 添加 `ElectronAuthAPI` 接口 |
| `src/types/index.ts` | 添加 `User` 类型 |
| `src/i18n/en.ts` | 登录相关英文文案 |
| `src/i18n/zh.ts` | 登录相关中文文案 |

## 数据库 Schema

```sql
-- 用户表（本地缓存）
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  email TEXT,
  display_name TEXT,
  tenant_id TEXT,
  org_id TEXT,
  roles_json TEXT DEFAULT '[]',
  permissions_json TEXT DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- settings 表新增 key
-- 'current_user_id': 当前登录用户 ID
```

## 响应拦截实现

### CDP 方案（优先）

通过 Chrome DevTools Protocol 直接拦截网络响应：

```typescript
const dbg = win.webContents.debugger;
dbg.attach('1.3');
await dbg.sendCommand('Network.enable');
dbg.on('message', async (_event, method, params) => {
  if (method === 'Network.responseReceived' && 
      params.response.url.includes('/api/v1/auth/callback')) {
    const body = await dbg.sendCommand('Network.getResponseBody', {
      requestId: params.requestId,
    });
    return JSON.parse(body.body);
  }
});
```

### 页面文本方案（Fallback）

读取浏览器渲染的 JSON 文本：

```typescript
const text = await win.webContents.executeJavaScript(
  'document.body.innerText || document.body.textContent'
);
return JSON.parse(text);
```

## 验收标准

- [ ] 应用启动时检查网络，无网络显示错误
- [ ] 无 Token 或 Token 无效时显示登录窗口
- [ ] 登录窗口内完成 Casdoor 认证
- [ ] 认证成功后自动关闭登录窗口
- [ ] Token 安全存储在 safeStorage
- [ ] 用户信息存储在本地 SQLite
- [ ] 主窗口显示当前用户信息
- [ ] Token 过期时自动刷新
- [ ] 刷新失败时重新显示登录窗口
- [ ] 登出功能正常工作
