export interface ParsedFrontmatter {
  name?: string;
  description?: string;
  disableModelInvocation: boolean;
  disableSlashCommand: boolean;
  body: string;
  hasFrontmatter: boolean;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    const inner = trimmed.slice(1, -1);
    if (trimmed.startsWith('"')) {
      return inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\').replace(/\\n/g, ' ');
    }
    return inner.replace(/''/g, "'");
  }
  return trimmed;
}

function parseBool(value: string | undefined): boolean {
  if (!value) return false;
  return unquote(value).toLowerCase() === 'true';
}

export function parseSkillFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---')) {
    return {
      disableModelInvocation: false,
      disableSlashCommand: false,
      body: normalized,
      hasFrontmatter: false,
    };
  }

  const lines = normalized.split('\n');
  if (lines[0].trim() !== '---') {
    return {
      disableModelInvocation: false,
      disableSlashCommand: false,
      body: normalized,
      hasFrontmatter: false,
    };
  }

  let endIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      endIndex = i;
      break;
    }
  }

  if (endIndex === -1) {
    return {
      disableModelInvocation: false,
      disableSlashCommand: false,
      body: normalized,
      hasFrontmatter: false,
    };
  }

  const fmLines = lines.slice(1, endIndex);
  const body = lines.slice(endIndex + 1).join('\n').replace(/^\n+/, '');
  const fields: Record<string, string> = {};

  let i = 0;
  while (i < fmLines.length) {
    const line = fmLines[i];
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) {
      i++;
      continue;
    }
    const key = match[1];
    const rest = match[2].trim();
    if (rest === '>' || rest === '>-' || rest === '|' || rest === '|-') {
      const isLiteral = rest.startsWith('|');
      const blockLines: string[] = [];
      let baseIndent = -1;
      i++;
      while (i < fmLines.length) {
        const nextLine = fmLines[i];
        if (nextLine.trim() === '') {
          blockLines.push('');
          i++;
          continue;
        }
        const indentMatch = /^([ \t]+)(.*)$/.exec(nextLine);
        if (!indentMatch) {
          break;
        }
        if (baseIndent === -1) {
          baseIndent = indentMatch[1].length;
        }
        blockLines.push(nextLine.slice(Math.min(baseIndent, indentMatch[1].length)));
        i++;
      }
      const cleaned = blockLines.join(isLiteral ? '\n' : ' ').replace(/\s+/g, ' ').trim();
      fields[key] = cleaned;
      continue;
    }
    fields[key] = unquote(rest);
    i++;
  }

  return {
    name: fields['name'] || undefined,
    description: fields['description'] || undefined,
    disableModelInvocation: parseBool(fields['disable-model-invocation']),
    disableSlashCommand: parseBool(fields['disable-slash-command']),
    body,
    hasFrontmatter: true,
  };
}
