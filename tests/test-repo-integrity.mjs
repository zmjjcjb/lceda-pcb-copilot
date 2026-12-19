import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const plugin = JSON.parse(fs.readFileSync(path.join(repoRoot, 'plugin.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const mcpExample = JSON.parse(fs.readFileSync(path.join(repoRoot, 'mcp_config.example.json'), 'utf8'));

assert.equal(plugin.name, 'lceda-pcb-copilot');
assert.equal(plugin.version, pkg.version, 'plugin.json and package.json versions must match');
assert.ok(mcpExample.mcpServers, 'mcp_config.example.json must define mcpServers');

// Antigravity strict MCP naming rules: <= 64 chars total and ^[a-zA-Z0-9_]+$ for tool names
const expectedTools = {
  'micu-knowledge': ['selection_context', 'parts_search', 'part_detail', 'parameter_lookup', 'datasheet_search', 'datasheet_read', 'datasheet_jobs'],
  'lceda-pro': ['lceda_pro_help', 'lceda_pro_discover', 'lceda_pro_call'],
  ltspice: ['list_open_designs', 'open_design', 'get_active_design_path', 'read_raw_waveforms', 'export_raw_waveforms', 'list_ltspice_reference_docs'],
};
for (const [serverKey, tools] of Object.entries(expectedTools)) {
  assert.ok(mcpExample.mcpServers[serverKey], `missing server "${serverKey}" in mcp_config.example.json`);
  for (const t of tools) {
    assert.match(t, /^[a-zA-Z0-9_]+$/, `invalid tool name: ${t}`);
    const full = `mcp_${plugin.name}_${serverKey}_${t}`;
    assert.ok(full.length <= 64, `tool name exceeds 64-char limit (${full.length}): ${full}`);
  }
}

// Verify every skill directory has SKILL.md with matching frontmatter name
const skillsDir = path.join(repoRoot, 'skills');
const expectedSkills = ['datasheet-to-lib', 'fab-release', 'pcb-design-workflow', 'pcb-layout', 'pcb-master', 'pcb-review', 'pcb-studio', 'sch-beautify', 'spice-sim'];
const actualSkills = fs.readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
assert.deepEqual(actualSkills, expectedSkills, 'expected 9 modular skills');

for (const name of actualSkills) {
  const mdPath = path.join(skillsDir, name, 'SKILL.md');
  assert.ok(fs.existsSync(mdPath), `missing ${mdPath}`);
  const text = fs.readFileSync(mdPath, 'utf8');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  assert.ok(m, `missing YAML frontmatter in skills/${name}/SKILL.md`);
  assert.match(m[1], new RegExp(`^name:\\s*${name}\\s*$`, 'm'), `frontmatter name mismatch in skills/${name}/SKILL.md`);
  assert.match(m[1], /^description:/m, `missing description in skills/${name}/SKILL.md`);
}

// Verify pcb-auditor stays strictly read-only
const auditor = fs.readFileSync(path.join(repoRoot, 'agents', 'pcb-auditor.md'), 'utf8');
assert.match(auditor, /^tools:\s*\[read_file\]\s*$/m, 'pcb-auditor must remain strictly read-only');
assert.match(auditor, /^subagent:\s*true\s*$/m);

// Verify pcb-master subagent & craftsmanship handbook exist
const masterPath = path.join(repoRoot, 'agents', 'pcb-master.md');
assert.ok(fs.existsSync(masterPath), 'missing agents/pcb-master.md');
const master = fs.readFileSync(masterPath, 'utf8');
assert.match(master, /^name:\s*pcb-master\s*$/m);
assert.match(master, /^subagent:\s*true\s*$/m);
assert.ok(
  fs.existsSync(path.join(repoRoot, 'skills', 'pcb-layout', 'references', 'master-craftsmanship.md')),
  'missing skills/pcb-layout/references/master-craftsmanship.md',
);

// Verify v2.0 workspace entry points & Claude Code plugin manifests
assert.ok(fs.existsSync(path.join(repoRoot, 'AGENTS.md')), 'missing root AGENTS.md');
const claudeMd = fs.readFileSync(path.join(repoRoot, 'CLAUDE.md'), 'utf8');
assert.match(claudeMd, /@AGENTS\.md/, 'CLAUDE.md must import @AGENTS.md');
assert.ok(fs.existsSync(path.join(repoRoot, 'projects', 'README.md')), 'missing projects/README.md');
assert.ok(fs.existsSync(path.join(repoRoot, 'index.html')), 'missing root index.html');
assert.ok(fs.existsSync(path.join(repoRoot, 'open-studio.cmd')), 'missing open-studio.cmd');
for (const rel of ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json']) {
  const full = path.join(repoRoot, rel);
  assert.ok(fs.existsSync(full), `missing ${rel}`);
  const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
  const ver = parsed.version || parsed.metadata?.version;
  assert.equal(ver, plugin.version, `${rel} version must match plugin.json`);
}

// Sanitization scan: no personal home path, secret tokens, or hardcoded personal workspaces
const forbidden = [
  /C:\\Users\\123/i,
  /\/Users\/123/i,
  /D:\\pcb-ai/i,
  /free play/i,
  /MICU_API_KEY/,
  /ghp_[A-Za-z0-9]{20,}/,
  /sk-[A-Za-z0-9]{20,}/,
];
const walk = (dir) => {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git' || ent.name === 'node_modules') continue;
    const full = path.join(dir, ent.name);
    const rel = path.relative(repoRoot, full).replace(/\\/g, '/');
    if (ent.isDirectory()) {
      // Skip gitignored user hardware projects under projects/* (still scan projects/README.md)
      if (rel.startsWith('projects/')) continue;
      walk(full);
    } else if (ent.isFile() && /\.(md|mjs|js|json|ps1|yml|yaml|svg|html|css|cmd|bat)$/i.test(ent.name)) {
      if (rel.startsWith('projects/') && rel !== 'projects/README.md') continue;
      if (full === path.resolve(fileURLToPath(import.meta.url))) continue;
      const body = fs.readFileSync(full, 'utf8');
      for (const re of forbidden) {
        assert.ok(!re.test(body), `Forbidden pattern ${re} found in ${rel}`);
      }
    }
  }
};
walk(repoRoot);

// README version badge matches plugin.json
const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
assert.ok(readme.includes(`version-${plugin.version}`), 'README version badge must match plugin.json');

console.log('ALL_REPO_INTEGRITY_TESTS_PASSED', { version: plugin.version, skills: actualSkills.length });
