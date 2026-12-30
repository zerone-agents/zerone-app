import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { streamChat } from '../../agent-client';
import {
  getDb,
  StreamGenerationStore,
  acquireSessionLock,
  renewSessionLock,
  releaseSessionLock,
  setSessionRuntimeStatus,
  updateSessionProvider,
  updateSessionProviderId,
  getSession,
  getSetting,
} from '../../db';
import { resolveProvider as resolveProviderUnified } from '../../provider-resolver';
import { consumeStream } from './consume-stream';
import type { ConversationResult, ProcessMessageOptions } from './types';
import { getStreamRegistry } from '../../stream-registry';
import { settleStreamGeneration } from '../../session-store/stream-settlement';
import { setPendingCollect,deletePendingCollect } from '../../pending-collects';

function resolveWorkingDirectory(...candidates: (string | undefined | null)[]): string {
  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) return dir;
  }
  return os.homedir();
}

export async function processMessage(options: ProcessMessageOptions): Promise<ConversationResult> {
  const { binding, text, callbacks, abortSignal, files } = options;
  const sessionId = binding.zeroneSessionId;

  const lockId = crypto.randomBytes(8).toString('hex');
  const lockAcquired = acquireSessionLock(sessionId, lockId, `bridge-${binding.channelType}`, 600);
  if (!lockAcquired) {
    return {
      responseText: '',
      hasError: true,
      errorMessage: 'Session is busy processing another request',
      permissionRequests: [],
      sdkSessionId: null,
    };
  }

  setSessionRuntimeStatus(sessionId, 'running');

  const renewalInterval = setInterval(() => {
    try { renewSessionLock(sessionId, lockId, 600); } catch { /* best effort */ }
  }, 60_000);

  try {
    const session = getSession(sessionId);

    let savedContent = text;
    if (files && files.length > 0) {
      const workDir = binding.workingDirectory || session?.working_directory || session?.workspace_directory || '';
      if (workDir) {
        try {
          const uploadDir = path.join(workDir, '.zerone-uploads');
          if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
          }
          const fileMeta = files.map((f) => {
            const safeName = path.basename(f.name).replace(/[^a-zA-Z0-9._-]/g, '_');
            const filePath = path.join(uploadDir, `${Date.now()}-${safeName}`);
            const buffer = Buffer.from(f.data, 'base64');
            fs.writeFileSync(filePath, buffer);
            f.filePath = filePath;
            return { id: f.id, name: f.name, type: f.type, size: buffer.length, filePath };
          });
          savedContent = `<!--files:${JSON.stringify(fileMeta)}-->${text}`;
        } catch (err) {
          console.warn('[conversation-engine] Failed to persist file attachments:', err instanceof Error ? err.message : err);
          savedContent = `[${files.length} image(s) attached] ${text}`;
        }
      } else {
        savedContent = `[${files.length} image(s) attached] ${text}`;
      }
    }

    const resolved = resolveProviderUnified({
      sessionProviderId: session?.provider_id || undefined,
      model: binding.model || undefined,
      sessionModel: session?.model || undefined,
    });
    const resolvedProvider = resolved.provider;

    const providerName = resolvedProvider?.name || '';
    if (providerName && providerName !== (session?.provider_name || '')) {
      updateSessionProvider(sessionId, providerName);
    }
    const actualProviderId = resolvedProvider?.id || '';
    if (actualProviderId && actualProviderId !== (session?.provider_id || '')) {
      updateSessionProviderId(sessionId, actualProviderId);
    }

    const effectiveModel = resolved.model || binding.model || session?.model || getSetting('default_model') || undefined;

    let permissionMode: string;
    switch (binding.mode) {
      case 'plan': permissionMode = 'plan'; break;
      case 'ask': permissionMode = 'default'; break;
      default: permissionMode = 'acceptEdits'; break;
    }

    const bypassPermissions = session?.permission_profile === 'full_access';

    const effectiveCwd = resolveWorkingDirectory(
      binding.workingDirectory,
      session?.working_directory,
      getSetting('bridge_default_work_dir'),
    );

    let removeAbortListener = () => {};
    const {collectorStream,generation}=getStreamRegistry().register(sessionId,(abortController,generationId)=>{
      const abort=()=>abortController.abort(abortSignal?.reason);
      if(abortSignal?.aborted) abort();
      else abortSignal?.addEventListener('abort',abort,{once:true});
      removeAbortListener=()=>abortSignal?.removeEventListener('abort',abort);
      return streamChat({
      prompt: savedContent,
      sessionId,
      generationId,
      model: effectiveModel,
      modelSelectionId: session?.model_selection_id || undefined,
      appendSystemPrompt: (() => {
        const prompt = session?.system_prompt || '';
        return prompt || undefined;
      })(),
      workingDirectory: effectiveCwd,
      abortController,
      permissionMode,
      provider: resolvedProvider,
      sessionProviderId: session?.provider_id || undefined,
      files,
      bypassPermissions,
      getPermissionProfile: () => (getSession(sessionId)?.permission_profile as 'default' | 'relaxed' | 'full_access') || 'default',
      agentId: session?.agent_id || undefined,
      onRuntimeStatusChange: (status: string) => {
        try { setSessionRuntimeStatus(sessionId, status); } catch { /* best effort */ }
      },
      });
    },{sdkSessionId:session?.sdk_session_id||'',lifecycle:new StreamGenerationStore(getDb()),originKind:'bridge'});
    const completion=(async()=>{
      const result=await consumeStream({stream:collectorStream,sessionId,callbacks});
      try {
        await settleStreamGeneration(sessionId,generation,result.hasError?result.errorMessage:undefined);
      } catch(error) {
        // Leave the durable journal pending; never acknowledge unproved persistence.
        return {...result,hasError:true,errorMessage:error instanceof Error?error.message:String(error),sdkSessionId:getSession(sessionId)?.sdk_session_id||null};
      }
      return {...result,sdkSessionId:getSession(sessionId)?.sdk_session_id||null};
    })();
    const pending=completion.then(()=>{});
    setPendingCollect(sessionId,pending);
    // Attach both handlers so a failed consumer cannot leave an unhandled promise.
    void pending.then(()=>deletePendingCollect(sessionId,pending),()=>deletePendingCollect(sessionId,pending));
    try {return await completion;} finally {removeAbortListener();}
  } finally {
    clearInterval(renewalInterval);
    releaseSessionLock(sessionId, lockId);
    setSessionRuntimeStatus(sessionId, 'idle');
  }
}
