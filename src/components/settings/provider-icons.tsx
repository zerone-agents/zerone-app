'use client';

import { HardDrives } from '@/components/ui/icon';
import Anthropic from '@lobehub/icons/es/Anthropic';
import Aws from '@lobehub/icons/es/Aws';
import Bailian from '@lobehub/icons/es/Bailian';
import Bedrock from '@lobehub/icons/es/Bedrock';
import Gemini from '@lobehub/icons/es/Gemini';
import Google from '@lobehub/icons/es/Google';
import Kimi from '@lobehub/icons/es/Kimi';
import Minimax from '@lobehub/icons/es/Minimax';
import Volcengine from '@lobehub/icons/es/Volcengine';
import XiaomiMiMo from '@lobehub/icons/es/XiaomiMiMo';
import Zhipu from '@lobehub/icons/es/Zhipu';
import type { ComponentType } from 'react';

const ICON_MAP: Record<string, ComponentType<{ size?: number; className?: string }>> = {
  anthropic: Anthropic,
  zhipu: Zhipu,
  kimi: Kimi,
  minimax: Minimax,
  aws: Aws,
  bedrock: Bedrock,
  google: Google,
  volcengine: Volcengine,
  bailian: Bailian,
  xiaomi: XiaomiMiMo,
  'gemini-image': Gemini,
  'claude-code': Anthropic,
  default: HardDrives,
};

export function getProviderIconComponent(iconKey: string) {
  return ICON_MAP[iconKey] || ICON_MAP.default;
}

export function ProviderIcon({
  iconKey,
  size = 20,
  className,
}: {
  iconKey: string;
  size?: number;
  className?: string;
}) {
  const IconComponent = ICON_MAP[iconKey] || ICON_MAP.default;
  return <IconComponent size={size} className={className} />;
}