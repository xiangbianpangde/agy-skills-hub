import fs from 'node:fs';
import path from 'node:path';

export interface ManifestEntry {
  path: string;
  include_only?: string[];
  exclude?: string[];
}

export interface AgySkillsManifest {
  inherits?: Array<{
    path: string;
    include_only?: string[];
    exclude?: string[];
  }>;
  entries?: ManifestEntry[];
  exclude?: string[];
}

export interface ParsedManifestState {
  exists: boolean;
  hasInherits: boolean;
  inherits: AgySkillsManifest['inherits'];
  excludedNames: Set<string>;
  /** Normalized absolute entry path -> explicit include_only names (or null if whole dir). */
  entryIncludeOnlyByPath: Map<string, Set<string> | null>;
  entryExcludeByPath: Map<string, Set<string>>;
  raw: AgySkillsManifest;
}

export function normalizeDirPath(p: string): string {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function readSkillsManifest(manifestPath: string): ParsedManifestState {
  if (!fs.existsSync(manifestPath)) {
    return {
      exists: false,
      hasInherits: false,
      inherits: undefined,
      excludedNames: new Set(),
      entryIncludeOnlyByPath: new Map(),
      entryExcludeByPath: new Map(),
      raw: {},
    };
  }

  let parsed: AgySkillsManifest = {};
  try {
    const raw = fs.readFileSync(manifestPath, 'utf8');
    parsed = JSON.parse(raw) as AgySkillsManifest;
  } catch {
    parsed = {};
  }

  const excludedNames = new Set<string>(
    Array.isArray(parsed.exclude) ? parsed.exclude.filter((x) => typeof x === 'string') : []
  );
  const entryIncludeOnlyByPath = new Map<string, Set<string> | null>();
  const entryExcludeByPath = new Map<string, Set<string>>();

  if (Array.isArray(parsed.entries)) {
    for (const entry of parsed.entries) {
      if (!entry || typeof entry.path !== 'string') continue;
      const absPath = path.isAbsolute(entry.path)
        ? entry.path
        : path.resolve(path.dirname(manifestPath), entry.path);
      const key = normalizeDirPath(absPath);

      if (Array.isArray(entry.include_only)) {
        const existing = entryIncludeOnlyByPath.get(key);
        const set = existing instanceof Set ? existing : new Set<string>();
        for (const item of entry.include_only) {
          if (typeof item === 'string' && item.trim()) set.add(item.trim());
        }
        entryIncludeOnlyByPath.set(key, set);
      } else if (!entryIncludeOnlyByPath.has(key)) {
        entryIncludeOnlyByPath.set(key, null);
      }

      if (Array.isArray(entry.exclude)) {
        const set = entryExcludeByPath.get(key) ?? new Set<string>();
        for (const item of entry.exclude) {
          if (typeof item === 'string' && item.trim()) set.add(item.trim());
        }
        entryExcludeByPath.set(key, set);
      }
    }
  }

  const hasInherits = Array.isArray(parsed.inherits) && parsed.inherits.length > 0;
  return {
    exists: true,
    hasInherits,
    inherits: hasInherits ? parsed.inherits : undefined,
    excludedNames,
    entryIncludeOnlyByPath,
    entryExcludeByPath,
    raw: parsed,
  };
}

export interface DesiredManifestInput {
  /** Exact folder names to hide from AGY auto-discovered locations (e.g. ~/.gemini/config/skills). */
  exclude: string[];
  /** External directories and exact folder names to mount via include_only. */
  externalEntries: Array<{
    path: string;
    includeOnly: string[];
  }>;
  /** Preserve existing inherits array if present. */
  preserveInherits?: AgySkillsManifest['inherits'];
}

export function buildSkillsManifest(input: DesiredManifestInput): AgySkillsManifest {
  const out: AgySkillsManifest = {};

  if (input.preserveInherits && input.preserveInherits.length > 0) {
    out.inherits = input.preserveInherits;
  }

  // Deduplicate and sort external entries; never emit empty include_only arrays.
  const entriesByPath = new Map<string, Set<string>>();
  for (const item of input.externalEntries) {
    if (!item.path || item.includeOnly.length === 0) continue;
    const absPath = path.resolve(item.path);
    const set = entriesByPath.get(absPath) ?? new Set<string>();
    for (const name of item.includeOnly) {
      if (name && !name.includes('*')) set.add(name);
    }
    if (set.size > 0) {
      entriesByPath.set(absPath, set);
    }
  }

  const includeAllNames = new Set<string>();
  for (const set of entriesByPath.values()) {
    for (const name of set) includeAllNames.add(name);
  }

  // Never put the same dirName in both exclude and include_only.
  const excludeSet = new Set<string>();
  for (const name of input.exclude) {
    if (name && !name.includes('*') && !includeAllNames.has(name)) {
      excludeSet.add(name);
    }
  }

  if (excludeSet.size > 0) {
    out.exclude = Array.from(excludeSet).sort();
  }

  const entries: ManifestEntry[] = [];
  for (const [entryPath, names] of Array.from(entriesByPath.entries()).sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    entries.push({
      path: entryPath,
      include_only: Array.from(names).sort(),
    });
  }
  if (entries.length > 0) {
    out.entries = entries;
  }

  return out;
}

export function writeSkillsManifestAtomic(manifestPath: string, manifest: AgySkillsManifest): void {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  const bakPath = `${manifestPath}.bak`;
  if (fs.existsSync(manifestPath) && !fs.existsSync(bakPath)) {
    try {
      fs.copyFileSync(manifestPath, bakPath);
    } catch {
      // ignore backup failure if non-fatal
    }
  }
  const tmpPath = `${manifestPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, manifestPath);
}
