"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "@/hooks/useTranslation";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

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
}

export function AgentSkillsDialog({
  agentId,
  agentTitle,
  open,
  onOpenChange,
}: AgentSkillsDialogProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState<string | null>(null);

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

  useEffect(() => {
    if (open) {
      fetchSkills();
    }
  }, [open, fetchSkills]);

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
      }
    } catch {
      // ignore
    } finally {
      setToggling(null);
    }
  };

  const handleStartChat = () => {
    onOpenChange(false);
    router.push(`/chat?agent=${encodeURIComponent(agentId)}`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("agents.skills.title")}</DialogTitle>
          <DialogDescription>
            {t("agents.skills.subtitle", { name: agentTitle })}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[50vh] overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <Spinner className="size-5" />
            </div>
          ) : skills.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("agents.skills.empty")}
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {skills.map(skill => (
                <div
                  key={skill.name}
                  className="flex items-center gap-3 rounded-lg border px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">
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
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end pt-2">
          <Button onClick={handleStartChat}>
            {t("agents.skills.startChat")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
