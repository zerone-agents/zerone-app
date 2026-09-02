import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DeploymentPublishTargetError,
  resolveDeploymentPublishTarget,
} from '../../../scripts/resolve-deployment-publish';
import type { DeploymentConfig } from '../../lib/deployment-config';

function deployment(updates: DeploymentConfig['updates']): DeploymentConfig {
  return {
    schemaVersion: 1,
    id: 'test-deployment',
    name: 'Test Deployment',
    hubUrl: 'https://hub.example.com',
    updates,
    auth: { mode: 'builtin', baseUrl: 'https://hub.example.com' },
    fingerprint: 'a'.repeat(64),
    sourcePath: '/test/deployment.yaml',
  };
}

describe('deployment publish target', () => {
  it('derives the OSS bucket, path, and verification domain from the update URL', () => {
    assert.deepEqual(
      resolveDeploymentPublishTarget(deployment({
        enabled: true,
        baseUrl: 'https://zerone-agent.oss-accelerate.aliyuncs.com/updates',
      })),
      {
        bucket: 'zerone-agent',
        path: 'updates',
        publicDomain: 'zerone-agent.oss-accelerate.aliyuncs.com',
      },
    );
  });

  it('rejects deployments with updates disabled', () => {
    assert.throws(
      () => resolveDeploymentPublishTarget(deployment({ enabled: false })),
      (error: unknown) => error instanceof DeploymentPublishTargetError
        && error.code === 'updates_disabled',
    );
  });

  it('rejects update URLs that cannot map to an isolated OSS target', () => {
    for (const baseUrl of [
      'https://downloads.example.com/updates',
      'https://zerone-agent.oss-accelerate.aliyuncs.com',
    ]) {
      assert.throws(
        () => resolveDeploymentPublishTarget(deployment({ enabled: true, baseUrl })),
        (error: unknown) => error instanceof DeploymentPublishTargetError
          && error.code === 'unsupported_target',
      );
    }
  });
});
