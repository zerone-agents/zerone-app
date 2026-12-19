'use client';

import { createContext, useContext, type ReactNode } from 'react';

interface ConversationVisibility {
  present: boolean;
  interactive: boolean;
}

const ConversationVisibilityContext = createContext<ConversationVisibility>({
  present: true,
  interactive: true,
});

export function ConversationVisibilityProvider({
  present,
  interactive,
  children,
}: ConversationVisibility & {
  children: ReactNode;
}) {
  return (
    <ConversationVisibilityContext.Provider value={{ present, interactive }}>
      {children}
    </ConversationVisibilityContext.Provider>
  );
}

export function useConversationVisibility() {
  return useContext(ConversationVisibilityContext);
}