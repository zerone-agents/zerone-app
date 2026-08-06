interface NewChatRouter {
  push: (href: string) => void;
  refresh?: () => void;
}

export function navigateToNewChat(router: NewChatRouter): void {
  router.push('/chat');
}
