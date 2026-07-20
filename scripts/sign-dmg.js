/**
 * electron-builder afterAllArtifactBuild hook — sign DMG files for macOS.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const path = require('path');
const { execSync } = require('child_process');

function codesign(targetPath, identity = '-', options = {}) {
  const forceFlag = options.force ? '--force' : '';
  const timestampFlag = options.timestamp ? '--timestamp' : '';

  const cmd = `codesign ${forceFlag} --sign "${identity}" ${timestampFlag} "${targetPath}"`.trim();
  execSync(cmd, { stdio: 'inherit', timeout: 120000 });
}

module.exports = async function afterAllArtifactBuild(context) {
  const artifactPaths = context?.artifactPaths || [];

  // Detect macOS build by checking artifact paths
  const hasMacArtifacts = artifactPaths.some(p =>
    p.includes('/mac') || p.includes('\\mac') || p.endsWith('.dmg')
  );

  if (!hasMacArtifacts) {
    return artifactPaths;
  }

  let identity = process.env.APPLE_SIGNING_IDENTITY || process.env.CSC_NAME;
  if (!identity) {
    try {
      const stdout = execSync('security find-identity -v -p codesigning', { encoding: 'utf8' });
      const match = stdout.match(/"(Developer ID Application: .*)"/);
      if (match) identity = match[1];
    } catch { }
  }

  if (!identity) {
    console.log('[signDmg] No Developer ID identity found. Skipping DMG signing.');
    return context?.artifactPaths || [];
  }

  const dmgFiles = (context.artifactPaths || []).filter(p => p.endsWith('.dmg'));

  for (const dmgPath of dmgFiles) {
    console.log(`[signDmg] Signing ${dmgPath} with ${identity}...`);
    codesign(dmgPath, identity, { force: true, timestamp: true });

    try {
      execSync(`codesign --verify --deep --strict "${dmgPath}"`, { stdio: 'inherit' });
      console.log(`[signDmg] ${path.basename(dmgPath)} signed and verified`);
    } catch (err) {
      throw new Error(`[signDmg] DMG signature verification failed: ${err.message}`);
    }
  }

  return context?.artifactPaths || [];
};
