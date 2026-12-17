param(
  [switch]$IncludeDotAgents
)

$ErrorActionPreference = 'Stop'

$pluginRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$homeDir = $env:USERPROFILE
$srcSkill = Join-Path $pluginRoot 'skills\pcb-design-workflow'
$srcAuditor = Join-Path $pluginRoot 'agents\pcb-auditor.md'

if (-not (Test-Path $srcSkill)) { throw "Missing source skill: $srcSkill" }
if (-not (Test-Path $srcAuditor)) { throw "Missing source auditor: $srcAuditor" }

function Sync-Directory {
  param([string]$Source, [string]$Destination)
  if (Test-Path $Destination) {
    Remove-Item -Path $Destination -Recurse -Force
  }
  New-Item -ItemType Directory -Path (Split-Path $Destination -Parent) -Force | Out-Null
  Copy-Item -Path $Source -Destination $Destination -Recurse -Force
}

$targets = @(
  (Join-Path $homeDir '.claude\skills\pcb-design-workflow'),
  (Join-Path $homeDir '.codex\skills\pcb-design-workflow')
)

$dotAgentsSkill = Join-Path $homeDir '.agents\skills\pcb-design-workflow'
if ($IncludeDotAgents) {
  $targets += $dotAgentsSkill
} elseif (Test-Path $dotAgentsSkill) {
  Remove-Item -Path $dotAgentsSkill -Recurse -Force
  Write-Host "Removed duplicate Antigravity skill copy: $dotAgentsSkill"
}

foreach ($dest in $targets) {
  Sync-Directory -Source $srcSkill -Destination $dest
  Write-Host "Synced skill -> $dest"
}

# Sync pcb-auditor to Claude Code with Claude-compatible read-only frontmatter
$auditorRaw = Get-Content -Path $srcAuditor -Raw -Encoding UTF8
$claudeAuditor = $auditorRaw -replace '(?m)^subagent:\s*true\r?\n', ''
$claudeAuditor = $claudeAuditor -replace '(?m)^mainAgent:\s*false\r?\n', ''
$claudeAuditor = $claudeAuditor -replace '(?m)^tools:\s*\[read_file\]', 'tools: Read'
$claudeAgentsDir = Join-Path $homeDir '.claude\agents'
New-Item -ItemType Directory -Path $claudeAgentsDir -Force | Out-Null
$claudeAuditorPath = Join-Path $claudeAgentsDir 'pcb-auditor.md'
[System.IO.File]::WriteAllText($claudeAuditorPath, $claudeAuditor, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "Synced auditor -> $claudeAuditorPath"

Write-Host "`nSHA-256 verification (pcb-design-workflow):"
$relFiles = @('SKILL.md', 'references\schematic-style-guide.md', 'references\spice-verification.md', 'references\three-layer-playbook.md')
foreach ($rel in $relFiles) {
  $srcHash = (Get-FileHash (Join-Path $srcSkill $rel) -Algorithm SHA256).Hash
  foreach ($dest in $targets) {
    $dstHash = (Get-FileHash (Join-Path $dest $rel) -Algorithm SHA256).Hash
    if ($dstHash -ne $srcHash) {
      throw "Hash mismatch for $rel in $dest"
    }
  }
  Write-Host "  OK  $rel  $srcHash"
}
