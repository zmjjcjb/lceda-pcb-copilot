<#
.SYNOPSIS
  Install or update the JLCEDA Pro PCB Copilot plugin for Antigravity (Windows),
  generate machine-local mcp_config.json, and optionally merge MCP entries into
  Claude Code (.mcp.json) and Codex (config.toml).

.EXAMPLE
  .\install.ps1

.EXAMPLE
  .\install.ps1 -LcedaProBin "D:\Tools\lceda-pro\lceda-pro.exe" -SyncClaudeAndCodex

.EXAMPLE
  .\install.ps1 -SkipMcpConfig -SyncClaudeAndCodex -RunDoctor
#>
param(
  [string]$TargetDir = (Join-Path $env:USERPROFILE '.gemini\config\plugins\lceda-pcb-copilot'),
  [string]$NodeBin,
  [string]$LcedaProBin,
  [string]$LtspiceBridgeBin,
  [string]$MicuKnowledgeUrl = 'https://agent.micuapi.ai/_micu/knowledge/mcp',
  [ValidateSet('full', 'edit', 'readonly')][string]$LcedaProfile = 'full',
  [switch]$ConfirmWrite,
  [switch]$SkipMcpConfig,
  [switch]$WithoutLtspice,
  [switch]$SyncClaudeAndCodex,
  [switch]$IncludeDotAgents,
  [switch]$ConfigureClaudeMcp,
  [string]$ClaudeMcpPath = '.\.mcp.json',
  [switch]$ConfigureCodexMcp,
  [string]$CodexConfigPath = (Join-Path $env:USERPROFILE '.codex\config.toml'),
  [switch]$RunDoctor,
  [switch]$WhitelistProjectsDir,
  [string]$Workspace = (Get-Location).Path
)

$ErrorActionPreference = 'Stop'

function Find-FirstExecutable {
  param(
    [string]$Explicit,
    [string[]]$CommandNames,
    [string[]]$CandidatePaths
  )
  if ($Explicit) {
    if (-not (Test-Path $Explicit)) {
      Write-Warning "Explicit path does not exist (keeping as provided): $Explicit"
    }
    return $Explicit
  }
  foreach ($name in $CommandNames) {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source)) {
      return $cmd.Source
    }
  }
  foreach ($p in $CandidatePaths) {
    if ($p -and (Test-Path $p)) {
      return $p
    }
  }
  return ''
}

function Write-Utf8Atomic {
  param([string]$Path, [string]$Content)
  $parent = Split-Path $Path -Parent
  if ($parent -and -not (Test-Path $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }
  $tmp = "$Path.tmp"
  [System.IO.File]::WriteAllText($tmp, $Content, (New-Object System.Text.UTF8Encoding($false)))
  Move-Item -Path $tmp -Destination $Path -Force
}

function Build-ServerMap {
  param([string]$PluginPath, [bool]$IncludeType)

  $node = Find-FirstExecutable -Explicit $NodeBin -CommandNames @('node', 'node.exe') -CandidatePaths @(
    'C:\Program Files\nodejs\node.exe'
  )
  if (-not $node) {
    $node = 'node'
    Write-Warning 'Node.js not found on PATH or default location; writing "node".'
  }

  $lceda = Find-FirstExecutable -Explicit $LcedaProBin -CommandNames @('lceda-pro', 'lceda-pro.exe') -CandidatePaths @(
    (Join-Path $env:LOCALAPPDATA 'Programs\lceda-pro\lceda-pro.exe'),
    'C:\Program Files\lceda-pro\lceda-pro.exe',
    'C:\app\lceda-pro\lceda-pro.exe'
  )
  if (-not $lceda) {
    $lceda = 'lceda-pro.exe'
    Write-Warning 'lceda-pro.exe not found; writing "lceda-pro.exe" (re-run with -LcedaProBin if needed).'
  }

  $micuEnv = [ordered]@{ MICU_KNOWLEDGE_URL = $MicuKnowledgeUrl }
  $lcedaEnv = [ordered]@{ LCEDA_PRO_BIN = $lceda }
  if ($LcedaProfile -ne 'full') { $lcedaEnv['LCEDA_PROFILE'] = $LcedaProfile }
  if ($ConfirmWrite) { $lcedaEnv['LCEDA_CONFIRM_WRITE'] = '1' }

  $servers = [ordered]@{}

  $micu = [ordered]@{}
  if ($IncludeType) { $micu['type'] = 'stdio' }
  $micu['command'] = $node
  $micu['args'] = @((Join-Path $PluginPath 'scripts\micu-knowledge-mcp-bridge.mjs'))
  $micu['env'] = $micuEnv
  $servers['micu-knowledge'] = $micu

  $lcedaSrv = [ordered]@{}
  if ($IncludeType) { $lcedaSrv['type'] = 'stdio' }
  $lcedaSrv['command'] = $node
  $lcedaSrv['args'] = @((Join-Path $PluginPath 'scripts\lceda-pro-mcp-bridge.mjs'))
  $lcedaSrv['env'] = $lcedaEnv
  $servers['lceda-pro'] = $lcedaSrv

  if (-not $WithoutLtspice) {
    $ltspice = Find-FirstExecutable -Explicit $LtspiceBridgeBin -CommandNames @('ltspice-mcp-bridge', 'ltspice-mcp-bridge.exe') -CandidatePaths @(
      'C:\Program Files\ADI\LTspice\ltspice-mcp-bridge.exe',
      (Join-Path $env:LOCALAPPDATA 'Programs\ADI\LTspice\ltspice-mcp-bridge.exe')
    )
    if ($ltspice) {
      $lt = [ordered]@{}
      if ($IncludeType) { $lt['type'] = 'stdio' }
      $lt['command'] = $ltspice
      $lt['args'] = @()
      $servers['ltspice'] = $lt
    } else {
      Write-Warning 'LTspice MCP bridge (ltspice-mcp-bridge.exe) not found; omitting "ltspice" server.'
    }
  }
  return $servers
}

function Convert-ToTomlString {
  param([string]$Value)
  if ($Value -notmatch "'") {
    return "'$Value'"
  }
  $escaped = $Value.Replace('\', '\\').Replace('"', '\"')
  return "`"$escaped`""
}

function Format-CodexMcpBlock {
  param([string]$Name, [System.Collections.IDictionary]$Srv)
  $lines = New-Object System.Collections.ArrayList
  [void]$lines.Add("[mcp_servers.$Name]")
  [void]$lines.Add("type = `"stdio`"")
  [void]$lines.Add("command = $(Convert-ToTomlString ([string]$Srv['command']))")
  $argItems = @($Srv['args'] | ForEach-Object { Convert-ToTomlString ([string]$_) })
  [void]$lines.Add("args = [$($argItems -join ', ')]")
  if ($Srv.Contains('env') -and $Srv['env'].Count -gt 0) {
    [void]$lines.Add('')
    [void]$lines.Add("[mcp_servers.$Name.env]")
    foreach ($k in $Srv['env'].Keys) {
      [void]$lines.Add("$k = $(Convert-ToTomlString ([string]$Srv['env'][$k]))")
    }
  }
  return ($lines -join "`n")
}

function Upsert-TomlTable {
  param([string]$Text, [string[]]$RemoveHeaders, [string]$NewBlock)
  $normalized = $Text -replace "`r`n", "`n"
  $lines = if ($normalized.Length -eq 0) { @() } else { $normalized -split "`n" }
  $kept = New-Object System.Collections.ArrayList
  $skipping = $false
  foreach ($line in $lines) {
    if ($line -match '^\s*\[\[?([^\]]+)\]\]?\s*(?:#.*)?$') {
      $hdr = $Matches[1].Trim()
      $skipping = ($RemoveHeaders -contains $hdr)
    }
    if (-not $skipping) {
      [void]$kept.Add($line)
    }
  }
  while ($kept.Count -gt 0 -and $kept[$kept.Count - 1].Trim() -eq '') {
    $kept.RemoveAt($kept.Count - 1)
  }
  if ($kept.Count -gt 0) {
    [void]$kept.Add('')
  }
  [void]$kept.Add($NewBlock)
  return (($kept -join "`n") + "`n")
}

$repoRoot = $PSScriptRoot
New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
$resolvedTarget = (Resolve-Path $TargetDir).Path

# Copy runtime plugin files (excluding repo-only files and generated mcp_config.json)
foreach ($file in @('plugin.json', 'README.md', 'mcp_config.example.json', 'package.json')) {
  $srcFile = Join-Path $repoRoot $file
  if (Test-Path $srcFile) {
    Copy-Item -Path $srcFile -Destination (Join-Path $resolvedTarget $file) -Force
  }
}

foreach ($dir in @('assets', 'agents', 'rules', 'scripts', 'skills', 'examples')) {
  $srcDir = Join-Path $repoRoot $dir
  if (-not (Test-Path $srcDir)) { continue }
  $dstDir = Join-Path $resolvedTarget $dir
  if (Test-Path $dstDir) {
    Remove-Item -Path $dstDir -Recurse -Force
  }
  Copy-Item -Path $srcDir -Destination $dstDir -Recurse -Force
}

Write-Host "Installed plugin files -> $resolvedTarget"

$needServers = (-not $SkipMcpConfig) -or $ConfigureClaudeMcp -or $ConfigureCodexMcp
$serversPlain = $null
if ($needServers) {
  $serversPlain = Build-ServerMap -PluginPath $resolvedTarget -IncludeType $false
}

if (-not $SkipMcpConfig) {
  $mcpConfigPath = Join-Path $resolvedTarget 'mcp_config.json'
  if (Test-Path $mcpConfigPath) {
    $backupPath = "$mcpConfigPath.bak"
    Copy-Item -Path $mcpConfigPath -Destination $backupPath -Force
    Write-Host "Backed up existing mcp_config.json -> $backupPath"
  }
  $json = ([ordered]@{ mcpServers = $serversPlain } | ConvertTo-Json -Depth 6) + "`n"
  Write-Utf8Atomic -Path $mcpConfigPath -Content $json
  Write-Host "Generated mcp_config.json -> $mcpConfigPath"
}

if ($ConfigureClaudeMcp) {
  $claudeAbs = [System.IO.Path]::GetFullPath($ClaudeMcpPath)
  $rootObj = [ordered]@{}
  if (Test-Path $claudeAbs) {
    Copy-Item -Path $claudeAbs -Destination "$claudeAbs.bak" -Force
    Write-Host "Backed up Claude MCP config -> $claudeAbs.bak"
    $existing = Get-Content -Path $claudeAbs -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($p in $existing.PSObject.Properties) {
      $rootObj[$p.Name] = $p.Value
    }
  }
  $mergedServers = [ordered]@{}
  if ($rootObj.Contains('mcpServers') -and $rootObj['mcpServers']) {
    foreach ($p in $rootObj['mcpServers'].PSObject.Properties) {
      $mergedServers[$p.Name] = $p.Value
    }
  }
  $claudeServers = Build-ServerMap -PluginPath $resolvedTarget -IncludeType $true
  foreach ($k in $claudeServers.Keys) {
    $mergedServers[$k] = $claudeServers[$k]
  }
  $rootObj['mcpServers'] = $mergedServers
  Write-Utf8Atomic -Path $claudeAbs -Content (($rootObj | ConvertTo-Json -Depth 8) + "`n")
  Write-Host "Merged Claude MCP servers -> $claudeAbs"
}

if ($ConfigureCodexMcp) {
  $codexAbs = [System.IO.Path]::GetFullPath($CodexConfigPath)
  $toml = ''
  if (Test-Path $codexAbs) {
    Copy-Item -Path $codexAbs -Destination "$codexAbs.bak" -Force
    Write-Host "Backed up Codex config -> $codexAbs.bak"
    $toml = [System.IO.File]::ReadAllText($codexAbs, (New-Object System.Text.UTF8Encoding($false)))
  }
  foreach ($k in $serversPlain.Keys) {
    $block = Format-CodexMcpBlock -Name $k -Srv $serversPlain[$k]
    $toml = Upsert-TomlTable -Text $toml -RemoveHeaders @("mcp_servers.$k", "mcp_servers.$k.env") -NewBlock $block
  }
  Write-Utf8Atomic -Path $codexAbs -Content $toml
  Write-Host "Merged Codex MCP servers -> $codexAbs"
}

if ($SyncClaudeAndCodex) {
  $syncScript = Join-Path $resolvedTarget 'scripts\sync-multi-agent.ps1'
  if ($IncludeDotAgents) {
    & $syncScript -IncludeDotAgents
  } else {
    & $syncScript
  }
}

if ($WhitelistProjectsDir) {
  $projectsPath = Join-Path $repoRoot 'projects'
  New-Item -ItemType Directory -Path $projectsPath -Force | Out-Null
  $doctorScript = Join-Path $resolvedTarget 'scripts\doctor.ps1'
  if (Test-Path $doctorScript) {
    Write-Host ''
    Write-Host "Checking/adding JLCEDA Pro APP_PROJECT_DIR for $projectsPath ..."
    & $doctorScript -Workspace $projectsPath -PluginDir $resolvedTarget -FixAppProjectDir
  }
}

if ($RunDoctor) {
  $doctorScript = Join-Path $resolvedTarget 'scripts\doctor.ps1'
  if (Test-Path $doctorScript) {
    Write-Host ''
    & $doctorScript -Workspace $Workspace -PluginDir $resolvedTarget
  }
}

$tokenPath = Join-Path $env:USERPROFILE '.easyeda-agent\micu-knowledge.token'
Write-Host ''
Write-Host 'Next steps:'
if (-not (Test-Path $tokenPath)) {
  Write-Host "  1. Create $tokenPath containing your MICU Knowledge bearer token (or set MICU_KNOWLEDGE_TOKEN)."
} else {
  Write-Host "  1. MICU token file already exists: $tokenPath"
}
Write-Host '  2. Start/reload Antigravity (or refresh MCP Servers) and verify the 3 servers are enabled:'
Write-Host '     - lceda-pcb-copilot_micu-knowledge'
Write-Host '     - lceda-pcb-copilot_lceda-pro'
Write-Host '     - lceda-pcb-copilot_ltspice (if LTspice 26.2+ is installed)'
Write-Host '  3. Run `.\scripts\doctor.ps1 -Workspace .\projects` to verify tools & APP_PROJECT_DIR (add `-FixAppProjectDir` while JLCEDA Pro is closed).'
Write-Host '  4. Double-click `open-studio.cmd` (or run `npm run studio:open`) to launch the offline HTML supervision workbench.'
