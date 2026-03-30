'use client';

import { useRouter } from 'next/navigation';
import { SetupWizard } from '@/components/setup-wizard';

export default function SetupPage() {
  const router = useRouter();

  const handleComplete = () => {
    router.push('/chat');
  };

  const handleSkip = () => {
    router.push('/chat');
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center">
      <SetupWizard onComplete={handleComplete} onSkip={handleSkip} />
    </div>
  );
}