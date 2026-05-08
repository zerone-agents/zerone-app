# File Edit in Preview Panel

**Date:** 2026-05-07
**Status:** Approved

## Summary

Add inline editing support for text files (Markdown, txt, code) in the existing PreviewPanel. Users switch between read-only preview and edit mode via a button toggle. Edits are saved directly to the original file on disk.

## User Flow

1. User opens file preview → default read-only mode (unchanged)
2. Click "Edit" button in header → switch to edit mode with CodeMirror 6 editor
3. Edit content → dirty indicator appears
4. Click "Save" → `POST /api/files/write` → save to disk → switch back to preview
5. Click "Cancel" → if dirty, confirm dialog → discard changes → switch back to preview

## Architecture

### New Components (inside PreviewPanel.tsx)

- **EditView** — CodeMirror 6 editor with syntax highlighting, line numbers, theme-aware
- **EditHeader** — Save/Cancel buttons + unsaved indicator (replaces preview header in edit mode)

### New API Routes

#### `POST /api/files/write`

```
Body: { path: string, content: string, baseDir?: string }
Response: { success: true }
```

Reuses existing `isPathSafe` + `isRootPath` security validation.

#### `GET /api/files/content`

```
Query: path, baseDir
Response: { content: string, language?: string }
```

Returns full file content without maxLines limit (unlike preview API). Only called in edit mode.

### State (PreviewPanel internal)

```typescript
const [editMode, setEditMode] = useState(false);
const [editContent, setEditContent] = useState("");
const [saving, setSaving] = useState(false);
const [dirty, setDirty] = useState(false);
```

No changes to `usePanel` context.

### Editor: CodeMirror 6

Dependencies:
- `@codemirror/view`, `@codemirror/state`, `@codemirror/language`
- `@codemirror/lang-markdown`, `@codemirror/lang-javascript`, `@codemirror/lang-css`
- `@codemirror/lang-html`, `@codemirror/lang-json`, `@codemirror/lang-python`
- `@codemirror/theme-one-dark`, `@codemirror/legacy-modes`

Configuration: line numbers, syntax highlighting (auto by file language), app theme sync (light/dark), 11px font matching SourceView.

### Header Layout

**Preview mode:** `[filename] [Source/Preview] [Edit] [Open] [Copy] [Close]`
**Edit mode:** `[filename] [dirty dot] [Save] [Cancel]`

### Edge Cases

- **Large files:** Full content loaded in edit mode (no line limit)
- **Unsaved confirm:** Cancel/dirty → confirm dialog
- **Save failure:** Keep editor content, show error, allow retry
- **File switch while editing:** Check dirty state first
- **Non-text files:** image/pdf/unsupported — no Edit button shown

### Supported File Types

All `type === 'text'` files: Markdown, MDX, txt, all code files matching `LANGUAGE_MAP`.

## File Size Budget

PreviewPanel.tsx currently 434 lines. Estimated +150 lines (EditView, EditHeader, state, handlers). Total ~584 lines — exceeds 500-line limit for business components.

**Mitigation:** Extract `EditView` into a separate component file `src/components/layout/panels/EditView.tsx` to keep PreviewPanel under 500 lines.
