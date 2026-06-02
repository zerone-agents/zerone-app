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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Input } from '@/components/ui/input';
import { MagnifyingGlass, SpinnerGap } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { fetchCloudSkills, resolveLocalizedField, type CloudSkillEntry } from '@/lib/skill-api';

interface SkillItem {
  name: string;
  description: string;
  enabled: boolean;
  source: 'cloud' | 'yione' | 'global';
}

interface AgentSkillDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: string;
  agentName: string;
  cloudSkills: string[];
  onSkillsChanged?: () => void;
}

type SkillCategory = 'expert' | 'community' | 'custom';

function getSkillCategory(type: string | undefined, source?: string): SkillCategory {
  if (type === 'expert') return 'expert';
  if (type === 'community') return 'community';
  if (source === 'yione') return 'community';
  return 'custom';
}

function SkillGroup({
  title,
  skills,
  onToggle,
}: {
  title: string;
  skills: SkillItem[];
  onToggle: (name: string, enabled: boolean) => void;
}) {
  if (skills.length === 0) return null;

  return (
    <div>
      <h3 className="text-sm font-medium text-foreground mb-2">{title}</h3>
      <div className="grid grid-cols-3 gap-3">
        {skills.map((skill) => (
          <div
            key={skill.name}
            className="flex items-center justify-between rounded-lg border p-3"
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="flex-1 min-w-0 mr-3">
              <p className="text-sm font-medium text-foreground truncate">{skill.name}</p>
              <p className="text-xs text-muted-foreground line-clamp-2">{skill.description}</p>
                </div>
              </TooltipTrigger>
              {skill.description && (
                <TooltipContent side="bottom" className="max-w-[240px] text-xs">
                  {skill.description}
                </TooltipContent>
              )}
            </Tooltip>
            <Switch
              checked={skill.enabled}
              onCheckedChange={(checked) => onToggle(skill.name, checked)}
              className="scale-90 origin-right"
            />
          </div>
        ))}
      </div>
    </div>
  );
}

export function AgentSkillDialog({
  open,
  onOpenChange,
  agentId,
  agentName,
  cloudSkills,
  onSkillsChanged,
}: AgentSkillDialogProps) {
  const { t, locale } = useTranslation();
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [cloudSkillsMap, setCloudSkillsMap] = useState<Map<string, CloudSkillEntry>>(new Map());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const fetchSkills = useCallback(async () => {
    if (!agentId) return;
    setLoading(true);
    setError(null);
    try {
      const query = cloudSkills.length > 0
        ? `?cloudSkills=${encodeURIComponent(cloudSkills.join(','))}`
        : '';
      const [res, cloudResult] = await Promise.all([
        fetch(`/api/agents/${encodeURIComponent(agentId)}/skills${query}`),
        fetchCloudSkills(),
      ]);
      if (!res.ok) {
        throw new Error('Failed to fetch skills');
      }
      const data = await res.json() as {
        cloudSkills: SkillItem[];
        localSkills: SkillItem[];
      };

      const { skills: cloudMap, error: cloudError } = cloudResult;
      // Deduplicate: local skills take precedence over cloud skills
      const skillMap = new Map<string, SkillItem>();
      for (const skill of data.cloudSkills) {
        skillMap.set(skill.name, skill);
      }
      for (const skill of data.localSkills) {
        skillMap.set(skill.name, skill);
      }
      const allSkills = Array.from(skillMap.values());
      const mergedSkills = allSkills.map((skill) => {
        const cloudMeta = cloudMap.get(skill.name);
        return {
          ...skill,
          description: cloudMeta ? resolveLocalizedField(cloudMeta.description, cloudMeta.descriptionEn, locale) : skill.description,
        };
      });

      setCloudSkillsMap(cloudMap);
      setSkills(mergedSkills);

      if (cloudError) {
        setError(cloudError);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agents.skills.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [agentId, cloudSkills, locale, t]);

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
      setError(err instanceof Error ? err.message : t('agents.skills.updateFailed'));
    }
  };

  const q = search.toLowerCase();
  const filtered = q
    ? skills.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q)
      )
    : skills;

  const expertSkills = filtered.filter(
    (s) => getSkillCategory(cloudSkillsMap.get(s.name)?.type, s.source) === 'expert'
  ).sort((a, b) => a.name.localeCompare(b.name));
  const communitySkills = filtered.filter(
    (s) => getSkillCategory(cloudSkillsMap.get(s.name)?.type, s.source) === 'community'
  ).sort((a, b) => a.name.localeCompare(b.name));
  const customSkills = filtered.filter(
    (s) => getSkillCategory(cloudSkillsMap.get(s.name)?.type, s.source) === 'custom'
  ).sort((a, b) => a.name.localeCompare(b.name));

  console.log('[AgentSkillDialog] category split:', {
    expert: expertSkills.map(s => `${s.name}(${cloudSkillsMap.get(s.name)?.type ?? 'no-type'},src=${s.source})`),
    community: communitySkills.map(s => `${s.name}(${cloudSkillsMap.get(s.name)?.type ?? 'no-type'},src=${s.source})`),
    custom: customSkills.map(s => `${s.name}(${cloudSkillsMap.get(s.name)?.type ?? 'no-type'},src=${s.source})`),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl flex flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t('agents.skills.title')} — {agentName}</DialogTitle>
          <DialogDescription>
            {t('agents.skills.subtitle', { name: agentName })}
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
          <>
          <div className="relative p-1 shrink-0">
            <MagnifyingGlass size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder={t('skills.searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-8 h-8 text-sm"
            />
          </div>
          <div className="space-y-4 min-h-0 max-h-[60vh] flex-1 overflow-y-auto pr-2">
            <SkillGroup
              title={t('skills.expertSkills')}
              skills={expertSkills}
              onToggle={toggleSkill}
            />
            <SkillGroup
              title={t('skills.communitySkills')}
              skills={communitySkills}
              onToggle={toggleSkill}
            />
            <SkillGroup
              title={t('skills.customSkills')}
              skills={customSkills}
              onToggle={toggleSkill}
            />

            {filtered.length === 0 && skills.length > 0 && (
              <p className="text-sm text-muted-foreground text-center py-4">
                {t('agents.skills.empty')}
              </p>
            )}
            {skills.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-4">
                {t('agents.skills.empty')}
              </p>
            )}
          </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
