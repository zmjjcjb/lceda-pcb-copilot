<#
.SYNOPSIS
  Preflight diagnostics for JLCEDA Pro PCB Copilot (Windows).
  Checks Node.js, lceda-pro CLI/daemon, easyeda-agent, JLCEDA Pro APP_PROJECT_DIR,
  ngspice, LTspice MCP bridge, optional NI Multisim, MICU token/cache, and multi-agent
  skill sync (never prints tokens or reads MCP secret configs).

.EXAMPLE
  .\scripts\doctor.ps1 -Workspace "D:\Projects\my-board"

.EXAMPLE
  .\scripts\doctor.ps1 -Workspace "D:\Projects\other-board" -FixAppProjectDir
#>
param(
  [string]$Workspace = (Get-Location).Path,
  [string]$LcedaConfigPath = (Join-Path $env:USERPROFILE 'Documents\LCEDA-Pro\config.json'),
  [string]$PluginDir = (Join-Path $env:USERPROFILE '.gemini\config\plugins\lceda-pcb-copilot'),
  [switch]$SkipLive,
  [switch]$FixAppProjectDir,
  [switch]$Json
)

$ErrorActionPreference = 'Continue'
$checks = New-Object System.Collections.ArrayList

function Add-Check {
  param(
    [string]$Name,
    [ValidateSet('OK', 'WARN', 'FAIL', 'INFO')][string]$Status,
    [string]$Detail,
    [string]$Hint = ''
  )
  [void]$checks.Add([ordered]@{
    name   = $Name
    status = $Status
    detail = $Detail
    hint   = $Hint
  })
}

function Find-Exe {
  param([string[]]$Names, [string[]]$Candidates)
  foreach ($n in $Names) {
    $c = Get-Command $n -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c -and $c.Source -and (Test-Path $c.Source)) { return $c.Source }
  }
  foreach ($p in $Candidates) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  return ''
}

function Normalize-Dir {
  param([string]$PathStr)
  try {
    return ([System.IO.Path]::GetFullPath($PathStr)).TrimEnd('\', '/').ToLowerInvariant()
  } catch {
    return $PathStr.TrimEnd('\', '/').ToLowerInvariant()
  }
}

# 1. Node.js >= 20
$nodeExe = Find-Exe -Names @('node', 'node.exe') -Candidates @('C:\Program Files\nodejs\node.exe')
if (-not $nodeExe) {
  Add-Check 'node' 'FAIL' 'node.exe not found' 'Install Node.js 20+ (https://nodejs.org).'
} else {
  $verRaw = (& $nodeExe --version 2>$null | Out-String).Trim()
  $major = 0
  if ($verRaw -match '^v(\d+)\.') { $major = [int]$Matches[1] }
  if ($major -ge 20) {
    Add-Check 'node' 'OK' "$verRaw ($nodeExe)"
  } else {
    Add-Check 'node' 'FAIL' "$verRaw found, need >= v20" 'Upgrade to Node.js 20+ for built-in fetch.'
  }
}

# 2. lceda-pro CLI & live bridge
$lcedaExe = Find-Exe -Names @('lceda-pro', 'lceda-pro.exe') -Candidates @(
  (Join-Path $env:LOCALAPPDATA 'Programs\lceda-pro\lceda-pro.exe'),
  'C:\Program Files\lceda-pro\lceda-pro.exe',
  'C:\app\lceda-pro\lceda-pro.exe'
)
$lcedaConnected = $null
if (-not $lcedaExe) {
  Add-Check 'lceda-pro-bin' 'FAIL' 'lceda-pro.exe not found' 'Install JLCEDA Pro V4 or pass -LcedaProBin to install.ps1.'
} else {
  Add-Check 'lceda-pro-bin' 'OK' $lcedaExe
  if (-not $SkipLive) {
    $docOut = (cmd /c "`"$lcedaExe`" doctor 2>nul" | Out-String).Trim()
    try {
      $docObj = $docOut | ConvertFrom-Json
      $lcedaConnected = [bool]$docObj.connected
      if ($lcedaConnected) {
        Add-Check 'lceda-pro-live' 'OK' "connected=true bridge=$($docObj.bridgeVersion)"
      } else {
        Add-Check 'lceda-pro-live' 'WARN' 'JLCEDA Pro desktop server not running (connected=false)' 'Open JLCEDA Pro V4 when ready to edit/export.'
      }
    } catch {
      Add-Check 'lceda-pro-live' 'WARN' 'Could not parse lceda-pro doctor output' 'Run: cmd /c "lceda-pro doctor"'
    }
    $modeOut = (cmd /c "`"$lcedaExe`" mode query 2>nul" | Out-String).Trim()
    if ($modeOut) {
      try {
        $modeObj = $modeOut | ConvertFrom-Json
        $modeVal = if ($modeObj.value.mode) { $modeObj.value.mode } elseif ($modeObj.mode) { $modeObj.mode } else { $modeOut -replace '\s+', ' ' }
        Add-Check 'lceda-pro-mode' 'INFO' ([string]$modeVal)
      } catch {
        Add-Check 'lceda-pro-mode' 'INFO' ($modeOut -replace '\s+', ' ')
      }
    }
  }
}

# 3. easyeda-agent CLI & health
$easyedaExe = Find-Exe -Names @('easyeda', 'easyeda.cmd', 'easyeda.exe') -Candidates @()
if (-not $easyedaExe) {
  Add-Check 'easyeda-agent' 'WARN' 'easyeda CLI not found on PATH' 'Install easyeda-agent for typed schematic/PCB layout & routing.'
} else {
  $eeVer = (& $easyedaExe --version 2>$null | Out-String).Trim()
  $eeHint = if ($eeVer -match '1\.26\.') { 'v1.26.x rejects oblong ELLIPSE pads in pcb route solve; use scripts/pcb-route.mjs normalize-board or solve.' } else { '' }
  Add-Check 'easyeda-agent' 'OK' "$easyedaExe ($eeVer)" $eeHint
  if (-not $SkipLive) {
    $hOut = (& $easyedaExe health 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -eq 0) {
      Add-Check 'easyeda-health' 'OK' 'healthy'
    } else {
      $summary = ($hOut -replace '\s+', ' ')
      if ($summary.Length -gt 120) { $summary = $summary.Substring(0, 120) + '...' }
      Add-Check 'easyeda-health' 'WARN' "not ready ($summary)" 'Start the easyeda-agent daemon or use lceda-pro MCP fallback.'
    }
  }
}

# 4. JLCEDA Pro APP_PROJECT_DIR check (prevents misleading V4.1 ZIP error)
$wsFull = Normalize-Dir $Workspace
if (-not (Test-Path $LcedaConfigPath)) {
  Add-Check 'app-project-dir' 'INFO' "config.json not found at $LcedaConfigPath" 'Launch JLCEDA Pro once to initialize config.json.'
} else {
  try {
    $rawCfg = [System.IO.File]::ReadAllText($LcedaConfigPath, (New-Object System.Text.UTF8Encoding($false)))
    $cfgObj = $rawCfg | ConvertFrom-Json
    $dirs = @()
    if ($cfgObj.APP_PROJECT_DIR) { $dirs = @($cfgObj.APP_PROJECT_DIR) }
    $inside = $false
    foreach ($d in $dirs) {
      $nd = Normalize-Dir ([string]$d)
      if ($wsFull -eq $nd -or $wsFull.StartsWith("$nd\")) {
        $inside = $true
        break
      }
    }
    if ($inside) {
      Add-Check 'app-project-dir' 'OK' "Workspace '$Workspace' is allowed ($($dirs.Count) root(s) configured)"
    } else {
      if ($FixAppProjectDir) {
        if ($lcedaConnected -eq $true) {
          Add-Check 'app-project-dir' 'FAIL' "Cannot edit config.json while JLCEDA Pro is running" 'Close JLCEDA Pro and re-run with -FixAppProjectDir.'
        } else {
          $resolvedWs = [System.IO.Path]::GetFullPath($Workspace).TrimEnd('\', '/')
          $bak = "$LcedaConfigPath.bak"
          Copy-Item -Path $LcedaConfigPath -Destination $bak -Force
          $updatedDirs = @($dirs) + $resolvedWs
          $cfgObj.APP_PROJECT_DIR = $updatedDirs
          $newJson = ($cfgObj | ConvertTo-Json -Depth 10) + "`n"
          $tmp = "$LcedaConfigPath.tmp"
          [System.IO.File]::WriteAllText($tmp, $newJson, (New-Object System.Text.UTF8Encoding($false)))
          Move-Item -Path $tmp -Destination $LcedaConfigPath -Force
          Add-Check 'app-project-dir' 'OK' "Added '$resolvedWs' to APP_PROJECT_DIR (backup: $bak)"
        }
      } else {
        Add-Check 'app-project-dir' 'WARN' "Workspace '$Workspace' is outside APP_PROJECT_DIR ($($dirs -join '; '))" 'In JLCEDA Pro V4.1, opening .epro2/.epro outside APP_PROJECT_DIR fails with a misleading ZIP error. Close JLCEDA Pro and re-run with -FixAppProjectDir, or move the project inside an allowed directory.'
      }
    }
  } catch {
    Add-Check 'app-project-dir' 'WARN' "Failed to parse config.json: $($_.Exception.Message)"
  }
}

# 5. SPICE simulators
$ngspice = Find-Exe -Names @('ngspice_con', 'ngspice_con.exe', 'ngspice', 'ngspice.exe') -Candidates @(
  'C:\Spice64\bin\ngspice_con.exe',
  'C:\Program Files\ngspice\bin\ngspice_con.exe'
)
if ($ngspice) {
  Add-Check 'ngspice' 'OK' $ngspice
} else {
  Add-Check 'ngspice' 'WARN' 'ngspice not found (optional Tier 1 SPICE)' 'Install ngspice_con.exe for fast Stage 4 subcircuit checks.'
}

$ltspice = Find-Exe -Names @('ltspice-mcp-bridge', 'ltspice-mcp-bridge.exe') -Candidates @(
  'C:\Program Files\ADI\LTspice\ltspice-mcp-bridge.exe',
  (Join-Path $env:LOCALAPPDATA 'Programs\ADI\LTspice\ltspice-mcp-bridge.exe')
)
if ($ltspice) {
  Add-Check 'ltspice-mcp' 'OK' $ltspice
} else {
  Add-Check 'ltspice-mcp' 'INFO' 'ltspice-mcp-bridge.exe not found (optional Tier 2 SPICE)' 'Install LTspice 26.2+ for .fra loop & analog MCP simulation.'
}

$multisim = Find-Exe -Names @() -Candidates @(
  'C:\Program Files (x86)\National Instruments\Circuit Design Suite 14.3\multisim.exe',
  'C:\Program Files (x86)\National Instruments\Circuit Design Suite 14.2\multisim.exe',
  'C:\Program Files (x86)\National Instruments\Circuit Design Suite 14.1\multisim.exe',
  'C:\Program Files (x86)\National Instruments\Circuit Design Suite 14.0\multisim.exe'
)
if ($multisim) {
  Add-Check 'multisim' 'OK' $multisim
} else {
  Add-Check 'multisim' 'INFO' 'multisim.exe not found in default 14.0-14.3 paths (optional Tier 3)'
}

# 5b. Optional external Specctra DSN/SES router (Freerouting requires Java)
$javaExe = Find-Exe -Names @('java', 'java.exe') -Candidates @()
if ($javaExe) {
  Add-Check 'java-freerouting' 'INFO' "Java present ($javaExe) — ready for optional Freerouting DSN/SES handoff"
} else {
  Add-Check 'java-freerouting' 'INFO' 'Java not found (only needed for optional local Freerouting DSN/SES autorouting)' 'Default routing uses easyeda-agent + zero-dep scripts/pcb-route.mjs.'
}

# 6. MICU token & cache (never print token contents!)
$tokenFile = if ($env:MICU_KNOWLEDGE_TOKEN_FILE) { $env:MICU_KNOWLEDGE_TOKEN_FILE } else { Join-Path $env:USERPROFILE '.easyeda-agent\micu-knowledge.token' }
if ($env:MICU_KNOWLEDGE_TOKEN -and $env:MICU_KNOWLEDGE_TOKEN.Trim().Length -gt 0) {
  Add-Check 'micu-token' 'OK' 'Set via MICU_KNOWLEDGE_TOKEN env var (value hidden)'
} elseif ((Test-Path $tokenFile) -and (Get-Item $tokenFile).Length -gt 0) {
  Add-Check 'micu-token' 'OK' "Present at $tokenFile (value hidden)"
} else {
  Add-Check 'micu-token' 'WARN' "Missing token ($tokenFile)" 'Create the token file or rely on free local easyeda lib fallback.'
}

$cacheDir = if ($env:MICU_CACHE_DIR) { $env:MICU_CACHE_DIR } else { Join-Path $env:USERPROFILE '.easyeda-agent\micu-cache' }
try {
  if (-not (Test-Path $cacheDir)) {
    Add-Check 'micu-cache' 'INFO' "Not yet created ($cacheDir)"
  } else {
    $probe = Join-Path $cacheDir ".doctor-write-probe-$PID.tmp"
    [System.IO.File]::WriteAllText($probe, 'ok')
    Remove-Item $probe -Force
    Add-Check 'micu-cache' 'OK' "Writable ($cacheDir)"
  }
} catch {
  Add-Check 'micu-cache' 'WARN' "Not writable: $cacheDir"
}

# 7. Plugin & multi-agent skill sync (skills only; does not read mcp_config.json)
$skillsRoot = Join-Path $PluginDir 'skills'
if (-not (Test-Path $skillsRoot)) {
  Add-Check 'plugin-skills' 'WARN' "Installed plugin skills not found at $skillsRoot" 'Run .\install.ps1 from the repository root.'
} else {
  $skillDirs = Get-ChildItem -Path $skillsRoot -Directory | Sort-Object Name
  $mismatches = @()
  foreach ($sd in $skillDirs) {
    $srcFiles = Get-ChildItem -Path $sd.FullName -File -Recurse
    foreach ($agentRoot in @((Join-Path $env:USERPROFILE '.claude\skills'), (Join-Path $env:USERPROFILE '.codex\skills'))) {
      $dstSkill = Join-Path $agentRoot $sd.Name
      if (-not (Test-Path $dstSkill)) {
        $mismatches += "$($sd.Name) missing in $agentRoot"
        continue
      }
      foreach ($sf in $srcFiles) {
        $rel = $sf.FullName.Substring($sd.FullName.Length).TrimStart('\')
        $df = Join-Path $dstSkill $rel
        if (-not (Test-Path $df)) {
          $mismatches += "$($sd.Name)\$rel missing in $agentRoot"
        } elseif ((Get-FileHash $sf.FullName -Algorithm SHA256).Hash -ne (Get-FileHash $df -Algorithm SHA256).Hash) {
          $mismatches += "$($sd.Name)\$rel differs in $agentRoot"
        }
      }
    }
  }
  if ($mismatches.Count -eq 0) {
    Add-Check 'plugin-skills' 'OK' "$($skillDirs.Count) skill(s) synced across Antigravity, Claude Code, and Codex"
  } else {
    Add-Check 'plugin-skills' 'WARN' "$($mismatches.Count) sync mismatch(es): $(($mismatches | Select-Object -First 3) -join '; ')" 'Run .\scripts\sync-multi-agent.ps1'
  }
}

$failCount = @($checks | Where-Object { $_.status -eq 'FAIL' }).Count
$warnCount = @($checks | Where-Object { $_.status -eq 'WARN' }).Count

if ($Json) {
  [ordered]@{
    ok        = ($failCount -eq 0)
    failCount = $failCount
    warnCount = $warnCount
    workspace = $Workspace
    checks    = $checks
  } | ConvertTo-Json -Depth 6
} else {
  Write-Host "JLCEDA Pro PCB Copilot Doctor (workspace: $Workspace)"
  Write-Host "------------------------------------------------------------"
  foreach ($c in $checks) {
    $tag = $c.status.PadRight(4)
    Write-Host "[$tag] $($c.name): $($c.detail)"
    if ($c.hint) {
      Write-Host "       -> $($c.hint)"
    }
  }
  Write-Host "------------------------------------------------------------"
  Write-Host "Summary: $failCount fail, $warnCount warning(s)."
}

if ($failCount -gt 0) { exit 1 }
exit 0
