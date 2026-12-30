interface AgentWithTitle<TTitle> {
  id: string;
  config: { title: TTitle };
}

/**
 * Build options for the task agent selector, retaining the task's bound agent
 * before the remote agent list arrives or when that agent is not currently
 * activated (so Radix Select never has to render an unbacked value).
 */
export function getCronAgentSelectOptions<TTitle>(
  activatedAgents: AgentWithTitle<TTitle>[],
  agents: AgentWithTitle<TTitle>[],
  selectedAgentId: string,
  resolveName: (title: TTitle) => string,
): Array<{ id: string; label: string }> {
  const options = activatedAgents.map((agent) => ({
    id: agent.id,
    label: resolveName(agent.config.title),
  }));
  if (selectedAgentId && !activatedAgents.some((agent) => agent.id === selectedAgentId)) {
    const bound = agents.find((agent) => agent.id === selectedAgentId);
    return [
      {
        id: selectedAgentId,
        label: bound ? resolveName(bound.config.title) : selectedAgentId,
      },
      ...options,
    ];
  }
  return options;
}
