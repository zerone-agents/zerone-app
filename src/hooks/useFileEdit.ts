'use client';

import { useState, useCallback } from 'react';

interface UseFileEditOptions {
  filePath: string;
  workingDirectory?: string;
  onPreviewRefresh: () => void;
}

interface UseFileEditReturn {
  editMode: boolean;
  editContent: string;
  editLoading: boolean;
  editSaving: boolean;
  dirty: boolean;
  showUnsavedDialog: boolean;
  handleEnterEdit: () => Promise<void>;
  handleSave: () => Promise<void>;
  handleCancel: () => void;
  handleConfirmCancel: () => void;
  handleKeepEditing: () => void;
  handleContentChange: (value: string) => void;
  resetEditState: () => void;
  setShowUnsavedDialog: (show: boolean) => void;
}

export function useFileEdit({ filePath, workingDirectory, onPreviewRefresh }: UseFileEditOptions): UseFileEditReturn {
  const [editMode, setEditMode] = useState(false);
  const [editContent, setEditContent] = useState('');
  const [editOriginal, setEditOriginal] = useState('');
  const [editLoading, setEditLoading] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false);

  const handleEnterEdit = useCallback(async () => {
    setEditLoading(true);
    try {
      const res = await fetch(
        `/api/files/content?path=${encodeURIComponent(filePath)}${workingDirectory ? `&baseDir=${encodeURIComponent(workingDirectory)}` : ''}`
      );
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to load file');
      }
      const data = await res.json();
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
      setDirty(false);
      setEditMode(false);
      onPreviewRefresh();
    } catch (err) {
      throw err;
    } finally {
      setEditSaving(false);
    }
  }, [filePath, workingDirectory, editContent, onPreviewRefresh]);

  const handleCancel = useCallback(() => {
    if (dirty) {
      setShowUnsavedDialog(true);
    } else {
      setEditMode(false);
      setEditContent('');
    }
  }, [dirty]);

  const handleConfirmCancel = useCallback(() => {
    setShowUnsavedDialog(false);
    setEditMode(false);
    setEditContent('');
    setDirty(false);
  }, []);

  const handleKeepEditing = useCallback(() => {
    setShowUnsavedDialog(false);
  }, []);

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
    showUnsavedDialog,
    handleEnterEdit,
    handleSave,
    handleCancel,
    handleConfirmCancel,
    handleKeepEditing,
    handleContentChange,
    resetEditState,
    setShowUnsavedDialog,
  };
}
