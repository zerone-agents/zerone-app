"use client";

import { Lightning, HardDrives, Brain } from "@/components/ui/icon";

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
  const f = weight === "fill";
  const sw = f ? 2.5 : 1.5;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
      <path
        d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z"
        stroke="currentColor"
        strokeWidth={sw}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/* ─── Settings — slider controls ───────────────────────────── */
export function SettingsIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  const f = weight === "fill";
  const sw = f ? 2.5 : 1.5;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
      <line x1="4" y1="6" x2="20" y2="6" stroke="currentColor" strokeWidth={sw} {...sl} />
      <line x1="4" y1="12" x2="20" y2="12" stroke="currentColor" strokeWidth={sw} {...sl} />
      <line x1="4" y1="18" x2="20" y2="18" stroke="currentColor" strokeWidth={sw} {...sl} />
      <circle cx="8" cy="6" r="2" fill={f ? "currentColor" : "none"} stroke="currentColor" strokeWidth={sw} />
      <circle cx="16" cy="12" r="2" fill={f ? "currentColor" : "none"} stroke="currentColor" strokeWidth={sw} />
      <circle cx="10" cy="18" r="2" fill={f ? "currentColor" : "none"} stroke="currentColor" strokeWidth={sw} />
    </svg>
  );
}

/* ─── Skills — lightning bolt (Phosphor Lightning) ────────── */
export function SkillIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  return (
    <Lightning
      size={size}
      weight={weight === "fill" ? "bold" : "regular"}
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

/* ─── MCP — hard drives (Phosphor HardDrives) ─────────────── */
export function McpIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  return (
    <HardDrives
      size={size}
      weight={weight === "fill" ? "bold" : "regular"}
      className={className}
    />
  );
}

/* ─── CLI — terminal prompt ────────────────────────────────── */
export function CliIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  const f = weight === "fill";
  const sw = f ? 2.5 : 1.5;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
      <rect x="3" y="3" width="18" height="18" rx="2" fill="none" stroke="currentColor" strokeWidth={sw} />
      <path d="M8 9l3 3-3 3" stroke="currentColor" strokeWidth={sw} {...sl} />
      <line x1="13" y1="15" x2="17" y2="15" stroke="currentColor" strokeWidth={sw} {...sl} />
    </svg>
  );
}

/* ─── Bridge — chain link / connection ─────────────────────── */
export function BridgeIcon({ size = 24, weight = "regular", className }: NavIconProps) {
  const f = weight === "fill";
  const sw = f ? 2.5 : 1.5;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
      <path
        d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"
        fill="none"
        stroke="currentColor"
        strokeWidth={sw}
        {...sl}
      />
      <path
        d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"
        fill="none"
        stroke="currentColor"
        strokeWidth={sw}
        {...sl}
      />
    </svg>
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
      weight={weight === "fill" ? "bold" : "regular"}
      className={className}
    />
  );
}
