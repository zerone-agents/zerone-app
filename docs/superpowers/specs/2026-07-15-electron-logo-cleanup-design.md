# Electron Logo and UI Brand Image Cleanup Design

## Goal

Replace the packaged desktop application icon with Electron's official logo and remove the retired Yi-One-derived brand artwork from the product UI. The UI will not display the Electron logo as a replacement.

## Source of Truth

Use the Electron icon bundled with the installed Electron runtime:

`node_modules/electron/dist/Electron.app/Contents/Resources/electron.icns`

This keeps the icon source aligned with the repository's Electron dependency and avoids downloading or redrawing third-party artwork.

## Packaged Application Icons

Generate the platform assets required by the existing electron-builder configuration from the bundled Electron icon:

- macOS: `build/icon.icns` and `build/icon.icon/`
- macOS dark Dock fallback: `build/icon-dark.icns` (same Electron artwork)
- Windows: `build/icon.ico`
- Linux/general PNG: `build/icon.png`
- macOS template tray: `build/icon-template.png`
- Windows tray: `build/icon-tray.png`

Keep `electron-builder.yml` platform icon wiring explicit. The tray and dark Dock assets are active runtime dependencies and must remain present.

## UI Cleanup

Delete the former brand artwork:

- `public/zerone.png`
- `public/Zerone.icns`
- `public/Zerone-dark.icns`
- `src/components/chat/ZeroneLogo.tsx`

Remove all UI image usages and their dedicated layout wrappers from:

- chat empty states
- empty message list
- settings About section
- any other retained source discovered by the final reference audit

Preserve the surrounding welcome copy, product name, version, update controls, and other functional content. Adjust spacing only where removal would leave an artificial logo-sized gap. Do not replace UI artwork with the Electron logo or another decorative placeholder.

## Reference and Asset Audit

After deletion, the tracked tree must contain no imports, URLs, filenames, alt text, comments, or packaging references to the removed Zerone/retired brand image assets. Product text using the name Zerone remains valid and is not part of this cleanup.

## Testing

Run:

- focused reference/asset audit
- `npm run lint:brand`
- `npm run lint:colors`
- `npm run lint`
- `npm run typecheck`
- `npm test`
- `npm run build`
- `npx playwright test --grep @smoke --workers=1`

Inspect generated icon formats for validity and confirm packaging configuration resolves every referenced icon asset.

## Delivery

Commit the implementation on `codex/update-oauth-domain`, push the branch, and update the existing Draft PR #25. Do not create a second pull request.
