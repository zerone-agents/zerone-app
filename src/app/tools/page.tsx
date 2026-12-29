"use client";

import { useEffect } from "react";
import { useAppRouter } from "@/hooks/useAppRouter";

export default function ToolsRedirectPage() {
  const router = useAppRouter();

  useEffect(() => {
    router.replace("/memory");
  }, [router]);

  return null;
}
