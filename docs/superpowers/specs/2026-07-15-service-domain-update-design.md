# Service Domain Update Design

## Goal

Move the default Agents API and official website links from the remaining YiOne domains to their Zerone replacements.

## Scope

- Change the default Agents API from `https://middle-ground.yioneai.cn` to `https://console.zerone.life` in `electron/config.ts`.
- Change the settings-page official website from `https://www.yioneai.cn/` to `https://agent-use.zerone.life/` in `src/components/settings/AboutSection.tsx`.
- Preserve the `AGENTS_API_URL` environment override.
- Store the Agents API default without a trailing slash because callers append paths beginning with `/`.
- Keep OAuth, CDN, API paths, synchronization behavior, and historical documents unchanged.

## Verification

- Confirm the two replaced domains no longer appear in active code.
- Confirm the replacement domains appear at the intended call sites.
- Run the complete test suite.
