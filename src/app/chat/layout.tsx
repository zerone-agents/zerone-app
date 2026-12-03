import type { ReactNode } from 'react';
import { ChatSessionShell } from '@/components/chat/ChatSessionShell';

export default function ChatLayout({ children }: { children: ReactNode }) {
  return <ChatSessionShell>{children}</ChatSessionShell>;
}
