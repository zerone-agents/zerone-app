# Theme Family Refresh Design

## Goal

Make the existing Anthropic palette the application default, retire the previous blue default palette, and add Slack-, Twitter-, and Discord-inspired theme families without changing the theme selector or light/dark mode architecture.

## Scope

- Replace `themes/default.json` with the current Anthropic palette under the `default` ID.
- Remove `themes/authropic.json`; `default` is the only representation of that palette.
- Add `themes/slack.json`, `themes/twitter.json`, and `themes/discord.json`.
- Preserve the existing GitHub theme and the current theme-family JSON schema.
- Migrate the retired persisted family ID `anthropic` to `default` in both the renderer preference path and Electron cache path.

## Theme Definitions

Every new JSON family will provide all required light and dark color tokens, sidebar tokens, chart tokens, and valid code/highlighting mappings. Orders will keep `default` first, GitHub next, then Slack, Twitter, and Discord. The visual direction is:

- **Default:** Anthropic's warm paper background and orange accent.
- **Slack:** warm gray canvas with aubergine primary and teal/green supporting colors.
- **Twitter:** cool white/light-gray canvas and the recognizable blue accent, with a navy dark mode.
- **Discord:** soft gray/violet light mode and Discord's dark slate/violet dark mode.

The themes are inspired by those products' visual identities; they do not add product integration, logos, or external assets.

## Compatibility and Data Flow

`ThemeFamilyProvider` will normalize any stored `anthropic` value to `default` before applying it to the document. It will persist that normalized value through the existing settings endpoint and Electron IPC cache write, so users are migrated once rather than continually falling back.

Electron's synchronous startup cache reader will apply the same normalization before the first renderer paint. Missing or invalid theme IDs continue to use `default` without being persisted as part of this change.

## Validation

- Extend loader coverage to verify the repository exposes `default`, `github`, `slack`, `twitter`, and `discord`, and no `anthropic` family.
- Add focused normalization tests for the retired `anthropic` identifier.
- Run the affected theme tests, typecheck, and the full test suite.
