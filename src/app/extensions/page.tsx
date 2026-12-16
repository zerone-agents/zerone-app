"use client";

import { useSearchParams } from "next/navigation";
import { useAppRouter } from '@/hooks/useAppRouter';
import { useEffect, Suspense } from "react";

function ExtensionsRedirect() {
  const router = useAppRouter();
  const searchParams = useSearchParams();
  const tab = searchParams.get("tab");

  useEffect(() => {
    if (tab === "mcp") {
      router.replace("/mcp");
    } else {
      router.replace("/skills");
    }
  }, [router, tab]);

  return null;
}

export default function ExtensionsPage() {
  return (
    <Suspense fallback={null}>
      <ExtensionsRedirect />
    </Suspense>
  );
}
