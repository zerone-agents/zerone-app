"use client";

import { useState, useEffect, useCallback } from "react";
import { useTranslation } from "@/hooks/useTranslation";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SpinnerGap, Lightning, Plus, MagnifyingGlass, X, ArrowsClockwise } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

interface SkillItem {
  name: string;
  description: string;
  enabled: boolean;
}

interface AgentSkillsDialogProps {
  agentId: string;
  agentTitle: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSkillsChange?: () => void;
}

export function AgentSkillsDialog({
  agentId,
  agentTitle,
  open,
  onOpenChange,
  onSkillsChange,
}: AgentSkillsDialogProps) {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState<string | null>(null);
  const [showAddSkills, setShowAddSkills] = useState(false);
  const [availableSkills, setAvailableSkills] = useState<SkillItem[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [addingSkill, setAddingSkill] = useState<string | null>(null);

  const fetchSkills = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/skills`);
      if (res.ok) {
        const data = await res.json();
        setSkills(data.skills || []);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  const fetchAvailableSkills = useCallback(async () => {
    try {
      const res = await fetch("/api/skills?scope=global");
      if (res.ok) {
        const data = await res.json();
        const installedSkills = new Set(skills.map(s => s.name));
        const available = (data.skills || [])
          .filter((s: SkillItem) => !installedSkills.has(s.name))
          .map((s: SkillItem) => ({ ...s, enabled: false }));
        setAvailableSkills(available);
      }
    } catch {
      // ignore
    }
  }, [skills]);

  useEffect(() => {
    if (open) {
      fetchSkills();
    }
  }, [open, fetchSkills]);

  useEffect(() => {
    if (showAddSkills) {
      fetchAvailableSkills();
    }
  }, [showAddSkills, fetchAvailableSkills]);

  const handleToggle = async (skillName: string, enabled: boolean) => {
    setToggling(skillName);
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/skills`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skillName, enabled }),
      });
      if (res.ok) {
        setSkills(prev =>
          prev.map(s => (s.name === skillName ? { ...s, enabled } : s))
        );
        onSkillsChange?.();
      }
    } catch {
      // ignore
    } finally {
      setToggling(null);
    }
  };

  const handleAddSkill = async (skillName: string) => {
    setAddingSkill(skillName);
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/skills`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skillName, enabled: true }),
      });
      if (res.ok) {
        await fetchSkills();
        setAvailableSkills(prev => prev.filter(s => s.name !== skillName));
        onSkillsChange?.();
      }
    } catch {
      // ignore
    } finally {
      setAddingSkill(null);
    }
  };

  const filteredAvailable = availableSkills.filter(
    (s) =>
      s.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      s.description.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const enabledSkills = skills.filter(s => s.enabled);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-muted">
              <Lightning size={20} className="text-muted-foreground" />
            </div>
            <div>
              <div className="text-lg font-semibold">{agentTitle}</div>
              <div className="text-xs text-muted-foreground">ID: {agentId}</div>
            </div>
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-hidden flex flex-col">
          {/* Skills Count */}
          <div className="flex items-center justify-between mb-4">
            <span className="text-sm font-medium">
              {enabledSkills.length} skills
            </span>
            <div className="flex gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => fetchSkills()}
                className="h-8 w-8 p-0"
              >
                <span className="sr-only">Refresh</span>
                <ArrowsClockwise size={16} />
              </Button>
            </div>
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-8">
              <SpinnerGap className="size-5 animate-spin" />
            </div>
          ) : (
            <>
              {/* Enabled Skills List */}
              <div className="flex-1 overflow-y-auto space-y-2 mb-4">
                {skills.length === 0 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    {t("agents.skills.empty")}
                  </p>
                ) : (
                  skills.map(skill => (
                    <div
                      key={skill.name}
                      className={cn(
                        "flex items-center gap-3 rounded-lg border px-4 py-3",
                        skill.enabled ? "bg-card" : "bg-muted/50"
                      )}
                    >
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                        <Lightning size={16} className="text-muted-foreground" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className={cn(
                          "text-sm font-medium",
                          skill.enabled ? "text-foreground" : "text-muted-foreground"
                        )}>
                          {skill.name}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                          {skill.description}
                        </p>
                      </div>
                      <Switch
                        size="sm"
                        checked={skill.enabled}
                        disabled={toggling === skill.name}
                        onCheckedChange={(checked: boolean) =>
                          handleToggle(skill.name, checked)
                        }
                      />
                    </div>
                  ))
                )}
              </div>

              {/* Add Skills Section */}
              {showAddSkills ? (
                <div className="border rounded-lg p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">从已安装技能添加</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowAddSkills(false)}
                      className="h-8 w-8 p-0"
                    >
                      <X size={16} />
                    </Button>
                  </div>
                  
                  <div className="relative">
                    <MagnifyingGlass size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      placeholder="搜索技能..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="pl-7 h-8 text-sm"
                    />
                  </div>

                  <div className="max-h-48 overflow-y-auto space-y-2">
                    {filteredAvailable.length === 0 ? (
                      <p className="text-center text-sm text-muted-foreground py-4">
                        没有可用的技能
                      </p>
                    ) : (
                      filteredAvailable.map(skill => (
                        <div
                          key={skill.name}
                          className="flex items-center gap-3 rounded-lg border px-3 py-2"
                        >
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                            <Lightning size={16} className="text-muted-foreground" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium">{skill.name}</p>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                              {skill.description}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleAddSkill(skill.name)}
                            disabled={addingSkill === skill.name}
                          >
                            {addingSkill === skill.name ? (
                              <SpinnerGap size={14} className="animate-spin" />
                            ) : (
                              "添加"
                            )}
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <Button
                  variant="outline"
                  className="w-full gap-2"
                  onClick={() => setShowAddSkills(true)}
                >
                  <Plus size={16} />
                  从已安装技能添加
                </Button>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
