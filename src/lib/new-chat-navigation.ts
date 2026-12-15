interface NewChatRouter {
  push: (href: string) => boolean | void;
  refresh?: () => void;
}

export function navigateToNewChat(router: NewChatRouter): boolean {
  return router.push('/chat') !== false;
}
