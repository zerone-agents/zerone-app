'use client';

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { SpinnerGap } from '@/components/ui/icon';
import { dependencyManager } from '@/lib/dependency-manager';

interface DependencyGuardProps {
  children: React.ReactNode;
}

export function DependencyGuard({ children }: DependencyGuardProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [checking, setChecking] = useState(true);
  const [hasChecked, setHasChecked] = useState(false);

  useEffect(() => {
    if (hasChecked) return;

    async function checkDependencies() {
      try {
        const statuses = await dependencyManager.checkAll();
        if (dependencyManager.hasMissing(statuses) && pathname !== '/setup') {
          router.push('/setup');
        }
      } catch {
        // If check fails, allow app to continue
      }
      setChecking(false);
      setHasChecked(true);
    }

    checkDependencies();
  }, [router, pathname, hasChecked]);

  if (checking && !hasChecked) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <SpinnerGap className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return <>{children}</>;
}