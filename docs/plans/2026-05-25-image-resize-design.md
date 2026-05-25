# Image Resize Design — LLM Base64 Input Optimization

**Date:** 2026-05-25
**Status:** Approved

## Problem

Large images (screenshots, photos) produce oversized base64 payloads that exceed LLM context window limits. Currently no resizing or compression exists — raw base64 is sent directly to the API.

## Solution

Resize images to a max long edge of **1568px** (Claude Vision recommendation, ~85 tokens/image) using `sharp`, which is already installed as a Next.js transitive dependency and included in the Electron build via `standalone/node_modules/` + `asarUnpack`.

### Why sharp?

- Already in `node_modules` (Next.js depends on it)
- Already packaged in Electron build (no extra build steps needed)
- Supports all formats: JPEG, PNG, GIF, WebP
- Zero new dependencies

### Architecture

All image paths converge at `agent-client.ts` `buildFinalPrompt()`. This is the single interception point:

```
Desktop Chat ──┐
Telegram ──────┤
Discord ───────┤  → FileAttachment.data (raw base64)
QQ ────────────┤
WeChat ────────┘
        │
        ▼
agent-client.ts buildFinalPrompt()
        │
        ├─ resizeImageBase64(data, type, 1568)
        │   ├─ sharp(metadata) → read dimensions (no decode)
        │   ├─ longEdge <= 1568 → return original
        │   └─ longEdge > 1568 → sharp.resize() → new base64
        │
        ▼
Claude vision content blocks (resized base64)
```

## Changes

### New file: `src/lib/image-resize.ts`

- `resizeImageBase64(base64, mimeType, maxLongEdge = 1568)` → `{ data, type }`
- Uses `sharp(Buffer.from(base64, 'base64')).metadata()` for dimension check
- Equal-aspect resize via `sharp.resize({ width, height, fit: 'inside', withoutEnlargement: true })`
- Format handling: JPEG/PNG keep format, GIF/WebP convert to PNG
- Error fallback: any failure returns original image unchanged (warn log)
- ~80 lines

### Modified: `src/lib/agent-client.ts`

- `buildFinalPrompt()` (line 433): make async
- Image loop (line 487): call `await resizeImageBase64(img.data, img.type)` before constructing content block
- Replace `img.data` with resized `data`, update `media_type` if format changed
- Upstream call site (line 508) already in async context — minimal ripple

### No changes to

- `dataUrlToFileAttachment()` / `file-utils.ts`
- Bridge adapters (Telegram/Discord/QQ/WeChat)
- `conversation-engine.ts`
- `/api/chat/route.ts`
- Electron build config (sharp already packaged)

## Testing

New `src/__tests__/unit/image-resize.test.ts` using `node:test`:

- Small image (< 1568 long edge) → no resize, original returned
- Large landscape → resized to 1568 wide
- Large portrait → resized to 1568 tall
- Square image → resized to 1568×1568
- Invalid base64 → graceful fallback, original returned
- Unsupported format → graceful fallback

## Error Handling

- Compression failure → return original image, log warning
- Never block chat flow due to resize errors
