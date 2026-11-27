import fs from 'node:fs';
import path from 'node:path';
import { BUILTIN_ZH_TRANSLATIONS } from '../data/builtin-zh.js';
import { parseSkillFrontmatter } from '../shared/frontmatter.js';
import type {
  ConflictInfo,
  DoctorReport,
  SkillDetail,
  SkillItem,
  SourceConfig,
  SourceStatus,
  TranslationEntry,
} from '../shared/types.js';
import { getGitInfo } from './git-source.js';
import { normalizeDirPath, type ParsedManifestState } from './manifest.js';
import type { HubPaths } from './paths.js';

const BUILTIN_SLASH_COMMANDS = new Set([
  'swarm',
  'plan',
  'compact',
  'goal',
  'schedule',
  'browser',
  'grill-me',
  'teamwork',
  'learn',
  'boost',
  'plugin',
  'skills',
  'mcp',
  'agents',
  'hooks',
  'automation',
]);

function estimateTokens(name: string, description: string, skillMdPath: string): number {
  const chars = name.length + description.length + skillMdPath.length + 28;
  return Math.max(12, Math.ceil(chars / 3.5));
}

function getBuiltinSkillNames(builtinSkillsDir: string): Set<string> {
  const set = new Set<string>(BUILTIN_SLASH_COMMANDS);
  if (!fs.existsSync(builtinSkillsDir)) return set;
  try {
    for (const entry of fs.readdirSync(builtinSkillsDir, { withFileTypes: true })) {
      if (!entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink())) {
        set.add(entry.name);
      }
    }
  } catch {
    // ignore
  }
  return set;
}

function listImmediateSubdirs(dirPath: string): string[] {
  try {
    return fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

export function resolveTranslation(
  sourceId: string,
  dirName: string,
  customTranslations: Record<string, TranslationEntry>
): { entry?: TranslationEntry; isCustom: boolean } {
  const scopedKey = `${sourceId}:${dirName}`;
  if (customTranslations[scopedKey]) {
    return { entry: customTranslations[scopedKey], isCustom: true };
  }
  if (customTranslations[dirName]) {
    return { entry: customTranslations[dirName], isCustom: true };
  }
  if (BUILTIN_ZH_TRANSLATIONS[dirName]) {
    return { entry: BUILTIN_ZH_TRANSLATIONS[dirName], isCustom: false };
  }
  return { entry: undefined, isCustom: false };
}

export async function scanAllSources(
  sources: SourceConfig[],
  manifest: ParsedManifestState,
  customTranslations: Record<string, TranslationEntry>,
  paths: HubPaths
): Promise<{
  sources: SourceStatus[];
  skills: SkillItem[];
  doctor: DoctorReport;
}> {
  const builtinNames = getBuiltinSkillNames(paths.agyBuiltinSkillsDir);
  const items: SkillItem[] = [];
  const sourceStatuses: SourceStatus[] = [];

  for (const src of sources) {
    const exists = fs.existsSync(src.path);
    const gitInfo = src.kind === 'git' ? await getGitInfo(src.repoDir ?? src.path) : {};
    let skillCount = 0;
    let enabledCount = 0;

    if (exists) {
      const normalizedSourcePath = normalizeDirPath(src.path);
      const includedSet = manifest.entryIncludeOnlyByPath.get(normalizedSourcePath);
      const entryExcludedSet = manifest.entryExcludeByPath.get(normalizedSourcePath);

      let dirEntries: fs.Dirent[] = [];
      try {
        dirEntries = fs.readdirSync(src.path, { withFileTypes: true });
      } catch {
        dirEntries = [];
      }

      for (const dirent of dirEntries) {
        if (dirent.name.startsWith('.')) continue;
        const skillDirPath = path.join(src.path, dirent.name);
        let lstat: fs.Stats;
        try {
          lstat = fs.lstatSync(skillDirPath);
        } catch {
          continue;
        }
        const isSymlink = lstat.isSymbolicLink();
        let symlinkTarget: string | undefined;
        let brokenSymlink = false;
        let isDir = lstat.isDirectory();

        if (isSymlink) {
          try {
            symlinkTarget = fs.readlinkSync(skillDirPath);
            const stat = fs.statSync(skillDirPath);
            isDir = stat.isDirectory();
          } catch {
            brokenSymlink = true;
            isDir = true;
          }
        }

        if (!isDir) continue;
        skillCount++;

        const skillMdPath = path.join(skillDirPath, 'SKILL.md');
        const missingSkillMd = brokenSymlink || !fs.existsSync(skillMdPath);
        let rawContent = '';
        let byteSize = 0;
        if (!missingSkillMd) {
          try {
            rawContent = fs.readFileSync(skillMdPath, 'utf8');
            byteSize = Buffer.byteLength(rawContent, 'utf8');
          } catch {
            // ignore
          }
        }

        const fm = parseSkillFrontmatter(rawContent);
        const dirName = dirent.name;
        const name = fm.name || dirName;
        const description = fm.description || '';
        const subdirs = brokenSymlink ? [] : listImmediateSubdirs(skillDirPath);

        // Determine enabled state under AGY discovery + skills.json rules
        let enabled = false;
        let enabledNote: string | undefined;
        if (src.id === 'agy-personal') {
          enabled = !manifest.excludedNames.has(dirName);
        } else if (src.id === 'agy-cli-shared') {
          // Official docs: ~/.gemini/skills/ is auto-loaded by AGY CLI only and ignores manifest exclude
          enabled = true;
          enabledNote = '仅 AGY CLI 自动读取（App 不读，也不受 exclude 影响）';
        } else {
          const isExplicitlyIncluded =
            includedSet === null ? true : includedSet ? includedSet.has(dirName) : false;
          const isExcluded =
            manifest.excludedNames.has(dirName) || Boolean(entryExcludedSet?.has(dirName));
          enabled = isExplicitlyIncluded && !isExcluded;
        }

        if (enabled) enabledCount++;

        const { entry: zhEntry, isCustom } = resolveTranslation(src.id, dirName, customTranslations);
        const zhTitle = zhEntry?.zhTitle || '';
        const zhSummary = zhEntry?.zhSummary || '';
        const zhScenario = zhEntry?.zhScenario || '';
        const category = zhEntry?.category || (src.id === 'pstack' ? 'pstack 其他' : '未分类');
        const tags = Array.isArray(zhEntry?.tags) ? [...zhEntry.tags] : [];
        const dependsOn = Array.isArray(zhEntry?.dependsOn) ? [...zhEntry.dependsOn] : [];

        const builtinCollision =
          builtinNames.has(dirName) || builtinNames.has(name)
            ? `与 AGY 内置技能/命令 /${builtinNames.has(name) ? name : dirName} 同名`
            : undefined;

        items.push({
          id: `${src.id}:${dirName}`,
          sourceId: src.id,
          sourceLabel: src.zhLabel,
          dirName,
          name,
          description,
          enabled,
          enabledNote,
          manualOnly: fm.disableModelInvocation,
          slashCommandDisabled: fm.disableSlashCommand,
          skillMdPath,
          skillDirPath,
          isSymlink,
          symlinkTarget,
          brokenSymlink,
          missingSkillMd,
          hasScripts: subdirs.includes('scripts'),
          hasReferences: subdirs.includes('references'),
          hasAgents: subdirs.includes('agents'),
          hasPlaybooks: subdirs.includes('playbooks'),
          subdirs,
          estimatedTokens: enabled ? estimateTokens(name, description, skillMdPath) : 0,
          byteSize,
          zhTitle,
          zhSummary,
          zhScenario,
          category,
          tags,
          dependsOn,
          customNote: zhEntry?.note,
          isTranslated: Boolean(zhTitle || zhSummary),
          isCustomTranslation: isCustom,
          duplicateSources: [],
          builtinCollision,
          missingDependencies: [],
        });
      }
    }

    sourceStatuses.push({
      ...src,
      exists,
      skillCount,
      enabledCount,
      gitCommit: gitInfo.commit,
      gitDate: gitInfo.date,
      gitRemote: gitInfo.remote,
    });
  }

  // Group by dirName to annotate duplicates across sources
  const byDirName = new Map<string, SkillItem[]>();
  const enabledNames = new Set<string>();
  for (const item of items) {
    const arr = byDirName.get(item.dirName) ?? [];
    arr.push(item);
    byDirName.set(item.dirName, arr);
    if (item.enabled && !item.brokenSymlink && !item.missingSkillMd) {
      enabledNames.add(item.dirName);
      enabledNames.add(item.name);
    }
  }

  const conflicts: ConflictInfo[] = [];

  for (const [dirName, group] of byDirName.entries()) {
    if (group.length > 1) {
      for (const item of group) {
        item.duplicateSources = group
          .filter((other) => other.sourceId !== item.sourceId)
          .map((other) => other.sourceId);
      }
      const enabledIn = group.filter((g) => g.enabled);
      conflicts.push({
        id: `dup:${dirName}`,
        severity: enabledIn.length > 1 ? 'warning' : 'info',
        kind: 'duplicate_dir',
        title: `重复技能目录：${dirName}`,
        detail:
          enabledIn.length > 1
            ? `该技能同时在多个已启用位置存在（${enabledIn.map((g) => g.sourceLabel).join('、')}），将按优先级覆盖生效。`
            : `在 ${group.map((g) => g.sourceLabel).join('、')} 中均存在副本（当前仅 ${enabledIn.map((g) => g.sourceLabel).join('、') || '未'}启用）。`,
        dirName,
        affectedSkillIds: group.map((g) => g.id),
      });
    }
  }

  for (const item of items) {
    // Companion dependency check
    if (item.enabled && item.dependsOn.length > 0) {
      const missing = item.dependsOn.filter((dep) => !enabledNames.has(dep));
      item.missingDependencies = missing;
      if (missing.length > 0) {
        conflicts.push({
          id: `dep:${item.id}`,
          severity: 'warning',
          kind: 'missing_dependency',
          title: `${item.dirName} 缺少联动依赖：${missing.join(', ')}`,
          detail: `${item.zhTitle || item.dirName} 已启用，但其关联依赖（${missing.join('、')}）当前未开启，可能影响执行效果。`,
          dirName: item.dirName,
          affectedSkillIds: [item.id],
        });
      }
    }

    if (item.brokenSymlink) {
      conflicts.push({
        id: `broken:${item.id}`,
        severity: 'error',
        kind: 'broken_symlink',
        title: `损坏的软链接：${item.dirName}`,
        detail: `指向 ${item.symlinkTarget || '未知路径'} 的软链接目标不存在，请检查原项目目录或关闭该技能。`,
        dirName: item.dirName,
        affectedSkillIds: [item.id],
      });
    } else if (item.missingSkillMd) {
      conflicts.push({
        id: `noskillmd:${item.id}`,
        severity: 'warning',
        kind: 'missing_skill_md',
        title: `缺少 SKILL.md：${item.dirName}`,
        detail: `目录 ${item.skillDirPath} 中未找到 SKILL.md，AGY 无法加载该技能。`,
        dirName: item.dirName,
        affectedSkillIds: [item.id],
      });
    }

    if (item.enabled && item.builtinCollision) {
      conflicts.push({
        id: `builtin:${item.id}`,
        severity: 'warning',
        kind: 'builtin_collision',
        title: `内置命令冲突风险：/${item.dirName}`,
        detail: `${item.sourceLabel} 中的 ${item.dirName} ${item.builtinCollision}，同时开启可能覆盖或混淆命令，建议保持关闭或注意优先级。`,
        dirName: item.dirName,
        affectedSkillIds: [item.id],
      });
    }
  }

  const totalEnabled = items.filter((i) => i.enabled).length;
  const totalEstimatedTokens = items.reduce((sum, i) => sum + i.estimatedTokens, 0);

  const codexItems = items.filter((i) => i.sourceId === 'codex');
  const codexAlsoInAgy = codexItems
    .filter((i) => i.duplicateSources.includes('agy-personal'))
    .map((i) => i.dirName);
  const cliSharedDups = items
    .filter((i) => i.sourceId === 'agy-cli-shared' && i.duplicateSources.length > 0)
    .map((i) => i.dirName);
  const cliSharedSuffix =
    cliSharedDups.length > 0
      ? `（此外 ${cliSharedDups.join('、')} 在 ~/.gemini/skills/ 也有一份仅供 AGY CLI 读取的副本）`
      : '';
  const codexExplanation =
    codexAlsoInAgy.length > 0
      ? `AGY 桌面 App 默认不会自动扫描 ~/.codex/skills/。之所以你之前在 AGY 里看到了部分 Codex 技能，是因为 ${codexAlsoInAgy.join('、')} 这 ${codexAlsoInAgy.length} 个技能在 ~/.gemini/config/skills/ 中存在独立副本${cliSharedSuffix}。而 ~/.codex/skills/ 里独有的技能此前并未进入 AGY；现在可以通过本 Hub 按需开关挂载。`
      : 'AGY 桌面 App 不会自动扫描 ~/.codex/skills/。你可以在本 Hub 中按需单独开启 ~/.codex/skills/ 里的技能挂载给 AGY 使用，无需手动复制目录。';

  return {
    sources: sourceStatuses,
    skills: items,
    doctor: {
      conflicts,
      totalEnabled,
      totalEstimatedTokens,
      codexExplanation,
      hotReloadNote:
        '开关通过写入官方 ~/.gemini/config/skills.json 清单生效（不移动原目录、不破坏软链）。AGY 在下一轮对话会自动重新读取该配置，无需重启应用；若使用终端 CLI，可执行 /skills reload 立即刷新。',
      skillsJsonExists: manifest.exists,
      skillsJsonPath: paths.agySkillsJsonPath,
      hasInheritsInManifest: manifest.hasInherits,
    },
  };
}

export function readSkillDetailFromDisk(item: SkillItem): SkillDetail {
  let content = '';
  if (!item.missingSkillMd) {
    try {
      content = fs.readFileSync(item.skillMdPath, 'utf8');
    } catch {
      content = '';
    }
  }

  const fileTree: string[] = [];
  const walk = (dir: string, prefix: string, depth: number) => {
    if (depth > 2 || fileTree.length > 80) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      fileTree.push(e.isDirectory() ? `${rel}/` : rel);
      if (e.isDirectory()) {
        walk(path.join(dir, e.name), rel, depth + 1);
      }
    }
  };
  if (!item.brokenSymlink && fs.existsSync(item.skillDirPath)) {
    walk(item.skillDirPath, '', 0);
  }

  return {
    ...item,
    content,
    fileTree,
  };
}
