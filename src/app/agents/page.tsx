"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "@/hooks/useTranslation";
import { cn } from "@/lib/utils";
import { useAgentRegistry } from "@/hooks/useAgentRegistry";
import { remoteConfigToAgentData } from "@/lib/agent-catalog";
import { AgentSkillsDialog } from "@/components/agents/AgentSkillsDialog";
import { Button } from "@/components/ui/button";
import { SpinnerGap, Plus } from "@/components/ui/icon";

export default function AgentsPage() {
  const { t } = useTranslation();
  const { agents: remoteAgents } = useAgentRegistry();
  const agents = remoteAgents.map(remoteConfigToAgentData);
  const router = useRouter();
  const [dialogAgent, setDialogAgent] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [agentStates, setAgentStates] = useState<Record<string, boolean>>({});
  const [skillCounts, setSkillCounts] = useState<Record<string, number>>({});
  const [activating, setActivating] = useState<string | null>(null);
  const [installLogs, setInstallLogs] = useState<Record<string, string[]>>({});

  const fetchAgentStates = useCallback(async () => {
    try {
      const res = await fetch("/api/agents/states");
      if (res.ok) {
        const data = await res.json();
        setAgentStates(data.states || {});
        setSkillCounts(data.skillCounts || {});
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetchAgentStates();
  }, [fetchAgentStates]);

  const handleAgentClick = (agentId: string, agentTitle: string) => {
    setDialogAgent({ id: agentId, title: agentTitle });
  };

  const handleActivate = async (agentId: string) => {
    setActivating(agentId);
    setInstallLogs(prev => ({ ...prev, [agentId]: [] }));
    
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/activate`, {
        method: "POST",
      });
      
      if (res.ok) {
        const data = await res.json();
        
        // Simulate installation logs
        const logs: string[] = [];
        for (const skill of data.installedSkills) {
          logs.push(t("agents.installingSkill", { name: skill }));
          setInstallLogs(prev => ({ ...prev, [agentId]: [...logs] }));
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        
        logs.push("✓ 激活完成");
        setInstallLogs(prev => ({ ...prev, [agentId]: [...logs] }));
        
        await fetchAgentStates();
      }
    } catch {
      // ignore
    } finally {
      setActivating(null);
    }
  };

  const handleNewChat = (agentId: string) => {
    router.push(`/chat?agent=${encodeURIComponent(agentId)}`);
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-8 py-8">
        {/* Header */}
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-foreground">
            {t("agents.title")}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("agents.subtitle")}
          </p>
        </div>

        {/* Card Grid */}
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {agents.map((agent) => {
            const IconComp = agent.icon;
            const isActive = agent.id === 'test' 
              ? (agentStates[agent.id] || false) 
              : (agentStates[agent.id] !== false);
            const isActivating = activating === agent.id;
            const logs = installLogs[agent.id] || [];

            return (
              <div
                key={agent.id}
                className={cn(
                  "group rounded-2xl border bg-card p-6 shadow-sm",
                  "transition-[shadow,transform] duration-200 ease-out",
                  "hover:-translate-y-0.5 hover:shadow-md",
                  !isActive && "opacity-75"
                )}
              >
                <div className="flex flex-col items-center text-center">
                  {/* Icon - Larger */}
                  <div
                    className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl mb-3"
                    style={{ backgroundColor: agent.iconBg }}
                  >
                    <IconComp c={agent.iconColor} />
                  </div>

                  {/* Title */}
                  <h2 className="text-base font-semibold text-foreground mb-1">
                    {t(agent.titleKey)}
                  </h2>
                  
                  {/* Status */}
                  <div className="flex items-center gap-1.5 mb-2">
                    {isActive ? (
                      <span className="flex items-center gap-1 text-xs text-status-success-foreground">
                        <span className="inline-block h-2 w-2 rounded-full bg-status-success" />
                        {t("agents.activated")}
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <span className="inline-block h-2 w-2 rounded-full bg-muted-foreground" />
                        {t("agents.notActivated")}
                      </span>
                    )}
                  </div>

                  {/* Description */}
                  <p className="text-xs leading-relaxed text-muted-foreground mb-3">
                    {t(agent.descKey)}
                  </p>

                  {/* Skills count badge */}
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-muted text-xs text-muted-foreground mb-3">
                    <span>技能</span>
                    <span className="font-semibold">{skillCounts[agent.id] ?? agent.defaultSkills.length}</span>
                  </div>

                  {/* Action Buttons */}
                  {isActive ? (
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleAgentClick(agent.id, t(agent.titleKey))}
                      >
                        {t("agents.skills.title")}
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => handleNewChat(agent.id)}
                        className="gap-1.5"
                      >
                        <Plus size={16} weight="bold" />
                        {t("agents.newChat")}
                      </Button>
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleActivate(agent.id)}
                      disabled={isActivating}
                      className="w-full"
                    >
                      {isActivating ? (
                        <>
                          <SpinnerGap size={14} className="animate-spin mr-1.5" />
                          {t("agents.activating")}
                        </>
                      ) : (
                        t("agents.activate")
                      )}
                    </Button>
                  )}

                  {/* Installation Logs */}
                  {isActivating && logs.length > 0 && (
                    <div className="mt-3 w-full bg-muted rounded-lg p-2 text-left">
                      <div className="text-[10px] font-mono text-muted-foreground space-y-0.5 max-h-24 overflow-y-auto">
                        {logs.map((log, i) => (
                          <div key={i}>{log}</div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <AgentSkillsDialog
        agentId={dialogAgent?.id ?? ""}
        agentTitle={dialogAgent?.title ?? ""}
        open={dialogAgent !== null}
        onOpenChange={(open) => {
          if (!open) setDialogAgent(null);
        }}
        onSkillsChange={fetchAgentStates}
      />
    </div>
  );
}
