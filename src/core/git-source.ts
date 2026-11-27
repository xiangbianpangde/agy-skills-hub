import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const GIT_INFO_TTL_MS = 10 * 60_000;
const gitInfoCache = new Map<string, { at: number; info: GitInfo }>();

export interface GitInfo {
  commit?: string;
  date?: string;
  remote?: string;
}

export function parseGitHubInput(rawUrl: string): { repoUrl: string; slug: string } {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
    return {
      repoUrl: `https://github.com/${trimmed}.git`,
      slug: trimmed.split('/')[1].toLowerCase().replace(/[^a-z0-9-_]/g, '-'),
    };
  }
  const normalized = trimmed.endsWith('.git') ? trimmed : trimmed;
  const parts = trimmed.replace(/\.git$/, '').split('/').filter(Boolean);
  const last = parts[parts.length - 1] ?? 'custom-skills';
  return {
    repoUrl: normalized,
    slug: last.toLowerCase().replace(/[^a-z0-9-_]/g, '-') || 'custom-skills',
  };
}

export async function getGitInfo(repoDir: string | undefined): Promise<GitInfo> {
  if (!repoDir || !fs.existsSync(path.join(repoDir, '.git'))) {
    return {};
  }
  const cached = gitInfoCache.get(repoDir);
  if (cached && Date.now() - cached.at < GIT_INFO_TTL_MS) {
    return cached.info;
  }
  try {
    const { stdout: logOut } = await execFileAsync(
      'git',
      ['-C', repoDir, 'log', '-1', '--format=%h|%cs'],
      { timeout: 5000 }
    );
    const [commit, date] = logOut.trim().split('|');
    let remote = '';
    try {
      const { stdout: remOut } = await execFileAsync(
        'git',
        ['-C', repoDir, 'remote', 'get-url', 'origin'],
        { timeout: 5000 }
      );
      remote = remOut.trim();
    } catch {
      // ignore missing remote
    }
    const info: GitInfo = {
      commit: commit || undefined,
      date: date || undefined,
      remote: remote || undefined,
    };
    gitInfoCache.set(repoDir, { at: Date.now(), info });
    return info;
  } catch {
    return {};
  }
}

export async function cloneGitRepo(repoUrl: string, targetDir: string): Promise<string> {
  gitInfoCache.delete(targetDir);
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  const { stdout, stderr } = await execFileAsync(
    'git',
    ['clone', '--depth', '1', repoUrl, targetDir],
    { timeout: 60000 }
  );
  return (stdout + '\n' + stderr).trim();
}

export async function pullGitRepo(repoDir: string): Promise<string> {
  gitInfoCache.delete(repoDir);
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    throw new Error(`目录不是有效的 Git 仓库: ${repoDir}`);
  }
  const { stdout, stderr } = await execFileAsync(
    'git',
    ['-C', repoDir, 'pull', '--ff-only'],
    { timeout: 60000 }
  );
  return (stdout + '\n' + stderr).trim() || 'Already up to date.';
}
