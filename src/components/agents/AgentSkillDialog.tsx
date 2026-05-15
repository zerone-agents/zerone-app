'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { SpinnerGap } from '@/components/ui/icon';

interface SkillItem {
  name: string;
  description: string;
  enabled: boolean;
  source: 'cloud' | 'local';
}

interface AgentSkillDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: string;
  agentName: string;
  cloudSkills: string[];
  onSkillsChanged?: () => void;
}

export function AgentSkillDialog({
  open,
  onOpenChange,
  agentId,
  agentName,
  cloudSkills,
  onSkillsChanged,
}: AgentSkillDialogProps) {
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchSkills = useCallback(async () => {
    if (!agentId) return;
    setLoading(true);
    setError(null);
    try {
      const query = cloudSkills.length > 0
        ? `?cloudSkills=${encodeURIComponent(cloudSkills.join(','))}`
        : '';
      const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/skills${query}`);
      if (!res.ok) {
        throw new Error('Failed to fetch skills');
      }
      const data = await res.json() as {
        cloudSkills: SkillItem[];
        localSkills: SkillItem[];
      };
      setSkills([...data.cloudSkills, ...data.localSkills]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载技能失败');
    } finally {
      setLoading(false);
    }
  }, [agentId, cloudSkills]);

  useEffect(() => {
    if (open) {
      void fetchSkills();
    }
  }, [open, fetchSkills]);

  const toggleSkill = async (skillName: string, enabled: boolean) => {
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/skills`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skillName, enabled }),
      });
      if (!res.ok) {
        throw new Error('Failed to update skill');
      }
      setSkills((prev) =>
        prev.map((s) => (s.name === skillName ? { ...s, enabled } : s))
      );
      onSkillsChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新技能失败');
    }
  };

  const cloudSkillsList = skills.filter((s) => s.source === 'cloud');
  const localSkillsList = skills.filter((s) => s.source === 'local');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>技能配置 — {agentName}</DialogTitle>
          <DialogDescription>
            启用或禁用该智能体可使用的技能
          </DialogDescription>
        </DialogHeader>

        {loading && (
          <div className="flex items-center justify-center py-8">
            <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
          </div>
        )}

        {error && (
          <p className="text-sm text-destructive py-4">{error}</p>
        )}

        {!loading && !error && (
          <div className="space-y-4 max-h-[60vh] overflow-y-auto">
            {cloudSkillsList.length > 0 && (
              <div>
                <h3 className="text-sm font-medium text-foreground mb-2">云端技能</h3>
                <div className="space-y-2">
                  {cloudSkillsList.map((skill) => (
                    <div
                      key={skill.name}
                      className="flex items-center justify-between rounded-lg border p-3"
                    >
                      <div className="flex-1 min-w-0 mr-3">
                        <p className="text-sm font-medium text-foreground">{skill.name}</p>
                        <p className="text-xs text-muted-foreground truncate">{skill.description}</p>
                      </div>
                      <Switch
                        checked={skill.enabled}
                        onCheckedChange={(checked) => toggleSkill(skill.name, checked)}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {localSkillsList.length > 0 && (
              <div>
                <h3 className="text-sm font-medium text-foreground mb-2">本地技能</h3>
                <div className="space-y-2">
                  {localSkillsList.map((skill) => (
                    <div
                      key={skill.name}
                      className="flex items-center justify-between rounded-lg border p-3"
                    >
                      <div className="flex-1 min-w-0 mr-3">
                        <p className="text-sm font-medium text-foreground">{skill.name}</p>
                        <p className="text-xs text-muted-foreground truncate">{skill.description}</p>
                      </div>
                      <Switch
                        checked={skill.enabled}
                        onCheckedChange={(checked) => toggleSkill(skill.name, checked)}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {skills.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-4">
                暂无可用技能
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
