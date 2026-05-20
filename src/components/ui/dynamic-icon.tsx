'use client';

import { forwardRef } from 'react';
import type { Icon, IconProps } from '@/components/ui/icon';
import {
  ChartBar,
  ChatCircle,
  ChatCircleDots,
  ChatCircleText,
  ChatsCircle,
  ChatTeardrop,
  Check,
  CheckCircle,
  Clock,
  Code,
  Crown,
  Crosshair,
  Desktop,
  FileArrowDown,
  FileCode,
  Folder,
  FolderOpen,
  Gear,
  Globe,
  Lightning,
  ShieldCheck,
  Terminal,
  UserCircle,
  Wrench,
} from '@/components/ui/icon';

const ICON_REGISTRY: Record<string, Icon> = {
  ChartBar,
  ChatCircle,
  ChatCircleDots,
  ChatCircleText,
  ChatsCircle,
  ChatTeardrop,
  Check,
  CheckCircle,
  Clock,
  Code,
  Crown,
  Crosshair,
  Desktop,
  FileArrowDown,
  FileCode,
  Folder,
  FolderOpen,
  Gear,
  Globe,
  Lightning,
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
