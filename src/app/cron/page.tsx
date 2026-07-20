"use client";

import { CronPageContent } from "@/components/cron/CronPageContent";

export default function CronPage() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-hidden p-6 flex flex-col min-h-0">
        <CronPageContent />
      </div>
    </div>
  );
}
