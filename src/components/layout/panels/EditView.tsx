'use client';

import { useEffect, useRef, useCallback } from 'react';
import { Decoration, EditorView, keymap, type DecorationSet } from '@codemirror/view';
import { EditorState, StateEffect, StateField, type Extension } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { javascript } from '@codemirror/lang-javascript';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { json } from '@codemirror/lang-json';
import { python } from '@codemirror/lang-python';
import { oneDark } from '@codemirror/theme-one-dark';
import { defaultKeymap } from '@codemirror/commands';
import { lineNumbers } from '@codemirror/view';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';

const LANG_MAP: Record<string, () => Extension> = {
  typescript: javascript,
  javascript: javascript,
  python: python,
  css: css,
  scss: css,
  less: css,
  html: html,
  markdown: markdown,
  json: json,
};

interface EditViewProps {
  content: string;
  language?: string;
  isDark: boolean;
  onChange: (value: string) => void;
  onSave?: () => void;
  searchRanges?: Array<{ from: number; to: number }>;
  activeSearchIndex?: number;
  readOnly?: boolean;
}

const setSearchDecorations = StateEffect.define<Array<{ from: number; to: number; active: boolean }>>();
const searchDecorationField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    value = value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setSearchDecorations)) {
        return Decoration.set(effect.value.flatMap((range) => {
          const marks = [
            Decoration.mark({ class: range.active ? 'cm-searchMatch cm-searchMatch-selected' : 'cm-searchMatch' })
              .range(range.from, range.to),
          ];
          if (range.active) {
            marks.push(Decoration.line({ class: 'cm-searchLine' }).range(transaction.state.doc.lineAt(range.from).from));
          }
          return marks;
        }), true);
      }
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function EditView({ content, language, isDark, onChange, onSave, searchRanges = [], activeSearchIndex = 0, readOnly = false }: EditViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  /* Programmatic prop→document syncs are not user edits: CodeMirror normalizes
   * CRLF to LF, so without this guard merely opening a CRLF file would emit an
   * onChange and mark the clean file dirty. */
  const syncingContentRef = useRef(false);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  const getExtensions = useCallback(() => {
    const ext: Extension[] = [
      EditorView.lineWrapping,
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
      keymap.of(defaultKeymap),
      keymap.of([
        {
          key: 'Mod-s',
          run: () => {
            onSaveRef.current?.();
            return true;
          },
        },
      ]),
      lineNumbers(),
      syntaxHighlighting(defaultHighlightStyle),
      searchDecorationField,
      EditorView.theme({
        '&': { fontSize: '12px', height: '100%' },
        '.cm-scroller': { overflow: 'auto' },
        '.cm-content': { fontFamily: 'monospace' },
        '.cm-gutters': { fontSize: '12px', fontFamily: 'monospace' },
        '.cm-searchMatch': {
          backgroundColor: 'color-mix(in oklch, var(--primary) 22%, transparent)',
          borderRadius: '2px',
        },
        '.cm-searchMatch-selected': {
          backgroundColor: 'color-mix(in oklch, var(--primary) 42%, transparent)',
          outline: '1px solid color-mix(in oklch, var(--primary) 60%, transparent)',
        },
        '.cm-searchLine': {
          backgroundColor: 'color-mix(in oklch, var(--primary) 7%, transparent)',
        },
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !syncingContentRef.current) {
          onChangeRef.current(update.state.doc.toString());
        }
      }),
    ];

    if (isDark) {
      ext.push(oneDark);
    }

    const langExt = language && LANG_MAP[language];
    if (langExt) {
      ext.push(langExt());
    }

    return ext;
  }, [isDark, language, readOnly]);

  useEffect(() => {
    if (!containerRef.current) return;

    const state = EditorState.create({
      doc: content,
      extensions: getExtensions(),
    });

    const view = new EditorView({
      state,
      parent: containerRef.current,
    });

    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  // Only create editor once on mount. Props changes are handled below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    if (currentDoc !== content) {
      syncingContentRef.current = true;
      try {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: content },
        });
      } finally {
        syncingContentRef.current = false;
      }
    }
  }, [content]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const safeRanges = searchRanges.filter((range) => range.from >= 0 && range.to <= view.state.doc.length && range.to > range.from);
    const active = safeRanges[activeSearchIndex];
    view.dispatch({
      effects: setSearchDecorations.of(safeRanges.map((range, index) => ({ ...range, active: index === activeSearchIndex }))),
      selection: active ? { anchor: active.from, head: active.to } : undefined,
      scrollIntoView: Boolean(active),
    });
  }, [searchRanges, activeSearchIndex]);

  return <div ref={containerRef} className="h-full w-full overflow-auto" />;
}
