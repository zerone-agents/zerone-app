"use client";

import { useState, useCallback } from "react";

interface MemoryData {
  memory: string;
  user: string;
}

export function useMemory() {
  const [data, setData] = useState<MemoryData | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadMemory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/memory");
      if (!res.ok) throw new Error("Failed to load memory");
      const json = await res.json();
      setData({ memory: json.memory, user: json.user });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }, []);

  const saveMemory = useCallback(
    async (target: "memory" | "user", content: string) => {
      setSaving(true);
      setError(null);
      try {
        const res = await fetch("/api/memory", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target, content }),
        });
        if (!res.ok) throw new Error("Failed to save");
      } catch (e) {
        setError(e instanceof Error ? e.message : "Unknown error");
      } finally {
        setSaving(false);
      }
    },
    []
  );

  return { data, loading, saving, error, loadMemory, saveMemory };
}
