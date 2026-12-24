'use client';

import { useCallback } from 'react';
import { flushSync } from 'react-dom';
import type { PopoverItem, PopoverMode } from '@/types';
import { detectPopoverTrigger, resolveItemSelection, resolveActionCommand } from '@/lib/message-input-logic';

export interface UseSkillsPopoverReturn {
  insertItem: (item: PopoverItem) => void;
  handleInputChange: (val: string) => Promise<void>;
  handleInsertSlash: () => void;
}

export function useSkillsPopover(opts: {
  sessionId?: string;
  workingDirectory?: string;
  sdkInitMeta?: { tools?: unknown; skills?: unknown } | null;
  agentId?: string;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  inputValue: string;
  setInputValue: (value: string) => void;
  popoverMode: PopoverMode;
  popoverFilter: string;
  triggerPos: number | null;
  setPopoverMode: (mode: PopoverMode) => void;
  setPopoverFilter: (filter: string) => void;
  setPopoverItems: (items: PopoverItem[]) => void;
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>;
  setTriggerPos: (pos: number | null) => void;
  closePopover: () => void;
  setCliBadge: (badge: { id: string; name: string; type: 'skill' } | null) => void;
  onCompactTrigger: () => void;
  onUndoTrigger: () => void;
}): UseSkillsPopoverReturn {
  const {
    sessionId,
    workingDirectory,
    sdkInitMeta,
    agentId,
    textareaRef,
    inputValue,
    setInputValue,
    popoverMode,
    popoverFilter,
    triggerPos,
    setPopoverMode,
    setPopoverFilter,
    setPopoverItems,
    setSelectedIndex,
    setTriggerPos,
    closePopover,
    setCliBadge,
    onCompactTrigger,
    onUndoTrigger,
  } = opts;

  const fetchFiles = useCallback(async (filter: string) => {
    try {
      const params = new URLSearchParams();
      if (sessionId) params.set('session_id', sessionId);
      if (filter) params.set('q', filter);
      const res = await fetch(`/api/files?${params.toString()}`);
      if (!res.ok) return [];
      const data = await res.json();
      const tree = data.tree || [];
      const items: PopoverItem[] = [];
      function flattenTree(nodes: Array<{ name: string; path: string; type: string; children?: unknown[] }>) {
        for (const node of nodes) {
          items.push({ label: node.name, value: node.path });
          if (node.children) flattenTree(node.children as typeof nodes);
        }
      }
      flattenTree(tree);
      return items.slice(0, 20);
    } catch {
      return [];
    }
  }, [sessionId]);

  const fetchSkills = useCallback(async () => {
    let apiSkills: PopoverItem[] = [];
    try {
      const params = new URLSearchParams();
      if (workingDirectory) params.set('cwd', workingDirectory);
      if (sessionId) params.set('sessionId', sessionId);
      if (agentId) params.set('agent_id', agentId);

      const qs = params.toString();
      const res = await fetch(`/api/skills${qs ? `?${qs}` : ''}`);
      if (res.ok) {
        const data = await res.json();
        const skills = data.skills || [];
        apiSkills = skills.map((s: { name: string; description: string; source?: 'global' | 'project' | 'installed' | 'sdk'; kind?: string; installedSource?: string }) => ({
          label: s.name,
          value: `/${s.name}`,
          description: s.description || '',
          source: s.source,
        }));
      }
    } catch {
      // API not available
    }

    if (sdkInitMeta) {
      const rawSkills = sdkInitMeta.skills;
      const sdkSkillNames = new Set(
        Array.isArray(rawSkills) ? rawSkills.map(s => typeof s === 'string' ? s : (s as { name?: string })?.name).filter(Boolean) as string[] : []
      );

      const apiSkillNames = new Set(apiSkills.map(s => s.label));

      if (sdkSkillNames.size > 0) {
        apiSkills = apiSkills.filter(item => {
          if (item.source === 'sdk') return sdkSkillNames.has(item.label);
          return true;
        });
      }

      const existingNames = new Set(apiSkills.map(s => s.label));

      for (const skillName of sdkSkillNames) {
        if (!existingNames.has(skillName) && apiSkillNames.has(skillName)) {
          apiSkills.push({
            label: skillName,
            value: `/${skillName}`,
            description: `Skill: /${skillName}`,
          });
        }
      }
    }

    const compactItem: PopoverItem = {
      label: 'compact',
      value: '/compact',
      descriptionKey: 'compact.triggerDescription',
      source: 'installed',
      action: 'compact',
    };

    const undoItem: PopoverItem = {
      label: 'undo',
      value: '/undo',
      descriptionKey: 'undo.triggerDescription',
      source: 'installed',
      action: 'undo',
    };

    apiSkills = [compactItem, undoItem, ...apiSkills];

    return apiSkills;
  }, [sessionId, workingDirectory, sdkInitMeta, agentId]);

  const insertItem = useCallback((item: PopoverItem) => {
    const actionCommand = resolveActionCommand(item);
    if (actionCommand === 'compact') {
      closePopover();
      setInputValue('');
      onCompactTrigger();
      setTimeout(() => textareaRef.current?.focus(), 0);
      return;
    }

    if (actionCommand === 'undo') {
      closePopover();
      // Check the remaining draft, not the slash command that invokes undo.
      if (triggerPos !== null) {
        const remaining = inputValue.slice(0, triggerPos) + inputValue.slice(triggerPos + 1 + popoverFilter.length);
        flushSync(() => setInputValue(remaining));
      }
      onUndoTrigger();
      setTimeout(() => textareaRef.current?.focus(), 0);
      return;
    }

    if (triggerPos === null) return;

    const result = resolveItemSelection(item, popoverMode, triggerPos, inputValue, popoverFilter);

    if (result.action === 'insert_file_mention') {
      setInputValue(result.newInputValue!);
      closePopover();
      setTimeout(() => textareaRef.current?.focus(), 0);
      return;
    }

    if (result.action === 'set_badge') {
      const before = inputValue.slice(0, triggerPos);
      const after = inputValue.slice(triggerPos + popoverFilter.length + 1);
      setInputValue((before + after).trimStart());
      closePopover();
      setCliBadge({ id: item.value, name: item.label, type: 'skill' });
      setTimeout(() => textareaRef.current?.focus(), 0);
      return;
    }
  }, [triggerPos, popoverMode, closePopover, inputValue, popoverFilter, textareaRef, setInputValue, setCliBadge, onCompactTrigger, onUndoTrigger]);

  const handleInputChange = useCallback(async (val: string) => {
    setInputValue(val);

    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }

    const cursorPos = textarea.selectionStart;
    const trigger = detectPopoverTrigger(val, cursorPos);

    if (trigger) {
      setPopoverMode(trigger.mode!);
      setPopoverFilter(trigger.filter);
      setTriggerPos(trigger.triggerPos);
      setSelectedIndex(0);

      if (trigger.mode === 'file') {
        const items = await fetchFiles(trigger.filter);
        setPopoverItems(items);
      } else {
        const items = await fetchSkills();
        setPopoverItems(items);
      }
      return;
    }

    if (popoverMode) {
      closePopover();
    }
  }, [fetchFiles, fetchSkills, popoverMode, closePopover, textareaRef, setInputValue, setPopoverMode, setPopoverFilter, setTriggerPos, setSelectedIndex, setPopoverItems]);

  const handleInsertSlash = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const cursorPos = textarea.selectionStart;
    const before = inputValue.slice(0, cursorPos);
    const after = inputValue.slice(cursorPos);
    const newValue = before + '/' + after;
    const newCursorPos = cursorPos + 1;
    setInputValue(newValue);
    textarea.value = newValue;
    textarea.selectionStart = newCursorPos;
    textarea.selectionEnd = newCursorPos;
    textarea.focus();
    handleInputChange(newValue);
  }, [inputValue, handleInputChange, textareaRef, setInputValue]);

  return {
    insertItem,
    handleInputChange,
    handleInsertSlash,
  };
}
