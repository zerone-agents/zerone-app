'use client';

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { SpinnerGap } from '@/components/ui/icon';

interface DependencyGuardProps {
  children: React.ReactNode;
}

export function DependencyGuard({ children }: DependencyGuardProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    async function checkDependencies() {
      try {
        const res = await fetch('/api/setup/dependencies');
        if (res.ok) {
          const data = await res.json();
          if (data.hasMissing && pathname !== '/setup') {
            router.push('/setup');
            return;
          }
        }
      } catch {
      }
      setChecking(false);
    }

    checkDependencies();
  }, [router, pathname]);

  if (checking) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <SpinnerGap className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return <>{children}</>;
}