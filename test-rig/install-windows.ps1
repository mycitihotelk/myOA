$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$desktopDir = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktopDir 'MyOA Test Rig.lnk'
$launcherPath = Join-Path $PSScriptRoot 'start-test-rig.bat'
$portText = $env:TEST_RIG_PORT
if ([string]::IsNullOrWhiteSpace($portText)) { $portText = '8788' }
$portNumber = 0
if (-not [int]::TryParse($portText, [ref]$portNumber) -or $portNumber -le 0 -or $portNumber -gt 65535) {
  Write-Host 'TEST_RIG_PORT must be an integer from 1 to 65535.'
  exit 1
}
$firewallRuleName = 'MyOA Test Rig (Port ' + $portNumber + ')'
$nodeDownloadUrl = 'https://nodejs.org/'

function Update-SessionPath {
  $machinePath = [System.Environment]::GetEnvironmentVariable('Path', 'Machine')
  $userPath = [System.Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($machinePath, $userPath) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) -join ';'
  $programFilesNode = Join-Path ${env:ProgramFiles} 'nodejs'
  if (Test-Path (Join-Path $programFilesNode 'node.exe')) {
    $env:Path = $programFilesNode + ';' + $env:Path
  } else {
    Write-Host ('Node.js folder not found at ' + $programFilesNode + '; leaving PATH unchanged for that location')
  }
}

function Get-NodeMajorVersion {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) {
    Write-Host 'Node.js was not found on PATH.'
    return $null
  }
  $versionText = & node -v
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace([string]$versionText)) {
    Write-Host ('node -v failed with exit ' + $LASTEXITCODE)
    return $null
  }
  $trimmed = ([string]$versionText).Trim()
  if ($trimmed -match '^v(\d+)') {
    return [int]$Matches[1]
  }
  Write-Host ('Could not parse Node.js version from: ' + $trimmed)
  return $null
}

function Invoke-CheckedCommand {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [Parameter(Mandatory = $true)][string[]]$ArgumentList,
    [Parameter(Mandatory = $true)][string]$WorkingDirectory
  )
  Push-Location $WorkingDirectory
  try {
    & $FilePath @ArgumentList
    if ($LASTEXITCODE -ne 0) {
      Write-Host ($FilePath + ' ' + ($ArgumentList -join ' ') + ' failed in ' + $WorkingDirectory + ' with exit ' + $LASTEXITCODE)
      exit 1
    }
  } finally {
    Pop-Location
  }
}

Write-Host 'MyOA Test Rig Windows installer'
Write-Host ('Repository: ' + $repoRoot)

if (-not (Test-Path $launcherPath)) {
  Write-Host ('Missing launcher: ' + $launcherPath)
  exit 1
}

Update-SessionPath
$nodeMajor = Get-NodeMajorVersion
if ($null -eq $nodeMajor -or $nodeMajor -lt 22) {
  if ($null -eq $nodeMajor) {
    Write-Host 'Node.js 22 or newer is required and was not found.'
  } else {
    Write-Host ('Node.js ' + $nodeMajor + ' is installed; version 22 or newer is required.')
  }
  $wingetCmd = Get-Command winget -ErrorAction SilentlyContinue
  if (-not $wingetCmd) {
    Write-Host ('winget is unavailable. Install Node.js 22 or newer from ' + $nodeDownloadUrl)
    exit 1
  }
  Write-Host 'Installing Node.js LTS with winget.'
  & winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -ne 0) {
    Write-Host ('winget install failed with exit ' + $LASTEXITCODE + '. Install Node.js 22 or newer from ' + $nodeDownloadUrl)
    exit 1
  }
  Update-SessionPath
  $nodeMajor = Get-NodeMajorVersion
  if ($null -eq $nodeMajor -or $nodeMajor -lt 22) {
    Write-Host ('Node.js 22 or newer is still unavailable after winget. Install it from ' + $nodeDownloadUrl + ' and run this installer again.')
    exit 1
  }
  Write-Host 'Node.js LTS is now available. If the Desktop icon cannot find node, sign out and sign back in so Windows reloads PATH.'
} else {
  Write-Host ('Node.js ' + $nodeMajor + ' is already installed; skipping winget.')
}

$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if (-not $npmCmd) {
  Write-Host ('npm was not found on PATH. Install Node.js 22 or newer from ' + $nodeDownloadUrl)
  exit 1
}

Write-Host 'Installing repository dependencies.'
Invoke-CheckedCommand -FilePath 'npm' -ArgumentList @('install') -WorkingDirectory $repoRoot

$serverPackage = Join-Path $repoRoot 'server\package.json'
if (Test-Path $serverPackage) {
  Write-Host 'Installing server dependencies.'
  Invoke-CheckedCommand -FilePath 'npm' -ArgumentList @('install') -WorkingDirectory (Join-Path $repoRoot 'server')
} else {
  Write-Host 'Skipping server npm install because server\package.json is missing.'
}

$webPackage = Join-Path $repoRoot 'web\package.json'
if (Test-Path $webPackage) {
  Write-Host 'Installing web dependencies.'
  Invoke-CheckedCommand -FilePath 'npm' -ArgumentList @('install') -WorkingDirectory (Join-Path $repoRoot 'web')
  Write-Host 'Building the MyOA web app.'
  Invoke-CheckedCommand -FilePath 'npm' -ArgumentList @('run', 'build') -WorkingDirectory (Join-Path $repoRoot 'web')
} else {
  Write-Host 'Skipping web install and build because web\package.json is missing.'
  exit 1
}

$shell = New-Object -ComObject WScript.Shell
if (-not $shell) {
  Write-Host 'WScript.Shell is unavailable, so the Desktop shortcut cannot be created.'
  exit 1
}
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $launcherPath
$shortcut.WorkingDirectory = $repoRoot
$shortcut.WindowStyle = 1
$shortcut.Description = 'Launch MyOA Multi-User Mobile Test Rig'
$shortcut.IconLocation = ($env:SystemRoot + '\System32\shell32.dll,13')
$shortcut.Save()
if (-not (Test-Path $shortcutPath)) {
  Write-Host ('Desktop shortcut was not created at ' + $shortcutPath)
  exit 1
}
Write-Host ('Desktop shortcut ready: ' + $shortcutPath)

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($isAdmin) {
  $existingRule = Get-NetFirewallRule -DisplayName $firewallRuleName -ErrorAction SilentlyContinue
  if ($existingRule) {
    Write-Host ('Firewall rule already present: ' + $firewallRuleName)
  } else {
    Write-Host ('Creating firewall rule: ' + $firewallRuleName)
    try {
      New-NetFirewallRule -DisplayName $firewallRuleName -Direction Inbound -Protocol TCP -LocalPort $portNumber -Action Allow | Out-Null
    } catch {
      Write-Host ('Could not create firewall rule ' + $firewallRuleName + ': ' + $_.Exception.Message)
      Write-Host 'LAN PCs may need Windows Firewall approval on first launch.'
    }
    $createdRule = Get-NetFirewallRule -DisplayName $firewallRuleName -ErrorAction SilentlyContinue
    if (-not $createdRule) {
      Write-Host ('Firewall rule was not found after create: ' + $firewallRuleName)
      Write-Host 'LAN PCs may need Windows Firewall approval on first launch.'
    }
  }
} else {
  Write-Host 'LAN PCs may need Windows Firewall approval on first launch because this installer is not running as Administrator.'
}

Write-Host ''
Write-Host 'Install summary'
Write-Host ('Node.js major version: ' + $nodeMajor)
Write-Host ('Desktop shortcut: ' + $shortcutPath)
Write-Host 'Launch: double-click the MyOA Test Rig Desktop icon, or run test-rig\start-test-rig.bat'
Write-Host ('Workbench on this PC: http://localhost:' + $portNumber + '/rig')
Write-Host 'Other PCs on the same Wi-Fi or LAN: use the LAN URL printed when the rig starts, then sign in as a different staff member.'
Write-Host 'Install finished.'
exit 0
