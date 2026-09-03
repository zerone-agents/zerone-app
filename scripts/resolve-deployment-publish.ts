import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectDeploymentConfig } from '../src/lib/deployment-pack-config';
import type { DeploymentConfig } from '../src/lib/deployment-config';

export type DeploymentPublishTargetErrorCode = 'updates_disabled' | 'unsupported_target';

export class DeploymentPublishTargetError extends Error {
  constructor(readonly code: DeploymentPublishTargetErrorCode, message: string) {
    super(message);
    this.name = 'DeploymentPublishTargetError';
  }
}

export interface DeploymentPublishTarget {
  bucket: string;
  path: string;
  publicDomain: string;
}

export function resolveDeploymentPublishTarget(
  deployment: DeploymentConfig,
): DeploymentPublishTarget {
  if (!deployment.updates.enabled) {
    throw new DeploymentPublishTargetError(
      'updates_disabled',
      `Deployment ${deployment.id} has updates disabled and cannot be uploaded`,
    );
  }

  const url = new URL(deployment.updates.baseUrl);
  const hostnameMatch = url.hostname.match(
    /^([a-z0-9][a-z0-9-]{1,62})\.oss-accelerate\.aliyuncs\.com$/,
  );
  const objectPath = url.pathname.replace(/^\/+|\/+$/g, '');
  if (!hostnameMatch || !objectPath) {
    throw new DeploymentPublishTargetError(
      'unsupported_target',
      `Deployment ${deployment.id} update URL is not a supported Alibaba Cloud OSS target`,
    );
  }

  return {
    bucket: hostnameMatch[1],
    path: objectPath,
    publicDomain: url.hostname,
  };
}

function parseDeploymentId(args: string[]): string {
  if (args.length !== 2 || args[0] !== '--deployment' || !args[1]) {
    throw new Error('Usage: resolve-deployment-publish.ts --deployment <id>');
  }
  return args[1];
}

export function main(args = process.argv.slice(2), projectDir = process.cwd()): void {
  const deploymentId = parseDeploymentId(args);
  const selected = selectDeploymentConfig({ deploymentId, projectDir });
  const target = resolveDeploymentPublishTarget(selected.config);
  process.stdout.write([
    `OSS_BUCKET=${target.bucket}`,
    `OSS_PATH=${target.path}`,
    `CDN_DOMAIN=${target.publicDomain}`,
  ].join('\n'));
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
