'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';
import { fetchSkillMeta, installCloudSkill } from '@/lib/agent-activation';

export function RestoreDefaultSkill({ name, agentId, onRestored }: {
  name: string;
  agentId: string;
  onRestored: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [stage, setStage] = useState<'idle' | 'confirm' | 'busy' | 'failed' | 'conflict'>('idle');

  async function restore() {
    setStage('busy');
    try {
      const meta = await fetchSkillMeta(name);
      if (!meta || meta.name !== name) throw new Error('Skill unavailable');
      const install = await installCloudSkill(meta, { restoreAgentId: agentId });
      if (!install.ok) {
        setStage(install.status === 409 ? 'conflict' : 'failed');
        return;
      }
      const result = await fetch(`/api/agents/${encodeURIComponent(agentId)}/initialize-skills`, { method: 'POST' });
      if (!result.ok) throw new Error('Skill initialization failed');
      await onRestored();
    } catch {
      setStage('failed');
    }
  }

  return (
    <div className="flex items-center gap-2 rounded-lg border p-3 text-sm">
      <span className="flex-1 break-all">{stage === 'confirm' ? t('agents.skills.restoreConfirm', { name }) : name}</span>
      {stage === 'conflict' && <span role="alert" className="text-destructive">{t('agents.skills.restoreConflict')}</span>}
      {stage === 'failed' && <span role="alert" className="text-destructive">{t('agents.skills.restoreFailed')}</span>}
      {stage === 'confirm' ? (
        <>
          <Button size="sm" variant="ghost" onClick={() => setStage('idle')}>{t('common.cancel')}</Button>
          <Button size="sm" onClick={restore}>{t('common.confirm')}</Button>
        </>
      ) : (
        <Button size="sm" variant="outline" disabled={stage === 'busy'} onClick={() => setStage('confirm')}>
          {stage === 'busy' ? t('common.loading') : t('agents.skills.restore')}
        </Button>
      )}
    </div>
  );
}
