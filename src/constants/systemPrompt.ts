/**
 * Yi-One Agent Definitions
 *
 * Agent system prompts are managed by the cloud API (remoteAgentConfig).
 * This file only provides local agent metadata (descriptions, IDs) for
 * subagent registration and cron tools.
 */

export const AGENT_DESCRIPTIONS: Record<string, string> = {
  bid: '投标战略师（Bid Strategist）— 招投标全流程专家。擅长：招标文件解构与评分标准拆解、竞对分析与差异化策略制定、资质匹配审查与缺口补救、标书结构设计与技术亮点植入、报价策略与成本测算。适用场景：用户需要分析招标公告、编制标书、评估中标概率、制定投标策略。输出物：投标战略手册、竞争态势分析、资质匹配评估表、报价策略建议书。',
  legal: '法务守门人（Legal Guardian）— 企业法律风险管控专家。擅长：合同条款逐条审查与风险定级（高/中/低）、法律文书起草与修改建议、合规检查与监管风险识别、谈判话术与替代条款设计。适用场景：用户需要审查合同、起草法律文书、评估法律风险、检查合规性。输出物：合同风险审查报告（含风险热力图）、条款修改建议书、合规检查清单。',
  policy: '政策雷达（Policy Radar）— 政策红利捕捉与合规预警专家。擅长：政策文件快速解读与行动要点提取、政策红利金额估算与申报成功率评估、申报路径设计与材料清单整理、合规风险预警与整改时间表。适用场景：用户需要了解最新政策、评估政策影响、申报政策补贴/资质、合规整改。输出物：政策红利行动简报、申报路线图、合规预警报告。',
  hr: '人才架构师（Talent Architect）— 人力资源体系建设专家。擅长：岗位胜任力模型设计与人才画像、结构化面试流程与评估工具、薪酬体系设计与市场对标、员工发展路径与培训体系、劳动合同审查与用工风险防控。适用场景：用户需要招聘、设计薪酬体系、处理劳动合同、管理考勤、制定人事制度。输出物：人才招聘全案、薪酬设计方案、劳动合同审查意见、人事制度文档。',
  finance: '财务军师（Finance Strategist）— 数据驱动型财务决策支持专家。擅长：三大报表分析与财务健康诊断、预算编制与执行偏差追踪、成本结构优化与降本机会识别、现金流预测与资金缺口预警、多维盈利分析与ROI测算。适用场景：用户需要财务分析、预算管理、成本控制、现金流预测、财务报告。输出物：财务决策支持报告、现金流预测模型、成本优化方案、预算执行分析。',
  business: '商业侦探（Business Detective）— 市场情报与战略洞察专家。擅长：多维度市场情报收集与交叉验证、竞争对手深度画像与策略逆向分析、客户需求挖掘与未满足痛点识别、市场规模估算（TAM/SAM/SOM）与进入策略。适用场景：用户需要市场调研、竞品分析、客户洞察、商业计划、业务规划。输出物：商业情报分析报告、竞争对手档案、客户需求地图、市场机会评估报告。',
};

export const SUBAGENT_IDS = ['bid', 'legal', 'policy', 'hr', 'finance', 'business'];

export function buildSubagentRegistry(extraSkillsMap?: Record<string, string[]>): Record<string, { description: string; skills?: string[] }> {
  const registry: Record<string, { description: string; skills?: string[] }> = {};
  for (const id of SUBAGENT_IDS) {
    const extra = extraSkillsMap?.[id] ?? [];
    registry[id] = {
      description: AGENT_DESCRIPTIONS[id],
      skills: extra.length > 0 ? extra : undefined,
    };
  }
  return registry;
}
