"use client";

import { useEffect } from "react";
import { useAppRouter } from "@/hooks/useAppRouter";

export default function ExtensionsPage() {
  const router = useAppRouter();

  useEffect(() => {
    router.replace("/mcp");
  }, [router]);

  return null;
}
