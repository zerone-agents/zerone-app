'use client';

import { createContext, useContext, type ReactNode } from 'react';

const ConversationVisibilityContext = createContext(true);

export function ConversationVisibilityProvider({
  visible,
  children,
}: {
  visible: boolean;
  children: ReactNode;
}) {
  return (
    <ConversationVisibilityContext.Provider value={visible}>
      {children}
    </ConversationVisibilityContext.Provider>
  );
}

export function useConversationVisible() {
  return useContext(ConversationVisibilityContext);
}
