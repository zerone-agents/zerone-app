'use client';

import { forwardRef } from 'react';
import type { Icon, IconProps } from '@/components/ui/icon';
import {
  Brain,
  ChartBar,
  ChatCircle,
  ChatCircleDots,
  ChatCircleText,
  ChatsCircle,
  ChatTeardrop,
  Check,
  CheckCircle,
  ClipboardText,
  Clock,
  Code,
  Compass,
  Cpu,
  Crown,
  Crosshair,
  CurrencyDollar,
  Desktop,
  Detective,
  Eye,
  FileArrowDown,
  FileCode,
  FirstAidKit,
  Folder,
  FolderOpen,
  Gear,
  GearSix,
  Globe,
  GlobeHemisphereWest,
  GraduationCap,
  Headset,
  Lightning,
  Lightbulb,
  MagicWand,
  Megaphone,
  Notebook,
  PresentationChart,
  PuzzlePiece,
  Robot,
  Rocket,
  Scales,
  ShieldCheck,
  Terminal,
  UserCircle,
  Wrench,
} from '@/components/ui/icon';

const ICON_REGISTRY: Record<string, Icon> = {
  Brain,
  ChartBar,
  ChatCircle,
  ChatCircleDots,
  ChatCircleText,
  ChatsCircle,
  ChatTeardrop,
  Check,
  CheckCircle,
  ClipboardText,
  Clock,
  Code,
  Compass,
  Cpu,
  Crown,
  Crosshair,
  CurrencyDollar,
  Desktop,
  Detective,
  Eye,
  FileArrowDown,
  FileCode,
  FirstAidKit,
  Folder,
  FolderOpen,
  Gear,
  GearSix,
  Globe,
  GlobeHemisphereWest,
  GraduationCap,
  Headset,
  Lightning,
  Lightbulb,
  MagicWand,
  Megaphone,
  Notebook,
  PresentationChart,
  PuzzlePiece,
  Robot,
  Rocket,
  Scales,
  ShieldCheck,
  Terminal,
  UserCircle,
  Wrench,
};

export interface DynamicIconProps extends Omit<IconProps, 'ref' | 'name'> {
  name?: string | null;
  fallback?: Icon;
}

export const DynamicIcon = forwardRef<SVGSVGElement, DynamicIconProps>(
  function DynamicIcon({ name, fallback: Fallback = UserCircle, ...props }, ref) {
    const Resolved = name ? (ICON_REGISTRY[name] ?? Fallback) : Fallback;
    return <Resolved ref={ref} {...props} />;
  }
);

export function resolveIcon(name: string | null | undefined, fallback: Icon = UserCircle): Icon {
  if (!name) return fallback;
  return ICON_REGISTRY[name] ?? fallback;
}
