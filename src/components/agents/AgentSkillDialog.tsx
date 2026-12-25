'use client';

import type { ResolvedSkill } from '@/lib/skill-resolver';
import { useState, useEffect, useCallback } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { RestoreDefaultSkill } from './RestoreDefaultSkill';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from '@/components/ui/tooltip';
import { Input } from '@/components/ui/input';
import { MagnifyingGlass, SpinnerGap } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { fetchCloudSkills, resolveLocalizedField, type CloudSkillEntry } from '@/lib/skill-api';

interface SkillItem {
  settingKey: string;
  isCloud: boolean;
  name: string;
  description: string;
  enabled: boolean;
  source: 'cloud' | 'zerone' | 'global';
  preference?: boolean;
  preferenceSource?: ResolvedSkill['preferenceSource'];
  version?: string;
  reason?: ResolvedSkill['reason'];
}

interface AgentSkillDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: string;
  agentName: string;
  onSkillsChanged?: () => void;
}

type SkillCategory = 'expert' | 'community' | 'custom';

function getSkillCategory(type: string | undefined, source?: string): SkillCategory {
  if (type === 'expert') return 'expert';
  if (type === 'community') return 'community';
  if (source === 'zerone' || source === 'cloud') return 'community';
  return 'custom';
}

function formatSkillVersion(version: string): string {
  return version.length > 16 ? version.slice(0, 8) : version;
}

function SkillGroup({
  title,
  skills,
  onToggle,
}: {
  title: string;
  skills: SkillItem[];
  onToggle: (name: string, enabled: boolean | null) => void;
}) {
  const { t } = useTranslation();
  if (skills.length === 0) return null;

  return (
    <TooltipProvider delayDuration={500}>
    <div>
      <h3 className="text-sm font-medium text-foreground mb-2">{title}</h3>
      <div className="grid grid-cols-3 gap-3">
        {skills.map((skill) => (
          <div
            key={skill.settingKey}
            className="flex items-center justify-between rounded-lg border p-3"
            onClick={() => skill.reason !== 'unconfirmed' && onToggle(skill.settingKey, !skill.enabled)}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="flex-1 min-w-0 mr-3 select-text cursor-default">
              <p className="text-sm font-medium text-foreground truncate">{skill.name}</p>
              <p className="text-xs text-muted-foreground line-clamp-2">{skill.description}</p>
              <p className="text-xs text-muted-foreground">
                {t(skill.isCloud ? 'agents.skills.cloudSource' : skill.source === 'global' ? 'agents.skills.globalSource' : 'agents.skills.zeroneSource')}
                {skill.version && (
                  <> · <span className="inline-block max-w-[10ch] truncate align-bottom" title={skill.version}>{formatSkillVersion(skill.version)}</span></>
                )}
                {skill.preferenceSource === 'legacy' && <> · {t('agents.skills.legacyPreference')}</>}
                {skill.reason && <> · {t(`agents.skills.${skill.reason}`)}</>}
              </p>
              {skill.preference !== undefined && (
                <button type="button" className="text-xs underline" onClick={event => {
                  event.stopPropagation();
                  onToggle(skill.settingKey, null);
                }}>{t('agents.skills.reset')}</button>
              )}
                </div>
              </TooltipTrigger>
              {skill.description && (
                <TooltipContent side="bottom" className="max-w-[240px] text-xs">
                  {skill.description}
                </TooltipContent>
              )}
            </Tooltip>
            <Switch
              disabled={skill.reason === 'unconfirmed'}
              checked={skill.reason !== 'unconfirmed' && skill.enabled}
              onCheckedChange={(checked) => onToggle(skill.settingKey, checked)}
              onClick={(e) => e.stopPropagation()}
              className="scale-90 origin-right"
            />
          </div>
        ))}
      </div>
    </div>
    </TooltipProvider>
  );
}

export function AgentSkillDialog({
  open,
  onOpenChange,
  agentId,
  agentName,
  onSkillsChanged,
}: AgentSkillDialogProps) {
  const { t, locale } = useTranslation();
  const [restorable, setRestorable] = useState<string[]>([]);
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
      const [res, cloudResult] = await Promise.all([
        fetch(`/api/agents/${encodeURIComponent(agentId)}/skills`),
        fetchCloudSkills().catch(() => ({ skills: new Map<string, CloudSkillEntry>(), error: true })),
      ]);
      if (!res.ok) {
        throw new Error('Failed to fetch skills');
      }
      const data = await res.json() as { skills: SkillItem[]; restorable?: string[]; incomplete?: boolean };
      setRestorable(data.restorable ?? []);
      const { skills: cloudMap, error: cloudError } = cloudResult;

      const mergedSkills = data.skills.map((skill) => {
        const fallback = skill.source === 'cloud' && (skill.reason === 'missing' || !skill.description)
          ? t('skills.cloudPlaceholder', { name: skill.name })
          : skill.description;
        const cloudMeta = skill.isCloud ? cloudMap.get(skill.name) : undefined;
        return {
          ...skill,
          description: cloudMeta ? resolveLocalizedField(cloudMeta.description, cloudMeta.descriptionEn, locale) : fallback,
        };
      });

      setCloudSkillsMap(cloudMap);
      setSkills(mergedSkills);

      if (data.incomplete) setError(t('agents.skills.incomplete'));
      else if (cloudError) setError(t('agents.skills.cloudUnavailable'));
    } catch {
      setSkills([]);
      setRestorable([]);
      setError(t('agents.skills.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [agentId, locale, t]);

  useEffect(() => {
    if (open) {
      void fetchSkills();
    }
  }, [open, fetchSkills]);

  const toggleSkill = async (skillName: string, enabled: boolean | null) => {
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/skills`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skillName, enabled, expected: skills.find(s => s.settingKey === skillName)?.preference ?? null }),
      });
      await fetchSkills();
      if (!res.ok) {
        setError(t('agents.skills.updateFailed'));
        return;
      }
      onSkillsChanged?.();
    } catch {
      setError(t('agents.skills.updateFailed'));
    }
  };

  const q = search.toLowerCase();
  const removed = restorable.filter(name => name.toLowerCase().includes(q));
  const filtered = q
    ? skills.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q)
      )
    : skills;

  const category = (skill: SkillItem) => getSkillCategory(
    skill.isCloud ? cloudSkillsMap.get(skill.name)?.type : undefined, skill.source,
  );
  const expertSkills = filtered.filter(s => category(s) === 'expert');
  const communitySkills = filtered.filter(s => category(s) === 'community');
  const customSkills = filtered.filter(s => category(s) === 'custom');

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

        {!loading && (!error || skills.length > 0 || restorable.length > 0) && (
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
            {removed.map(name => (
              <RestoreDefaultSkill
                key={name}
                name={name}
                agentId={agentId}
                onRestored={async () => {
                  await fetchSkills();
                  onSkillsChanged?.();
                }}
              />
            ))}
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

            {filtered.length === 0 && removed.length === 0 && (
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
