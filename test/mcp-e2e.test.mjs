import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = path.join(root, 'dist', 'server.mjs');
const uiHtmlPath = path.join(root, 'dist', 'ui.html');

function createMcpClient(proc) {
  let buf = '';
  const pending = new Map();
  let nextId = 1;

  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    while (true) {
      const idx = buf.indexOf('\n');
      if (idx === -1) break;
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    }
  });

  return {
    request(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    notify(method, params = {}) {
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    },
  };
}

test('MCP App server exposes SEP-1865 + Antigravity metadata, valid UI HTML, and working tools', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-hub-mcp-e2e-'));
  const agyConfigDir = path.join(tmp, 'agy-config');
  const agySkills = path.join(tmp, 'agy-skills');
  const codexSkills = path.join(tmp, 'codex-skills');
  const agentsSkills = path.join(tmp, 'agents-skills');
  const pstackSkills = path.join(tmp, 'pstack-skills');
  const stateDir = path.join(tmp, 'state');
  const skillsJson = path.join(tmp, 'skills.json');

  for (const d of [agyConfigDir, agySkills, codexSkills, agentsSkills, pstackSkills, stateDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.writeFileSync(
    path.join(agyConfigDir, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        demo: { command: 'node', args: ['demo.js'] },
      },
    }),
    'utf8'
  );
  fs.mkdirSync(path.join(agySkills, 'sample-a'), { recursive: true });
  fs.writeFileSync(
    path.join(agySkills, 'sample-a', 'SKILL.md'),
    '---\nname: sample-a\ndescription: Sample skill A\n---\n# Sample A\n',
    'utf8'
  );
  fs.mkdirSync(path.join(pstackSkills, 'reframe'), { recursive: true });
  fs.writeFileSync(
    path.join(pstackSkills, 'reframe', 'SKILL.md'),
    '---\nname: reframe\ndescription: Reframe skill\ndisable-model-invocation: true\n---\n# Reframe\n',
    'utf8'
  );

  const proc = spawn(
    'node',
    [
      serverPath,
      '--ui-html',
      uiHtmlPath,
      '--agy-config-dir',
      agyConfigDir,
      '--state-dir',
      stateDir,
      '--agy-skills-dir',
      agySkills,
      '--codex-skills-dir',
      codexSkills,
      '--agents-skills-dir',
      agentsSkills,
      '--pstack-skills-dir',
      pstackSkills,
      '--skills-json',
      skillsJson,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  );

  try {
    const client = createMcpClient(proc);
    const initRes = await client.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'e2e-test', version: '1.0.0' },
    });
    assert.equal(initRes.serverInfo.name, 'skills-hub');
    client.notify('notifications/initialized', {});

    const toolsRes = await client.request('tools/list');
    const openTool = toolsRes.tools.find((t) => t.name === 'open_skills_hub');
    assert.ok(openTool, 'open_skills_hub must exist');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://skills-hub/app.html');
    assert.deepEqual(openTool._meta?.['com.google.antigravity/ui']?.entrypoints, [
      { type: 'aux_pane', title: 'Skills Hub' },
      { type: 'global', title: 'Skills Hub' },
    ]);

    const appOnlyTool = toolsRes.tools.find((t) => t.name === 'hub_toggle_skill');
    assert.ok(appOnlyTool);
    assert.deepEqual(appOnlyTool._meta?.ui?.visibility, ['app']);

    const resourcesRes = await client.request('resources/list');
    const uiRes = resourcesRes.resources.find((r) => r.uri === 'ui://skills-hub/app.html');
    assert.ok(uiRes);
    assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');

    const readRes = await client.request('resources/read', { uri: 'ui://skills-hub/app.html' });
    const htmlItem = readRes.contents[0];
    assert.equal(htmlItem.mimeType, 'text/html;profile=mcp-app');
    assert.ok(htmlItem.text.length > 1000 && Buffer.byteLength(htmlItem.text, 'utf8') < 10 * 1024 * 1024);
    assert.ok(!/<script[^>]+src=/i.test(htmlItem.text), 'must not have external script src');
    assert.ok(!/<link[^>]+href=["']https?:/i.test(htmlItem.text), 'must not have external CSS href');
    assert.ok(htmlItem.text.includes('ui/initialize'), 'must bundle ext-apps App handshake');
    assert.ok(htmlItem.text.includes('data-tab="mcp"'), 'UI HTML must include MCP management tab');
    assert.ok(htmlItem.text.includes('hub_save_mcp'), 'UI HTML must bundle MCP save tool call');

    // Call open_skills_hub with {} (entrypoint style) and check payload < 1 MiB
    const openCall = await client.request('tools/call', {
      name: 'open_skills_hub',
      arguments: { tab: 'mcp' },
    });
    assert.ok(!openCall.isError);
    assert.ok(Buffer.byteLength(JSON.stringify(openCall), 'utf8') < 1024 * 1024);
    assert.ok(openCall.structuredContent.skills.some((s) => s.id === 'agy-personal:sample-a'));
    assert.ok(openCall.structuredContent.mcpServers.some((m) => m.id === 'global:demo'));
    assert.equal(openCall.structuredContent.initialFilter?.tab, 'mcp');
    assert.equal(openCall.structuredContent.budget?.rulesLimit, 20000);
    assert.equal(openCall.structuredContent.budget?.otherLimit, 20000);
    assert.ok(openCall.structuredContent.budget?.categories?.rules);
    assert.ok(openCall.structuredContent.budget?.categories?.skills);
    assert.ok(openCall.structuredContent.budget?.categories?.agents);
    assert.ok(openCall.structuredContent.budget?.categories?.mcp);

    // Toggle via app-only tool and verify detail read
    const toggleCall = await client.request('tools/call', {
      name: 'hub_toggle_skill',
      arguments: { id: 'pstack:reframe', enabled: true },
    });
    assert.ok(!toggleCall.isError);
    assert.equal(
      toggleCall.structuredContent.skills.find((s) => s.id === 'pstack:reframe')?.enabled,
      true
    );

    const detailCall = await client.request('tools/call', {
      name: 'hub_get_skill_detail',
      arguments: { id: 'pstack:reframe' },
    });
    assert.ok(detailCall.structuredContent.content.includes('# Reframe'));

    // MCP app-only & model tools E2E
    const mcpToggleCall = await client.request('tools/call', {
      name: 'hub_toggle_mcp',
      arguments: { id: 'global:demo', enabled: false },
    });
    assert.ok(!mcpToggleCall.isError);
    assert.equal(
      mcpToggleCall.structuredContent.mcpServers.find((m) => m.id === 'global:demo')?.effectiveEnabled,
      false
    );

    const mcpSaveCall = await client.request('tools/call', {
      name: 'hub_save_mcp',
      arguments: {
        name: 'remote-api',
        transport: 'http',
        url: 'https://example.com/mcp',
      },
    });
    assert.ok(!mcpSaveCall.isError);
    assert.ok(mcpSaveCall.structuredContent.mcpServers.some((m) => m.id === 'global:remote-api'));

    const mcpDetailCall = await client.request('tools/call', {
      name: 'hub_get_mcp_detail',
      arguments: { id: 'global:remote-api' },
    });
    assert.ok(!mcpDetailCall.isError);
    assert.equal(mcpDetailCall.structuredContent.url, 'https://example.com/mcp');

    const mcpListCall = await client.request('tools/call', {
      name: 'skills_hub_manage',
      arguments: { action: 'mcp_list' },
    });
    assert.ok(!mcpListCall.isError);
    assert.ok(mcpListCall.content[0].text.includes('remote-api'));

    const mcpRemoveCall = await client.request('tools/call', {
      name: 'hub_remove_mcp',
      arguments: { id: 'global:remote-api' },
    });
    assert.ok(!mcpRemoveCall.isError);
    assert.equal(
      mcpRemoveCall.structuredContent.mcpServers.some((m) => m.id === 'global:remote-api'),
      false
    );
  } finally {
    proc.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
