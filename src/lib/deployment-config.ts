import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

export type DeploymentAuth =
  | { mode: 'builtin'; baseUrl: string }
  | { mode: 'casdoor'; baseUrl: string; tenant: string };

export type DeploymentUpdates =
  | { enabled: false }
  | { enabled: true; baseUrl: string };

export interface DeploymentConfig {
  schemaVersion: 1;
  id: string;
  name: string;
  hubUrl: string;
  updates: DeploymentUpdates;
  auth: DeploymentAuth;
  fingerprint: string;
  sourcePath: string;
}

export type DeploymentConfigErrorCode =
  | 'file_unavailable'
  | 'invalid_yaml'
  | 'unsupported_schema'
  | 'invalid_schema'
  | 'invalid_url'
  | 'insecure_url';

export class DeploymentConfigError extends Error {
  constructor(
    readonly code: DeploymentConfigErrorCode,
    message: string,
    readonly sourcePath: string,
    options?: { cause?: unknown },
  ) {
    super(message);
    this.name = 'DeploymentConfigError';
    if (options && 'cause' in options) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

interface ParseDeploymentConfigOptions {
  sourcePath: string;
  packaged: boolean;
}

interface LoadDeploymentConfigOptions {
  packaged: boolean;
}

type PlainRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is PlainRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertExactKeys(
  value: PlainRecord,
  allowed: readonly string[],
  label: string,
  sourcePath: string,
): void {
  const unknownKeys = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknownKeys.length > 0) {
    throw new DeploymentConfigError(
      'invalid_schema',
      `${label} contains unsupported fields: ${unknownKeys.join(', ')}`,
      sourcePath,
    );
  }
}

function requireRecord(value: unknown, label: string, sourcePath: string): PlainRecord {
  if (!isPlainRecord(value)) {
    throw new DeploymentConfigError('invalid_schema', `${label} must be an object`, sourcePath);
  }
  return value;
}

function normalizeUrl(
  value: unknown,
  label: string,
  { sourcePath, packaged }: ParseDeploymentConfigOptions,
): string {
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0) {
    throw new DeploymentConfigError('invalid_url', `${label} must be an absolute URL`, sourcePath);
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (cause) {
    throw new DeploymentConfigError('invalid_url', `${label} must be an absolute URL`, sourcePath, { cause });
  }

  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    || parsed.username
    || parsed.password
    || parsed.search
    || parsed.hash
    || parsed.pathname !== '/'
  ) {
    throw new DeploymentConfigError(
      'invalid_url',
      `${label} must be an HTTP(S) origin without credentials, path, query, or fragment`,
      sourcePath,
    );
  }

  if (parsed.protocol !== 'https:') {
    const hostname = parsed.hostname.toLowerCase();
    const isLoopback = hostname === 'localhost'
      || hostname === '127.0.0.1'
      || hostname === '[::1]'
      || hostname === '::1';
    if (packaged || !isLoopback) {
      throw new DeploymentConfigError(
        'insecure_url',
        `${label} must use HTTPS${packaged ? '' : ' unless it targets loopback'}`,
        sourcePath,
      );
    }
  }

  return parsed.origin;
}

function normalizeUpdateUrl(
  value: unknown,
  { sourcePath, packaged }: ParseDeploymentConfigOptions,
): string {
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0) {
    throw new DeploymentConfigError('invalid_url', 'deployment.updates.url must be an absolute URL', sourcePath);
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (cause) {
    throw new DeploymentConfigError(
      'invalid_url',
      'deployment.updates.url must be an absolute URL',
      sourcePath,
      { cause },
    );
  }

  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    || parsed.username
    || parsed.password
    || parsed.search
    || parsed.hash
  ) {
    throw new DeploymentConfigError(
      'invalid_url',
      'deployment.updates.url must be an HTTP(S) URL without credentials, query, or fragment',
      sourcePath,
    );
  }
  if (parsed.protocol !== 'https:' && (packaged || parsed.hostname !== 'localhost')) {
    throw new DeploymentConfigError('insecure_url', 'deployment.updates.url must use HTTPS', sourcePath);
  }

  return parsed.href.replace(/\/$/, '');
}

function createFingerprint(input: {
  id: string;
  hubUrl: string;
  auth: DeploymentAuth;
}): string {
  const canonical = input.auth.mode === 'builtin'
    ? {
        schemaVersion: 1,
        id: input.id,
        hubUrl: input.hubUrl,
        auth: {
          mode: input.auth.mode,
          baseUrl: input.auth.baseUrl,
        },
      }
    : {
        schemaVersion: 1,
        id: input.id,
        hubUrl: input.hubUrl,
        auth: {
          mode: input.auth.mode,
          baseUrl: input.auth.baseUrl,
          tenant: input.auth.tenant,
        },
      };

  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function parseDeploymentConfig(
  source: string,
  options: ParseDeploymentConfigOptions,
): DeploymentConfig {
  let rootValue: unknown;
  try {
    const document = parseDocument(source, { uniqueKeys: true });
    if (document.errors.length > 0) {
      throw document.errors[0];
    }
    rootValue = document.toJS();
  } catch (cause) {
    throw new DeploymentConfigError('invalid_yaml', 'Deployment YAML could not be parsed', options.sourcePath, { cause });
  }

  const root = requireRecord(rootValue, 'root', options.sourcePath);
  assertExactKeys(root, ['schemaVersion', 'deployment'], 'root', options.sourcePath);

  if (root.schemaVersion !== 1) {
    throw new DeploymentConfigError(
      'unsupported_schema',
      'deployment schemaVersion must be 1',
      options.sourcePath,
    );
  }

  const deployment = requireRecord(root.deployment, 'deployment', options.sourcePath);
  assertExactKeys(deployment, ['id', 'name', 'hubUrl', 'updates', 'auth'], 'deployment', options.sourcePath);

  if (typeof deployment.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(deployment.id)) {
    throw new DeploymentConfigError('invalid_schema', 'deployment.id is invalid', options.sourcePath);
  }
  if (
    typeof deployment.name !== 'string'
    || deployment.name.trim().length === 0
    || deployment.name.trim() !== deployment.name
    || Array.from(deployment.name).length > 80
  ) {
    throw new DeploymentConfigError('invalid_schema', 'deployment.name is invalid', options.sourcePath);
  }

  const hubUrl = normalizeUrl(deployment.hubUrl, 'deployment.hubUrl', options);
  const updatesValue = requireRecord(deployment.updates, 'deployment.updates', options.sourcePath);
  let updates: DeploymentUpdates;
  if (updatesValue.enabled === false) {
    assertExactKeys(updatesValue, ['enabled'], 'deployment.updates', options.sourcePath);
    updates = { enabled: false };
  } else if (updatesValue.enabled === true) {
    assertExactKeys(updatesValue, ['enabled', 'url'], 'deployment.updates', options.sourcePath);
    updates = {
      enabled: true,
      baseUrl: normalizeUpdateUrl(updatesValue.url, options),
    };
  } else {
    throw new DeploymentConfigError(
      'invalid_schema',
      'deployment.updates.enabled must be a boolean',
      options.sourcePath,
    );
  }
  const authValue = requireRecord(deployment.auth, 'deployment.auth', options.sourcePath);
  let auth: DeploymentAuth;

  if (authValue.mode === 'builtin') {
    assertExactKeys(authValue, ['mode'], 'deployment.auth', options.sourcePath);
    auth = { mode: 'builtin', baseUrl: hubUrl };
  } else if (authValue.mode === 'casdoor') {
    assertExactKeys(authValue, ['mode', 'url', 'tenant'], 'deployment.auth', options.sourcePath);
    if (typeof authValue.tenant !== 'string' || authValue.tenant.trim().length === 0 || authValue.tenant.trim() !== authValue.tenant) {
      throw new DeploymentConfigError('invalid_schema', 'deployment.auth.tenant is invalid', options.sourcePath);
    }
    auth = {
      mode: 'casdoor',
      baseUrl: normalizeUrl(authValue.url, 'deployment.auth.url', options),
      tenant: authValue.tenant,
    };
  } else {
    throw new DeploymentConfigError('invalid_schema', 'deployment.auth.mode is invalid', options.sourcePath);
  }

  const normalized = {
    schemaVersion: 1 as const,
    id: deployment.id,
    name: deployment.name,
    hubUrl,
    updates,
    auth,
  };

  return {
    ...normalized,
    fingerprint: createFingerprint(normalized),
    sourcePath: options.sourcePath,
  };
}

export function loadDeploymentConfig(
  sourcePath: string,
  options: LoadDeploymentConfigOptions,
): DeploymentConfig {
  let source: string;
  try {
    source = readFileSync(sourcePath, 'utf8');
  } catch (cause) {
    throw new DeploymentConfigError(
      'file_unavailable',
      'Deployment YAML could not be read',
      sourcePath,
      { cause },
    );
  }
  return parseDeploymentConfig(source, { sourcePath, packaged: options.packaged });
}
