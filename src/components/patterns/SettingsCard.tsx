import { type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface SettingsCardProps {
  id?: string;
  title?: string;
  description?: string;
  children: ReactNode;
  className?: string;
}

export function SettingsCard({ id, title, description, children, className }: SettingsCardProps) {
  return (
    <div id={id} className={cn("rounded-lg border border-border/50 p-4 space-y-4", className)}>
      {(title || description) && (
        <div className="space-y-1">
          {title && <h3 className="text-sm font-medium">{title}</h3>}
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
      )}
      {children}
    </div>
  );
}
