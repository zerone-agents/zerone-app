# Zerone Clean-Slate Rebrand Design

## Goal

Treat the current working tree as a new Zerone codebase by removing Yi-One/YiOne/yione identifiers, deleting historical project artifacts, and adopting Zerone-only runtime and product identifiers without compatibility aliases or data migration.

## Naming Rules

- Replace product text `Yi-One` and `YiOne` with `Zerone`.
- Replace lowercase identifiers `yi-one` and `yione` with `zerone`.
- Replace uppercase identifiers `YIONE` with `ZERONE`.
- Rename matching files, exported symbols, internal variables, database fields, test fixtures, resource IDs, and asset references.
- Preserve normal English words that merely contain the same character sequence only if they are unrelated to the product identifier.

## Runtime Identity

- Electron product name: `Zerone`.
- Electron application ID: `com.zerone.app`.
- OAuth callback protocol: `zerone://` only.
- npm package name: `zerone`.
- Default data directory: `~/.zerone/`.
- Default database filename: `zerone.db`.
- Environment variables: `ZERONE_*` only.
- Browser storage keys: `zerone:*` only.
- Project and upload directories: `.zerone`, `.zerone-uploads`, `.zerone-media`, and `.zerone-images`.
- Database columns and indexes use `zerone_session_id` naming.
- No fallback reads, aliases, migration, or copying from Yi-One paths, keys, protocols, environment variables, or database names.

## Code and Asset Renames

- Rename `YiOneLogo` symbols and files to `ZeroneLogo`.
- Rename `yi-one.png` and matching brand assets to `zerone.png`, updating every import and public path.
- Rename provider keys, skill source labels, global singleton keys, temporary directory prefixes, log messages, comments, test data, and generated artifact names that use the old product identifier.
- Update installer, signing, packaging, release upload, updater, desktop entry, and protocol configuration to produce Zerone artifacts.

## External Address Mapping

- `github.com/yione/Yi-One` becomes `github.com/zerone-agent/zerone-app`.
- `www.yione.sh` becomes `agent-use.zerone.life` while retaining applicable path suffixes.
- `oauth.yioneai.cn` becomes `oauth.zerone.life`.
- `middle-ground.yioneai.cn` becomes `console.zerone.life`.
- `www.yioneai.cn` becomes `agent-use.zerone.life`.
- `cos.yioneai.cn` becomes `zerone-agent.oss-accelerate.aliyuncs.com`.
- Release upload and updater URLs use the Alibaba OSS acceleration host.

## Historical Artifact Cleanup

Delete project-history material rather than rebranding it:

- `CHANGELOG.md`.
- `docs/plans/`.
- `docs/superpowers/`.
- `docs/exec-plans/`.
- `docs/handover/`.
- Historical investigation and implementation-plan reports under `docs/`.
- The `资料/` reference archive, including copied third-party packages, old brand images, screenshots, and compressed archives.

Keep and rewrite current operational documentation such as `README*`, `AGENTS.md`, `CLAUDE.md`, `ARCHITECTURE.md`, active SDK documentation, product documentation, and research/reference documents that still describe the retained codebase.

## Validation

- Search filenames and file contents outside `.git`, dependencies, and generated output; no Yi-One/YiOne/yione/YIONE identifiers may remain.
- Confirm deleted historical directories and `资料/` are absent.
- Confirm renamed assets and code symbols resolve.
- Run lint, raw-color lint, type checking, the complete unit suite, production build, and UI smoke tests.
- Inspect the resulting diff for accidental changes to unrelated third-party names or ordinary language.

## Compatibility Policy

This is intentionally breaking. Existing Yi-One databases, settings, browser state, environment variables, callback URLs, installed application identity, updater metadata, and project-local directories are not supported or migrated. Git commit history remains unchanged for now.
