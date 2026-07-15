# Remove Feishu Document Links Design

## Goal

Remove the three tenant-specific Feishu URLs from the About settings page while preserving their visible entries as inactive placeholders.

## Scope

- Keep the official website entry as an active external link to `https://agent-use.zerone.life/`.
- Keep the documentation, service agreement, and privacy policy labels, icons, ordering, spacing, and borders.
- Remove all three `zcnndghl2ytk.feishu.cn` URLs from active code.
- Render those three entries as static rows without `href`, click handlers, keyboard actions, or external navigation.
- Do not change translations or unrelated Feishu integration code.

## Verification

- Confirm `zcnndghl2ytk.feishu.cn` no longer appears in active code.
- Confirm the official website remains an external link and the other three entries are static.
- Run the complete test suite.
