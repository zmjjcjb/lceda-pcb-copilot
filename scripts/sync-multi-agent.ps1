param(
  [string]$HomeDir = $env:USERPROFILE,
  [switch]$IncludeDotAgents
)

$ErrorActionPreference = 'Stop'

$pluginRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$skillsRoot = Join-Path $pluginRoot 'skills'
$srcAuditor = Join-Path $pluginRoot 'agents\pcb-auditor.md'

if (-not (Test-Path $skillsRoot)) { throw "Missing source skills directory: $skillsRoot" }
if (-not (Test-Path $srcAuditor)) { throw "Missing source auditor: $srcAuditor" }

function Sync-Directory {
  param([string]$Source, [string]$Destination)
  if (Test-Path $Destination) {
    Remove-Item -Path $Destination -Recurse -Force
  }
  New-Item -ItemType Directory -Path (Split-Path $Destination -Parent) -Force | Out-Null
  Copy-Item -Path $Source -Destination $Destination -Recurse -Force
}

$agentSkillRoots = @(
  (Join-Path $HomeDir '.claude\skills'),
  (Join-Path $HomeDir '.codex\skills')
)
$dotAgentsRoot = Join-Path $HomeDir '.agents\skills'
if ($IncludeDotAgents) {
  $agentSkillRoots += $dotAgentsRoot
}

$skillDirs = Get-ChildItem -Path $skillsRoot -Directory | Sort-Object Name
if ($skillDirs.Count -eq 0) {
  throw "No skill subdirectories found under $skillsRoot"
}

$totalFilesVerified = 0
Write-Host "Syncing $($skillDirs.Count) skill(s) from $skillsRoot ..."

foreach ($sd in $skillDirs) {
  $skillName = $sd.Name
  $srcSkill = $sd.FullName

  if (-not $IncludeDotAgents) {
    $dup = Join-Path $dotAgentsRoot $skillName
    if (Test-Path $dup) {
      Remove-Item -Path $dup -Recurse -Force
      Write-Host "Removed duplicate Antigravity skill copy: $dup"
    }
  }

  foreach ($root in $agentSkillRoots) {
    $dest = Join-Path $root $skillName
    Sync-Directory -Source $srcSkill -Destination $dest
  }

  # Recursive SHA-256 verification across every synced file
  $srcFiles = Get-ChildItem -Path $srcSkill -File -Recurse | Sort-Object FullName
  foreach ($sf in $srcFiles) {
    $rel = $sf.FullName.Substring($srcSkill.Length).TrimStart('\')
    $srcHash = (Get-FileHash $sf.FullName -Algorithm SHA256).Hash
    foreach ($root in $agentSkillRoots) {
      $dstFile = Join-Path (Join-Path $root $skillName) $rel
      if (-not (Test-Path $dstFile)) {
        throw "Missing synced file: $dstFile"
      }
      $dstHash = (Get-FileHash $dstFile -Algorithm SHA256).Hash
      if ($dstHash -ne $srcHash) {
        throw "Hash mismatch for $skillName\$rel in $root"
      }
    }
    $totalFilesVerified += 1
  }
  Write-Host "  OK  $skillName ($($srcFiles.Count) file(s)) -> $($agentSkillRoots.Count) target(s)"
}

# Sync pcb-auditor to Claude Code with Claude-compatible read-only frontmatter
$auditorRaw = Get-Content -Path $srcAuditor -Raw -Encoding UTF8
$claudeAuditor = $auditorRaw -replace '(?m)^subagent:\s*true\r?\n', ''
$claudeAuditor = $claudeAuditor -replace '(?m)^mainAgent:\s*false\r?\n', ''
$claudeAuditor = $claudeAuditor -replace '(?m)^tools:\s*\[read_file\]', 'tools: Read'
$claudeAgentsDir = Join-Path $HomeDir '.claude\agents'
New-Item -ItemType Directory -Path $claudeAgentsDir -Force | Out-Null
$claudeAuditorPath = Join-Path $claudeAgentsDir 'pcb-auditor.md'
[System.IO.File]::WriteAllText($claudeAuditorPath, $claudeAuditor, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "  OK  pcb-auditor -> $claudeAuditorPath"

# Sync pcb-master to Claude Code with Claude-compatible specialist frontmatter
$srcMaster = Join-Path $pluginRoot 'agents\pcb-master.md'
if (Test-Path $srcMaster) {
  $masterRaw = Get-Content -Path $srcMaster -Raw -Encoding UTF8
  $claudeMaster = $masterRaw -replace '(?m)^subagent:\s*true\r?\n', ''
  $claudeMaster = $claudeMaster -replace '(?m)^mainAgent:\s*false\r?\n', ''
  $claudeMaster = $claudeMaster -replace '(?m)^tools:\s*\[read_file,\s*write_file,\s*edit_file,\s*run_command\]', 'tools: Read, Write, Edit, Bash'
  $claudeMasterPath = Join-Path $claudeAgentsDir 'pcb-master.md'
  [System.IO.File]::WriteAllText($claudeMasterPath, $claudeMaster, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "  OK  pcb-master -> $claudeMasterPath"
}

Write-Host "`nSync complete: $($skillDirs.Count) skill(s), $totalFilesVerified file(s) SHA-256 verified."
