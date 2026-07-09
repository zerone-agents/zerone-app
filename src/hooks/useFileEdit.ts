'use client';

import { useState, useCallback, useRef } from 'react';
import { useTranslation } from '@/hooks/useTranslation';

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
  const { t } = useTranslation();
  const [editMode, setEditMode] = useState(false);
  const [editContent, setEditContent] = useState('');
  const [editOriginal, setEditOriginal] = useState('');
  const [editLoading, setEditLoading] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;

  const fetchContent = useCallback(async (force: boolean): Promise<string> => {
    const res = await fetch(
      `/api/files/content?path=${encodeURIComponent(filePath)}${force ? '&force=true' : ''}${workingDirectory ? `&baseDir=${encodeURIComponent(workingDirectory)}` : ''}`
    );
    if (res.status === 413 && !force) {
      // Large file — ask the user before pulling the full content into the editor.
      if (typeof window !== 'undefined' && window.confirm(t('preview.editForceConfirm'))) {
        return fetchContent(true);
      }
      const data = await res.json().catch(() => ({ error: 'File too large' }));
      throw new Error(data.error || 'File too large');
    }
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || 'Failed to load file');
    }
    const data = await res.json();
    return data.content as string;
  }, [filePath, workingDirectory, t]);

  const handleEnterEdit = useCallback(async () => {
    setEditLoading(true);
    const targetPath = filePath;
    try {
      const content = await fetchContent(false);
      // Race-condition guard: ignore stale response if filePath has changed
      if (targetPath !== filePathRef.current) return;
      setEditContent(content);
      setEditOriginal(content);
      setDirty(false);
      setEditMode(true);
    } catch (err) {
      throw err;
    } finally {
      setEditLoading(false);
    }
  }, [fetchContent, filePath]);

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
