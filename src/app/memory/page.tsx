"use client";

import { MemoryPageContent } from "@/components/memory/MemoryPageContent";

export default function MemoryPage() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-hidden p-6 flex flex-col min-h-0">
        <MemoryPageContent />
      </div>
    </div>
  );
}
