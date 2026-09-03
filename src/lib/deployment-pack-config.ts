import path from 'node:path';
import { loadDeploymentConfig, type DeploymentConfig } from './deployment-config';

const DEPLOYMENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface SelectedDeploymentConfig {
  config: DeploymentConfig;
  sourcePath: string;
}

export function selectDeploymentConfig({
  deploymentId,
  projectDir,
}: {
  deploymentId: string;
  projectDir: string;
}): SelectedDeploymentConfig {
  if (!DEPLOYMENT_ID_PATTERN.test(deploymentId)) {
    throw new Error('A valid deployment ID is required');
  }

  const sourcePath = path.join(projectDir, 'config', 'deployments', `${deploymentId}.yaml`);
  const config = loadDeploymentConfig(sourcePath, { packaged: true });
  if (config.id !== deploymentId) {
    throw new Error(
      `Deployment ID ${JSON.stringify(config.id)} does not match selected ID ${JSON.stringify(deploymentId)}`,
    );
  }

  return { config, sourcePath };
}
