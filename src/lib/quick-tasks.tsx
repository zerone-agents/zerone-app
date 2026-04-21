import type { TranslationKey } from "@/i18n";
import { HRIcon, BusinessIcon } from "./agent-catalog";

export interface QuickTask {
  id: string;
  agentId: string | null;
  title: string;
  description: string;
  prompt: string;
  icon: React.ComponentType<{ c: string }>;
  iconBg: string;
  iconColor: string;
}

export const quickTasks: QuickTask[] = [
  {
    id: "hr-recruitment",
    agentId: "hr",
    title: "启动自动化招聘",
    description: "我想招聘一名销售总监，现在帮我开始自动化招聘。",
    prompt: "我想招聘一名销售总监，现在帮我开始自动化招聘。",
    icon: HRIcon,
    iconBg: "rgba(249, 115, 22, 0.1)",
    iconColor: "#F97316",
  },
  {
    id: "weekly-report-1",
    agentId: null,
    title: "安装技能，快速开始自动化周报",
    description: "遍历本周所有会话，然后使用weekly-report技能，总结本周的工作并声称Word周报。",
    prompt: "遍历本周所有会话，然后使用weekly-report技能，总结本周的工作并声称Word周报。",
    icon: BusinessIcon,
    iconBg: "rgba(20, 184, 166, 0.1)",
    iconColor: "#14B8A6",
  },
  {
    id: "weekly-report-2",
    agentId: null,
    title: "安装技能，快速开始自动化周报",
    description: "遍历本周所有会话，然后使用weekly-report技能，总结本周的工作并声称Word周报。",
    prompt: "遍历本周所有会话，然后使用weekly-report技能，总结本周的工作并声称Word周报。",
    icon: BusinessIcon,
    iconBg: "rgba(20, 184, 166, 0.1)",
    iconColor: "#14B8A6",
  },
];

export function getQuickTasksByAgent(agentId: string | null): QuickTask[] {
  if (!agentId) {
    return quickTasks.filter(t => t.agentId === null);
  }
  return quickTasks.filter(t => t.agentId === agentId);
}
