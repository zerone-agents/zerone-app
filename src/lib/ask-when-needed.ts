import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'shell-quote';

const exempt = new Set(['.env.example', '.env.sample', '.env.template']);
const sensitive = /^(?:id_rsa|id_ed25519|id_ecdsa|credentials)(?:$|[-_]|\.(?:bak|backup|copy|disabled|key|old|orig|pem|save|tmp)$)/;
const dangerous = new Set([
  'shutdown', 'halt', 'poweroff', 'reboot', 'bcdedit', 'diskpart', 'format',
  'restart-computer', 'stop-computer', 'mkfs', 'wipefs',
]);
const wrappers = new Set(['sudo', 'doas', 'env', 'command', 'exec', 'nohup', 'builtin', 'nice', 'busybox']);
const valueOptions = new Set([
  '-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '--close-from',
  '-T', '--command-timeout', '-U', '--other-user', '-r', '--role', '-t', '--type',
  '--unset', '--chdir', '-a', '-n', '--adjustment',
]);

function protectedPath(value: string): boolean {
  const parts = value.toLowerCase().split(/[\\/]/);
  const name = parts.at(-1) ?? '';
  return parts.includes('.git') || sensitive.test(name) || name === '.env'
    || (name.startsWith('.env.') && !exempt.has(name));
}

function dangerousRemoval(args: string[]): boolean {
  let recursive = false;
  let force = false;
  let options = true;
  const targets = [];
  for (const arg of args) {
    if (options && arg === '--') options = false;
    else if (options && arg === '--recursive') recursive = true;
    else if (options && arg === '--force') force = true;
    else if (options && /^-[a-zA-Z]+$/.test(arg)) {
      recursive ||= /[rR]/.test(arg);
      force ||= arg.includes('f');
    } else targets.push(arg);
  }
  return recursive && force && (!targets.length || targets.some(target =>
    !/^\/(?:tmp|temp)(?:\/|$)/.test(target) || target.split('/').includes('..') || /[$`*?\[\]~]/.test(target)
  ));
}

function protectedArgument(word: string): boolean {
  return protectedPath(word.slice(word.indexOf('=') + 1));
}

const gitValueOptions = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env']);
const gitFlags = new Set([
  '-p', '-P', '--no-pager', '--paginate', '--bare', '--no-replace-objects',
  '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs',
  '--no-optional-locks',
]);

// Only skip known Git global options. Their values are still checked as paths.
function gitSubcommandIndex(args: string[]): number {
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (gitFlags.has(arg)) i++;
    else if (gitValueOptions.has(arg)) i += 2;
    else if (arg.includes('=') && gitValueOptions.has(arg.split('=', 1)[0])) i++;
    else break;
  }
  return i;
}

function accessesProtectedPath(name: string, args: string[]): boolean {
  // Redirects are checked by inspectShell even for text-only commands.
  if (name === 'echo' || name === 'printf') return false;
  if (name !== 'git') return args.some(protectedArgument);
  const subcommand = gitSubcommandIndex(args);
  if (args[subcommand] !== 'log') return args.some(protectedArgument);
  if (args.slice(0, subcommand).some(protectedArgument)) return true;
  let options = true;
  for (let i = subcommand + 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') options = false;
    if (options && arg === '--grep') { i++; continue; }
    if (options && arg.startsWith('--grep=')) continue;
    if (protectedArgument(arg)) return true;
  }
  return false;
}

function inspectCommand(words: string[], depth: number): boolean {
  let i = 0;
  while (i < words.length) {
    const word = words[i++];
    if (protectedArgument(word)) return true;
    if (/^\w+=/.test(word) || ['if', 'then', 'else', 'do', '!', '{', 'while'].includes(word)) continue;
    const name = path.posix.basename(word.replaceAll('\\', '/')).toLowerCase().replace(/\.exe$/, '');
    if (wrappers.has(name)) {
      while (words[i]?.startsWith('-')) {
        const option = words[i++];
        if (protectedArgument(option)) return true;
        if (option === '--') break;
        if (name === 'command' && /^-[a-zA-Z]*[vV]/.test(option)) return false;
        if (name === 'env' && ['-S', '--split-string'].includes(option)) return inspectShell(words[i] ?? '', depth + 1);
        if (valueOptions.has(option) && !(option === '-n' && name === 'sudo')) {
          if (protectedArgument(words[i++] ?? '')) return true;
        }
      }
      continue;
    }
    const args = words.slice(i);
    if (accessesProtectedPath(name, args)) return true;
    if (dangerous.has(name) || name.startsWith('mkfs.')) return true;
    if (name === 'rm') return dangerousRemoval(args);
    if (name === 'remove-item') return args.some(a => /^-recurse$/i.test(a)) && args.some(a => /^-force$/i.test(a));
    if (name === 'init' || name === 'telinit') return args.some(a => a === '0' || a === '6');
    if (name === 'systemctl') return args.some(a => ['poweroff', 'reboot', 'halt', 'kexec'].includes(a));
    if (name === 'dd') return args.some(a => /^of=\/dev\/(?!null$|zero$|full$|u?random$|std(?:in|out|err)$)/.test(a));
    if (name === 'eval') return inspectShell(args.join(' '), depth + 1);
    if (/^(?:sh|bash|dash|zsh|ksh|ash)$/.test(name)) {
      const index = args.findIndex(a => /^-[a-zA-Z]*c/.test(a));
      return index >= 0 && inspectShell(args[index + 1] ?? '', depth + 1);
    }
    break;
  }
  return false;
}

// Inspect literal commands without expanding variables or executing shell code.
// As in Kimi's YOLO mode, dynamic syntax alone doesn't require confirmation.
function inspectShell(source: string, depth = 0): boolean {
  if (depth > 4 || source.length > 100_000) return true;
  for (const line of source.replace(/\\\r?\n/g, '').split(/\r?\n/)) {
    // Quoted command substitutions can stay inside a single shell-quote token.
    for (const match of line.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) {
      if (inspectShell(match[1] ?? match[2], depth + 1)) return true;
    }
    let words: string[] = [];
    try {
      let redirect = false;
      for (const entry of parse(line, key => '$' + key)) {
        if (typeof entry !== 'string' && 'comment' in entry) break;
        if (typeof entry === 'string' || entry.op === 'glob') {
          const word = typeof entry === 'string' ? entry : entry.pattern;
          if (redirect) {
            if (protectedPath(word)) return true;
            redirect = false;
          } else words.push(word);
        } else if (['<', '>', '>>', '>&', '<&', '<<<'].includes(entry.op)) {
          redirect = true;
        } else {
          if (inspectCommand(words, depth)) return true;
          words = [];
          redirect = false;
        }
      }
    } catch {
      // Unsupported parameter expansions can still contain literal commands.
      if (line.split(/[<>\s]+/).some(protectedArgument)) return true;
      if (line.split(/[;&|()]/).some(part => inspectCommand(part.trim().split(/\s+/), depth))) return true;
    }
    if (inspectCommand(words, depth)) return true;
  }
  return false;
}

export function needsConfirmation(tool: string, input: Record<string, unknown>, cwd: string): boolean {
  if (tool === 'ExitPlanMode') return true;
  if (tool === 'Bash' && typeof input.command === 'string' && inspectShell(input.command)) return true;
  for (const value of [input.file_path, input.path, tool === 'Glob' && input.pattern]) {
    if (typeof value !== 'string' || !value) continue;
    if (protectedPath(value) || protectedPath(path.resolve(cwd, value))) return true;
    try {
      if (protectedPath(fs.realpathSync(path.resolve(cwd, value)))) return true;
    } catch { /* New files may not yet exist. */ }
  }
  return false;
}
