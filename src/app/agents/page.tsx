"use client";

import { useRouter } from "next/navigation";
import { useTranslation } from "@/hooks/useTranslation";
import { cn } from "@/lib/utils";
import { agents } from "@/lib/agent-catalog";

export default function AgentsPage() {
  const { t } = useTranslation();
  const router = useRouter();

  const handleAgentClick = async (agentId: string) => {
    try {
      const setupRes = await fetch("/api/setup");
      const setupData = await setupRes.json();
      const defaultDir = setupData.defaultProject || "";

      const res = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          working_directory: defaultDir,
          agent_id: agentId,
          title: t(agents.find((a) => a.id === agentId)?.titleKey ?? "agents.general.title"),
        }),
      });
      const data = await res.json();
      if (data.session?.id) {
        router.push(`/chat/${data.session.id}`);
      }
    } catch (err) {
      console.error("Failed to create agent session:", err);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-muted/30">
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
            return (
              <div
                key={agent.id}
                role="button"
                tabIndex={0}
                aria-label={t(agent.titleKey)}
                onClick={() => handleAgentClick(agent.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleAgentClick(agent.id);
                  }
                }}
                className={cn(
                  "group cursor-pointer rounded-2xl border bg-card p-6 shadow-sm",
                  "transition-[shadow,transform] duration-200 ease-out",
                  "hover:-translate-y-0.5 hover:shadow-md",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  "motion-reduce:transition-none motion-reduce:hover:translate-y-0",
                )}
              >
                <div className="flex items-start gap-4">
                  {/* Icon */}
                  <div
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                    style={{ backgroundColor: agent.iconBg }}
                  >
                    <IconComp c={agent.iconColor} />
                  </div>

                  {/* Text */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold text-foreground">
                        {t(agent.titleKey)}
                      </h2>
                      {/* lint-allow-raw-color: semantic status indicator */}
                      {agent.online ? (
                        <span
                          className="flex items-center gap-1 text-xs"
                          style={{ color: "#10B981" }}
                        >
                          <span
                            className="inline-block h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: "#10B981" }}
                          />
                          {t("agents.online")}
                        </span>
                      ) : (
                        <span
                          className="flex items-center gap-1 text-xs"
                          style={{ color: "#9CA3AF" }}
                        >
                          <span
                            className="inline-block h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: "#9CA3AF" }}
                          />
                          {t("agents.comingSoon")}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {t(agent.descKey)}
                    </p>
                  </div>
                </div>

                {/* Members */}
                <div className="mt-4 flex items-center justify-end gap-1.5">
                  <span className="text-xs text-muted-foreground">
                    +{agent.members}
                  </span>
                  <div className="flex -space-x-1.5">
                    {Array.from({ length: 3 }).map((_, i) => (
                      <span
                        key={i}
                        className="inline-block h-5 w-5 rounded-full border-2 border-card bg-muted-foreground/20"
                        aria-hidden="true"
                      />
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
