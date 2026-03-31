import fs from 'fs';
import path from 'path';
import https from 'https';
import { createWriteStream } from 'fs';

/**
 * Download a file from a remote URL with progress reporting.
 * Returns the path to the downloaded file.
 */
export async function downloadFile(
  url: string,
  destPath: string,
  onProgress?: (message: string) => void
): Promise<string> {
  const dir = path.dirname(destPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  return new Promise<string>((resolve, reject) => {
    const file = createWriteStream(destPath);

    const request = https.get(url, (response) => {
      // Handle redirects
      if (response.statusCode === 301 || response.statusCode === 302) {
        const redirectUrl = response.headers.location;
        if (redirectUrl) {
          file.close();
          fs.unlinkSync(destPath);
          downloadFile(redirectUrl, destPath, onProgress).then(resolve, reject);
          return;
        }
      }

      if (response.statusCode !== 200) {
        file.close();
        fs.unlinkSync(destPath);
        reject(new Error(`HTTP ${response.statusCode}: ${response.statusMessage}`));
        return;
      }

      const totalBytes = parseInt(response.headers['content-length'] || '0', 10);
      let downloadedBytes = 0;
      let lastReportTime = 0;

      response.on('data', (chunk: Buffer) => {
        downloadedBytes += chunk.length;
        const now = Date.now();
        // Report progress at most once per second
        if (onProgress && (now - lastReportTime > 1000 || downloadedBytes === totalBytes)) {
          lastReportTime = now;
          if (totalBytes > 0) {
            const percent = Math.round((downloadedBytes / totalBytes) * 100);
            const downloaded = (downloadedBytes / 1024 / 1024).toFixed(1);
            const total = (totalBytes / 1024 / 1024).toFixed(1);
            onProgress(`[download] ${percent}% (${downloaded}MB / ${total}MB)`);
          } else {
            const downloaded = (downloadedBytes / 1024 / 1024).toFixed(1);
            onProgress(`[download] ${downloaded}MB downloaded`);
          }
        }
      });

      response.pipe(file);

      file.on('finish', () => {
        file.close();
        resolve(destPath);
      });
    });

    request.on('error', (err) => {
      file.close();
      if (fs.existsSync(destPath)) {
        fs.unlinkSync(destPath);
      }
      reject(err);
    });

    request.setTimeout(300000, () => {
      request.destroy();
      if (fs.existsSync(destPath)) {
        fs.unlinkSync(destPath);
      }
      reject(new Error('Download timed out (5 minutes)'));
    });
  });
}

/** Remote download URLs for bundled tools */
export const DOWNLOAD_URLS = {
  nodeWindows: 'https://yione-1347074397.cos.ap-shanghai.myqcloud.com/apps/node-windows-x64.zip',
  gitWindows: 'https://yione-1347074397.cos.ap-shanghai.myqcloud.com/apps/git-windows-x64.exe',
} as const;
