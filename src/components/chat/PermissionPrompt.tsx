'use client';

import { useEffect, useRef } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import {
  Confirmation,
  ConfirmationTitle,
  ConfirmationRequest,
  ConfirmationAccepted,
  ConfirmationRejected,
  ConfirmationActions,
  ConfirmationAction,
} from '@/components/ai-elements/confirmation';
import { cn } from '@/lib/utils';
import type { ToolUIPart } from 'ai';
import type { PermissionRequestEvent } from '@/types';
import { AskUserQuestionUI } from './AskUserQuestionUI';
import { ExitPlanModeUI, ToolInputDisplay, type ToolUseInfo } from './PermissionSubComponents';

interface PermissionPromptProps {
  pendingPermission: PermissionRequestEvent | null;
  permissionResolved: 'allow' | 'deny' | null;
  onPermissionResponse: (decision: 'allow' | 'allow_session' | 'deny', updatedInput?: Record<string, unknown>, denyMessage?: string) => void;
  toolUses?: ToolUseInfo[];
  permissionProfile?: 'default' | 'full_access';
}

export function PermissionPrompt({
  pendingPermission,
  permissionResolved,
  onPermissionResponse,
  toolUses = [],
  permissionProfile,
}: PermissionPromptProps) {
  const { t } = useTranslation();

  const autoApprovedRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      permissionProfile === 'full_access' &&
      pendingPermission &&
      !permissionResolved &&
      autoApprovedRef.current !== pendingPermission.permissionRequestId
    ) {
      autoApprovedRef.current = pendingPermission.permissionRequestId;
      onPermissionResponse('allow');
    }
  }, [permissionProfile, pendingPermission, permissionResolved, onPermissionResponse]);

  if (permissionProfile === 'full_access') return null;

  if (!pendingPermission && !permissionResolved) return null;

  const isResolved = !!permissionResolved;

  const getConfirmationState = (): ToolUIPart['state'] => {
    if (permissionResolved) return 'approval-responded';
    if (pendingPermission) return 'approval-requested';
    return 'input-available';
  };

  const getApproval = () => {
    if (!pendingPermission && !permissionResolved) return undefined;
    if (permissionResolved === 'allow') {
      return { id: pendingPermission?.permissionRequestId || '', approved: true as const };
    }
    if (permissionResolved === 'deny') {
      return { id: pendingPermission?.permissionRequestId || '', approved: false as const };
    }
    return { id: pendingPermission?.permissionRequestId || '' };
  };

  return (
    <div className="mx-auto w-full max-w-3xl border-t border-border bg-background px-4 py-3 max-h-[50vh] overflow-y-auto">
      {pendingPermission?.toolName === 'ExitPlanMode' && !isResolved && (
        <ExitPlanModeUI
          toolInput={pendingPermission.toolInput as Record<string, unknown>}
          toolUses={toolUses}
          onApprove={() => onPermissionResponse('allow')}
          onDeny={() => onPermissionResponse('deny')}
          onDenyWithMessage={(msg) => onPermissionResponse('deny', undefined, msg)}
        />
      )}
      {pendingPermission?.toolName === 'ExitPlanMode' && permissionResolved === 'allow' && (
        <p className="py-1 text-xs text-status-success-foreground">{t('permission.planApproved')}</p>
      )}
      {pendingPermission?.toolName === 'ExitPlanMode' && permissionResolved === 'deny' && (
        <p className="py-1 text-xs text-status-error-foreground">{t('permission.planRejected')}</p>
      )}

      {pendingPermission?.toolName === 'AskUserQuestion' && !isResolved && (
        <AskUserQuestionUI
          toolInput={pendingPermission.toolInput as Record<string, unknown>}
          onSubmit={(decision, updatedInput) => onPermissionResponse(decision, updatedInput)}
          onDismiss={() => onPermissionResponse('deny')}
        />
      )}
      {pendingPermission?.toolName === 'AskUserQuestion' && isResolved && (
        <p className="py-1 text-xs text-status-success-foreground">{t('permission.answerSubmitted')}</p>
      )}

      {pendingPermission?.toolName !== 'AskUserQuestion' && pendingPermission?.toolName !== 'ExitPlanMode' && pendingPermission && !isResolved && (
        <Confirmation
          approval={getApproval()}
          state={getConfirmationState()}
        >
          <ConfirmationTitle>
            <span className="font-medium">{pendingPermission.toolName}</span>
            {pendingPermission.decisionReason && (
              <span className="text-muted-foreground ml-2">
                — {pendingPermission.decisionReason}
              </span>
            )}
          </ConfirmationTitle>

          {pendingPermission.description && (
            <p className="mt-1 text-sm text-muted-foreground">{pendingPermission.description}</p>
          )}

          {pendingPermission.pathOutside && (
            <div className="mb-2 flex items-center gap-2 rounded bg-status-warning-muted px-2 py-1 text-xs text-status-warning-foreground">
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>
              <span>
                {t('permission.pathOutsideWorkspace')}: <code className="font-mono">{pendingPermission.pathOutside.path}</code>
              </span>
            </div>
          )}

          <ToolInputDisplay input={pendingPermission.toolInput} />

          <ConfirmationRequest>
            <ConfirmationActions>
              <ConfirmationAction
                variant="outline"
                onClick={() => onPermissionResponse('deny')}
              >
                {t('permission.deny')}
              </ConfirmationAction>
              <ConfirmationAction
                variant="outline"
                onClick={() => onPermissionResponse('allow')}
              >
                {t('permission.allowOnce')}
              </ConfirmationAction>
              {pendingPermission.suggestions && pendingPermission.suggestions.length > 0 && (
                <ConfirmationAction
                  variant="default"
                  onClick={() => onPermissionResponse('allow_session')}
                >
                  {t('streaming.allowForSession')}
                </ConfirmationAction>
              )}
            </ConfirmationActions>
          </ConfirmationRequest>

          <ConfirmationAccepted>
            <p className="text-xs text-status-success-foreground">{t('streaming.allowed')}</p>
          </ConfirmationAccepted>

          <ConfirmationRejected>
            <p className="text-xs text-status-error-foreground">{t('streaming.denied')}</p>
          </ConfirmationRejected>
        </Confirmation>
      )}

      {pendingPermission?.toolName !== 'AskUserQuestion' && pendingPermission?.toolName !== 'ExitPlanMode' && isResolved && (
        <p className={cn(
          "py-1 text-xs",
          permissionResolved === 'allow' ? 'text-status-success-foreground' : 'text-status-error-foreground'
        )}>
          {permissionResolved === 'allow' ? t('streaming.allowed') : t('streaming.denied')}
        </p>
      )}
    </div>
  );
}
