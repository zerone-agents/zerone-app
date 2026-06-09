'use client';

import { useEffect, useRef, useCallback } from 'react';
import { EditorView, keymap } from '@codemirror/view';
import { EditorState, type Extension } from '@codemirror/state';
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
}

export function EditView({ content, language, isDark, onChange, onSave }: EditViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  const getExtensions = useCallback(() => {
    const ext: Extension[] = [
      EditorView.lineWrapping,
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
      EditorView.theme({
        '&': { fontSize: '14px', height: '100%' },
        '.cm-scroller': { overflow: 'auto' },
        '.cm-content': { fontFamily: 'monospace' },
        '.cm-gutters': { fontSize: '14px', fontFamily: 'monospace' },
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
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
  }, [isDark, language]);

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
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: content },
      });
    }
  }, [content]);

  return <div ref={containerRef} className="h-full w-full overflow-auto" />;
}
