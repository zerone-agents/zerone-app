export function shouldResetStaleRuntimeState(env: NodeJS.ProcessEnv): boolean {
  return env.ZERONE === '1' || env.NODE_ENV === 'development';
}
