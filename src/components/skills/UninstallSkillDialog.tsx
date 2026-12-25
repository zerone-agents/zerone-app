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
import { isSkillUninstallPreview, skillUninstallUrl, type SkillUninstallPreview } from "@/lib/skill-uninstall";

interface UninstallSkillDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  skillName: string;
  targetId?: string;
  onConfirm: () => void;
}

export function UninstallSkillDialog({
  open,
  onOpenChange,
  skillName,
  targetId,
  onConfirm,
}: UninstallSkillDialogProps) {
  const { t } = useTranslation();
  const [target, setTarget] = useState<SkillUninstallPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<"skills.uninstallFailed" | "skills.selectInstallation" | "skills.trashFailed" | null>(null);
  const [failureDirectory, setFailureDirectory] = useState<string | null>(null);
  const url = skillUninstallUrl(skillName, targetId);

  useEffect(() => {
    if (!open || !skillName) return;
    const controller = new AbortController();
    setTarget(null);
    setFailure(null);
    setFailureDirectory(null);
    fetch(url, { signal: controller.signal })
      .then(async res => {
        if (res.status === 409) {
          if (!controller.signal.aborted) setFailure("skills.selectInstallation");
          return;
        }
        if (!res.ok) throw new Error('Skill usage unavailable');
        const data: unknown = await res.json();
        if (!isSkillUninstallPreview(data) || (targetId && data.targetId !== targetId)) {
          throw new Error("Invalid uninstall preview");
        }
        if (!controller.signal.aborted) setTarget(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailure("skills.uninstallFailed");
      });
    return () => controller.abort();
  }, [open, skillName, url, targetId]);

  const handleConfirm = async () => {
    if (!target) return;
    setLoading(true);
    try {
      const res = await fetch(skillUninstallUrl(skillName, target.targetId), {
        method: "DELETE",
      });
      if (!res.ok) {
        let payload: { code?: string; directory?: string } = {};
        try { payload = await res.json() as typeof payload; } catch { /* ignore */ }
        if (res.status === 503 && (payload.code === 'TRASH_UNAVAILABLE' || payload.code === 'TRASH_FAILED')) {
          setFailureDirectory(payload.directory || target.directory);
          setFailure("skills.trashFailed");
          return;
        }
        throw new Error('Skill uninstall failed');
      }
      onConfirm();
      onOpenChange(false);
    } catch {
      setFailure("skills.uninstallFailed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t(target && !target.managed && target.kind !== 'managed'
              ? "skills.uninstallTrashTitle"
              : "skills.uninstallSkill")}
          </DialogTitle>
          <DialogDescription>
            {t(target && !target.managed && target.kind !== 'managed'
              ? "skills.uninstallTrashDesc"
              : "skills.uninstallSkillDesc", { name: skillName })}
          </DialogDescription>
        </DialogHeader>

        {target && !failure && (
          <div className="space-y-1">
            <p className="text-sm break-all">
              {t(
                target.managed || target.kind === 'managed'
                  ? 'skills.uninstallManagedNotice'
                  : 'skills.uninstallDirectory',
                { directory: target.directory },
              )}
            </p>
            {target.declarations && target.declarations.length > 0 && (
              <p className="text-xs text-muted-foreground break-all">
                {t('skills.uninstallDeclarations', { declarations: target.declarations.join(', ') })}
              </p>
            )}
          </div>
        )}
        {failure ? (
          <p role="alert">
            {t(failure, { directory: failureDirectory || target?.directory || "" })}
          </p>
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
          <Button variant="destructive" onClick={handleConfirm} disabled={loading || !target || !!failure}>
            {loading ? (
              <>
                <SpinnerGap size={14} className="animate-spin mr-1.5" />
                {t("common.loading")}
              </>
            ) : (
              t(target && !target.managed && target.kind !== 'managed'
                ? "skills.uninstallTrashConfirm"
                : "skills.uninstallSkillConfirm")
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
