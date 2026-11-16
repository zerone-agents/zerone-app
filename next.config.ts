import type { NextConfig } from "next";
import pkg from "./package.json";

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' blob: https: wss: ws:",
  "media-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "frame-src 'self' https:",
  "frame-ancestors 'none'",
].join('; ');

const repositoryOnlyTraceExcludes = [
  './release/**/*',
  './docs/**/*',
  './src/**/*',
  './electron/**/*',
  './scripts/**/*',
  './build/**/*',
  './AGENTS.md',
  './ARCHITECTURE.md',
  './CONTEXT.md',
  './next.config.ts',
];

const nextConfig: NextConfig = {
  output: 'standalone',
  serverExternalPackages: [
    '@zerone-agent/agent-sdk',
    'better-sqlite3',
    'discord.js',
    '@discordjs/ws',
    'pdfjs-dist',
    'sharp',
    'ws',
  ],
  outputFileTracingIncludes: {
    '/*': ['./node_modules/@zerone-agent/agent-sdk/dist/tools/*.txt'],
  },
  outputFileTracingExcludes: {
    '/*': repositoryOnlyTraceExcludes,
  },
  env: {
    NEXT_PUBLIC_APP_VERSION: pkg.version,
    // Windows keeps the existing viewer until its scoped native access is implemented.
    NEXT_PUBLIC_TEST_UNIFIED_PREVIEW: process.env.NEXT_PUBLIC_TEST_UNIFIED_PREVIEW
      ?? (process.platform === 'darwin' ? '1' : '0'),
    AGENT_SDK_VERSION: pkg.dependencies['@zerone-agent/agent-sdk'],
  },
  allowedDevOrigins: ['127.0.0.1'],
  images: {
    remotePatterns: [{ protocol: 'https', hostname: '**' }],
  },
  async headers() {
    // Turbopack's development runtime needs `unsafe-eval`; the packaged app
    // does not, so enforce the production policy only for built artifacts.
    if (process.env.NODE_ENV !== 'production') return [];

    return [{
      source: '/:path*',
      headers: [{ key: 'Content-Security-Policy', value: contentSecurityPolicy }],
    }];
  },
};

export default nextConfig;
