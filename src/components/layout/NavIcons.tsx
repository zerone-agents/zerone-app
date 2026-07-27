"use client";

import { Lightning, Brain, Wrench, Terminal, LinkSimple, GearSix, Plug } from "@/components/ui/icon";

export interface NavIconProps {
  size?: number;
  weight?: "regular" | "fill";
  className?: string;
}

const sl = { strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

/* ─── Chat — rounded speech bubble ─────────────────────────── */
export function ChatIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  const f = weight === "fill";
  const sw = f ? 2.5 : 1.5;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
      <path
        d="M12 3C7.03 3 3 6.58 3 11c0 2.13.98 4.04 2.54 5.42L4.5 21l4.92-1.73C10.38 19.42 11.17 19.5 12 19.5c4.97 0 9-3.58 9-8.5S16.97 3 12 3z"
        fill="none"
        stroke="currentColor"
        strokeWidth={sw}
        {...sl}
      />
      <circle cx="8.5" cy="11" r="1" fill="currentColor" />
      <circle cx="12" cy="11" r="1" fill="currentColor" />
      <circle cx="15.5" cy="11" r="1" fill="currentColor" />
    </svg>
  );
}

/* ─── Agents — clean five-pointed star ─────────────────────── */
export function AgentIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  const f = weight === "fill";
  const sw = f ? 2.5 : 1.5;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
      <path
        d="M12 2l2.09 6.26L21 9.27l-5 4.27 1.5 6.46L12 16.77l-5.5 3.23 1.5-6.46-5-4.27 6.91-1.01L12 2z"
        fill={f ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth={sw}
        {...sl}
      />
    </svg>
  );
}

/* ─── Tools — wrench ──────────────────────────────────────── */
export function ToolIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  return (
    <Wrench size={size} weight={weight} className={className} />
  );
}

/* ─── Settings — slider controls ───────────────────────────── */
export function SettingsIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  return (
    <GearSix size={size} weight={weight} className={className} />
  );
}

/* ─── Skills — lightning bolt (Phosphor Lightning) ────────── */
export function SkillIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  return (
    <Lightning
      size={size}
      weight={weight}
      className={className}
    />
  );
}

/* ─── Gallery — landscape image frame ──────────────────────── */
export function GalleryIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  const f = weight === "fill";
  const sw = f ? 2.5 : 1.5;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
      <rect x="3" y="3" width="18" height="18" rx="2" fill="none" stroke="currentColor" strokeWidth={sw} />
      <circle cx="8.5" cy="8.5" r="1.5" stroke="currentColor" strokeWidth={sw} />
      <path d="M21 15l-5-5-9 9" stroke="currentColor" strokeWidth={sw} {...sl} />
    </svg>
  );
}

/* ─── MCP — plug ──────────────────────────────────────────── */
export function McpIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  return (
    <Plug
      size={size}
      weight={weight}
      className={className}
    />
  );
}

/* ─── CLI — terminal prompt ────────────────────────────────── */
export function CliIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  return (
    <Terminal size={size} weight={weight} className={className} />
  );
}

/* ─── Bridge — chain link / connection ─────────────────────── */
export function BridgeIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  return (
    <LinkSimple size={size} weight={weight} className={className} />
  );
}

/* ─── Cron — clock with timer ─────────────────────────────── */
export function CronIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  const f = weight === "fill";
  const sw = f ? 2.5 : 1.5;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
      <circle
        cx="12" cy="12" r="9"
        fill={f ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth={sw}
      />
      <path
        d="M12 7v5l3 3"
        fill="none"
        stroke={f ? "var(--sidebar-background, #fff)" : "currentColor"}
        strokeWidth={sw}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/* ─── Memory — brain (Phosphor Brain) ────────────────────── */
export function MemoryIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  return (
    <Brain
      size={size}
      weight={weight}
      className={className}
    />
  );
}
