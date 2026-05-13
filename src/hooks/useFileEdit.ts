'use client';

import { useState, useCallback, useRef } from 'react';

interface UseFileEditOptions {
  filePath: string;
  workingDirectory?: string;
}

interface UseFileEditReturn {
  editMode: boolean;
  editContent: string;
  editLoading: boolean;
  editSaving: boolean;
  dirty: boolean;
  handleEnterEdit: () => Promise<void>;
  handleSave: () => Promise<void>;
  handleContentChange: (value: string) => void;
  resetEditState: () => void;
}

export function useFileEdit({ filePath, workingDirectory }: UseFileEditOptions): UseFileEditReturn {
  const [editMode, setEditMode] = useState(false);
  const [editContent, setEditContent] = useState('');
  const [editOriginal, setEditOriginal] = useState('');
  const [editLoading, setEditLoading] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;

  const handleEnterEdit = useCallback(async () => {
    setEditLoading(true);
    const targetPath = filePath;
    try {
      const res = await fetch(
        `/api/files/content?path=${encodeURIComponent(targetPath)}${workingDirectory ? `&baseDir=${encodeURIComponent(workingDirectory)}` : ''}`
      );
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to load file');
      }
      const data = await res.json();
      // Race-condition guard: ignore stale response if filePath has changed
      if (targetPath !== filePathRef.current) return;
      setEditContent(data.content);
      setEditOriginal(data.content);
      setDirty(false);
      setEditMode(true);
    } catch (err) {
      throw err;
    } finally {
      setEditLoading(false);
    }
  }, [filePath, workingDirectory]);

  const handleSave = useCallback(async () => {
    setEditSaving(true);
    try {
      const res = await fetch('/api/files/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: filePath,
          content: editContent,
          baseDir: workingDirectory,
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to save file');
      }
      setEditOriginal(editContent);
      setDirty(false);
    } catch (err) {
      throw err;
    } finally {
      setEditSaving(false);
    }
  }, [filePath, workingDirectory, editContent]);

  const handleContentChange = useCallback((value: string) => {
    setEditContent(value);
    setDirty(value !== editOriginal);
  }, [editOriginal]);

  const resetEditState = useCallback(() => {
    setEditMode(false);
    setEditContent('');
    setDirty(false);
  }, []);

  return {
    editMode,
    editContent,
    editLoading,
    editSaving,
    dirty,
    handleEnterEdit,
    handleSave,
    handleContentChange,
    resetEditState,
  };
}
