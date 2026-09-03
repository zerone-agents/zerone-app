import type { LoginCommand } from './auth-types';

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length
    && actual.every((key, index) => key === expected[index]);
}

export function parseLoginCommand(value: unknown): LoginCommand | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const command = value as Record<string, unknown>;

  if (command.kind === 'browser') {
    return hasExactKeys(command, ['kind']) ? { kind: 'browser' } : null;
  }

  if (command.kind !== 'password' || !hasExactKeys(command, ['kind', 'username', 'password'])) {
    return null;
  }
  if (typeof command.username !== 'string' || typeof command.password !== 'string') return null;
  const username = command.username.trim();
  const usernameLength = Array.from(username).length;
  const passwordLength = Array.from(command.password).length;
  if (usernameLength < 1 || usernameLength > 32 || passwordLength < 1 || passwordLength > 4096) {
    return null;
  }

  return { kind: 'password', username, password: command.password };
}
