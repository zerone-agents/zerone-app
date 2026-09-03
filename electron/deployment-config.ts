import path from 'node:path';
import { app } from 'electron';
import {
  loadDeploymentConfig,
  type DeploymentConfig,
} from '../src/lib/deployment-config';

interface DeploymentConfigLocation {
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
}

let deploymentConfig: DeploymentConfig | null = null;

export function resolveDeploymentConfigPath(location: DeploymentConfigLocation): string {
  return location.packaged
    ? path.join(location.resourcesPath, 'deployment.yaml')
    : path.join(location.appPath, 'config', 'deployment.yaml');
}

export function initializeDeploymentConfig(
  location: DeploymentConfigLocation = {
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
  },
): DeploymentConfig {
  if (deploymentConfig) return deploymentConfig;

  const sourcePath = resolveDeploymentConfigPath(location);
  deploymentConfig = loadDeploymentConfig(sourcePath, { packaged: location.packaged });
  return deploymentConfig;
}

export function getDeploymentConfig(): DeploymentConfig {
  if (!deploymentConfig) {
    throw new Error('Deployment configuration has not been initialized');
  }
  return deploymentConfig;
}

export function resetDeploymentConfigForTests(): void {
  deploymentConfig = null;
}
