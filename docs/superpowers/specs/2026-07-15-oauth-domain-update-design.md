# OAuth Domain Update Design

## Goal

Change Yi-One's default OAuth service domain from `https://oauth.yioneai.cn` to `https://oauth.zerone.life`.

## Scope

- Update the runtime default `AUTH_BACKEND_URL` fallback in `electron/config.ts`.
- Update `AUTH_BACKEND_URL` in `.env.example` so deployment guidance matches runtime behavior.
- Keep the existing `/auth/login`, `/auth/callback`, `/auth/userinfo`, `/auth/refresh`, and `/auth/logout` paths unchanged.
- Keep the tenant default and `yi-one://` callback protocol unchanged.

Explicit `AUTH_BACKEND_URL` environment values continue to override the runtime default.

## Verification

- Search the repository to confirm the old active OAuth domain no longer remains.
- Run the TypeScript type check.
