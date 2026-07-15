interface ResolveWebSocketPortOptions {
  isDev: boolean;
  serverPort: number | null;
  wsServerPort: number | null;
}

export function resolveWebSocketPort({
  isDev,
  serverPort,
  wsServerPort,
}: ResolveWebSocketPortOptions): number | null {
  if (isDev && serverPort !== null) return serverPort + 1;
  return wsServerPort;
}
