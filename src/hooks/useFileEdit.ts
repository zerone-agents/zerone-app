'use client';

import { useState, useCallback, useRef } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { FileEditRefreshGuard } from '@/lib/file-edit-refresh';

interface UseFileEditOptions {
  filePath: string;
  workingDirectory?: string;
  secureMode?: boolean;
  sessionId?: string;
}

export type FileEditConflictKind = 'changed' | 'unavailable' | null;

interface UseFileEditReturn {
  editMode: boolean;
  editContent: string;
  editLoading: boolean;
  editSaving: boolean;
  dirty: boolean;
  conflictVersion: string | null | undefined;
  conflictKind: FileEditConflictKind;
  handleEnterEdit: () => Promise<void>;
  handleSave: () => Promise<void>;
  handleConflictOverwrite: () => Promise<void>;
  handleConflictReload: () => Promise<void>;
  handleExternalChange: () => Promise<void>;
  handleContentChange: (value: string) => void;
  resetEditState: () => void;
}

export function useFileEdit({ filePath, workingDirectory, secureMode = false, sessionId }: UseFileEditOptions): UseFileEditReturn {
  const { t } = useTranslation();
  const [editMode, setEditMode] = useState(false);
  const [editContent, setEditContent] = useState('');
  const editOriginalRef = useRef('');
  const editContentRef = useRef('');
  const editorGeneration = useRef(0);
  const saveInFlight = useRef(false);
  const externalSequence = useRef(0);
  const [editLoading, setEditLoading] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [conflictVersion, setConflictVersion] = useState<string | null | undefined>(undefined);
  const [conflictKind, setConflictKind] = useState<FileEditConflictKind>(null);
  const versionRef = useRef<string | undefined>(undefined);
  const largeEditApprovedRef = useRef(false);
  const loadGuard = useRef(new FileEditRefreshGuard());

  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  const fetchContent = useCallback(async (force: boolean, allowPrompt = true, isCurrent: () => boolean = () => true): Promise<{ content: string; version?: string }> => {
    if (secureMode) {
      if (!sessionId) throw new Error(t('preview.secureSourceUnavailable'));
      const query = new URLSearchParams({ session: sessionId, path: filePath });
      if (force) query.set('mode', 'edit');
      const res = await fetch(`/api/files/secure-preview?${query}`, { cache: 'no-store' });
      if (!isCurrent()) {
        await res.body?.cancel().catch(() => {});
        throw new DOMException('Preview changed', 'AbortError');
      }
      if ((res.status === 413 || (res.ok && res.headers.get('x-preview-status') === 'too-large')) && !force) {
        await res.body?.cancel().catch(() => {});
        if (!isCurrent() || filePathRef.current !== filePath || sessionIdRef.current !== sessionId) throw new DOMException('Preview changed', 'AbortError');
        if (allowPrompt && typeof window !== 'undefined' && window.confirm(t('preview.editForceConfirm'))) {
          largeEditApprovedRef.current = true;
          return fetchContent(true, allowPrompt, isCurrent);
        }
        if (allowPrompt) throw new DOMException('Editing cancelled', 'AbortError');
        throw new Error(t('preview.secureSourceTooLarge'));
      }
      const version = res.headers.get('x-file-version');
      if (!res.ok || !version || !/^[0-9a-f]{64}$/.test(version)) {
        await res.body?.cancel().catch(() => {});
        throw new Error(t('preview.secureSourceUnavailable'));
      }
      const bytes = await res.arrayBuffer();
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      if (content.includes('\0')) throw new Error(t('preview.secureSourceUnavailable'));
      return { content, version };
    }
    const res = await fetch(
      `/api/files/content?path=${encodeURIComponent(filePath)}${force ? '&force=true' : ''}${workingDirectory ? `&baseDir=${encodeURIComponent(workingDirectory)}` : ''}`
    );
    if (res.status === 413 && !force) {
      if (!isCurrent() || filePathRef.current !== filePath || sessionIdRef.current !== sessionId) throw new DOMException('Preview changed', 'AbortError');
      // Large file — ask the user before pulling the full content into the editor.
      if (allowPrompt && typeof window !== 'undefined' && window.confirm(t('preview.editForceConfirm'))) {
        largeEditApprovedRef.current = true;
        return fetchContent(true, allowPrompt, isCurrent);
      }
      const data = await res.json().catch(() => ({ error: 'File too large' }));
      throw new Error(data.error || 'File too large');
    }
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || 'Failed to load file');
    }
    const data = await res.json();
    return { content: data.content as string };
  }, [filePath, workingDirectory, t, secureMode, sessionId]);

  const handleEnterEdit = useCallback(async () => {
    setEditLoading(true);
    const targetPath = filePath;
    const targetSession = sessionId;
    const ticket = loadGuard.current.begin();
    const stale = () => targetPath !== filePathRef.current || targetSession !== sessionIdRef.current || !loadGuard.current.isCurrent(ticket);
    try {
      const result = await fetchContent(largeEditApprovedRef.current, true, () => !stale());
      // Race-condition guard: ignore stale response if filePath has changed
      if (stale()) throw new DOMException('Preview changed', 'AbortError');
      externalSequence.current++;
      versionRef.current = result.version;
      editContentRef.current = result.content;
      editOriginalRef.current = result.content;
      setEditContent(result.content);
      setDirty(false);
      setConflictVersion(undefined);
      setConflictKind(null);
      setEditMode(true);
    } catch (err) {
      if (stale()) throw new DOMException('Preview changed', 'AbortError');
      throw err;
    } finally {
      if (loadGuard.current.isCurrent(ticket)) setEditLoading(false);
    }
  }, [fetchContent, filePath, sessionId]);

  const saveWithVersion = useCallback(async (overrideVersion?: string) => {
    if (saveInFlight.current) return;
    if (secureMode && (!sessionId || !(overrideVersion || versionRef.current))) throw new Error(t('preview.secureSourceUnavailable'));
    saveInFlight.current = true;
    const generation = editorGeneration.current;
    const targetPath = filePath;
    const targetSession = sessionId;
    const savedContent = editContentRef.current;
    setEditSaving(true);
    try {
      const streamSave = secureMode && savedContent.length > 8 * 1024 * 1024;
      const streamQuery = streamSave ? new URLSearchParams({ stream: '1', session: sessionId!, path: filePath, version: overrideVersion || versionRef.current! }) : undefined;
      const res = await fetch(secureMode ? `/api/files/secure-preview-save${streamQuery ? `?${streamQuery}` : ''}` : '/api/files/write', {
        method: 'POST',
        headers: { 'Content-Type': streamSave ? 'application/octet-stream' : 'application/json' },
        body: streamSave ? new TextEncoder().encode(savedContent) : JSON.stringify(secureMode ? {
          session: sessionId,
          filePath,
          content: savedContent,
          version: overrideVersion || versionRef.current,
        } : {
          path: filePath,
          content: savedContent,
          baseDir: workingDirectory,
        }),
      });
      if (secureMode && res.status === 409) {
        const result = await res.json();
        if (generation === editorGeneration.current && targetPath === filePathRef.current && targetSession === sessionIdRef.current) {
          const current = result.currentVersion;
          const nextVersion = typeof current === 'string' && /^[0-9a-f]{64}$/.test(current) ? current : null;
          setConflictVersion(nextVersion);
          setConflictKind(nextVersion ? 'changed' : 'unavailable');
        }
        return;
      }
      if (secureMode && res.status === 413) throw new Error(t('preview.editSaveTooLarge'));
      if (secureMode && res.status === 429) throw new Error(t('preview.editSaveBusy'));
      if (secureMode && res.status === 422) throw new Error(t('preview.editSaveStreams'));
      if (secureMode && res.status === 507) throw new Error(t('preview.editSaveNoSpace'));
      if (!res.ok) {
        if (secureMode) throw new Error(t('preview.secureSaveFailed'));
        const data = await res.json();
        throw new Error(data.error || 'Failed to save file');
      }
      const result = secureMode ? await res.json() : undefined;
      if (secureMode && (!result || typeof result.version !== 'string' || !/^[0-9a-f]{64}$/.test(result.version))) throw new Error(t('preview.secureSourceUnavailable'));
      if (generation === editorGeneration.current && targetPath === filePathRef.current && targetSession === sessionIdRef.current) {
        externalSequence.current++;
        if (secureMode) versionRef.current = result.version;
        editOriginalRef.current = savedContent;
        setDirty(editContentRef.current !== savedContent);
        setConflictVersion(undefined);
        setConflictKind(null);
      }
    } catch (err) {
      throw err;
    } finally {
      saveInFlight.current = false;
      setEditSaving(false);
    }
  }, [filePath, workingDirectory, secureMode, sessionId, t]);

  const handleSave = useCallback(() => saveWithVersion(), [saveWithVersion]);
  const handleConflictOverwrite = useCallback(async () => {
    if (conflictKind !== 'changed') return;
    if (secureMode) {
      if (!conflictVersion) return;
      await saveWithVersion(conflictVersion);
      return;
    }
    await saveWithVersion();
  }, [conflictKind, conflictVersion, saveWithVersion, secureMode]);

  const handleExternalChange = useCallback(async () => {
    if (saveInFlight.current) return;
    const sequence = ++externalSequence.current;
    const generation = editorGeneration.current;
    const targetPath = filePath;
    const targetSession = sessionId;
    const current = () => sequence === externalSequence.current
      && generation === editorGeneration.current
      && targetPath === filePathRef.current
      && targetSession === sessionIdRef.current;
    try {
      const result = await fetchContent(largeEditApprovedRef.current, false, current);
      if (!current()) return;
      if (secureMode && result.version === versionRef.current) return;
      if (editContentRef.current !== editOriginalRef.current) {
        setConflictVersion(result.version ?? null);
        setConflictKind('changed');
        return;
      }
      versionRef.current = result.version;
      editOriginalRef.current = result.content;
      editContentRef.current = result.content;
      setEditContent(result.content);
      setDirty(false);
      setConflictVersion(undefined);
      setConflictKind(null);
    } catch {
      if (current()) {
        setConflictVersion(null);
        setConflictKind('unavailable');
      }
    }
  }, [secureMode, fetchContent, filePath, sessionId]);

  const handleContentChange = useCallback((value: string) => {
    loadGuard.current.invalidate();
    setEditLoading(false);
    editContentRef.current = value;
    setEditContent(value);
    setDirty(value !== editOriginalRef.current);
  }, []);

  const resetEditState = useCallback(() => {
    loadGuard.current.invalidate();
    editorGeneration.current++;
    externalSequence.current++;
    setEditLoading(false);
    setEditMode(false);
    editContentRef.current = '';
    editOriginalRef.current = '';
    versionRef.current = undefined;
    largeEditApprovedRef.current = false;
    setEditContent('');
    setDirty(false);
    setConflictVersion(undefined);
    setConflictKind(null);
  }, []);

  return {
    editMode,
    editContent,
    editLoading,
    editSaving,
    dirty,
    conflictVersion,
    conflictKind,
    handleEnterEdit,
    handleSave,
    handleConflictOverwrite,
    handleConflictReload: handleEnterEdit,
    handleExternalChange,
    handleContentChange,
    resetEditState,
  };
}
