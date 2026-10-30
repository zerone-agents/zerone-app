// Runtime workspaces and user data are read from their original paths, never
// from copies of this application's repository shipped in the desktop bundle.
export const repositoryOnlyDirectories = ['release', 'docs', 'src', 'electron', 'scripts', 'build'];
export const repositoryOnlyFiles = ['AGENTS.md', 'ARCHITECTURE.md', 'CONTEXT.md', 'next.config.ts'];
export const repositoryOnlyTraceExcludes = [
  ...repositoryOnlyDirectories.map(directory => `./${directory}/**/*`),
  ...repositoryOnlyFiles.map(file => `./${file}`),
];
