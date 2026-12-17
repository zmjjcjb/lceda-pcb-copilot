<#
.SYNOPSIS
  Install or update the JLCEDA Pro PCB Copilot plugin for Antigravity (Windows)
  and generate a machine-local mcp_config.json with detected executable paths.

.EXAMPLE
  .\install.ps1

.EXAMPLE
  .\install.ps1 -LcedaProBin "D:\Tools\lceda-pro\lceda-pro.exe" -SyncClaudeAndCodex
#>
param(
  [string]$TargetDir = (Join-Path $env:USERPROFILE '.gemini\config\plugins\lceda-pcb-copilot'),
  [string]$NodeBin,
  [string]$LcedaProBin,
  [string]$LtspiceBridgeBin,
  [string]$MicuKnowledgeUrl = 'https://agent.micuapi.ai/_micu/knowledge/mcp',
  [switch]$SkipMcpConfig,
  [switch]$WithoutLtspice,
  [switch]$SyncClaudeAndCodex,
  [switch]$IncludeDotAgents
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

$repoRoot = $PSScriptRoot
New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
$resolvedTarget = (Resolve-Path $TargetDir).Path

# Copy runtime plugin files (excluding repo-only files and generated mcp_config.json)
foreach ($file in @('plugin.json', 'README.md', 'mcp_config.example.json')) {
  $srcFile = Join-Path $repoRoot $file
  if (Test-Path $srcFile) {
    Copy-Item -Path $srcFile -Destination (Join-Path $resolvedTarget $file) -Force
  }
}

foreach ($dir in @('assets', 'agents', 'rules', 'scripts', 'skills')) {
  $srcDir = Join-Path $repoRoot $dir
  $dstDir = Join-Path $resolvedTarget $dir
  if (Test-Path $dstDir) {
    Remove-Item -Path $dstDir -Recurse -Force
  }
  Copy-Item -Path $srcDir -Destination $dstDir -Recurse -Force
}

Write-Host "Installed plugin files -> $resolvedTarget"

if (-not $SkipMcpConfig) {
  $node = Find-FirstExecutable -Explicit $NodeBin -CommandNames @('node', 'node.exe') -CandidatePaths @(
    'C:\Program Files\nodejs\node.exe'
  )
  if (-not $node) {
    $node = 'node'
    Write-Warning 'Node.js not found on PATH or default location; writing "node" into mcp_config.json.'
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

  $servers = [ordered]@{
    'micu-knowledge' = [ordered]@{
      command = $node
      args    = @((Join-Path $resolvedTarget 'scripts\micu-knowledge-mcp-bridge.mjs'))
      env     = [ordered]@{
        MICU_KNOWLEDGE_URL = $MicuKnowledgeUrl
      }
    }
    'lceda-pro' = [ordered]@{
      command = $node
      args    = @((Join-Path $resolvedTarget 'scripts\lceda-pro-mcp-bridge.mjs'))
      env     = [ordered]@{
        LCEDA_PRO_BIN = $lceda
      }
    }
  }

  if (-not $WithoutLtspice) {
    $ltspice = Find-FirstExecutable -Explicit $LtspiceBridgeBin -CommandNames @('ltspice-mcp-bridge', 'ltspice-mcp-bridge.exe') -CandidatePaths @(
      'C:\Program Files\ADI\LTspice\ltspice-mcp-bridge.exe',
      (Join-Path $env:LOCALAPPDATA 'Programs\ADI\LTspice\ltspice-mcp-bridge.exe')
    )
    if ($ltspice) {
      $servers['ltspice'] = [ordered]@{
        command = $ltspice
        args    = @()
      }
    } else {
      Write-Warning 'LTspice MCP bridge (ltspice-mcp-bridge.exe) not found; omitting "ltspice" server. Re-run with -LtspiceBridgeBin to enable Tier 2 LTspice MCP.'
    }
  }

  $mcpConfigPath = Join-Path $resolvedTarget 'mcp_config.json'
  if (Test-Path $mcpConfigPath) {
    $backupPath = "$mcpConfigPath.bak"
    Copy-Item -Path $mcpConfigPath -Destination $backupPath -Force
    Write-Host "Backed up existing mcp_config.json -> $backupPath"
  }

  $json = ([ordered]@{ mcpServers = $servers } | ConvertTo-Json -Depth 6) + "`n"
  [System.IO.File]::WriteAllText($mcpConfigPath, $json, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "Generated mcp_config.json -> $mcpConfigPath"
}

if ($SyncClaudeAndCodex) {
  $syncScript = Join-Path $resolvedTarget 'scripts\sync-multi-agent.ps1'
  if ($IncludeDotAgents) {
    & $syncScript -IncludeDotAgents
  } else {
    & $syncScript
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
Write-Host '  3. Open JLCEDA Pro V4 and check `easyeda health` and `cmd /c "lceda-pro doctor"`.'
