# Image Resize Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Resize large images to 1568px max long edge before sending to LLM, preventing base64 token overflow.

**Architecture:** New `src/lib/image-resize.ts` module uses `sharp` (already installed via Next.js) to check image dimensions and resize if needed. Called from `buildFinalPrompt()` in `agent-client.ts` — the single convergence point for all image paths (desktop chat + all bridges).

**Tech Stack:** sharp (existing transitive dep), node:test + node:assert/strict

---

### Task 1: Create image-resize module

**Files:**
- Create: `src/lib/image-resize.ts`

**Step 1: Write the implementation**

```typescript
// src/lib/image-resize.ts
import sharp from 'sharp';

const DEFAULT_MAX_LONG_EDGE = 1568;

interface ResizedImage {
  data: string;
  type: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
}

type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

function toMediaType(mime: string): ImageMediaType {
  if (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/gif' || mime === 'image/webp') return mime;
  return 'image/png';
}

export async function resizeImageBase64(
  base64: string,
  mimeType: string,
  maxLongEdge = DEFAULT_MAX_LONG_EDGE,
): Promise<ResizedImage> {
  try {
    const buffer = Buffer.from(base64, 'base64');
    const metadata = await sharp(buffer).metadata();
    const { width = 0, height = 0 } = metadata;

    const longEdge = Math.max(width, height);
    if (longEdge === 0 || longEdge <= maxLongEdge) {
      return { data: base64, type: toMediaType(mimeType) };
    }

    const mediaType = toMediaType(mimeType);
    const format: keyof sharp.FormatEnum = mediaType === 'image/jpeg' ? 'jpeg'
      : mediaType === 'image/webp' ? 'webp'
      : mediaType === 'image/gif' ? 'gif'
      : 'png';

    let pipeline = sharp(buffer).resize({
      width: maxLongEdge,
      height: maxLongEdge,
      fit: 'inside',
      withoutEnlargement: true,
    });

    if (format === 'jpeg') {
      pipeline = pipeline.jpeg({ quality: 85 });
    } else if (format === 'png') {
      pipeline = pipeline.png();
    } else if (format === 'webp') {
      pipeline = pipeline.webp({ quality: 85 });
    } else {
      pipeline = pipeline.png();
    }

    const resizedBuffer = await pipeline.toBuffer();
    return {
      data: resizedBuffer.toString('base64'),
      type: format === 'gif' ? 'image/png' : mediaType,
    };
  } catch (err) {
    console.warn('[image-resize] Failed to resize image, using original:', err instanceof Error ? err.message : err);
    return { data: base64, type: toMediaType(mimeType) };
  }
}
```

**Step 2: Verify module loads without errors**

Run: `node -e "import('./src/lib/image-resize.ts').then(m => console.log('exports:', Object.keys(m)))"` — will fail with TS, that's fine. Instead verify with:

Run: `npx tsc --noEmit src/lib/image-resize.ts 2>&1 | head -5`

Expected: Either clean or only path-alias related (OK for now, full typecheck later).

**Step 3: Commit**

```bash
git add src/lib/image-resize.ts
git commit -m "feat: add image-resize module with sharp-based resizing"
```

---

### Task 2: Write unit tests

**Files:**
- Create: `src/__tests__/unit/image-resize.test.ts`

**Step 1: Write the tests**

```typescript
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { resizeImageBase64 } from '../../lib/image-resize';

async function createTestImageBase64(
  width: number,
  height: number,
  format: 'png' | 'jpeg' | 'webp' = 'png',
  hasAlpha = false,
): Promise<string> {
  const channels = hasAlpha ? 4 : 3;
  const buffer = await sharp({
    create: { width, height, channels, background: { r: 128, g: 128, b: 128, alpha: hasAlpha ? 128 : 255 } },
  })
    [format]()
    .toBuffer();
  return buffer.toString('base64');
}

describe('resizeImageBase64', () => {
  it('does not resize small images', async () => {
    const data = await createTestImageBase64(100, 100);
    const result = await resizeImageBase64(data, 'image/png');
    assert.equal(result.data, data);
    assert.equal(result.type, 'image/png');
  });

  it('resizes large landscape image', async () => {
    const data = await createTestImageBase64(3000, 2000, 'jpeg');
    const result = await resizeImageBase64(data, 'image/jpeg');
    assert.notEqual(result.data, data);
    assert.equal(result.type, 'image/jpeg');
    const meta = await sharp(Buffer.from(result.data, 'base64')).metadata();
    assert.equal(meta.width, 1568);
    assert.equal(meta.height, 1045);
  });

  it('resizes large portrait image', async () => {
    const data = await createTestImageBase64(1500, 4000);
    const result = await resizeImageBase64(data, 'image/png');
    assert.notEqual(result.data, data);
    const meta = await sharp(Buffer.from(result.data, 'base64')).metadata();
    assert.equal(meta.width, 588);
    assert.equal(meta.height, 1568);
  });

  it('resizes square image to 1568x1568', async () => {
    const data = await createTestImageBase64(3000, 3000);
    const result = await resizeImageBase64(data, 'image/png');
    const meta = await sharp(Buffer.from(result.data, 'base64')).metadata();
    assert.equal(meta.width, 1568);
    assert.equal(meta.height, 1568);
  });

  it('preserves alpha channel as PNG', async () => {
    const data = await createTestImageBase64(2000, 2000, 'png', true);
    const result = await resizeImageBase64(data, 'image/png');
    const meta = await sharp(Buffer.from(result.data, 'base64')).metadata();
    assert.equal(meta.channels, 4);
  });

  it('falls back to original on invalid base64', async () => {
    const result = await resizeImageBase64('not-valid-base64!!!', 'image/png');
    assert.equal(result.data, 'not-valid-base64!!!');
    assert.equal(result.type, 'image/png');
  });

  it('maps unknown mime type to image/png', async () => {
    const data = await createTestImageBase64(100, 100);
    const result = await resizeImageBase64(data, 'image/bmp');
    assert.equal(result.type, 'image/png');
  });
});
```

**Step 2: Run tests**

Run: `npx tsx --test src/__tests__/unit/image-resize.test.ts`

Expected: All 7 tests PASS.

**Step 3: Commit**

```bash
git add src/__tests__/unit/image-resize.test.ts
git commit -m "test: add image-resize unit tests"
```

---

### Task 3: Integrate into buildFinalPrompt

**Files:**
- Modify: `src/lib/agent-client.ts:433-508`

**Step 1: Add import**

At line 27 (after `import os from 'os';`), add:

```typescript
import { resizeImageBase64 } from './image-resize';
```

**Step 2: Make buildFinalPrompt async and add resize loop**

Replace the function (lines 433-506) with async version. The key changes:

1. `function buildFinalPrompt(` → `async function buildFinalPrompt(`
2. The image loop at lines 487-496 becomes:

```typescript
for (const img of imageFiles) {
  const resized = await resizeImageBase64(img.data, img.type || 'image/png');
  contentBlocks.push({
    type: 'image',
    source: {
      type: 'base64',
      media_type: resized.type,
      data: resized.data,
    },
  });
}
```

3. Line 508: `const finalPrompt = buildFinalPrompt(!shouldResume);` → `const finalPrompt = await buildFinalPrompt(!shouldResume);`

The surrounding context is already async (inside `ReadableStream` constructor's async start), so `await` works.

**Step 3: Run typecheck**

Run: `npm run typecheck`

Expected: No errors.

**Step 4: Run all tests**

Run: `npm run test:unit`

Expected: All existing tests + new image-resize tests pass.

**Step 5: Commit**

```bash
git add src/lib/agent-client.ts
git commit -m "feat: integrate image resizing into buildFinalPrompt"
```

---

### Task 4: Final verification

**Step 1: Run full check**

Run: `npm run lint && npm run typecheck && npm run test`

Expected: All pass.

**Step 2: Manual smoke test (optional)**

1. Start dev server: `npm run dev`
2. Open chat, paste or upload a large screenshot (e.g., 4K resolution)
3. Check console for `[image-resize]` logs
4. Verify message sends successfully without token overflow error
