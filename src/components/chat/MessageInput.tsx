'use client';

import type { EditableDraft } from '@/types';
import { useCallback, useRef } from 'react';
import { Lightning } from "@/components/ui/icon";
import type { TranslationKey } from '@/i18n';
import { useTranslation } from '@/hooks/useTranslation';
import { useMessageInput, type UseMessageInputProps } from '@/hooks/useMessageInput';

import {
  PromptInput,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputTools,
  PromptInputButton,
} from '@/components/ai-elements/prompt-input';

import { SkillsPopover } from './SkillsPopover';
import { MessageQueue } from './MessageQueue';
import { ModelSelectorDropdown } from './ModelSelectorDropdown';
import { AgentSelectorDropdown } from './AgentSelectorDropdown';
import { EffortSelectorDropdown } from './EffortSelectorDropdown';
import { PermissionSelectorDropdown } from './PermissionSelectorDropdown';
import { ConversationSelectorSlot } from './ConversationSelectorSlot';
import { ContextUsageIndicator } from './ContextUsageIndicator';
import { DraftRecovery } from './DraftRecovery';
import { FileAwareSubmitButton, AttachFileButton, FolderButton, FileTreeAttachmentBridge, RestoreFilesBridge, FileAttachmentsCapsules, SkillBadge, DirectoryCapsule, type InputRestoreHandle, type RestoreInput } from './MessageInputParts';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

interface MessageInputProps extends UseMessageInputProps {
  recoveredDraft?: EditableDraft;
  onEditQueued?: (id: string) => void;
  restoreInputRef?: React.Ref<InputRestoreHandle>;
  onOpenFolder?: () => void;
  highlightFolder?: boolean;
  onFolderHighlightDismiss?: () => void;
  folderLocked?: boolean;
  attachFileDisabled?: boolean;
  permissionProfile?: 'default' | 'relaxed' | 'full_access';
  onPermissionChange?: (profile: 'default' | 'relaxed' | 'full_access') => void;
  configurationReady?: boolean;
}

export function MessageInput(props: MessageInputProps) {
  const { t } = useTranslation();
  const {
    onOpenFolder,
    highlightFolder,
    folderLocked,
    attachFileDisabled,
    permissionProfile,
    onPermissionChange,
    onAgentChange,
    sessionId,
  } = props;

  const {
    textareaRef,
    searchInputRef,
    inputValue,
    setInputValue,
    restoreDraft,
    showCompactConfirm,
    setShowCompactConfirm,
    executeCompact,
    handleSubmit,
    handleKeyDown,
    popover,
    skillsPopover,
    agents,
    resolveName,
    providerGroups,
    currentProviderIdValue,
    modelOptions,
    currentModelOption,
    usage,
    cliBadge,
    setCliBadge,
    removeCliBadge,
    currentModelValue,
    chatStatus,
    showEffortSelector,
    selectedEffort,
    setSelectedEffort,
    supportedEfforts,
  } = useMessageInput(props);
  const restoreInput = useCallback<RestoreInput>(({ text, skillName, skillSourceId }) => {
    setInputValue(text);
    if (skillName) setCliBadge({ id: `skill-${skillName}`, name: skillName, type: 'skill', skillSourceId });
    textareaRef.current?.focus();
  }, [setInputValue, setCliBadge, textareaRef]);
  const compactConfirmRef = useRef<HTMLButtonElement>(null);
  const configurationReady = props.configurationReady !== false;

  return (
    <div data-chat-composer className="relative z-50 bg-background/80 backdrop-blur-lg px-8 pt-1 pb-3">
      <div className="mx-auto">
        {props.queuedMessages && props.queuedMessages.length > 0 && (
          <MessageQueue
            queue={props.queuedMessages}
            onCancel={props.onCancelQueued ?? (() => {})}
            onSteer={props.onSteerQueued ?? (() => {})}
            onEdit={props.recoveredDraft ? undefined : props.onEditQueued}
            inline
          />
        )}
        <div className="relative">
          {/* Skills / File Popover */}
          <SkillsPopover
            popoverMode={popover.popoverMode}
            popoverRef={popover.popoverRef}
            filteredItems={popover.filteredItems}
            selectedIndex={popover.selectedIndex}
            popoverFilter={popover.popoverFilter}
            inputValue={inputValue}
            triggerPos={popover.triggerPos}
            searchInputRef={searchInputRef}
            onInsertItem={skillsPopover.insertItem}
            onSetSelectedIndex={popover.setSelectedIndex}
            onSetPopoverFilter={popover.setPopoverFilter}
            onSetInputValue={setInputValue}
            onClosePopover={popover.closePopover}
            onFocusTextarea={() => textareaRef.current?.focus()}
          />

          {/* PromptInput replaces the old input area */}
          <PromptInput
            onSubmit={handleSubmit}
            accept=""
            multiple
            inputGroupClassName={props.queuedMessages?.length ? 'rounded-t-none' : undefined}
          >
            {/* Bridge: listens for file tree "+" button events */}
            <FileTreeAttachmentBridge />
            <RestoreFilesBridge
              workingDirectory={props.workingDirectory}
              restoreInputRef={props.restoreInputRef}
              hasDraft={!!(props.loadingDraft || inputValue || cliBadge || props.recoveredDraft)}
              onRestore={restoreInput}
            />
            {!props.loadingDraft && props.recoveredDraft && (
              <DraftRecovery hasInput={!!inputValue || !!cliBadge} draft={props.recoveredDraft} sessionId={sessionId}
                workingDirectory={props.workingDirectory} restore={restoreDraft} />
            )}
            {/* Badge (Skill) */}
            {cliBadge && cliBadge.type === 'skill' && (
              <SkillBadge name={cliBadge.name} onRemove={removeCliBadge} />
            )}
            {/* File attachment capsules */}
            <FileAttachmentsCapsules />
            {!sessionId && <DirectoryCapsule workingDirectory={props.workingDirectory || ''} />}
            <PromptInputTextarea
              ref={textareaRef}
              placeholder={t('chat.inputPlaceholder')}
              value={inputValue}
              onChange={(e) => skillsPopover.handleInputChange(e.currentTarget.value)}
              onKeyDown={handleKeyDown}
              disabled={props.disabled}
              className="min-h-12"
            />
            <PromptInputFooter>
              <PromptInputTools>
                {/* Attach file button */}
                <AttachFileButton disabled={attachFileDisabled} />

                {/* Folder button */}
                {onOpenFolder && (
                  <div className="relative flex flex-col items-center">
                    <FolderButton
                      onClick={onOpenFolder}
                      showTooltip={!props.workingDirectory}
                      highlight={highlightFolder}
                      disabled={folderLocked}
                      disabledTooltip={folderLocked ? '工作空间已锁定' : undefined}
                    />
                    {highlightFolder && !folderLocked && (
                      <div
                        className="absolute top-full mt-1 flex flex-col items-center cursor-pointer z-10"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenFolder();
                        }}
                      >
                        <span className="block w-0 h-0 border-[5px] border-transparent border-b-foreground/90" />
                        <span className="rounded-md bg-foreground/90 px-2.5 py-1.5 text-[10px] text-background whitespace-nowrap shadow-md -mt-[1px]">
                          请选择项目目录以开始
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Slash command button */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <PromptInputButton onClick={skillsPopover.handleInsertSlash} disabled={props.disabled}
                      aria-label={t('composer.slashCommand')}>
                      <Lightning size={16} />
                    </PromptInputButton>
                  </TooltipTrigger>
                  <TooltipContent>
                    {t('composer.slashCommand' as TranslationKey)}
                  </TooltipContent>
                </Tooltip>

                <ConversationSelectorSlot ready={configurationReady} widthClassName="w-20">
                  <AgentSelectorDropdown
                    agents={agents}
                    currentAgentId={props.agentId ?? null}
                    onAgentChange={onAgentChange ?? (() => {})}
                    resolveName={resolveName}
                  />
                </ConversationSelectorSlot>

                {/* Model selector */}
                <ConversationSelectorSlot ready={configurationReady} widthClassName="w-24">
                  <ModelSelectorDropdown
                    currentModelValue={currentModelValue}
                    currentProviderIdValue={currentProviderIdValue}
                    providerGroups={providerGroups}
                    modelOptions={modelOptions}
                    onModelChange={props.onModelChange}
                    onProviderModelChange={props.onProviderModelChange}
                    selectedSelectionId={props.modelSelectionId}
                    cachedDisplayName={props.modelDisplayName}
                    onDisplayNameResolved={props.onModelDisplayNameResolved}
                    currentUsedTokens={usage.used}
                  />
                </ConversationSelectorSlot>

                {/* Effort selector — only visible when model supports effort */}
                <ConversationSelectorSlot ready={configurationReady} widthClassName="w-14">
                  {showEffortSelector ? (
                    <EffortSelectorDropdown
                      selectedEffort={selectedEffort}
                      onEffortChange={setSelectedEffort}
                      supportedEfforts={supportedEfforts!}
                    />
                  ) : null}
                </ConversationSelectorSlot>

              </PromptInputTools>

              {/* Permission selector — placed next to submit button */}
              {permissionProfile && onPermissionChange && (
                <ConversationSelectorSlot ready={configurationReady} widthClassName="w-20">
                  <PermissionSelectorDropdown
                    sessionId={sessionId}
                    permissionProfile={permissionProfile}
                    onPermissionChange={onPermissionChange}
                  />
                </ConversationSelectorSlot>
              )}

              <div className="ml-auto flex items-center gap-1">
              {props.modelName && props.messages && currentModelOption?.contextWindow && (
                <ContextUsageIndicator
                  messages={props.messages}
                  modelName={props.modelName}
                  snapshot={props.streamSnapshot}
                  contextWindow={currentModelOption.contextWindow}
                />
              )}
              <FileAwareSubmitButton
                status={chatStatus}
                onStop={props.onStop}
                disabled={props.disabled}
                inputValue={inputValue}
                hasBadge={!!cliBadge}
              />
            </div>
            </PromptInputFooter>
          </PromptInput>
        </div>
      </div>

      <AlertDialog open={showCompactConfirm} onOpenChange={setShowCompactConfirm}>
        <AlertDialogContent
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            requestAnimationFrame(() => compactConfirmRef.current?.focus());
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t('compact.confirmTitle' as Parameters<typeof t>[0])}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('compact.confirmDescription' as Parameters<typeof t>[0])}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction ref={compactConfirmRef} onClick={executeCompact}>
              {t('common.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
