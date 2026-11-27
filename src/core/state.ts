import fs from 'node:fs';
import path from 'node:path';
import type { LangMode, Preset, SourceConfig, TranslationEntry } from '../shared/types.js';

export interface HubPersistedState {
  version: 1;
  langMode: LangMode;
  customSources: SourceConfig[];
  customPresets: Preset[];
  translations: Record<string, TranslationEntry>;
}

const DEFAULT_STATE: HubPersistedState = {
  version: 1,
  langMode: 'bilingual',
  customSources: [],
  customPresets: [],
  translations: {},
};

export function loadHubState(statePath: string): HubPersistedState {
  try {
    if (!fs.existsSync(statePath)) {
      return structuredClone(DEFAULT_STATE);
    }
    const raw = fs.readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<HubPersistedState>;
    return {
      version: 1,
      langMode:
        parsed.langMode === 'zh' || parsed.langMode === 'en' || parsed.langMode === 'bilingual'
          ? parsed.langMode
          : 'bilingual',
      customSources: Array.isArray(parsed.customSources) ? parsed.customSources : [],
      customPresets: Array.isArray(parsed.customPresets) ? parsed.customPresets : [],
      translations:
        parsed.translations && typeof parsed.translations === 'object' ? parsed.translations : {},
    };
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

export function saveHubState(statePath: string, state: HubPersistedState): void {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tmpPath = `${statePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, statePath);
}
