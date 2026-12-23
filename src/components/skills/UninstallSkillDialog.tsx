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
  const [target, setTarget] = useState<{ settingKey: string; agents: string[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const url = `/api/skills/${encodeURIComponent(skillName)}`;

  useEffect(() => {
    if (!open || !skillName) return;
    const controller = new AbortController();
    setTarget(null);
    setFailed(false);
    fetch(url, { signal: controller.signal })
      .then(async res => {
        if (!res.ok) throw new Error('Skill usage unavailable');
        const data = await res.json();
        if (!controller.signal.aborted) setTarget(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [open, skillName, url]);

  const handleConfirm = async () => {
    if (!target) return;
    setLoading(true);
    try {
      const res = await fetch(`${url}?settingKey=${encodeURIComponent(target.settingKey)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error('Skill uninstall failed');
      onConfirm();
      onOpenChange(false);
    } catch {
      setFailed(true);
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

        {failed ? (
          <p role="alert">{t('skills.uninstallFailed')}</p>
        ) : !target ? (
          <div className="flex items-center justify-center py-4">
            <SpinnerGap size={16} className="animate-spin text-muted-foreground" />
          </div>
        ) : target.agents.length > 0 ? (
          <div className="rounded-md bg-status-warning-muted p-3 space-y-2">
            <div className="flex items-center gap-2 text-status-warning-foreground">
              <Warning size={16} />
              <span className="text-sm font-medium">{t("skills.uninstallSkillWarning")}</span>
            </div>
            <div className="flex flex-wrap gap-1">
              {target.agents.map((agent) => (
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
          <Button variant="destructive" onClick={handleConfirm} disabled={loading || !target || failed}>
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
