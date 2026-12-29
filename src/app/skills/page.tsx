"use client";

import { useEffect } from "react";
import { useAppRouter } from "@/hooks/useAppRouter";

export default function SkillsRedirectPage() {
  const router = useAppRouter();

  useEffect(() => {
    router.replace("/memory");
  }, [router]);

  return null;
}
