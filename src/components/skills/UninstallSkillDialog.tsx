"use client";

import { useState, useEffect } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Warning, SpinnerGap } from "@/components/ui/icon";
import { useTranslation } from "@/hooks/useTranslation";

interface UninstallSkillDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  skillName: string;
  onConfirm: () => void;
}

export function UninstallSkillDialog({
  open,
  onOpenChange,
  skillName,
  onConfirm,
}: UninstallSkillDialogProps) {
  const { t } = useTranslation();
  const [agents, setAgents] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (open && skillName) {
      checkSkillUsage();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, skillName]);

  const checkSkillUsage = async () => {
    setChecking(true);
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(skillName)}`);
      if (res.ok) {
        const data = await res.json();
        setAgents(data.agents || []);
      }
    } catch {
      // ignore
    } finally {
      setChecking(false);
    }
  };

  const handleConfirm = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(skillName)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        onConfirm();
        onOpenChange(false);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("skills.uninstallSkill")}</DialogTitle>
          <DialogDescription>
            {t("skills.uninstallSkillDesc", { name: skillName })}
          </DialogDescription>
        </DialogHeader>

        {checking ? (
          <div className="flex items-center justify-center py-4">
            <SpinnerGap size={16} className="animate-spin text-muted-foreground" />
          </div>
        ) : agents.length > 0 ? (
          <div className="rounded-md bg-status-warning-muted p-3 space-y-2">
            <div className="flex items-center gap-2 text-status-warning-foreground">
              <Warning size={16} />
              <span className="text-sm font-medium">{t("skills.uninstallSkillWarning")}</span>
            </div>
            <div className="flex flex-wrap gap-1">
              {agents.map((agent) => (
                <span
                  key={agent}
                  className="px-2 py-0.5 text-xs bg-background rounded-md border"
                >
                  {agent}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>
            {t("common.cancel")}
          </Button>
          <Button variant="destructive" onClick={handleConfirm} disabled={loading || checking}>
            {loading ? (
              <>
                <SpinnerGap size={14} className="animate-spin mr-1.5" />
                {t("common.loading")}
              </>
            ) : (
              t("skills.uninstallSkillConfirm")
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
