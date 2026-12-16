/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * electron-builder afterSign hook — code signing for macOS.
 *
 * When a real Developer ID certificate is available (CSC_LINK or CSC_NAME env
 * vars are set), electron-builder handles signing automatically. This hook only
 * runs a strict verification to confirm the signature is intact.
 *
 * When no certificate is available (local dev builds), falls back to ad-hoc
 * signing so that electron-updater's ShipIt process can still validate the
 * code signature.
 *
 * Ad-hoc signing order (inside-out):
 *   1. All native binaries (.node, .dylib, .so) and node-pty spawn-helper executables
 *   2. All Frameworks (*.framework)
 *   3. All Helper apps (*.app inside Frameworks/)
 *   4. The main .app bundle
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

/**
 * Ad-hoc sign a single path. Failures are logged but non-fatal to avoid
 * breaking builds on edge-case binaries (e.g. debug symbols).
 *
 * @param {string} targetPath - Path to sign
 * @param {string} identity - Identity to use (default: '-' for ad-hoc)
 * @param {object} options - Additional options
 * @param {boolean} options.force - Force signing even if already signed
 * @param {boolean} options.timestamp - Include secure timestamp (for Developer ID)
 */
function codesign(targetPath, identity = '-', options = {}) {
  const forceFlag = options.force ? '--force' : '';
  const timestampFlag = options.timestamp ? '--timestamp' : '';
  const entitlementsFlag = options.entitlements ? `--entitlements "${options.entitlements}"` : '';
  const runtimeFlag = options.runtime ? '--options runtime' : '';
  const deepFlag = options.deep ? '--deep' : '';

  const maxRetries = 3;
  let lastError = null;

  for (let i = 0; i <= maxRetries; i++) {
    try {
      const cmd = `codesign ${forceFlag} ${deepFlag} --sign "${identity}" ${timestampFlag} ${runtimeFlag} ${entitlementsFlag} "${targetPath}"`.trim();
      execSync(cmd, {
        stdio: 'pipe',
        timeout: 60000,
      });
      return; // Success!
    } catch (err) {
      lastError = err;
      const stderr = err.stderr ? err.stderr.toString() : '';
      const stdout = err.stdout ? err.stdout.toString() : '';

      // Even though we piped, log it so the user sees the progress/error
      if (stdout) console.log(stdout);
      if (stderr) console.error(stderr);

      // Only retry if it looks like a timestamp service issue
      if (i < maxRetries && (stderr.includes('timestamp') || stderr.includes('service is not available') || stderr.includes('timed out'))) {
        console.warn(`[afterSign] Timestamp service error for ${targetPath}. Retrying (${i + 1}/${maxRetries})...`);
        execSync('sleep 2');
      } else {
        break;
      }
    }
  }

  if (lastError) {
    const errorMsg = `[afterSign] Failed to sign ${targetPath} after retries: ${lastError.message}`;
    console.error(errorMsg);
    throw new Error(errorMsg);
  }
}

/**
 * Recursively collect files matching the given extensions or exact filenames.
 */
function collectFiles(dir, extensions, filenames = []) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // Don't descend into .app or .framework bundles — they are signed as a unit
      if (entry.name.endsWith('.app') || entry.name.endsWith('.framework')) {
        continue;
      }
      results.push(...collectFiles(fullPath, extensions, filenames));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name);
      if (extensions.includes(ext) || filenames.includes(entry.name)) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

/**
 * Collect bundle directories (.app, .framework) at a given depth.
 */
function collectBundles(dir, extension) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name.endsWith(extension)) {
      results.push(path.join(dir, entry.name));
    }
  }
  return results;
}

module.exports = async function afterSign(context) {
  const platform = context.packager.platform.name;
  if (platform !== 'mac') return;

  const appOutDir = context.appOutDir;
  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(appOutDir, `${appName}.app`);

  if (!fs.existsSync(appPath)) {
    console.warn(`[afterSign] macOS app not found at ${appPath}, skipping`);
    return;
  }

  // ── Detect real (non-ad-hoc) code signature ───────────────────────────
  let identity = process.env.APPLE_SIGNING_IDENTITY || process.env.CSC_NAME;

  if (!identity) {
    try {
      console.log('[afterSign] No identity provided, searching for "Developer ID Application"...');
      const stdout = execSync('security find-identity -v -p codesigning', { encoding: 'utf8' });
      const match = stdout.match(/"(Developer ID Application: .*)"/);
      if (match) {
        identity = match[1];
        console.log(`[afterSign] Found identity: ${identity}`);
      }
    } catch (err) {
      console.error('[afterSign] Failed to find signing identity:', err.message);
    }
  }

  const useDeveloperID = !!identity;
  if (!useDeveloperID) {
    console.log('[afterSign] No Developer ID identity found. Falling back to ad-hoc signing.');
  }

  // ── Signing configuration ──────────────────────────────────────────────
  const signingIdentity = identity || '-';
  const timestamp = useDeveloperID;

  if (useDeveloperID) {
    console.log(`[afterSign] Developer ID signing ${appPath} with ${signingIdentity}...`);
  } else {
    console.log(`[afterSign] Ad-hoc signing ${appPath}...`);
  }

  const contentsPath = path.join(appPath, 'Contents');
  const frameworksPath = path.join(contentsPath, 'Frameworks');
  let signed = 0;

  // Helper to sign with proper options
  const doSign = (target, opts = {}) => {
    codesign(target, signingIdentity, { force: true, timestamp, ...opts });
    signed++;
  };

  // Step 1: Sign all native binaries and extensionless node-pty spawn helpers.
  const nativeBinaries = collectFiles(contentsPath, ['.node', '.dylib', '.so'], ['spawn-helper']);
  for (const bin of nativeBinaries) {
    doSign(bin, { runtime: path.basename(bin) === 'spawn-helper' });
  }
  if (nativeBinaries.length > 0) {
    console.log(`[afterSign]   Signed ${nativeBinaries.length} native binaries (.node/.dylib/.so/spawn-helper)`);
  }

  // Step 2: Special case — ShipIt (must sign before Squirrel.framework)
  const shipItPath = path.join(frameworksPath, 'Squirrel.framework/Versions/A/Resources/ShipIt');
  if (fs.existsSync(shipItPath)) {
    console.log('[afterSign]   Signing ShipIt with hardened runtime...');
    doSign(shipItPath, { runtime: true });
  }

  // Step 4: Sign all dylibs inside Electron Framework (deep signing misses these)
  const electronFrameworkLibs = path.join(frameworksPath, 'Electron Framework.framework', 'Versions', 'A', 'Libraries');
  if (fs.existsSync(electronFrameworkLibs)) {
    const dylibs = collectFiles(electronFrameworkLibs, ['.dylib']);
    for (const dylib of dylibs) {
      doSign(dylib, { runtime: true });
    }
    if (dylibs.length > 0) {
      console.log(`[afterSign]   Signed ${dylibs.length} dylibs in Electron Framework/Libraries`);
    }
  }

  // Step 5: Sign all Frameworks with --deep and runtime
  const frameworks = collectBundles(frameworksPath, '.framework');
  for (const fw of frameworks) {
    doSign(fw, { deep: true, runtime: true });
  }
  if (frameworks.length > 0) {
    console.log(`[afterSign]   Signed ${frameworks.length} frameworks (with --deep)`);
  }

  // Step 6: Sign all Helper apps with runtime and inherit entitlements
  const helperApps = collectBundles(frameworksPath, '.app');
  const inheritEntitlements = context.packager.config.mac?.entitlementsInherit || 'build/entitlements.mac.inherit.plist';
  for (const helper of helperApps) {
    doSign(helper, { deep: true, runtime: true, entitlements: inheritEntitlements });
  }
  if (helperApps.length > 0) {
    console.log(`[afterSign]   Signed ${helperApps.length} helper apps (with runtime + inherit entitlements)`);
  }

  // Step 7: Sign the main app bundle with entitlements
  const entitlements = context.packager.config.mac?.entitlements || 'build/entitlements.mac.plist';
  console.log(`[afterSign]   Signing main app bundle with entitlements: ${entitlements}`);
  doSign(appPath, { runtime: true, entitlements });

  console.log(`[afterSign] ${useDeveloperID ? 'Developer ID' : 'Ad-hoc'} signing complete — ${signed} components signed`);

  // Verify
  try {
    execSync(`codesign --verify --deep --strict "${appPath}"`, {
      stdio: 'pipe',
      timeout: 30000,
    });
    console.log('[afterSign] Signature verification passed (--deep --strict)');
  } catch (err) {
    const errorMsg = `[afterSign] Signature verification FAILED: ${err.stderr?.toString() || err.message}`;
    console.error(errorMsg);
    throw new Error(errorMsg);
  }
};
