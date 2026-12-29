'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ArrowClockwise, SpinnerGap } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { confirmLegacyUpdate } from '@/lib/agent-activation';
import { updateAgentSkills, type SkillUpdateFailure } from '@/lib/remote-agents';
import type { RemoteAgent } from '@/types';

export function UpdateAgentSkills({ agent, onUpdated }: {
  agent: RemoteAgent;
  onUpdated: (agent: RemoteAgent) => void;
}) {
  const { t } = useTranslation();
  const [updating, setUpdating] = useState(false);
  const [failures, setFailures] = useState<SkillUpdateFailure[]>([]);

  async function update() {
    setUpdating(true);
    setFailures([]);
    try {
      const results = await updateAgentSkills(agent, confirmLegacyUpdate(t));
      if (results.length === 0) onUpdated(agent);
      else setFailures(results.filter(result => !result.cancelled));
    } finally {
      setUpdating(false);
    }
  }

  return (
    <div className="flex flex-1 min-w-0 flex-col gap-1">
      <Button
        variant="secondary"
        size="sm"
        className="gap-1.5 bg-accent text-accent-foreground shadow-none hover:bg-accent/80"
        disabled={updating}
        onClick={update}
      >
        {updating ? <SpinnerGap size={14} className="animate-spin" /> : <ArrowClockwise size={14} />}
        {t(updating ? 'agents.updatingSkills' : 'agents.updateSkills')}
      </Button>
      {failures.map(({ name, status }) => (
        <p key={name || 'batch-error'} role="alert" className="text-xs text-destructive break-all">
          {name ? `${name} — ` : ''}{t(status === 409 ? 'agents.skills.restoreConflict' : 'agents.skills.updateFailed')}
        </p>
      ))}
    </div>
  );
}
