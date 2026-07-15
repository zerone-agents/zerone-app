export function shouldResetStaleRuntimeState(env: NodeJS.ProcessEnv): boolean {
  return env.YIONE === '1' || env.NODE_ENV === 'development';
}
