"use client";

import { useState, useCallback, useRef } from "react";

import type { MemoryFootprintSource } from "@/lib/db/memory-footprints";

export interface MemoryFootprint {
  id: string;
  sessionId: string | null;
  target: "memory" | "user" | "workspace";
  action: "add" | "replace" | "remove";
  content: string;
  oldContent: string | null;
  workspacePath: string | null;
  source: MemoryFootprintSource | null;
  createdAt: string;
}

const PAGE_SIZE = 20;

export function useMemoryFootprints() {
  const [footprints, setFootprints] = useState<MemoryFootprint[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const offsetRef = useRef(0);
  const hasMoreRef = useRef(true);
  const loadingMoreRef = useRef(false);

  const loadFootprints = useCallback(async (isLoadMore = false) => {
    if (isLoadMore) {
      if (loadingMoreRef.current || !hasMoreRef.current) return;
      loadingMoreRef.current = true;
      setLoadingMore(true);
    } else {
      setLoading(true);
      offsetRef.current = 0;
      hasMoreRef.current = true;
      setHasMore(true);
    }
    setError(null);

    try {
      const res = await fetch(
        `/api/memory/footprints?limit=${PAGE_SIZE}&offset=${offsetRef.current}`
      );
      if (!res.ok) throw new Error("Failed to load footprints");
      const json = await res.json();
      const newFootprints = json.footprints ?? [];

      if (isLoadMore) {
        setFootprints((prev) => [...prev, ...newFootprints]);
      } else {
        setFootprints(newFootprints);
      }

      if (newFootprints.length < PAGE_SIZE) {
        hasMoreRef.current = false;
        setHasMore(false);
      }

      offsetRef.current += newFootprints.length;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unknown error");
    } finally {
      loadingMoreRef.current = false;
      if (isLoadMore) {
        setLoadingMore(false);
      } else {
        setLoading(false);
      }
    }
  }, []);

  const loadMore = useCallback(() => {
    void loadFootprints(true);
  }, [loadFootprints]);

  return {
    footprints,
    loading,
    loadingMore,
    error,
    hasMore,
    loadFootprints,
    loadMore,
  };
}
