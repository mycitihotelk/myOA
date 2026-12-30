# MyCiti Operations App (MyOA) - One-step UPDATE of the live 5-minute eZee PMS sync script
# Replaces ONLY the isolated MyOA eZee sync script with the new signed live script,
# keeps the existing DPAPI config and scheduled task credentials, validates the full task definition,
# runs one verified sync, and rolls back automatically if verification fails.
# Follows MyCiti mandatory 4-step Windows scheduled sync installer rules:
#   1. Works only inside the isolated MyOA sync directory (NEVER touches MyCitiSync.ps1 or C:\myciti-sync)
#   2. Checks & sets HKLM\SYSTEM\CurrentControlSet\Control\Lsa\DisableDomainCreds = 0
#   3. Grants & verifies SeBatchLogonRight to the exact task account via secedit
#   4. Validates / updates scheduled task MyCiti-MyOA-EzeeSync every 5 minutes with LogonType Password
#      (runs whether user is logged on or not, survives reboot, NO /it, NO conhost --headless)
# Encoding: UTF-8 with BOM + CRLF (Authenticode-signed by MyCiti Hotel).

#Requires -RunAsAdministrator
[CmdletBinding()]
param(
    [Parameter(Mandatory = $false)]
    [string]$InstallDir = 'C:\Users\USER\myoa-ezee-sync',

    [Parameter(Mandatory = $false)]
    [string]$TaskName = 'MyCiti-MyOA-EzeeSync',

    [Parameter(Mandatory = $false)]
    [string]$TaskUser,

    [Parameter(Mandatory = $false)]
    [SecureString]$TaskPassword,

    [Parameter(Mandatory = $false)]
    [int]$MaxBackups = 5,

    [Parameter(Mandatory = $false)]
    [int]$VerifyTimeoutSec = 240
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Test-ValidInstallDir {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { throw 'InstallDir cannot be empty.' }
    if ($Path -match '^\\\\') { throw "Refusing UNC path '$Path' as InstallDir." }
    $canonical = [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
    if ($canonical -match '(?i)(myciti-sync|MyCitiSync)') {
        throw "Refusing to use '$canonical' - isolated directory (e.g. C:\Users\USER\myoa-ezee-sync) is required and must never touch C:\myciti-sync."
    }
    if ($canonical -match '^[A-Za-z]:$' -or $canonical -match '(?i)^[A-Za-z]:\\(Windows|Program Files|Program Files \(x86\)|ProgramData)(\\|$)') {
        throw "Refusing system path '$canonical' as InstallDir."
    }
    return $canonical
}

function Resolve-AccountSid {
    param([string]$AccountName)
    if ([string]::IsNullOrWhiteSpace($AccountName)) { throw 'TaskUser account name cannot be empty.' }
    if ($AccountName -match '^S-1-') {
        return (New-Object System.Security.Principal.SecurityIdentifier($AccountName)).Value
    }
    $normalized = $AccountName
    if ($normalized -notmatch '\\') { $normalized = "$env:COMPUTERNAME\$normalized" }
    $nt = New-Object System.Security.Principal.NTAccount($normalized)
    return $nt.Translate([System.Security.Principal.SecurityIdentifier]).Value
}

function Set-InstallDirectoryAcl {
    param(
        [string]$DirectoryPath,
        [string]$ScriptPath,
        [string]$ConfigPath,
        [string]$TaskAccount
    )
    # M213: Directory allows TaskUser Modify (for sync.log rotation & sync-state.json.tmp), while script & config are Read-only for TaskUser.
    $dirAcl = New-Object System.Security.AccessControl.DirectorySecurity
    $dirAcl.SetAccessRuleProtection($true, $false)
    $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $prop = [System.Security.AccessControl.PropagationFlags]::None
    foreach ($adminId in @('NT AUTHORITY\SYSTEM', 'BUILTIN\Administrators')) {
        $dirAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($adminId, 'FullControl', $inherit, $prop, 'Allow')))
    }
    $dirAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($TaskAccount, 'Modify', $inherit, $prop, 'Allow')))
    Set-Acl -LiteralPath $DirectoryPath -AclObject $dirAcl

    if ($ScriptPath -and (Test-Path -LiteralPath $ScriptPath)) {
        $scriptAcl = New-Object System.Security.AccessControl.FileSecurity
        $scriptAcl.SetAccessRuleProtection($true, $false)
        foreach ($adminId in @('NT AUTHORITY\SYSTEM', 'BUILTIN\Administrators')) {
            $scriptAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($adminId, 'FullControl', 'Allow')))
        }
        $scriptAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($TaskAccount, 'ReadAndExecute', 'Allow')))
        Set-Acl -LiteralPath $ScriptPath -AclObject $scriptAcl
    }

    if ($ConfigPath -and (Test-Path -LiteralPath $ConfigPath)) {
        $cfgAcl = New-Object System.Security.AccessControl.FileSecurity
        $cfgAcl.SetAccessRuleProtection($true, $false)
        foreach ($adminId in @('NT AUTHORITY\SYSTEM', 'BUILTIN\Administrators')) {
            $cfgAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($adminId, 'FullControl', 'Allow')))
        }
        $cfgAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($TaskAccount, 'Read', 'Allow')))
        Set-Acl -LiteralPath $ConfigPath -AclObject $cfgAcl
    }
}

function Set-DisableDomainCredsPolicy {
    # M082: Check and log previous DisableDomainCreds state before setting to 0 (per MyCiti standing Windows scheduled sync rule).
    $lsaPath = 'HKLM:\SYSTEM\CurrentControlSet\Control\Lsa'
    $existed = $false
    $prevVal = $null
    try {
        $prop = Get-ItemProperty -Path $lsaPath -Name 'DisableDomainCreds' -ErrorAction SilentlyContinue
        if ($prop -and $prop.PSObject.Properties['DisableDomainCreds']) {
            $existed = $true
            $prevVal = [int]$prop.DisableDomainCreds
        }
    } catch { }
    $changed = (-not $existed) -or ($prevVal -ne 0)
    $prevDesc = if ($existed) { [string]$prevVal } else { '<absent>' }
    Write-Output ("[2/4] DisableDomainCreds previous={0}; ensuring HKLM\SYSTEM\CurrentControlSet\Control\Lsa\DisableDomainCreds = 0 ..." -f $prevDesc)
    if ($changed) {
        New-ItemProperty -Path $lsaPath -Name 'DisableDomainCreds' -Value 0 -PropertyType DWord -Force | Out-Null
    }
    return [PSCustomObject]@{
        Existed       = $existed
        PreviousValue = $prevVal
        Changed       = $changed
    }
}

function Restore-DisableDomainCredsPolicy {
    param($PolicySnapshot)
    if (-not $PolicySnapshot -or -not $PolicySnapshot.Changed) { return }
    $lsaPath = 'HKLM:\SYSTEM\CurrentControlSet\Control\Lsa'
    try {
        if ($PolicySnapshot.Existed) {
            New-ItemProperty -Path $lsaPath -Name 'DisableDomainCreds' -Value ([int]$PolicySnapshot.PreviousValue) -PropertyType DWord -Force | Out-Null
        } else {
            Remove-ItemProperty -Path $lsaPath -Name 'DisableDomainCreds' -ErrorAction SilentlyContinue
        }
    } catch {
        Write-Warning ("Could not restore DisableDomainCreds on rollback: " + $_.Exception.Message)
    }
}

function Grant-SeBatchLogonRight {
    param([string]$AccountName, [string]$SidValue)
    # M211 + M281: Preserve exact argument boundaries (safe with spaces in TEMP), parse [Privilege Rights] section, compare exact SID tokens, and verify post-import.
    $sidToken = "*$SidValue"
    $tempDir = Join-Path $env:TEMP ("myoa-secedit-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
    $exportInf = Join-Path $tempDir 'current.inf'
    $importInf = Join-Path $tempDir 'updated.inf'
    $verifyInf = Join-Path $tempDir 'verify.inf'
    $secDb     = Join-Path $tempDir 'secedit.sdb'
    try {
        & secedit.exe /export /cfg $exportInf /areas USER_RIGHTS | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "secedit /export failed with exit code $LASTEXITCODE" }

        $lines = @(Get-Content -LiteralPath $exportInf)
        $outLines = New-Object System.Collections.Generic.List[string]
        $inPrivSection = $false
        $sawPrivSection = $false
        $updatedRight = $false

        foreach ($line in $lines) {
            if ($line -match '^\[(.+)\]\s*$') {
                if ($inPrivSection -and -not $updatedRight) {
                    $outLines.Add("SeBatchLogonRight = $sidToken")
                    $updatedRight = $true
                }
                $inPrivSection = ($Matches[1].Trim() -ieq 'Privilege Rights')
                if ($inPrivSection) { $sawPrivSection = $true }
                $outLines.Add($line)
                continue
            }
            if ($inPrivSection -and $line -match '^SeBatchLogonRight\s*=(.*)$') {
                $existingTokens = @($Matches[1].Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
                if (-not ($existingTokens -contains $sidToken)) {
                    $existingTokens = @($existingTokens) + $sidToken
                }
                $outLines.Add('SeBatchLogonRight = ' + ($existingTokens -join ','))
                $updatedRight = $true
                continue
            }
            $outLines.Add($line)
        }
        if (-not $updatedRight) {
            if (-not $sawPrivSection) { $outLines.Add('[Privilege Rights]') }
            $outLines.Add("SeBatchLogonRight = $sidToken")
        }

        Set-Content -LiteralPath $importInf -Value $outLines -Encoding Unicode
        & secedit.exe /configure /db $secDb /cfg $importInf /areas USER_RIGHTS /quiet | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "secedit /configure failed with exit code $LASTEXITCODE" }

        # Post-import verification of exact SID token presence
        & secedit.exe /export /cfg $verifyInf /areas USER_RIGHTS | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "secedit verification /export failed with exit code $LASTEXITCODE" }
        $vLines = @(Get-Content -LiteralPath $verifyInf)
        $verified = $false
        $vInPriv = $false
        foreach ($vl in $vLines) {
            if ($vl -match '^\[(.+)\]\s*$') { $vInPriv = ($Matches[1].Trim() -ieq 'Privilege Rights'); continue }
            if ($vInPriv -and $vl -match '^SeBatchLogonRight\s*=(.*)$') {
                $vTokens = @($Matches[1].Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
                if ($vTokens -contains $sidToken) { $verified = $true }
            }
        }
        if (-not $verified) {
            throw "Verification failed: SeBatchLogonRight does not contain '$sidToken' for '$AccountName' after secedit /configure."
        }
    } finally {
        Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}


function Test-ScheduledTaskDefinition {
    param(
        $Task,
        [string]$ExpectedScriptPath
    )
    $issues = New-Object System.Collections.Generic.List[string]
    if ([string]$Task.Principal.LogonType -ne 'Password') {
        $issues.Add("LogonType is '$($Task.Principal.LogonType)' (expected Password)")
    }
    if (-not $Task.Settings.Enabled -or [string]$Task.State -eq 'Disabled') {
        $issues.Add("Task is disabled (State=$($Task.State))")
    }
    $actions = @($Task.Actions)
    $expectedArgs = "-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File `"$ExpectedScriptPath`""
    if ($actions.Count -ne 1 -or $actions[0].Execute -ne 'powershell.exe' -or $actions[0].Arguments -ne $expectedArgs) {
        $issues.Add("Task actions do not match expected single powershell.exe invocation for '$ExpectedScriptPath'")
    }
    if ($actions.Count -ge 1 -and ($actions[0].Arguments -match '(?i)(/it|conhost\s+--headless)')) {
        $issues.Add('Task action contains forbidden /it or conhost --headless flag')
    }
    $triggers = @($Task.Triggers)
    $has5Min = $false
    $hasStartup = $false
    foreach ($t in $triggers) {
        $cimName = if ($t.PSObject.Properties['CimClass'] -and $t.CimClass) { [string]$t.CimClass.CimClassName } else { '' }
        if ($cimName -match 'BootTrigger') { $hasStartup = $true }
        if ($t.PSObject.Properties['Repetition'] -and $t.Repetition -and $t.Repetition.Interval -eq 'PT5M') { $has5Min = $true }
    }
    if (-not $has5Min) { $issues.Add('Missing 5-minute repetition trigger (PT5M)') }
    if (-not $hasStartup) { $issues.Add('Missing AtStartup trigger') }
    if ($Task.Settings.ExecutionTimeLimit -and $Task.Settings.ExecutionTimeLimit -notin @('PT4M', 'PT5M', 'PT3M')) {
        $issues.Add("ExecutionTimeLimit is '$($Task.Settings.ExecutionTimeLimit)' (expected PT4M)")
    }
    return @($issues.ToArray())
}

# ==================== PREFLIGHT VALIDATION (M078, M079, M081, M210, M212) ====================
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue

# M212: If -InstallDir was not explicitly passed, resolve live directory from existing task and validate with shared canonical policy.
if (-not $PSBoundParameters.ContainsKey('InstallDir') -and $existing -and $existing.Actions.Count -ge 1) {
    $actArgs = [string]$existing.Actions[0].Arguments
    if ($actArgs -match '-File\s+"([^"]+)"') {
        $resolvedDir = Split-Path -Parent $Matches[1]
        if ($resolvedDir) { $InstallDir = $resolvedDir }
    } elseif ($existing.Actions[0].WorkingDirectory) {
        $InstallDir = [string]$existing.Actions[0].WorkingDirectory
    }
}
$InstallDir = Test-ValidInstallDir -Path $InstallDir
$targetSyncScript = Join-Path $InstallDir 'MyCiti-Integrated-PMS-Sync.ps1'
$configPath = Join-Path $InstallDir 'config.dpapi.json'
$logPath = Join-Path $InstallDir 'sync.log'

# Resolve task account and validate SID consistency (M210)
$existingSid = $null
if ($existing) {
    $existingUser = [string]$existing.Principal.UserId
    $existingSid = Resolve-AccountSid -AccountName $existingUser
}
if (-not $TaskUser) {
    if ($existing) {
        $TaskUser = [string]$existing.Principal.UserId
        if ($TaskUser -and $TaskUser -notmatch '\\' -and $TaskUser -notmatch '^S-1-') { $TaskUser = "$env:COMPUTERNAME\$TaskUser" }
    } else {
        throw "Scheduled task '$TaskName' does not exist and -TaskUser was not supplied."
    }
}
$targetSid = Resolve-AccountSid -AccountName $TaskUser
if ($existing -and -not $TaskPassword -and $existingSid -ne $targetSid) {
    throw "Refusing principal mismatch: existing task runs as SID '$existingSid' ($($existing.Principal.UserId)), but -TaskUser resolved to '$targetSid' ($TaskUser). Supply -TaskPassword to explicitly re-register the task under '$TaskUser'."
}
if (-not $existing -and -not $TaskPassword) {
    throw "Scheduled task '$TaskName' does not exist. Supply -TaskPassword to register it with LogonType Password."
}
if (-not (Test-Path -LiteralPath $configPath)) {
    throw "Required DPAPI config '$configPath' not found. Run Install-MyOA-EzeeSync.ps1 first to provision ApiToken before updating."
}

# M081: Validate complete existing task definition before touching live script
$taskIssues = @()
if ($existing -and -not $TaskPassword) {
    $taskIssues = Test-ScheduledTaskDefinition -Task $existing -ExpectedScriptPath $targetSyncScript
    if ($taskIssues.Count -gt 0) {
        Write-Warning ("[Update-MyOA-EzeeSync] Existing task definition drift detected: " + ($taskIssues -join '; '))
        $needsReRegister = ($existing.Principal.LogonType -ne 'Password')
        if ($needsReRegister) {
            throw ("Existing task requires re-registration with -TaskPassword: " + ($taskIssues -join '; '))
        }
    }
}

# Bundled Authenticode-signed MyCiti-Integrated-PMS-Sync.ps1 (UTF-8 BOM, CRLF)
$bundledSyncSha256 = '2EB6FF4A1B3689254D0E933D8679E99BFEF7CE0B7EF77D3067E85D046D3713D2'
$bundledSyncBase64 = @'
77u/IyBNeUNpdGkgT3BlcmF0aW9ucyBBcHAgKE15T0EpIC0gUmVhZC1Pbmx5IGVaZWUgUE1TX05l
eHRHZW4gU3luYyBTY3JpcHQNCiMgU1RSSUNUIFBPTElDWTogUkVBRC1PTkxZIFNFTEVDVCBxdWVy
aWVzIGFnYWluc3QgUE1TX05leHRHZW4gb25seS4NCiMgTkVWRVIgd3JpdGVzLCBhbHRlcnMsIG9y
IGNyZWF0ZXMgYW55IHRhYmxlL3JvdyBpbiBQTVNfTmV4dEdlbi4NCiMgRW5jb2Rpbmc6IFVURi04
IHdpdGggQk9NICsgQ1JMRiAoQXV0aGVudGljb2RlLXNpZ25lZCBieSBNeUNpdGkgSG90ZWwpLg0K
IyBSdW5zIGV2ZXJ5IDUgbWludXRlcyBmcm9tIHRoZSBNeU9BIGVaZWUgc3luYyBzY2hlZHVsZWQg
dGFzay4NCiMgU2VuZHMgcm9vbSBzdGF0dXMgKENsZWFuL0RpcnR5OyBkdWVfb3V0LCBkdWVfaW4s
IHN0YXlvdmVyLCB2YWNhbnQsIGJsb2NrZWQpIGFuZCBsaXZlIGJsb2NrZWQgcm9vbXMNCiMgKHdo
byBibG9ja2VkIHRoZSByb29tIGluIFBNUywgd2hlbiBpdCB3YXMgYmxvY2tlZCwgYW5kIHRoZSBy
ZWFzb24pLg0KIyBBbHNvIHNlbmRzIHRoZSBsaXZlIG9jY3VwYW5jeSAmIGNoZWNrb3V0IGZvcmVj
YXN0OiB0b2RheSAoZGVyaXZlZCBmcm9tIHRoZSByb29tIHJvd3MpICsgdG9tb3Jyb3cgZXZlcnkg
NSBtaW51dGVzLA0KIyBkYXlzIDEtNiBvbmNlIHBlciBNWVQgaG91ciwgYW5kIGRheXMgMS02OSBv
bmNlIGEgZGF5IGF0IDA1OjAwIE1ZVCAoZnVsbCByZWNvbmNpbGlhdGlvbikuDQojIFVwbG9hZHMg
b25seSBjaGFuZ2VkIHJvb21zL2RhdGVzIGFuZCBza2lwcyB0aGUgdXBsb2FkIHdoZW4gbm90aGlu
ZyBjaGFuZ2VkOyBmdWxsIHJlY29uY2lsaWF0aW9uIHJ1bnMgZGFpbHkgYXQNCiMgMDU6MDAgTVlU
LCBvbiAtRm9yY2VGdWxsRm9yZWNhc3QsIG9uIGNvbmZpZy9kZXN0aW5hdGlvbiBjaGFuZ2UsIG9u
IGNvcnJ1cHQgc3RhdGUgcmVjb3ZlcnksIG9yIHdoZW4gcmVxdWVzdGVkIGJ5IHNlcnZlci4NCiMg
TG9jYWwgc3luYyBtZW1vcnk6IHN5bmMtc3RhdGUuanNvbiBuZXh0IHRvIHRoaXMgc2NyaXB0Lg0K
IyBIb3RlbCBXaS1GaSBJUDogdGhlIHNjaGVkdWxlZCB0YXNrIGFsc28gdGlja3MgZXZlcnkgbWlu
dXRlLiBUaWNrcyBiZXR3ZWVuIDUtbWludXRlIFBNUyBydW5zIG9ubHkgY2hlY2sgd2hldGhlciB0
aGUNCiMgaG90ZWwncyBwdWJsaWMgSVAgY2hhbmdlZCBhbmQsIGlmIHNvLCBjYWxsIFBPU1QgL2Fw
aS9zeW5jL2hvdGVsLWlwLiBTdGF0ZTogaG90ZWwtaXAtc3RhdGUuanNvbjsgbG9nOiBob3RlbC1p
cC5sb2cuDQoNCltDbWRsZXRCaW5kaW5nKCldDQpwYXJhbSgNCiAgICBbUGFyYW1ldGVyKE1hbmRh
dG9yeSA9ICRmYWxzZSldDQogICAgW3N0cmluZ10kQ29uZmlnUGF0aCA9ICcnLA0KDQogICAgW1Bh
cmFtZXRlcihNYW5kYXRvcnkgPSAkZmFsc2UpXQ0KICAgIFtzdHJpbmddJEJhc2VDb25maWdQYXRo
ID0gJ0M6XG15Y2l0aS1zeW5jXHBvd2Vyc2hlbGxcY29uZmlnLmpzb24nLA0KDQogICAgW1BhcmFt
ZXRlcihNYW5kYXRvcnkgPSAkZmFsc2UpXQ0KICAgIFtzdHJpbmddJFNxbFNlcnZlciwNCg0KICAg
IFtQYXJhbWV0ZXIoTWFuZGF0b3J5ID0gJGZhbHNlKV0NCiAgICBbc3RyaW5nXSREYXRhYmFzZSA9
ICdQTVNfTmV4dEdlbicsDQoNCiAgICBbUGFyYW1ldGVyKE1hbmRhdG9yeSA9ICRmYWxzZSldDQog
ICAgW3N0cmluZ10kU3FsVXNlciwNCg0KICAgIFtQYXJhbWV0ZXIoTWFuZGF0b3J5ID0gJGZhbHNl
KV0NCiAgICBbU2VjdXJlU3RyaW5nXSRTcWxQYXNzd29yZCwNCg0KICAgIFtQYXJhbWV0ZXIoTWFu
ZGF0b3J5ID0gJGZhbHNlKV0NCiAgICBbc3RyaW5nXSRBcGlFbmRwb2ludCA9ICdodHRwczovL215
b2Etc2VydmVyLm15Y2l0aWhvdGVsa2wud29ya2Vycy5kZXYnLA0KDQogICAgW1BhcmFtZXRlcihN
YW5kYXRvcnkgPSAkZmFsc2UpXQ0KICAgIFtTZWN1cmVTdHJpbmddJEFwaVRva2VuLA0KDQogICAg
W1BhcmFtZXRlcihNYW5kYXRvcnkgPSAkZmFsc2UpXQ0KICAgIFtib29sXSRBcHBseU9jY3VwYW5j
eSA9ICR0cnVlLA0KDQogICAgW1BhcmFtZXRlcihNYW5kYXRvcnkgPSAkZmFsc2UpXQ0KICAgIFtz
d2l0Y2hdJERyeVJ1biwNCg0KICAgIFtQYXJhbWV0ZXIoTWFuZGF0b3J5ID0gJGZhbHNlKV0NCiAg
ICBbc3dpdGNoXSRGb3JjZUZ1bGxGb3JlY2FzdCwNCg0KICAgIFtQYXJhbWV0ZXIoTWFuZGF0b3J5
ID0gJGZhbHNlKV0NCiAgICBbc3dpdGNoXSRIb3RlbElwT25seQ0KKQ0KDQpTZXQtU3RyaWN0TW9k
ZSAtVmVyc2lvbiBMYXRlc3QNCiRFcnJvckFjdGlvblByZWZlcmVuY2UgPSAnU3RvcCcNCiRzY3Jp
cHREaXIgPSBpZiAoJFBTU2NyaXB0Um9vdCkgeyAkUFNTY3JpcHRSb290IH0gZWxzZSB7IFNwbGl0
LVBhdGggLVBhcmVudCAkTXlJbnZvY2F0aW9uLk15Q29tbWFuZC5QYXRoIH0NCmlmICgtbm90ICRD
b25maWdQYXRoKSB7ICRDb25maWdQYXRoID0gSm9pbi1QYXRoICRzY3JpcHREaXIgJ2NvbmZpZy5k
cGFwaS5qc29uJyB9DQokbG9nUGF0aCA9IEpvaW4tUGF0aCAkc2NyaXB0RGlyICdzeW5jLmxvZycN
CiRzdGF0ZVBhdGggPSBKb2luLVBhdGggJHNjcmlwdERpciAnc3luYy1zdGF0ZS5qc29uJw0KJGhv
dGVsSXBTdGF0ZVBhdGggPSBKb2luLVBhdGggJHNjcmlwdERpciAnaG90ZWwtaXAtc3RhdGUuanNv
bicNCiRob3RlbElwTG9nUGF0aCA9IEpvaW4tUGF0aCAkc2NyaXB0RGlyICdob3RlbC1pcC5sb2cn
DQokZm9yY2VGdWxsU3luY0ZsYWcgPSBKb2luLVBhdGggJHNjcmlwdERpciAnZm9yY2UtZnVsbC1z
eW5jLmZsYWcnDQoNCiMgRW5zdXJlIFRMUyAxLjIgZm9yIENsb3VkZmxhcmUgV29ya2VycyBIVFRQ
UyBvbiBXaW5kb3dzIFBvd2VyU2hlbGwgNS4xDQpbTmV0LlNlcnZpY2VQb2ludE1hbmFnZXJdOjpT
ZWN1cml0eVByb3RvY29sID0gW05ldC5TZWN1cml0eVByb3RvY29sVHlwZV06OlRsczEyDQpBZGQt
VHlwZSAtQXNzZW1ibHlOYW1lIFN5c3RlbS5TZWN1cml0eQ0KDQpmdW5jdGlvbiBXcml0ZS1TeW5j
TG9nIHsNCiAgICBwYXJhbSgNCiAgICAgICAgW3N0cmluZ10kTWVzc2FnZSwNCiAgICAgICAgW2lu
dF0kTWF4Qnl0ZXMgPSAyMDk3MTUyDQogICAgKQ0KICAgIHRyeSB7DQogICAgICAgIGlmIChUZXN0
LVBhdGggLUxpdGVyYWxQYXRoICRsb2dQYXRoKSB7DQogICAgICAgICAgICAkZmkgPSBHZXQtSXRl
bSAtTGl0ZXJhbFBhdGggJGxvZ1BhdGggLUVycm9yQWN0aW9uIFNpbGVudGx5Q29udGludWUNCiAg
ICAgICAgICAgIGlmICgkZmkgLWFuZCAkZmkuTGVuZ3RoIC1nZSAkTWF4Qnl0ZXMpIHsNCiAgICAg
ICAgICAgICAgICAkcm90ID0gJGxvZ1BhdGggKyAnLjEnDQogICAgICAgICAgICAgICAgaWYgKFRl
c3QtUGF0aCAtTGl0ZXJhbFBhdGggJHJvdCkgeyBSZW1vdmUtSXRlbSAtTGl0ZXJhbFBhdGggJHJv
dCAtRm9yY2UgLUVycm9yQWN0aW9uIFNpbGVudGx5Q29udGludWUgfQ0KICAgICAgICAgICAgICAg
IE1vdmUtSXRlbSAtTGl0ZXJhbFBhdGggJGxvZ1BhdGggLURlc3RpbmF0aW9uICRyb3QgLUZvcmNl
IC1FcnJvckFjdGlvbiBTaWxlbnRseUNvbnRpbnVlDQogICAgICAgICAgICB9DQogICAgICAgIH0N
CiAgICAgICAgQWRkLUNvbnRlbnQgLUxpdGVyYWxQYXRoICRsb2dQYXRoIC1WYWx1ZSAkTWVzc2Fn
ZSAtRW5jb2RpbmcgVVRGOA0KICAgIH0gY2F0Y2ggew0KICAgICAgICBXcml0ZS1XYXJuaW5nICgi
RmFpbGVkIHRvIHdyaXRlIHN5bmMubG9nOiAiICsgJF8uRXhjZXB0aW9uLk1lc3NhZ2UpDQogICAg
fQ0KfQ0KDQpmdW5jdGlvbiBGb3JtYXQtU2FuaXRpemVkRXJyb3Igew0KICAgIHBhcmFtKA0KICAg
ICAgICBbc3RyaW5nXSRNZXNzYWdlLA0KICAgICAgICBbc3RyaW5nXSRTZWNyZXRUb2tlbiA9ICcn
LA0KICAgICAgICBbc3RyaW5nXSRTZWNyZXRQYXNzID0gJycNCiAgICApDQogICAgJHMgPSBpZiAo
JE1lc3NhZ2UpIHsgW3N0cmluZ10kTWVzc2FnZSB9IGVsc2UgeyAnVW5rbm93biBlcnJvcicgfQ0K
ICAgIGlmICgkU2VjcmV0VG9rZW4pIHsgJHMgPSAkcy5SZXBsYWNlKCRTZWNyZXRUb2tlbiwgJ1tS
RURBQ1RFRF0nKSB9DQogICAgaWYgKCRTZWNyZXRQYXNzKSAgeyAkcyA9ICRzLlJlcGxhY2UoJFNl
Y3JldFBhc3MsICdbUkVEQUNURURdJykgfQ0KICAgICRzID0gJHMgLXJlcGxhY2UgJyg/aSkocGFz
c3dvcmR8cHdkfHgtZXplZS10b2tlbnx4LXN5bmMta2V5fGF1dGhvcml6YXRpb258dG9rZW4pXHMq
Wz06XVxzKlteO1xzLCInJ10rJywgJyQxPVtSRURBQ1RFRF0nDQogICAgaWYgKCRzLkxlbmd0aCAt
Z3QgNTAwKSB7ICRzID0gJHMuU3Vic3RyaW5nKDAsIDUwMCkgfQ0KICAgIHJldHVybiAkcw0KfQ0K
DQojIE0yODU6IFRyaW0gb25seSB0aGUgZW5jb2RlZCB3cmFwcGVyOyBwcmVzZXJ2ZSBtZWFuaW5n
ZnVsIHdoaXRlc3BhY2UgaW4gZGVjcnlwdGVkIHBhc3N3b3JkIChzdHJpcCBvbmx5IHRyYWlsaW5n
IENSL0xGKS4NCmZ1bmN0aW9uIFJlYWQtRHBhcGlTZWNyZXRGaWxlIHsNCiAgICBwYXJhbShbc3Ry
aW5nXSRQYXRoKQ0KICAgICRieXRlcyA9IFtTeXN0ZW0uSU8uRmlsZV06OlJlYWRBbGxCeXRlcygk
UGF0aCkNCiAgICBpZiAoJGJ5dGVzLkxlbmd0aCAtZ2UgMjQgLWFuZCAkYnl0ZXNbMF0gLWVxIDEg
LWFuZCAkYnl0ZXNbMV0gLWVxIDAgLWFuZCAkYnl0ZXNbMl0gLWVxIDAgLWFuZCAkYnl0ZXNbM10g
LWVxIDAgLWFuZCAkYnl0ZXNbNF0gLWVxIDB4RDAgLWFuZCAkYnl0ZXNbNV0gLWVxIDB4OEMgLWFu
ZCAkYnl0ZXNbNl0gLWVxIDB4OUQgLWFuZCAkYnl0ZXNbN10gLWVxIDB4REYpIHsNCiAgICAgICAg
JHJhdyA9IFtTeXN0ZW0uVGV4dC5FbmNvZGluZ106OlVURjguR2V0U3RyaW5nKFtTeXN0ZW0uU2Vj
dXJpdHkuQ3J5cHRvZ3JhcGh5LlByb3RlY3RlZERhdGFdOjpVbnByb3RlY3QoJGJ5dGVzLCAkbnVs
bCwgW1N5c3RlbS5TZWN1cml0eS5DcnlwdG9ncmFwaHkuRGF0YVByb3RlY3Rpb25TY29wZV06OkN1
cnJlbnRVc2VyKSkNCiAgICAgICAgcmV0dXJuICgkcmF3IC1yZXBsYWNlICcoXHJcbnxccnxcbikk
JywgJycpDQogICAgfQ0KICAgICR0eHQgPSBbU3lzdGVtLlRleHQuRW5jb2RpbmddOjpVVEY4Lkdl
dFN0cmluZygkYnl0ZXMpLlRyaW1TdGFydChbY2hhcl0weEZFRkYpLlRyaW0oKQ0KICAgIGlmICgk
dHh0IC1tYXRjaCAnXig/OlswLTlhLWZBLUZdezJ9KSskJyAtYW5kICR0eHQuTGVuZ3RoIC1nZSA0
OCkgew0KICAgICAgICAkc3MgPSBDb252ZXJ0VG8tU2VjdXJlU3RyaW5nIC1TdHJpbmcgJHR4dA0K
ICAgICAgICAkYiA9IFtTeXN0ZW0uUnVudGltZS5JbnRlcm9wU2VydmljZXMuTWFyc2hhbF06OlNl
Y3VyZVN0cmluZ1RvQlNUUigkc3MpDQogICAgICAgIHRyeSB7DQogICAgICAgICAgICAkcmF3ID0g
W1N5c3RlbS5SdW50aW1lLkludGVyb3BTZXJ2aWNlcy5NYXJzaGFsXTo6UHRyVG9TdHJpbmdCU1RS
KCRiKQ0KICAgICAgICAgICAgcmV0dXJuICgkcmF3IC1yZXBsYWNlICcoXHJcbnxccnxcbikkJywg
JycpDQogICAgICAgIH0gZmluYWxseSB7DQogICAgICAgICAgICBbU3lzdGVtLlJ1bnRpbWUuSW50
ZXJvcFNlcnZpY2VzLk1hcnNoYWxdOjpaZXJvRnJlZUJTVFIoJGIpDQogICAgICAgIH0NCiAgICB9
DQogICAgJGRlY29kZWQgPSBbQ29udmVydF06OkZyb21CYXNlNjRTdHJpbmcoJHR4dCkNCiAgICAk
cmF3ID0gW1N5c3RlbS5UZXh0LkVuY29kaW5nXTo6VVRGOC5HZXRTdHJpbmcoW1N5c3RlbS5TZWN1
cml0eS5DcnlwdG9ncmFwaHkuUHJvdGVjdGVkRGF0YV06OlVucHJvdGVjdCgkZGVjb2RlZCwgJG51
bGwsIFtTeXN0ZW0uU2VjdXJpdHkuQ3J5cHRvZ3JhcGh5LkRhdGFQcm90ZWN0aW9uU2NvcGVdOjpD
dXJyZW50VXNlcikpDQogICAgcmV0dXJuICgkcmF3IC1yZXBsYWNlICcoXHJcbnxccnxcbikkJywg
JycpDQp9DQoNCiMgTTI4NDogRXhwbGljaXQgY29uZmlndXJhdGlvbiBwcmVjZWRlbmNlOiBDTEkg
PiBsb2NhbCBjb25maWcuZHBhcGkuanNvbiA+IGJhc2VDb25maWcgPiBkZWZhdWx0cy4NCiRoYXND
bGlEYXRhYmFzZSAgID0gJFBTQm91bmRQYXJhbWV0ZXJzLkNvbnRhaW5zS2V5KCdEYXRhYmFzZScp
DQokaGFzTG9jYWxEYXRhYmFzZSA9ICRmYWxzZQ0KJHNxbFBhc3N3b3JkRmlsZSAgPSAkbnVsbA0K
DQppZiAoVGVzdC1QYXRoIC1MaXRlcmFsUGF0aCAkQ29uZmlnUGF0aCkgew0KICAgICRjZmcgPSBH
ZXQtQ29udGVudCAtTGl0ZXJhbFBhdGggJENvbmZpZ1BhdGggLVJhdyAtRW5jb2RpbmcgVVRGOCB8
IENvbnZlcnRGcm9tLUpzb24NCiAgICBpZiAoJGNmZy5QU09iamVjdC5Qcm9wZXJ0aWVzWydCYXNl
Q29uZmlnUGF0aCddIC1hbmQgJGNmZy5CYXNlQ29uZmlnUGF0aCAtYW5kIC1ub3QgJFBTQm91bmRQ
YXJhbWV0ZXJzLkNvbnRhaW5zS2V5KCdCYXNlQ29uZmlnUGF0aCcpKSB7DQogICAgICAgICRCYXNl
Q29uZmlnUGF0aCA9IFtzdHJpbmddJGNmZy5CYXNlQ29uZmlnUGF0aA0KICAgIH0NCiAgICBpZiAo
LW5vdCAkUFNCb3VuZFBhcmFtZXRlcnMuQ29udGFpbnNLZXkoJ1NxbFNlcnZlcicpIC1hbmQgJGNm
Zy5QU09iamVjdC5Qcm9wZXJ0aWVzWydTcWxTZXJ2ZXInXSAtYW5kICRjZmcuU3FsU2VydmVyKSB7
DQogICAgICAgICRTcWxTZXJ2ZXIgPSBbc3RyaW5nXSRjZmcuU3FsU2VydmVyDQogICAgfQ0KICAg
IGlmICgtbm90ICRoYXNDbGlEYXRhYmFzZSAtYW5kICRjZmcuUFNPYmplY3QuUHJvcGVydGllc1sn
RGF0YWJhc2UnXSAtYW5kICRjZmcuRGF0YWJhc2UpIHsNCiAgICAgICAgJERhdGFiYXNlID0gW3N0
cmluZ10kY2ZnLkRhdGFiYXNlDQogICAgICAgICRoYXNMb2NhbERhdGFiYXNlID0gJHRydWUNCiAg
ICB9DQogICAgaWYgKC1ub3QgJFBTQm91bmRQYXJhbWV0ZXJzLkNvbnRhaW5zS2V5KCdTcWxVc2Vy
JykgLWFuZCAkY2ZnLlBTT2JqZWN0LlByb3BlcnRpZXNbJ1NxbFVzZXInXSAtYW5kICRjZmcuU3Fs
VXNlcikgew0KICAgICAgICAkU3FsVXNlciA9IFtzdHJpbmddJGNmZy5TcWxVc2VyDQogICAgfQ0K
ICAgIGlmICgtbm90ICRQU0JvdW5kUGFyYW1ldGVycy5Db250YWluc0tleSgnU3FsUGFzc3dvcmQn
KSAtYW5kICRjZmcuUFNPYmplY3QuUHJvcGVydGllc1snU3FsUGFzc3dvcmRFbmMnXSAtYW5kICRj
ZmcuU3FsUGFzc3dvcmRFbmMpIHsNCiAgICAgICAgJFNxbFBhc3N3b3JkID0gQ29udmVydFRvLVNl
Y3VyZVN0cmluZyAtU3RyaW5nIChbc3RyaW5nXSRjZmcuU3FsUGFzc3dvcmRFbmMpDQogICAgfQ0K
ICAgIGlmICgtbm90ICRTcWxQYXNzd29yZCAtYW5kICRjZmcuUFNPYmplY3QuUHJvcGVydGllc1sn
U3FsUGFzc3dvcmRGaWxlJ10gLWFuZCAkY2ZnLlNxbFBhc3N3b3JkRmlsZSkgew0KICAgICAgICAk
c3FsUGFzc3dvcmRGaWxlID0gW3N0cmluZ10kY2ZnLlNxbFBhc3N3b3JkRmlsZQ0KICAgIH0NCiAg
ICBpZiAoLW5vdCAkUFNCb3VuZFBhcmFtZXRlcnMuQ29udGFpbnNLZXkoJ0FwaUVuZHBvaW50Jykg
LWFuZCAkY2ZnLlBTT2JqZWN0LlByb3BlcnRpZXNbJ0FwaUVuZHBvaW50J10gLWFuZCAkY2ZnLkFw
aUVuZHBvaW50KSB7DQogICAgICAgICRBcGlFbmRwb2ludCA9IFtzdHJpbmddJGNmZy5BcGlFbmRw
b2ludA0KICAgIH0NCiAgICBpZiAoLW5vdCAkUFNCb3VuZFBhcmFtZXRlcnMuQ29udGFpbnNLZXko
J0FwaVRva2VuJykgLWFuZCAkY2ZnLlBTT2JqZWN0LlByb3BlcnRpZXNbJ0FwaVRva2VuRW5jJ10g
LWFuZCAkY2ZnLkFwaVRva2VuRW5jKSB7DQogICAgICAgICRBcGlUb2tlbiA9IENvbnZlcnRUby1T
ZWN1cmVTdHJpbmcgLVN0cmluZyAoW3N0cmluZ10kY2ZnLkFwaVRva2VuRW5jKQ0KICAgIH0NCiAg
ICBpZiAoLW5vdCAkUFNCb3VuZFBhcmFtZXRlcnMuQ29udGFpbnNLZXkoJ0FwcGx5T2NjdXBhbmN5
JykgLWFuZCAkY2ZnLlBTT2JqZWN0LlByb3BlcnRpZXNbJ0FwcGx5T2NjdXBhbmN5J10gLWFuZCAk
bnVsbCAtbmUgJGNmZy5BcHBseU9jY3VwYW5jeSkgew0KICAgICAgICAkQXBwbHlPY2N1cGFuY3kg
PSBbYm9vbF0kY2ZnLkFwcGx5T2NjdXBhbmN5DQogICAgfQ0KfQ0KDQojIFJlYWQtb25seSByZXVz
ZSBvZiBzZXJ2ZXIvZGF0YWJhc2UvdXNlci9EUEFQSSBwYXNzd29yZEZpbGUgZnJvbSBiYXNlQ29u
ZmlnIChuZXZlciBtb2RpZmllcyBpdDsgbmV2ZXIgb3ZlcnJpZGVzIENMSSBvciBsb2NhbCBjb25m
aWcpDQppZiAoJEJhc2VDb25maWdQYXRoIC1hbmQgKFRlc3QtUGF0aCAtTGl0ZXJhbFBhdGggJEJh
c2VDb25maWdQYXRoKSkgew0KICAgICRiYXNlID0gR2V0LUNvbnRlbnQgLUxpdGVyYWxQYXRoICRC
YXNlQ29uZmlnUGF0aCAtUmF3IC1FbmNvZGluZyBVVEY4IHwgQ29udmVydEZyb20tSnNvbg0KICAg
IGlmICgtbm90ICRTcWxTZXJ2ZXIgLWFuZCAkYmFzZS5QU09iamVjdC5Qcm9wZXJ0aWVzWydzZXJ2
ZXInXSAtYW5kICRiYXNlLnNlcnZlcikgeyAkU3FsU2VydmVyID0gW3N0cmluZ10kYmFzZS5zZXJ2
ZXIgfQ0KICAgIGlmICgtbm90ICRoYXNDbGlEYXRhYmFzZSAtYW5kIC1ub3QgJGhhc0xvY2FsRGF0
YWJhc2UgLWFuZCAkYmFzZS5QU09iamVjdC5Qcm9wZXJ0aWVzWydkYXRhYmFzZSddIC1hbmQgJGJh
c2UuZGF0YWJhc2UpIHsgJERhdGFiYXNlID0gW3N0cmluZ10kYmFzZS5kYXRhYmFzZSB9DQogICAg
aWYgKC1ub3QgJFNxbFVzZXIgLWFuZCAkYmFzZS5QU09iamVjdC5Qcm9wZXJ0aWVzWyd1c2VyJ10g
LWFuZCAkYmFzZS51c2VyKSB7ICRTcWxVc2VyID0gW3N0cmluZ10kYmFzZS51c2VyIH0NCiAgICBp
ZiAoLW5vdCAkU3FsUGFzc3dvcmQgLWFuZCAtbm90ICRzcWxQYXNzd29yZEZpbGUgLWFuZCAkYmFz
ZS5QU09iamVjdC5Qcm9wZXJ0aWVzWydwYXNzd29yZEZpbGUnXSAtYW5kICRiYXNlLnBhc3N3b3Jk
RmlsZSkgew0KICAgICAgICAkcGYgPSBbRW52aXJvbm1lbnRdOjpFeHBhbmRFbnZpcm9ubWVudFZh
cmlhYmxlcyhbc3RyaW5nXSRiYXNlLnBhc3N3b3JkRmlsZSkNCiAgICAgICAgaWYgKC1ub3QgW1N5
c3RlbS5JTy5QYXRoXTo6SXNQYXRoUm9vdGVkKCRwZikpIHsNCiAgICAgICAgICAgICRwZiA9IEpv
aW4tUGF0aCAoU3BsaXQtUGF0aCAtUGFyZW50ICRCYXNlQ29uZmlnUGF0aCkgJHBmDQogICAgICAg
IH0NCiAgICAgICAgJHNxbFBhc3N3b3JkRmlsZSA9ICRwZg0KICAgIH0NCn0NCg0KaWYgKC1ub3Qg
JFNxbFNlcnZlcikgeyB0aHJvdyAnU3FsU2VydmVyIGlzIHJlcXVpcmVkIChwYXNzIC1TcWxTZXJ2
ZXIgb3IgY29uZmlndXJlIGNvbmZpZy5kcGFwaS5qc29uIC8gYmFzZUNvbmZpZykuJyB9DQppZiAo
LW5vdCAkU3FsVXNlcikgICB7IHRocm93ICdTcWxVc2VyIGlzIHJlcXVpcmVkIChwYXNzIC1TcWxV
c2VyIG9yIGNvbmZpZ3VyZSBjb25maWcuZHBhcGkuanNvbiAvIGJhc2VDb25maWcpLicgfQ0KaWYg
KC1ub3QgJFNxbFBhc3N3b3JkIC1hbmQgLW5vdCAkc3FsUGFzc3dvcmRGaWxlKSB7IHRocm93ICdT
cWxQYXNzd29yZCBvciBTcWxQYXNzd29yZEZpbGUgaXMgcmVxdWlyZWQuJyB9DQppZiAoLW5vdCAk
QXBpRW5kcG9pbnQpIHsgdGhyb3cgJ0FwaUVuZHBvaW50IGlzIHJlcXVpcmVkLicgfQ0KDQojIE0w
ODk6IFN0cmljdGx5IGVuZm9yY2UgSFRUUFMgZm9yIHRoZSBNeU9BIEFQSSBlbmRwb2ludCBiZWZv
cmUgc2VuZGluZyBjcmVkZW50aWFscyBvciBndWVzdCBkYXRhLg0KJGFwaVVyaSA9ICRudWxsDQpp
ZiAoLW5vdCBbU3lzdGVtLlVyaV06OlRyeUNyZWF0ZSgkQXBpRW5kcG9pbnQuVHJpbSgpLCBbU3lz
dGVtLlVyaUtpbmRdOjpBYnNvbHV0ZSwgW3JlZl0kYXBpVXJpKSAtb3IgJGFwaVVyaS5TY2hlbWUg
LW5lICdodHRwcycgLW9yIC1ub3QgJGFwaVVyaS5Ib3N0KSB7DQogICAgdGhyb3cgIkFwaUVuZHBv
aW50IG11c3QgYmUgYSB2YWxpZCBodHRwczovLyBVUkwgKGdvdCAnJEFwaUVuZHBvaW50JykuIFJl
ZnVzaW5nIHRvIHRyYW5zbWl0IGNyZWRlbnRpYWxzIG9yIGd1ZXN0IGRhdGEgb3ZlciBpbnNlY3Vy
ZSB0cmFuc3BvcnQuIg0KfQ0KJEFwaUVuZHBvaW50ID0gJEFwaUVuZHBvaW50LlRyaW0oKS5Ucmlt
RW5kKCcvJykNCmlmICgtbm90ICREcnlSdW4gLWFuZCAtbm90ICRBcGlUb2tlbikgeyB0aHJvdyAn
QXBpVG9rZW4gaXMgcmVxdWlyZWQgKHBhc3MgLUFwaVRva2VuIG9yIGNvbmZpZ3VyZSBjb25maWcu
ZHBhcGkuanNvbikuJyB9DQoNCiMgSG90ZWwgV2ktRmkgcHVibGljIElQIHJlcG9ydGluZy4gTXlP
QSBkZXJpdmVzIHRoZSBJUCBmcm9tIENsb3VkZmxhcmUncyBDRi1Db25uZWN0aW5nLUlQOyB0aGlz
IGNsaWVudCBvbmx5DQojIG9ic2VydmVzIGl0cyBvd24gcHVibGljIElQIHRvIGF2b2lkIG5lZWRs
ZXNzIGNhbGxzIGFuZCBjYWNoZXMgdGhlIGxhc3QgcmVwb3J0ZWQgdmFsdWUgaW4gaG90ZWwtaXAt
c3RhdGUuanNvbi4NCmZ1bmN0aW9uIFdyaXRlLUhvdGVsSXBMb2cgew0KICAgIHBhcmFtKFtzdHJp
bmddJE1lc3NhZ2UpDQogICAgdHJ5IHsNCiAgICAgICAgaWYgKChUZXN0LVBhdGggLUxpdGVyYWxQ
YXRoICRob3RlbElwTG9nUGF0aCkgLWFuZCAoR2V0LUl0ZW0gLUxpdGVyYWxQYXRoICRob3RlbElw
TG9nUGF0aCkuTGVuZ3RoIC1nZSAyNjIxNDQpIHsNCiAgICAgICAgICAgIE1vdmUtSXRlbSAtTGl0
ZXJhbFBhdGggJGhvdGVsSXBMb2dQYXRoIC1EZXN0aW5hdGlvbiAoJGhvdGVsSXBMb2dQYXRoICsg
Jy4xJykgLUZvcmNlDQogICAgICAgIH0NCiAgICAgICAgQWRkLUNvbnRlbnQgLUxpdGVyYWxQYXRo
ICRob3RlbElwTG9nUGF0aCAtVmFsdWUgKCdbJyArIFtEYXRlVGltZV06OlV0Y05vdy5BZGRIb3Vy
cyg4KS5Ub1N0cmluZygneXl5eS1NTS1kZCBISDptbTpzcycpICsgJyBNWVRdICcgKyAkTWVzc2Fn
ZSkgLUVuY29kaW5nIFVURjgNCiAgICB9IGNhdGNoIHsNCiAgICAgICAgV3JpdGUtV2FybmluZyAo
J0ZhaWxlZCB0byB3cml0ZSBob3RlbC1pcC5sb2c6ICcgKyAkXy5FeGNlcHRpb24uTWVzc2FnZSkN
CiAgICB9DQp9DQoNCmZ1bmN0aW9uIFJlYWQtSG90ZWxJcFN0YXRlIHsNCiAgICAkb3V0ID0gW29y
ZGVyZWRdQHsgZW5kcG9pbnQgPSAnJzsgbGFzdFNlbnRJcCA9ICcnOyBsYXN0U2VudFV0YyA9ICcn
OyBsYXN0RnVsbFN5bmNVdGMgPSAnJyB9DQogICAgaWYgKFRlc3QtUGF0aCAtTGl0ZXJhbFBhdGgg
JGhvdGVsSXBTdGF0ZVBhdGgpIHsNCiAgICAgICAgdHJ5IHsNCiAgICAgICAgICAgICRyYXcgPSBH
ZXQtQ29udGVudCAtTGl0ZXJhbFBhdGggJGhvdGVsSXBTdGF0ZVBhdGggLVJhdyAtRW5jb2Rpbmcg
VVRGOCB8IENvbnZlcnRGcm9tLUpzb24NCiAgICAgICAgICAgIGlmICgkcmF3IC1pcyBbUFNDdXN0
b21PYmplY3RdKSB7DQogICAgICAgICAgICAgICAgZm9yZWFjaCAoJGsgaW4gQCgkb3V0LktleXMp
KSB7DQogICAgICAgICAgICAgICAgICAgIGlmICgkcmF3LlBTT2JqZWN0LlByb3BlcnRpZXNbJGtd
IC1hbmQgJHJhdy4kaykgew0KICAgICAgICAgICAgICAgICAgICAgICAgJHYgPSAkcmF3LiRrDQog
ICAgICAgICAgICAgICAgICAgICAgICAkb3V0WyRrXSA9IGlmICgkdiAtaXMgW0RhdGVUaW1lXSkg
eyAkdi5Ub1VuaXZlcnNhbFRpbWUoKS5Ub1N0cmluZygneXl5eS1NTS1kZFRISDptbTpzc1onKSB9
IGVsc2UgeyBbc3RyaW5nXSR2IH0NCiAgICAgICAgICAgICAgICAgICAgfQ0KICAgICAgICAgICAg
ICAgIH0NCiAgICAgICAgICAgIH0NCiAgICAgICAgfSBjYXRjaCB7DQogICAgICAgICAgICBXcml0
ZS1Ib3RlbElwTG9nIC1NZXNzYWdlICdob3RlbC1pcC1zdGF0ZS5qc29uIHVucmVhZGFibGU7IHN0
YXJ0aW5nIGZyZXNoJw0KICAgICAgICB9DQogICAgfQ0KICAgIHJldHVybiAkb3V0DQp9DQoNCmZ1
bmN0aW9uIFdyaXRlLUhvdGVsSXBTdGF0ZSB7DQogICAgcGFyYW0oJFN0YXRlKQ0KICAgIHRyeSB7
DQogICAgICAgICR0bXAgPSAkaG90ZWxJcFN0YXRlUGF0aCArICcudG1wJw0KICAgICAgICBTZXQt
Q29udGVudCAtTGl0ZXJhbFBhdGggJHRtcCAtVmFsdWUgKENvbnZlcnRUby1Kc29uIC1JbnB1dE9i
amVjdCAkU3RhdGUgLUNvbXByZXNzKSAtRW5jb2RpbmcgVVRGOA0KICAgICAgICBNb3ZlLUl0ZW0g
LUxpdGVyYWxQYXRoICR0bXAgLURlc3RpbmF0aW9uICRob3RlbElwU3RhdGVQYXRoIC1Gb3JjZQ0K
ICAgIH0gY2F0Y2ggew0KICAgICAgICBXcml0ZS1Ib3RlbElwTG9nIC1NZXNzYWdlICgnQ291bGQg
bm90IHNhdmUgaG90ZWwtaXAtc3RhdGUuanNvbjogJyArICRfLkV4Y2VwdGlvbi5NZXNzYWdlKQ0K
ICAgIH0NCn0NCg0KZnVuY3Rpb24gR2V0LVNlY29uZHNTaW5jZVV0YyB7DQogICAgcGFyYW0oW3N0
cmluZ10kU3RhbXApDQogICAgaWYgKC1ub3QgJFN0YW1wKSB7IHJldHVybiBbZG91YmxlXTo6TWF4
VmFsdWUgfQ0KICAgICRwYXJzZWQgPSBbRGF0ZVRpbWVdOjpNaW5WYWx1ZQ0KICAgICRzdHlsZXMg
PSBbU3lzdGVtLkdsb2JhbGl6YXRpb24uRGF0ZVRpbWVTdHlsZXNdJ0FkanVzdFRvVW5pdmVyc2Fs
LCBBc3N1bWVVbml2ZXJzYWwnDQogICAgaWYgKC1ub3QgW0RhdGVUaW1lXTo6VHJ5UGFyc2UoJFN0
YW1wLCBbU3lzdGVtLkdsb2JhbGl6YXRpb24uQ3VsdHVyZUluZm9dOjpJbnZhcmlhbnRDdWx0dXJl
LCAkc3R5bGVzLCBbcmVmXSRwYXJzZWQpKSB7IHJldHVybiBbZG91YmxlXTo6TWF4VmFsdWUgfQ0K
ICAgIHJldHVybiAoW0RhdGVUaW1lXTo6VXRjTm93IC0gJHBhcnNlZCkuVG90YWxTZWNvbmRzDQp9
DQoNCmZ1bmN0aW9uIFN5bmMtSG90ZWxQdWJsaWNJcCB7DQogICAgcGFyYW0oJFN0YXRlLCBbc3Ry
aW5nXSRUb2tlbikNCiAgICBpZiAoLW5vdCAkVG9rZW4pIHsgcmV0dXJuIH0NCiAgICB0cnkgew0K
ICAgICAgICAkdHJhY2UgPSBJbnZva2UtV2ViUmVxdWVzdCAtVXNlQmFzaWNQYXJzaW5nIC1NZXRo
b2QgR2V0IC1VcmkgKCRBcGlFbmRwb2ludCArICcvY2RuLWNnaS90cmFjZScpIC1UaW1lb3V0U2Vj
IDEwDQogICAgICAgICRjb250ZW50ID0gaWYgKCR0cmFjZS5Db250ZW50IC1pcyBbYnl0ZVtdXSkg
eyBbU3lzdGVtLlRleHQuRW5jb2RpbmddOjpVVEY4LkdldFN0cmluZygkdHJhY2UuQ29udGVudCkg
fSBlbHNlIHsgW3N0cmluZ10kdHJhY2UuQ29udGVudCB9DQogICAgICAgICRzZWVuID0gJycNCiAg
ICAgICAgZm9yZWFjaCAoJGxpbmUgaW4gKCRjb250ZW50IC1zcGxpdCAnXG4nKSkgew0KICAgICAg
ICAgICAgJHQgPSAkbGluZS5UcmltKCkNCiAgICAgICAgICAgIGlmICgkdC5TdGFydHNXaXRoKCdp
cD0nKSkgeyAkc2VlbiA9ICR0LlN1YnN0cmluZygzKTsgYnJlYWsgfQ0KICAgICAgICB9DQogICAg
ICAgIGlmICgtbm90ICRzZWVuKSB7IHRocm93ICdDb3VsZCBub3QgcmVhZCBwdWJsaWMgSVAgZnJv
bSBDbG91ZGZsYXJlIHRyYWNlLicgfQ0KICAgICAgICAkc2FtZUVuZHBvaW50ID0gKFtzdHJpbmdd
JFN0YXRlLmVuZHBvaW50IC1lcSAkQXBpRW5kcG9pbnQpDQogICAgICAgICRhZ2UgPSBHZXQtU2Vj
b25kc1NpbmNlVXRjIC1TdGFtcCAoW3N0cmluZ10kU3RhdGUubGFzdFNlbnRVdGMpDQogICAgICAg
ICMgVW5jaGFuZ2VkIElQOiBza2lwLiBPbmNlIGFuIGhvdXIgcmUtY29uZmlybSBzbyBhIGNsZWFy
ZWQgc2VydmVyIHZhbHVlIGlzIHJlc3RvcmVkIChubyBzZXJ2ZXIgd3JpdGUgd2hlbiB1bmNoYW5n
ZWQpLg0KICAgICAgICBpZiAoJHNhbWVFbmRwb2ludCAtYW5kIChbc3RyaW5nXSRTdGF0ZS5sYXN0
U2VudElwIC1lcSAkc2VlbikgLWFuZCAkYWdlIC1nZSAwIC1hbmQgJGFnZSAtbHQgMzYwMCkgeyBy
ZXR1cm4gfQ0KDQogICAgICAgICRyZXNwID0gSW52b2tlLVdlYlJlcXVlc3QgLVVzZUJhc2ljUGFy
c2luZyAtTWV0aG9kIFBvc3QgLVVyaSAoJEFwaUVuZHBvaW50ICsgJy9hcGkvc3luYy9ob3RlbC1p
cCcpIC1IZWFkZXJzIEB7ICdYLVN5bmMtS2V5JyA9ICRUb2tlbiB9IC1Db250ZW50VHlwZSAnYXBw
bGljYXRpb24vanNvbicgLUJvZHkgJ3t9JyAtVGltZW91dFNlYyAxMA0KICAgICAgICBpZiAoW2lu
dF0kcmVzcC5TdGF0dXNDb2RlIC1sdCAyMDAgLW9yIFtpbnRdJHJlc3AuU3RhdHVzQ29kZSAtZ2Ug
MzAwKSB7IHRocm93ICgnSG90ZWwgSVAgc3luYyBmYWlsZWQgd2l0aCBIVFRQICcgKyAkcmVzcC5T
dGF0dXNDb2RlKSB9DQogICAgICAgICRib2R5ID0gJHJlc3AuQ29udGVudCB8IENvbnZlcnRGcm9t
LUpzb24NCiAgICAgICAgaWYgKC1ub3QgKCRib2R5IC1hbmQgJGJvZHkuUFNPYmplY3QuUHJvcGVy
dGllc1snaXAnXSAtYW5kICRib2R5LmlwKSkgeyB0aHJvdyAnSG90ZWwgSVAgc3luYyByZXR1cm5l
ZCBubyBJUC4nIH0NCiAgICAgICAgaWYgKC1ub3QgJHNhbWVFbmRwb2ludCAtb3IgW3N0cmluZ10k
U3RhdGUubGFzdFNlbnRJcCAtbmUgJHNlZW4pIHsNCiAgICAgICAgICAgIFdyaXRlLUhvdGVsSXBM
b2cgLU1lc3NhZ2UgKCdSZXBvcnRlZCBIb3RlbCBwdWJsaWMgSVAgJyArIFtzdHJpbmddJGJvZHku
aXAgKyAnIHRvIE15T0EnKQ0KICAgICAgICB9DQogICAgICAgICRTdGF0ZS5lbmRwb2ludCA9ICRB
cGlFbmRwb2ludA0KICAgICAgICAkU3RhdGUubGFzdFNlbnRJcCA9ICRzZWVuDQogICAgICAgICRT
dGF0ZS5sYXN0U2VudFV0YyA9IFtEYXRlVGltZV06OlV0Y05vdy5Ub1N0cmluZygneXl5eS1NTS1k
ZFRISDptbTpzc1onKQ0KICAgICAgICBXcml0ZS1Ib3RlbElwU3RhdGUgLVN0YXRlICRTdGF0ZQ0K
ICAgIH0gY2F0Y2ggew0KICAgICAgICBXcml0ZS1Ib3RlbElwTG9nIC1NZXNzYWdlICgnSG90ZWwg
SVAgc3luYyBza2lwcGVkOiAnICsgKEZvcm1hdC1TYW5pdGl6ZWRFcnJvciAtTWVzc2FnZSAkXy5F
eGNlcHRpb24uTWVzc2FnZSAtU2VjcmV0VG9rZW4gJFRva2VuKSkNCiAgICB9DQp9DQoNCiMgQSAx
LW1pbnV0ZSB0aWNrIG9uIHRoZSBzYW1lIHNjaGVkdWxlZCB0YXNrIG9ubHkgY2hlY2tzIHRoZSBI
b3RlbCBJUDsgdGhlIGZ1bGwgUE1TIHN5bmMga2VlcHMgaXRzIDUtbWludXRlIGNhZGVuY2UuDQok
aG90ZWxJcFN0YXRlID0gUmVhZC1Ib3RlbElwU3RhdGUNCiRvcGVyYXRvclJ1biA9ICRQU0JvdW5k
UGFyYW1ldGVycy5Db3VudCAtZ3QgMA0KJGZvcmNlRnVsbFJ1biA9IFRlc3QtUGF0aCAtTGl0ZXJh
bFBhdGggJGZvcmNlRnVsbFN5bmNGbGFnDQppZiAoJGZvcmNlRnVsbFJ1biAtYW5kIC1ub3QgJERy
eVJ1biAtYW5kIC1ub3QgJEhvdGVsSXBPbmx5KSB7IFJlbW92ZS1JdGVtIC1MaXRlcmFsUGF0aCAk
Zm9yY2VGdWxsU3luY0ZsYWcgLUZvcmNlIC1FcnJvckFjdGlvbiBTaWxlbnRseUNvbnRpbnVlIH0N
CiRzaW5jZUZ1bGwgPSBHZXQtU2Vjb25kc1NpbmNlVXRjIC1TdGFtcCAoW3N0cmluZ10kaG90ZWxJ
cFN0YXRlLmxhc3RGdWxsU3luY1V0YykNCiRpcE9ubHlUaWNrID0gW2Jvb2xdJEhvdGVsSXBPbmx5
IC1vciAoKC1ub3QgJG9wZXJhdG9yUnVuKSAtYW5kICgtbm90ICRmb3JjZUZ1bGxSdW4pIC1hbmQg
JHNpbmNlRnVsbCAtZ2UgMCAtYW5kICRzaW5jZUZ1bGwgLWx0IDI3MCkNCmlmICgkaXBPbmx5VGlj
aykgew0KICAgIGlmICgtbm90ICREcnlSdW4gLWFuZCAkQXBpVG9rZW4pIHsNCiAgICAgICAgJGlw
QnN0ciA9IFtTeXN0ZW0uUnVudGltZS5JbnRlcm9wU2VydmljZXMuTWFyc2hhbF06OlNlY3VyZVN0
cmluZ1RvQlNUUigkQXBpVG9rZW4pDQogICAgICAgIHRyeSB7DQogICAgICAgICAgICBTeW5jLUhv
dGVsUHVibGljSXAgLVN0YXRlICRob3RlbElwU3RhdGUgLVRva2VuIChbU3lzdGVtLlJ1bnRpbWUu
SW50ZXJvcFNlcnZpY2VzLk1hcnNoYWxdOjpQdHJUb1N0cmluZ0JTVFIoJGlwQnN0cikpDQogICAg
ICAgIH0gZmluYWxseSB7DQogICAgICAgICAgICBbU3lzdGVtLlJ1bnRpbWUuSW50ZXJvcFNlcnZp
Y2VzLk1hcnNoYWxdOjpaZXJvRnJlZUJTVFIoJGlwQnN0cikNCiAgICAgICAgfQ0KICAgIH0NCiAg
ICByZXR1cm4NCn0NCmlmICgtbm90ICREcnlSdW4pIHsNCiAgICAkaG90ZWxJcFN0YXRlLmxhc3RG
dWxsU3luY1V0YyA9IFtEYXRlVGltZV06OlV0Y05vdy5Ub1N0cmluZygneXl5eS1NTS1kZFRISDpt
bTpzc1onKQ0KICAgIFdyaXRlLUhvdGVsSXBTdGF0ZSAtU3RhdGUgJGhvdGVsSXBTdGF0ZQ0KfQ0K
DQoNCiRzaGEyNTYgPSBbU3lzdGVtLlNlY3VyaXR5LkNyeXB0b2dyYXBoeS5TSEEyNTZdOjpDcmVh
dGUoKQ0KZnVuY3Rpb24gR2V0LVNoYTI1NkhleCB7DQogICAgcGFyYW0oW3N0cmluZ10kVGV4dCkN
CiAgICAkYnl0ZXMgPSBbU3lzdGVtLlRleHQuRW5jb2RpbmddOjpVVEY4LkdldEJ5dGVzKCRUZXh0
KQ0KICAgIHJldHVybiAoW0JpdENvbnZlcnRlcl06OlRvU3RyaW5nKCRzaGEyNTYuQ29tcHV0ZUhh
c2goJGJ5dGVzKSkgLXJlcGxhY2UgJy0nLCAnJykuVG9Mb3dlckludmFyaWFudCgpDQp9DQoNCmZ1
bmN0aW9uIEdldC1NeXROb3cgew0KICAgIHRyeSB7IHJldHVybiBbVGltZVpvbmVJbmZvXTo6Q29u
dmVydFRpbWVCeVN5c3RlbVRpbWVab25lSWQoW0RhdGVUaW1lXTo6VXRjTm93LCAnU2luZ2Fwb3Jl
IFN0YW5kYXJkIFRpbWUnKSB9DQogICAgY2F0Y2ggeyByZXR1cm4gW0RhdGVUaW1lXTo6VXRjTm93
LkFkZEhvdXJzKDgpIH0NCn0NCg0KZnVuY3Rpb24gR2V0LUxvYWRQY3Qgew0KICAgIHBhcmFtKFtp
bnRdJE9jY3VwaWVkLCBbaW50XSRUb3RhbCkNCiAgICBpZiAoJFRvdGFsIC1sZSAwKSB7IHJldHVy
biBbZG91YmxlXTAgfQ0KICAgIHJldHVybiBbbWF0aF06OlJvdW5kKCgxMDAuMCAqICRPY2N1cGll
ZCAvICRUb3RhbCksIDEpDQp9DQoNCmZ1bmN0aW9uIENvbnZlcnRUby1TdGFibGVKc29uIHsNCiAg
ICBwYXJhbSgkVmFsdWUpDQogICAgcmV0dXJuIChDb252ZXJ0VG8tSnNvbiAtSW5wdXRPYmplY3Qg
JFZhbHVlIC1EZXB0aCA4IC1Db21wcmVzcykNCn0NCg0KIyBNMDg2ICsgTTIxOTogQ29ycnVwdCBz
dGF0ZSByZWNvdmVyeSBsb2dzIHZpYSBXcml0ZS1XYXJuaW5nIChuZXZlciBXcml0ZS1PdXRwdXQp
IGFuZCBzY29wZXMgZmluZ2VycHJpbnRzIGJ5IHRhcmdldCBjb25maWcuDQpmdW5jdGlvbiBOZXct
RW1wdHlTeW5jU3RhdGUgew0KICAgIHBhcmFtKFtzdHJpbmddJFNjb3BlSGFzaCA9ICcnLCBbYm9v
bF0kQ29ycnVwdFJlY292ZXJlZCA9ICRmYWxzZSkNCiAgICByZXR1cm4gW29yZGVyZWRdQHsNCiAg
ICAgICAgc3RhdGVWZXJzaW9uICAgICAgICAgID0gMg0KICAgICAgICBjb25maWdTY29wZUhhc2gg
ICAgICAgPSAkU2NvcGVIYXNoDQogICAgICAgIGxhc3REYWlseUZvcmVjYXN0RGF0ZSA9ICcnDQog
ICAgICAgIGxhc3RIb3VybHlGb3JlY2FzdEF0ICA9ICcnDQogICAgICAgIGxhc3RIb3VybHlTbG90
ICAgICAgICA9ICcnDQogICAgICAgIHJvb21zICAgICAgICAgICAgICAgICA9IEB7fQ0KICAgICAg
ICBmb3JlY2FzdCAgICAgICAgICAgICAgPSBAe30NCiAgICAgICAgbGFzdEZhaWx1cmUgICAgICAg
ICAgID0gJG51bGwNCiAgICAgICAgY29ycnVwdFJlY292ZXJlZCAgICAgID0gJENvcnJ1cHRSZWNv
dmVyZWQNCiAgICB9DQp9DQoNCmZ1bmN0aW9uIFJlYWQtU3luY1N0YXRlIHsNCiAgICBwYXJhbShb
c3RyaW5nXSRFeHBlY3RlZFNjb3BlSGFzaCA9ICcnKQ0KICAgICRzdGF0ZSA9IE5ldy1FbXB0eVN5
bmNTdGF0ZSAtU2NvcGVIYXNoICRFeHBlY3RlZFNjb3BlSGFzaCAtQ29ycnVwdFJlY292ZXJlZCAk
ZmFsc2UNCiAgICBpZiAoVGVzdC1QYXRoIC1MaXRlcmFsUGF0aCAkc3RhdGVQYXRoKSB7DQogICAg
ICAgIHRyeSB7DQogICAgICAgICAgICAkcmF3ID0gR2V0LUNvbnRlbnQgLUxpdGVyYWxQYXRoICRz
dGF0ZVBhdGggLVJhdyAtRW5jb2RpbmcgVVRGOCB8IENvbnZlcnRGcm9tLUpzb24NCiAgICAgICAg
ICAgIGlmICgkbnVsbCAtZXEgJHJhdyAtb3IgLW5vdCAoJHJhdyAtaXMgW1BTQ3VzdG9tT2JqZWN0
XSkpIHsNCiAgICAgICAgICAgICAgICB0aHJvdyAnc3luYy1zdGF0ZS5qc29uIHJvb3QgaXMgbm90
IGEgSlNPTiBvYmplY3QnDQogICAgICAgICAgICB9DQogICAgICAgICAgICAkc3RvcmVkU2NvcGUg
PSBpZiAoJHJhdy5QU09iamVjdC5Qcm9wZXJ0aWVzWydjb25maWdTY29wZUhhc2gnXSAtYW5kICRy
YXcuY29uZmlnU2NvcGVIYXNoKSB7IFtzdHJpbmddJHJhdy5jb25maWdTY29wZUhhc2ggfSBlbHNl
IHsgJycgfQ0KICAgICAgICAgICAgaWYgKCRFeHBlY3RlZFNjb3BlSGFzaCAtYW5kICRzdG9yZWRT
Y29wZSAtYW5kICRzdG9yZWRTY29wZSAtbmUgJEV4cGVjdGVkU2NvcGVIYXNoKSB7DQogICAgICAg
ICAgICAgICAgV3JpdGUtV2FybmluZyAnW015Q2l0aS1JbnRlZ3JhdGVkLVBNUy1TeW5jXSBUYXJn
ZXQgY29uZmlndXJhdGlvbiBzY29wZSBjaGFuZ2VkOyBmb3JjaW5nIGZ1bGwgcmVjb25jaWxpYXRp
b24uJw0KICAgICAgICAgICAgICAgIHJldHVybiAoTmV3LUVtcHR5U3luY1N0YXRlIC1TY29wZUhh
c2ggJEV4cGVjdGVkU2NvcGVIYXNoIC1Db3JydXB0UmVjb3ZlcmVkICR0cnVlKQ0KICAgICAgICAg
ICAgfQ0KICAgICAgICAgICAgaWYgKCRyYXcuUFNPYmplY3QuUHJvcGVydGllc1snbGFzdERhaWx5
Rm9yZWNhc3REYXRlJ10gLWFuZCAkcmF3Lmxhc3REYWlseUZvcmVjYXN0RGF0ZSkgeyAkc3RhdGUu
bGFzdERhaWx5Rm9yZWNhc3REYXRlID0gW3N0cmluZ10kcmF3Lmxhc3REYWlseUZvcmVjYXN0RGF0
ZSB9DQogICAgICAgICAgICBpZiAoJHJhdy5QU09iamVjdC5Qcm9wZXJ0aWVzWydsYXN0SG91cmx5
Rm9yZWNhc3RBdCddIC1hbmQgJHJhdy5sYXN0SG91cmx5Rm9yZWNhc3RBdCkgeyAkc3RhdGUubGFz
dEhvdXJseUZvcmVjYXN0QXQgPSBbc3RyaW5nXSRyYXcubGFzdEhvdXJseUZvcmVjYXN0QXQgfQ0K
ICAgICAgICAgICAgaWYgKCRyYXcuUFNPYmplY3QuUHJvcGVydGllc1snbGFzdEhvdXJseVNsb3Qn
XSAtYW5kICRyYXcubGFzdEhvdXJseVNsb3QpIHsgJHN0YXRlLmxhc3RIb3VybHlTbG90ID0gW3N0
cmluZ10kcmF3Lmxhc3RIb3VybHlTbG90IH0NCiAgICAgICAgICAgIGlmICgkcmF3LlBTT2JqZWN0
LlByb3BlcnRpZXNbJ3Jvb21zJ10gLWFuZCAkcmF3LnJvb21zIC1pcyBbUFNDdXN0b21PYmplY3Rd
KSB7DQogICAgICAgICAgICAgICAgZm9yZWFjaCAoJHAgaW4gJHJhdy5yb29tcy5QU09iamVjdC5Q
cm9wZXJ0aWVzKSB7ICRzdGF0ZS5yb29tc1skcC5OYW1lXSA9IFtzdHJpbmddJHAuVmFsdWUgfQ0K
ICAgICAgICAgICAgfQ0KICAgICAgICAgICAgaWYgKCRyYXcuUFNPYmplY3QuUHJvcGVydGllc1sn
Zm9yZWNhc3QnXSAtYW5kICRyYXcuZm9yZWNhc3QgLWlzIFtQU0N1c3RvbU9iamVjdF0pIHsNCiAg
ICAgICAgICAgICAgICBmb3JlYWNoICgkcCBpbiAkcmF3LmZvcmVjYXN0LlBTT2JqZWN0LlByb3Bl
cnRpZXMpIHsgJHN0YXRlLmZvcmVjYXN0WyRwLk5hbWVdID0gW3N0cmluZ10kcC5WYWx1ZSB9DQog
ICAgICAgICAgICB9DQogICAgICAgICAgICBpZiAoJHJhdy5QU09iamVjdC5Qcm9wZXJ0aWVzWyds
YXN0RmFpbHVyZSddIC1hbmQgJHJhdy5sYXN0RmFpbHVyZSkgew0KICAgICAgICAgICAgICAgICRz
dGF0ZS5sYXN0RmFpbHVyZSA9ICRyYXcubGFzdEZhaWx1cmUNCiAgICAgICAgICAgIH0NCiAgICAg
ICAgICAgIGlmICgkRXhwZWN0ZWRTY29wZUhhc2gpIHsgJHN0YXRlLmNvbmZpZ1Njb3BlSGFzaCA9
ICRFeHBlY3RlZFNjb3BlSGFzaCB9DQogICAgICAgIH0gY2F0Y2ggew0KICAgICAgICAgICAgV3Jp
dGUtV2FybmluZyAoJ1tNeUNpdGktSW50ZWdyYXRlZC1QTVMtU3luY10gc3luYy1zdGF0ZS5qc29u
IHVucmVhZGFibGUgKCcgKyAkXy5FeGNlcHRpb24uTWVzc2FnZSArICcpOyByZWNyZWF0aW5nIGNs
ZWFuIHN0YXRlIGZvciBmdWxsIHJlY29uY2lsaWF0aW9uLicpDQogICAgICAgICAgICByZXR1cm4g
KE5ldy1FbXB0eVN5bmNTdGF0ZSAtU2NvcGVIYXNoICRFeHBlY3RlZFNjb3BlSGFzaCAtQ29ycnVw
dFJlY292ZXJlZCAkdHJ1ZSkNCiAgICAgICAgfQ0KICAgIH0NCiAgICByZXR1cm4gJHN0YXRlDQp9
DQoNCmZ1bmN0aW9uIFdyaXRlLVN5bmNTdGF0ZSB7DQogICAgcGFyYW0oJFN0YXRlKQ0KICAgICR0
b1BlcnNpc3QgPSBbb3JkZXJlZF1Aew0KICAgICAgICBzdGF0ZVZlcnNpb24gICAgICAgICAgPSAy
DQogICAgICAgIGNvbmZpZ1Njb3BlSGFzaCAgICAgICA9IFtzdHJpbmddJFN0YXRlLmNvbmZpZ1Nj
b3BlSGFzaA0KICAgICAgICBsYXN0RGFpbHlGb3JlY2FzdERhdGUgPSBbc3RyaW5nXSRTdGF0ZS5s
YXN0RGFpbHlGb3JlY2FzdERhdGUNCiAgICAgICAgbGFzdEhvdXJseUZvcmVjYXN0QXQgID0gW3N0
cmluZ10kU3RhdGUubGFzdEhvdXJseUZvcmVjYXN0QXQNCiAgICAgICAgbGFzdEhvdXJseVNsb3Qg
ICAgICAgID0gW3N0cmluZ10kU3RhdGUubGFzdEhvdXJseVNsb3QNCiAgICAgICAgcm9vbXMgICAg
ICAgICAgICAgICAgID0gJFN0YXRlLnJvb21zDQogICAgICAgIGZvcmVjYXN0ICAgICAgICAgICAg
ICA9ICRTdGF0ZS5mb3JlY2FzdA0KICAgICAgICBsYXN0RmFpbHVyZSAgICAgICAgICAgPSAkU3Rh
dGUubGFzdEZhaWx1cmUNCiAgICB9DQogICAgJHRtcCA9ICRzdGF0ZVBhdGggKyAnLnRtcCcNCiAg
ICAoJHRvUGVyc2lzdCB8IENvbnZlcnRUby1Kc29uIC1EZXB0aCA2KSB8IFNldC1Db250ZW50IC1M
aXRlcmFsUGF0aCAkdG1wIC1FbmNvZGluZyBVVEY4DQogICAgTW92ZS1JdGVtIC1MaXRlcmFsUGF0
aCAkdG1wIC1EZXN0aW5hdGlvbiAkc3RhdGVQYXRoIC1Gb3JjZQ0KfQ0KDQojIE0wOTQgKyBNMjE3
ICsgTTI4MzogUHVyZSBjYWRlbmNlIGRlY2lzaW9uIGZ1bmN0aW9uLg0KZnVuY3Rpb24gUmVzb2x2
ZS1TeW5jQ2FkZW5jZSB7DQogICAgcGFyYW0oDQogICAgICAgIFtkYXRldGltZV0kTXl0Tm93LA0K
ICAgICAgICBbU3lzdGVtLkNvbGxlY3Rpb25zLklEaWN0aW9uYXJ5XSRTdGF0ZSwNCiAgICAgICAg
W2Jvb2xdJEZvcmNlRnVsbEZvcmVjYXN0ID0gJGZhbHNlDQogICAgKQ0KICAgICR0b2RheU15dCA9
ICRNeXROb3cuVG9TdHJpbmcoJ3l5eXktTU0tZGQnKQ0KICAgICR5ZXN0ZXJkYXlNeXQgPSAkTXl0
Tm93LkFkZERheXMoLTEpLlRvU3RyaW5nKCd5eXl5LU1NLWRkJykNCiAgICAkY3VycmVudEhvdXJs
eVNsb3QgPSAkTXl0Tm93LlRvU3RyaW5nKCd5eXl5LU1NLWRkVEhIJykNCiAgICAkbGFzdERhaWx5
ID0gaWYgKCRTdGF0ZS5Db250YWlucygnbGFzdERhaWx5Rm9yZWNhc3REYXRlJykgLWFuZCAkU3Rh
dGVbJ2xhc3REYWlseUZvcmVjYXN0RGF0ZSddKSB7IFtzdHJpbmddJFN0YXRlWydsYXN0RGFpbHlG
b3JlY2FzdERhdGUnXSB9IGVsc2UgeyAnJyB9DQogICAgJGxhc3RIb3VybHlTbG90ID0gaWYgKCRT
dGF0ZS5Db250YWlucygnbGFzdEhvdXJseVNsb3QnKSAtYW5kICRTdGF0ZVsnbGFzdEhvdXJseVNs
b3QnXSkgeyBbc3RyaW5nXSRTdGF0ZVsnbGFzdEhvdXJseVNsb3QnXSB9IGVsc2UgeyAnJyB9DQog
ICAgJGxhc3RIb3VybHlBdCA9IGlmICgkU3RhdGUuQ29udGFpbnMoJ2xhc3RIb3VybHlGb3JlY2Fz
dEF0JykgLWFuZCAkU3RhdGVbJ2xhc3RIb3VybHlGb3JlY2FzdEF0J10pIHsgW3N0cmluZ10kU3Rh
dGVbJ2xhc3RIb3VybHlGb3JlY2FzdEF0J10gfSBlbHNlIHsgJycgfQ0KICAgICRpc0NvcnJ1cHQg
PSAoJFN0YXRlLkNvbnRhaW5zKCdjb3JydXB0UmVjb3ZlcmVkJykgLWFuZCBbYm9vbF0kU3RhdGVb
J2NvcnJ1cHRSZWNvdmVyZWQnXSkNCg0KICAgICRuZWVkc0luaXQgPSAkaXNDb3JydXB0IC1vciAo
LW5vdCAkbGFzdERhaWx5KQ0KICAgICRzY2hlZHVsZWREYWlseUR1ZSA9ICgkbGFzdERhaWx5IC1u
ZSAkdG9kYXlNeXQpIC1hbmQgKCRNeXROb3cuSG91ciAtZ2UgNSkNCiAgICAkZGFpbHlEdWUgPSAk
Rm9yY2VGdWxsRm9yZWNhc3QgLW9yICRuZWVkc0luaXQgLW9yICRzY2hlZHVsZWREYWlseUR1ZQ0K
ICAgICRtYXJrRGFpbHlDb21wbGV0ZSA9ICRkYWlseUR1ZSAtYW5kICgkTXl0Tm93LkhvdXIgLWdl
IDUpDQogICAgJGRhaWx5Q2hlY2twb2ludERhdGUgPSBpZiAoJG1hcmtEYWlseUNvbXBsZXRlKSB7
ICR0b2RheU15dCB9IGVsc2VpZiAoJG5lZWRzSW5pdCkgeyAkeWVzdGVyZGF5TXl0IH0gZWxzZSB7
ICRsYXN0RGFpbHkgfQ0KDQogICAgJGhvdXJseUR1ZSA9ICRmYWxzZQ0KICAgIGlmICgtbm90ICRk
YWlseUR1ZSkgew0KICAgICAgICBpZiAoJGxhc3RIb3VybHlTbG90KSB7DQogICAgICAgICAgICAk
aG91cmx5RHVlID0gKCRsYXN0SG91cmx5U2xvdCAtbmUgJGN1cnJlbnRIb3VybHlTbG90KQ0KICAg
ICAgICB9IGVsc2VpZiAoLW5vdCAkbGFzdEhvdXJseUF0KSB7DQogICAgICAgICAgICAkaG91cmx5
RHVlID0gJHRydWUNCiAgICAgICAgfSBlbHNlIHsNCiAgICAgICAgICAgICRwYXJzZWQgPSBbZGF0
ZXRpbWVdOjpNaW5WYWx1ZQ0KICAgICAgICAgICAgaWYgKFtkYXRldGltZV06OlRyeVBhcnNlKCRs
YXN0SG91cmx5QXQsIFtHbG9iYWxpemF0aW9uLkN1bHR1cmVJbmZvXTo6SW52YXJpYW50Q3VsdHVy
ZSwgW0dsb2JhbGl6YXRpb24uRGF0ZVRpbWVTdHlsZXNdOjpSb3VuZHRyaXBLaW5kLCBbcmVmXSRw
YXJzZWQpKSB7DQogICAgICAgICAgICAgICAgJHBhcnNlZE15dCA9IGlmICgkcGFyc2VkLktpbmQg
LWVxIFtEYXRlVGltZUtpbmRdOjpVbnNwZWNpZmllZCkgeyAkcGFyc2VkIH0gZWxzZSB7ICRwYXJz
ZWQuVG9Vbml2ZXJzYWxUaW1lKCkuQWRkSG91cnMoOCkgfQ0KICAgICAgICAgICAgICAgICRob3Vy
bHlEdWUgPSAoJHBhcnNlZE15dC5Ub1N0cmluZygneXl5eS1NTS1kZFRISCcpIC1uZSAkY3VycmVu
dEhvdXJseVNsb3QpIC1vciAoKCRNeXROb3cgLSAkcGFyc2VkTXl0KS5Ub3RhbE1pbnV0ZXMgLWdl
IDYwKQ0KICAgICAgICAgICAgfSBlbHNlIHsNCiAgICAgICAgICAgICAgICAkaG91cmx5RHVlID0g
JHRydWUNCiAgICAgICAgICAgIH0NCiAgICAgICAgfQ0KICAgIH0NCg0KICAgIGlmICgkZGFpbHlE
dWUpIHsNCiAgICAgICAgJHRpZXIgPSAnZGFpbHknDQogICAgICAgICRkYXlzID0gNjkNCiAgICB9
IGVsc2VpZiAoJGhvdXJseUR1ZSkgew0KICAgICAgICAkdGllciA9ICdob3VybHknDQogICAgICAg
ICRkYXlzID0gNg0KICAgIH0gZWxzZSB7DQogICAgICAgICR0aWVyID0gJzVtaW4nDQogICAgICAg
ICRkYXlzID0gMQ0KICAgIH0NCg0KICAgIHJldHVybiBbUFNDdXN0b21PYmplY3RdQHsNCiAgICAg
ICAgVG9kYXlNeXQgICAgICAgICAgICA9ICR0b2RheU15dA0KICAgICAgICBDdXJyZW50SG91cmx5
U2xvdCAgID0gJGN1cnJlbnRIb3VybHlTbG90DQogICAgICAgIEZvcmVjYXN0VGllciAgICAgICAg
PSAkdGllcg0KICAgICAgICBEYXlzQWhlYWQgICAgICAgICAgID0gJGRheXMNCiAgICAgICAgRnVs
bFJlY29uY2lsZSAgICAgICA9IFtib29sXSRkYWlseUR1ZQ0KICAgICAgICBEYWlseUR1ZSAgICAg
ICAgICAgID0gW2Jvb2xdJGRhaWx5RHVlDQogICAgICAgIEhvdXJseUR1ZSAgICAgICAgICAgPSBb
Ym9vbF0kaG91cmx5RHVlDQogICAgICAgIE1hcmtEYWlseUNvbXBsZXRlICAgPSBbYm9vbF0kbWFy
a0RhaWx5Q29tcGxldGUNCiAgICAgICAgRGFpbHlDaGVja3BvaW50RGF0ZSA9ICRkYWlseUNoZWNr
cG9pbnREYXRlDQogICAgfQ0KfQ0KDQpmdW5jdGlvbiBJbnZva2UtU3FsV2l0aFJldHJ5IHsNCiAg
ICBwYXJhbSgNCiAgICAgICAgW3NjcmlwdGJsb2NrXSRBY3Rpb24sDQogICAgICAgIFtpbnRdJE1h
eEF0dGVtcHRzID0gMw0KICAgICkNCiAgICAkYXR0ZW1wdCA9IDANCiAgICB3aGlsZSAoJHRydWUp
IHsNCiAgICAgICAgJGF0dGVtcHQrKw0KICAgICAgICB0cnkgew0KICAgICAgICAgICAgcmV0dXJu
ICgmICRBY3Rpb24pDQogICAgICAgIH0gY2F0Y2ggW1N5c3RlbS5EYXRhLlNxbENsaWVudC5TcWxF
eGNlcHRpb25dIHsNCiAgICAgICAgICAgICRudW0gPSAkXy5FeGNlcHRpb24uTnVtYmVyDQogICAg
ICAgICAgICAkaXNUcmFuc2llbnQgPSAoJG51bSAtaW4gQCgtMiwgMTIwNSwgMTIyMiwgNDAxOTcs
IDQwNTAxLCA0MDYxMywgMTAwNTMsIDEwMDU0LCAxMDA2MCkpDQogICAgICAgICAgICBpZiAoLW5v
dCAkaXNUcmFuc2llbnQgLW9yICRhdHRlbXB0IC1nZSAkTWF4QXR0ZW1wdHMpIHsgdGhyb3cgfQ0K
ICAgICAgICAgICAgJGRlbGF5TXMgPSBpZiAoJGF0dGVtcHQgLWVxIDEpIHsgNTAwIH0gZWxzZSB7
IDE1MDAgfQ0KICAgICAgICAgICAgU3RhcnQtU2xlZXAgLU1pbGxpc2Vjb25kcyAkZGVsYXlNcw0K
ICAgICAgICB9DQogICAgfQ0KfQ0KDQpmdW5jdGlvbiBJbnZva2UtSHR0cFdpdGhSZXRyeSB7DQog
ICAgcGFyYW0oDQogICAgICAgIFtzY3JpcHRibG9ja10kQWN0aW9uLA0KICAgICAgICBbaW50XSRN
YXhBdHRlbXB0cyA9IDMNCiAgICApDQogICAgJGF0dGVtcHQgPSAwDQogICAgd2hpbGUgKCR0cnVl
KSB7DQogICAgICAgICRhdHRlbXB0KysNCiAgICAgICAgdHJ5IHsNCiAgICAgICAgICAgIHJldHVy
biAoJiAkQWN0aW9uKQ0KICAgICAgICB9IGNhdGNoIHsNCiAgICAgICAgICAgICRzdGF0dXNDb2Rl
ID0gMA0KICAgICAgICAgICAgaWYgKCRfLkV4Y2VwdGlvbi5QU09iamVjdC5Qcm9wZXJ0aWVzWydS
ZXNwb25zZSddIC1hbmQgJF8uRXhjZXB0aW9uLlJlc3BvbnNlKSB7DQogICAgICAgICAgICAgICAg
dHJ5IHsgJHN0YXR1c0NvZGUgPSBbaW50XSRfLkV4Y2VwdGlvbi5SZXNwb25zZS5TdGF0dXNDb2Rl
IH0gY2F0Y2ggeyAkc3RhdHVzQ29kZSA9IDAgfQ0KICAgICAgICAgICAgfQ0KICAgICAgICAgICAg
JGlzUmV0cnlhYmxlID0gKCRzdGF0dXNDb2RlIC1lcSAwIC1vciAkc3RhdHVzQ29kZSAtZXEgNDI5
IC1vciAkc3RhdHVzQ29kZSAtZ2UgNTAwKQ0KICAgICAgICAgICAgaWYgKC1ub3QgJGlzUmV0cnlh
YmxlIC1vciAkYXR0ZW1wdCAtZ2UgJE1heEF0dGVtcHRzKSB7IHRocm93IH0NCiAgICAgICAgICAg
ICRkZWxheU1zID0gaWYgKCRhdHRlbXB0IC1lcSAxKSB7IDEwMDAgfSBlbHNlIHsgMzAwMCB9DQog
ICAgICAgICAgICBTdGFydC1TbGVlcCAtTWlsbGlzZWNvbmRzICRkZWxheU1zDQogICAgICAgIH0N
CiAgICB9DQp9DQoNCmZ1bmN0aW9uIEdldC1TdGF5SW5mbyB7DQogICAgcGFyYW0oJFJlYWRlciwg
W3N0cmluZ10kUHJlZml4KQ0KICAgICR0cmFuSWQgPSBbc3RyaW5nXSRSZWFkZXJbJFByZWZpeCAr
ICdUcmFuSWQnXQ0KICAgIGlmICgtbm90ICR0cmFuSWQpIHsgcmV0dXJuICRudWxsIH0NCiAgICBy
ZXR1cm4gW1BTQ3VzdG9tT2JqZWN0XUB7DQogICAgICAgIHRyYW5JZCAgICAgICAgICAgICA9ICR0
cmFuSWQNCiAgICAgICAgZ3Vlc3ROYW1lICAgICAgICAgID0gW3N0cmluZ10kUmVhZGVyWyRQcmVm
aXggKyAnR3Vlc3ROYW1lJ10NCiAgICAgICAgcmVzZXJ2YXRpb25ObyAgICAgID0gW3N0cmluZ10k
UmVhZGVyWyRQcmVmaXggKyAnUmVzZXJ2YXRpb25ObyddDQogICAgICAgIGZvbGlvTm8gICAgICAg
ICAgICA9IFtzdHJpbmddJFJlYWRlclskUHJlZml4ICsgJ0ZvbGlvTm8nXQ0KICAgICAgICBjaGVj
a0luICAgICAgICAgICAgPSBbc3RyaW5nXSRSZWFkZXJbJFByZWZpeCArICdDaGVja0luJ10NCiAg
ICAgICAgY2hlY2tPdXQgICAgICAgICAgID0gW3N0cmluZ10kUmVhZGVyWyRQcmVmaXggKyAnQ2hl
Y2tPdXQnXQ0KICAgICAgICBhZHVsdHMgICAgICAgICAgICAgPSBbaW50XSRSZWFkZXJbJFByZWZp
eCArICdBZHVsdHMnXQ0KICAgICAgICBjaGlsZHJlbiAgICAgICAgICAgPSBbaW50XSRSZWFkZXJb
JFByZWZpeCArICdDaGlsZHJlbiddDQogICAgICAgIGluZmFudHMgICAgICAgICAgICA9IFtpbnRd
JFJlYWRlclskUHJlZml4ICsgJ0luZmFudHMnXQ0KICAgICAgICBlYXJseUNoZWNraW5SZW1hcmsg
PSBbc3RyaW5nXSRSZWFkZXJbJFByZWZpeCArICdFYXJseUNoZWNraW5SZW1hcmsnXQ0KICAgICAg
ICBsYXRlQ2hlY2tvdXRSZW1hcmsgPSBbc3RyaW5nXSRSZWFkZXJbJFByZWZpeCArICdMYXRlQ2hl
Y2tvdXRSZW1hcmsnXQ0KICAgICAgICBoa1JlbWFyayAgICAgICAgICAgPSBbc3RyaW5nXSRSZWFk
ZXJbJFByZWZpeCArICdIa1JlbWFyayddDQogICAgICAgIGhvdXNlVXNlICAgICAgICAgICA9IChb
aW50XSRSZWFkZXJbJFByZWZpeCArICdIb3VzZVVzZSddIC1uZSAwKQ0KICAgIH0NCn0NCg0KIyBT
dHJpY3RseSByZWFkLW9ubHkgcXVlcnkgdXNpbmcgdmVyaWZpZWQgUE1TX05leHRHZW4gc2NoZW1h
Lg0KIyBNMDQzOiBTaW5nbGUgTVlUIEBidXNpbmVzc0RhdGUgcGFyYW1ldGVyIChubyBTUUwgR0VU
REFURSgpKS4NCiMgTTA4NDogUkVBRCBDT01NSVRURUQgKyBMT0NLX1RJTUVPVVQgNTAwMG1zICh6
ZXJvIE5PTE9DSyAvIFJFQUQgVU5DT01NSVRURUQpLg0KIyBNMDg1OiBFeHBsaWNpdCBzdGF0dXN1
bmtpZCA9IDIgQU5EIGlzY2hlY2tvdXQgPSAwIGZvciBpbi1ob3VzZSBzdGF5cywgcmV0YWluaW5n
IG92ZXJkdWUgYWN0aXZlIHN0YXlzLg0KIyBNMjE0OiBJbmRleGVkIE9VVEVSIEFQUExZIFRPUCAx
IGZvciBsYXRlc3QgY2xlYW5pbmcgZXZlbnQsIDkwLWRheSBibG9jayB3aW5kb3cgc2NvcGVkIHRv
IHJvb21zIGJsb2NrZWQgdG9kYXksIGJvdW5kZWQgYWN0aXZlLXN0YXkgbG9va2JhY2suDQojIE0y
MTU6IFBhcnRpdGlvbnMgY29uc2VjdXRpdmUgYmxvY2sgcnVucyBieSAocm9vbXVua2lkLCByZWFz
b24sIGNoa2luX3VzZXJ1bmtpZCkgc28gZGlzdGluY3QgaW5jaWRlbnRzIGFyZSBuZXZlciBtZXJn
ZWQuDQokcmVhZE9ubHlRdWVyeSA9IEAnDQpTRVQgTk9DT1VOVCBPTjsNClNFVCBUUkFOU0FDVElP
TiBJU09MQVRJT04gTEVWRUwgUkVBRCBDT01NSVRURUQ7DQpTRVQgTE9DS19USU1FT1VUIDUwMDA7
DQpERUNMQVJFIEB0b2RheSBEQVRFID0gQGJ1c2luZXNzRGF0ZTsNCkRFQ0xBUkUgQHRvbW9ycm93
IERBVEUgPSBEQVRFQUREKERBWSwgMSwgQHRvZGF5KTsNCldJVEggYmxvY2tlZFRvZGF5Um9vbXMg
QVMgKA0KICAgIFNFTEVDVCBESVNUSU5DVCB0YjAucm9vbXVua2lkDQogICAgRlJPTSBkYm8uZmR0
cmFuX2luZm8gdGIwDQogICAgV0hFUkUgdGIwLnN0YXR1c3Vua2lkID0gNQ0KICAgICAgQU5EIElT
TlVMTCh0YjAuaXN2b2lkLCAwKSA9IDANCiAgICAgIEFORCBJU05VTEwodGIwLmlzY2FuY2VsLCAw
KSA9IDANCiAgICAgIEFORCB0YjAuY2hraW5fZGF0ZSA+PSBAdG9kYXkNCiAgICAgIEFORCB0YjAu
Y2hraW5fZGF0ZSA8IEB0b21vcnJvdw0KKSwNCmJsb2NrTmlnaHRzIEFTICgNCiAgICBTRUxFQ1Qg
dGIucm9vbXVua2lkLA0KICAgICAgICBDQVNUKHRiLmNoa2luX2RhdGUgQVMgREFURSkgQVMgbmln
aHQsDQogICAgICAgIHRiLnRyYW51bmtpZCwNCiAgICAgICAgdGIudHJhbl9kYXRlLA0KICAgICAg
ICB0Yi5jaGtpbl9kYXRlLA0KICAgICAgICB0Yi5jaGtpbl91c2VydW5raWQsDQogICAgICAgIExF
RlQoTFRSSU0oUlRSSU0oSVNOVUxMKENBU1QodGIuY2hraW5fcmVtYXJrIEFTIE5WQVJDSEFSKDMw
MCkpLCAnJykpKSwgMzAwKSBBUyByZWFzb24sDQogICAgICAgIFJPV19OVU1CRVIoKSBPVkVSIChQ
QVJUSVRJT04gQlkgdGIucm9vbXVua2lkLCBDQVNUKHRiLmNoa2luX2RhdGUgQVMgREFURSkgT1JE
RVIgQlkgdGIudHJhbnVua2lkIERFU0MpIEFTIHJuDQogICAgRlJPTSBkYm8uZmR0cmFuX2luZm8g
dGINCiAgICBJTk5FUiBKT0lOIGJsb2NrZWRUb2RheVJvb21zIGJ0ciBPTiBidHIucm9vbXVua2lk
ID0gdGIucm9vbXVua2lkDQogICAgV0hFUkUgdGIuc3RhdHVzdW5raWQgPSA1DQogICAgICBBTkQg
SVNOVUxMKHRiLmlzdm9pZCwgMCkgPSAwDQogICAgICBBTkQgSVNOVUxMKHRiLmlzY2FuY2VsLCAw
KSA9IDANCiAgICAgIEFORCB0Yi5jaGtpbl9kYXRlID49IERBVEVBREQoREFZLCAtOTAsIEB0b2Rh
eSkNCiAgICAgIEFORCB0Yi5jaGtpbl9kYXRlIDwgQHRvbW9ycm93DQopLA0KYmxvY2tSdW5zIEFT
ICgNCiAgICBTRUxFQ1QgYm4uKiwNCiAgICAgICAgREFURUFERChEQVksIC1ST1dfTlVNQkVSKCkg
T1ZFUiAoUEFSVElUSU9OIEJZIGJuLnJvb211bmtpZCwgYm4ucmVhc29uLCBJU05VTEwoYm4uY2hr
aW5fdXNlcnVua2lkLCAtMSkgT1JERVIgQlkgYm4ubmlnaHQpLCBibi5uaWdodCkgQVMgZ3JwDQog
ICAgRlJPTSBibG9ja05pZ2h0cyBibg0KICAgIFdIRVJFIGJuLnJuID0gMQ0KKSwNCmFjdGl2ZUJs
b2NrcyBBUyAoDQogICAgU0VMRUNUIGN1ci5yb29tdW5raWQsDQogICAgICAgIGN1ci50cmFudW5r
aWQsDQogICAgICAgIGN1ci5yZWFzb24gQVMgY3VycmVudFJlYXNvbiwNCiAgICAgICAgZmlyc3RO
aWdodC5jaGtpbl91c2VydW5raWQsDQogICAgICAgIGZpcnN0TmlnaHQucmVhc29uIEFTIGZpcnN0
UmVhc29uLA0KICAgICAgICBDQVNFDQogICAgICAgICAgICBXSEVOIGZpcnN0TmlnaHQudHJhbl9k
YXRlIElTIE5VTEwgT1IgQ0FTVChmaXJzdE5pZ2h0LnRyYW5fZGF0ZSBBUyBEQVRFKSA8IGZpcnN0
TmlnaHQubmlnaHQgVEhFTiBmaXJzdE5pZ2h0LmNoa2luX2RhdGUNCiAgICAgICAgICAgIEVMU0Ug
Zmlyc3ROaWdodC50cmFuX2RhdGUNCiAgICAgICAgRU5EIEFTIGJsb2NrZWRBdA0KICAgIEZST00g
YmxvY2tSdW5zIGN1cg0KICAgIENST1NTIEFQUExZICgNCiAgICAgICAgU0VMRUNUIFRPUCAxIGYu
Y2hraW5fdXNlcnVua2lkLCBmLnJlYXNvbiwgZi50cmFuX2RhdGUsIGYuY2hraW5fZGF0ZSwgZi5u
aWdodA0KICAgICAgICBGUk9NIGJsb2NrUnVucyBmDQogICAgICAgIFdIRVJFIGYucm9vbXVua2lk
ID0gY3VyLnJvb211bmtpZA0KICAgICAgICAgIEFORCBmLnJlYXNvbiA9IGN1ci5yZWFzb24NCiAg
ICAgICAgICBBTkQgSVNOVUxMKGYuY2hraW5fdXNlcnVua2lkLCAtMSkgPSBJU05VTEwoY3VyLmNo
a2luX3VzZXJ1bmtpZCwgLTEpDQogICAgICAgICAgQU5EIGYuZ3JwID0gY3VyLmdycA0KICAgICAg
ICBPUkRFUiBCWSBmLm5pZ2h0IEFTQw0KICAgICkgZmlyc3ROaWdodA0KICAgIFdIRVJFIGN1ci5u
aWdodCA9IEB0b2RheQ0KKQ0KU0VMRUNUDQogICAgQ0FTVChyLnJvb211bmtpZCBBUyBOVkFSQ0hB
UigzMikpIEFTIHBtc1Jvb21JZCwNCiAgICBMVFJJTShSVFJJTShDQVNUKHIubmFtZSBBUyBOVkFS
Q0hBUigzMikpKSkgQVMgcm9vbU5vLA0KICAgIExUUklNKFJUUklNKENBU1QoSVNOVUxMKHJ0Lm5h
bWUsICcnKSBBUyBOVkFSQ0hBUig2NCkpKSkgQVMgcm9vbVR5cGUsDQogICAgQ0FTRQ0KICAgICAg
ICBXSEVOIGIudHJhbnVua2lkIElTIE5PVCBOVUxMIEFORCBoLnRyYW51bmtpZCBJUyBOVUxMIFRI
RU4gJ3ZhY2FudCcNCiAgICAgICAgV0hFTiBoLnRyYW51bmtpZCBJUyBOT1QgTlVMTCBBTkQgQ0FT
VChoLmNoa291dF9kYXRlIEFTIERBVEUpIDw9IEB0b2RheSBUSEVOICdkdWVfb3V0Jw0KICAgICAg
ICBXSEVOIGgudHJhbnVua2lkIElTIE5PVCBOVUxMIEFORCBDQVNUKGguY2hraW5fZGF0ZSBBUyBE
QVRFKSA9IEB0b2RheSBUSEVOICdvY2N1cGllZCcNCiAgICAgICAgV0hFTiBoLnRyYW51bmtpZCBJ
UyBOT1QgTlVMTCBUSEVOICdzdGF5b3ZlcicNCiAgICAgICAgV0hFTiBuLnRyYW51bmtpZCBJUyBO
T1QgTlVMTCBBTkQgQ0FTVChuLmNoa2luX2RhdGUgQVMgREFURSkgPSBAdG9kYXkgVEhFTiAnZHVl
X2luJw0KICAgICAgICBFTFNFICd2YWNhbnQnDQogICAgRU5EIEFTIHJlc2VydmF0aW9uU3RhdGUs
DQogICAgQ0FTRQ0KICAgICAgICBXSEVOIGIudHJhbnVua2lkIElTIE5PVCBOVUxMIEFORCBoLnRy
YW51bmtpZCBJUyBOVUxMIFRIRU4gJ2Jsb2NrZWRfb29vJw0KICAgICAgICBXSEVOIGgudHJhbnVu
a2lkIElTIE5PVCBOVUxMIEFORCBDQVNUKGguY2hrb3V0X2RhdGUgQVMgREFURSkgPD0gQHRvZGF5
IFRIRU4gJ2R1ZV9vdXQnDQogICAgICAgIFdIRU4gaC50cmFudW5raWQgSVMgTk9UIE5VTEwgQU5E
IENBU1QoaC5jaGtpbl9kYXRlIEFTIERBVEUpID0gQHRvZGF5IFRIRU4gJ2Fycml2YWxfY2hlY2tl
ZF9pbicNCiAgICAgICAgV0hFTiBoLnRyYW51bmtpZCBJUyBOT1QgTlVMTCBUSEVOICdzdGF5b3Zl
cicNCiAgICAgICAgV0hFTiBuLnRyYW51bmtpZCBJUyBOT1QgTlVMTCBBTkQgQ0FTVChuLmNoa2lu
X2RhdGUgQVMgREFURSkgPSBAdG9kYXkgQU5EIGQudHJhbnVua2lkIElTIE5PVCBOVUxMIFRIRU4g
J2Fycml2YWxfZXhwZWN0ZWRfYWZ0ZXJfY2hlY2tvdXQnDQogICAgICAgIFdIRU4gbi50cmFudW5r
aWQgSVMgTk9UIE5VTEwgQU5EIENBU1Qobi5jaGtpbl9kYXRlIEFTIERBVEUpID0gQHRvZGF5IFRI
RU4gJ2Fycml2YWxfZXhwZWN0ZWQnDQogICAgICAgIFdIRU4gZC50cmFudW5raWQgSVMgTk9UIE5V
TEwgVEhFTiAnZGVwYXJ0ZWRfdG9kYXknDQogICAgICAgIEVMU0UgJ3ZhY2FudCcNCiAgICBFTkQg
QVMgc3RheUtpbmQsDQogICAgQ0FTRSBXSEVOIGIudHJhbnVua2lkIElTIE5PVCBOVUxMIFRIRU4g
J29vbycgRUxTRSAnbm9uZScgRU5EIEFTIGJsb2NrU3RhdHVzLA0KICAgIExUUklNKFJUUklNKElT
TlVMTChDQVNUKGJ1LnVzZXJfbmFtZSBBUyBOVkFSQ0hBUigxMjApKSwgJycpKSkgQVMgYmxvY2tl
ZEJ5LA0KICAgIElTTlVMTChDT05WRVJUKFZBUkNIQVIoMTkpLCBiLmJsb2NrZWRBdCwgMTIwKSwg
JycpIEFTIGJsb2NrZWRBdCwNCiAgICBJU05VTEwoQ09BTEVTQ0UoTlVMTElGKGIuY3VycmVudFJl
YXNvbiwgJycpLCBOVUxMSUYoYi5maXJzdFJlYXNvbiwgJycpKSwgJycpIEFTIGJsb2NrUmVhc29u
LA0KICAgIElTTlVMTChDQVNUKGNsLmNsZWFucm9vbXRyYW51bmtpZCBBUyBOVkFSQ0hBUigzMikp
LCAnJykgQVMgY2xlYW5FdmVudElkLA0KICAgIENBU0UgV0hFTiBjbC5jbGVhbnJvb210cmFudW5r
aWQgSVMgTlVMTCBUSEVOICcnIFdIRU4gY2wuY2xlYW5fZGF0ZXRpbWUgSVMgTlVMTCBPUiBjbC5j
bGVhbl9kYXRldGltZSA8IGNsLmRpcnR5X2RhdGV0aW1lIFRIRU4gJ2RpcnR5JyBFTFNFICdjbGVh
bicgRU5EIEFTIGNsZWFubGluZXNzLA0KICAgIElTTlVMTChDT05WRVJUKFZBUkNIQVIoMTkpLCBj
bC5kaXJ0eV9kYXRldGltZSwgMTIwKSwgJycpIEFTIGRpcnR5U2luY2UsDQogICAgSVNOVUxMKENP
TlZFUlQoVkFSQ0hBUigxOSksIGNsLmNsZWFuX2RhdGV0aW1lLCAxMjApLCAnJykgQVMgY2xlYW5l
ZEF0LA0KICAgIElTTlVMTChMRUZUKENBU1QoY2wuZGlydHlfcmVhc29uIEFTIE5WQVJDSEFSKDEy
MCkpLCAxMjApLCAnJykgQVMgZGlydHlSZWFzb24sDQogICAgSVNOVUxMKENBU1QoaC50cmFudW5r
aWQgQVMgTlZBUkNIQVIoMzIpKSwgJycpIEFTIGhUcmFuSWQsDQogICAgTFRSSU0oUlRSSU0oSVNO
VUxMKENBU1QoaGcuZmlyc3RfbmFtZSBBUyBOVkFSQ0hBUigxMDApKSwgJycpICsgJyAnICsgSVNO
VUxMKENBU1QoaGcubGFzdF9uYW1lIEFTIE5WQVJDSEFSKDEwMCkpLCAnJykpKSBBUyBoR3Vlc3RO
YW1lLA0KICAgIElTTlVMTChDQVNUKGgucmVzZXJ2YXRpb25fbm8gQVMgTlZBUkNIQVIoNjQpKSwg
JycpIEFTIGhSZXNlcnZhdGlvbk5vLA0KICAgIElTTlVMTChDQVNUKGguZm9saW9fbm8gQVMgTlZB
UkNIQVIoNjQpKSwgJycpIEFTIGhGb2xpb05vLA0KICAgIElTTlVMTChDT05WRVJUKFZBUkNIQVIo
MTApLCBoLmNoa2luX2RhdGUsIDIzKSwgJycpIEFTIGhDaGVja0luLA0KICAgIElTTlVMTChDT05W
RVJUKFZBUkNIQVIoMTApLCBoLmNoa291dF9kYXRlLCAyMyksICcnKSBBUyBoQ2hlY2tPdXQsDQog
ICAgSVNOVUxMKGgubm9vZmFkdWx0cywgMCkgQVMgaEFkdWx0cywNCiAgICBJU05VTEwoaC5ub29m
Y2hpbGRyZW4sIDApIEFTIGhDaGlsZHJlbiwNCiAgICBJU05VTEwoaC5ub29maW5mYW50LCAwKSBB
UyBoSW5mYW50cywNCiAgICBJU05VTEwoTEVGVChDQVNUKGguZWFybHlfY2hlY2tpbl9yZW1hcmsg
QVMgTlZBUkNIQVIoMjAwKSksIDIwMCksICcnKSBBUyBoRWFybHlDaGVja2luUmVtYXJrLA0KICAg
IElTTlVMTChMRUZUKENBU1QoaC5sYXRlX2NoZWNrb3V0X3JlbWFyayBBUyBOVkFSQ0hBUigyMDAp
KSwgMjAwKSwgJycpIEFTIGhMYXRlQ2hlY2tvdXRSZW1hcmssDQogICAgSVNOVUxMKExFRlQoQ0FT
VChoLmhrX3JlbWFyayBBUyBOVkFSQ0hBUigyMDApKSwgMjAwKSwgJycpIEFTIGhIa1JlbWFyaywN
CiAgICBDQVNUKElTTlVMTChoLmlzaG91c2V1c2UsIDApIEFTIElOVCkgQVMgaEhvdXNlVXNlLA0K
ICAgIElTTlVMTChDQVNUKG4udHJhbnVua2lkIEFTIE5WQVJDSEFSKDMyKSksICcnKSBBUyBuVHJh
bklkLA0KICAgIExUUklNKFJUUklNKElTTlVMTChDQVNUKG5nLmZpcnN0X25hbWUgQVMgTlZBUkNI
QVIoMTAwKSksICcnKSArICcgJyArIElTTlVMTChDQVNUKG5nLmxhc3RfbmFtZSBBUyBOVkFSQ0hB
UigxMDApKSwgJycpKSkgQVMgbkd1ZXN0TmFtZSwNCiAgICBJU05VTEwoQ0FTVChuLnJlc2VydmF0
aW9uX25vIEFTIE5WQVJDSEFSKDY0KSksICcnKSBBUyBuUmVzZXJ2YXRpb25ObywNCiAgICBJU05V
TEwoQ0FTVChuLmZvbGlvX25vIEFTIE5WQVJDSEFSKDY0KSksICcnKSBBUyBuRm9saW9ObywNCiAg
ICBJU05VTEwoQ09OVkVSVChWQVJDSEFSKDEwKSwgbi5jaGtpbl9kYXRlLCAyMyksICcnKSBBUyBu
Q2hlY2tJbiwNCiAgICBJU05VTEwoQ09OVkVSVChWQVJDSEFSKDEwKSwgbi5jaGtvdXRfZGF0ZSwg
MjMpLCAnJykgQVMgbkNoZWNrT3V0LA0KICAgIElTTlVMTChuLm5vb2ZhZHVsdHMsIDApIEFTIG5B
ZHVsdHMsDQogICAgSVNOVUxMKG4ubm9vZmNoaWxkcmVuLCAwKSBBUyBuQ2hpbGRyZW4sDQogICAg
SVNOVUxMKG4ubm9vZmluZmFudCwgMCkgQVMgbkluZmFudHMsDQogICAgSVNOVUxMKExFRlQoQ0FT
VChuLmVhcmx5X2NoZWNraW5fcmVtYXJrIEFTIE5WQVJDSEFSKDIwMCkpLCAyMDApLCAnJykgQVMg
bkVhcmx5Q2hlY2tpblJlbWFyaywNCiAgICBJU05VTEwoTEVGVChDQVNUKG4ubGF0ZV9jaGVja291
dF9yZW1hcmsgQVMgTlZBUkNIQVIoMjAwKSksIDIwMCksICcnKSBBUyBuTGF0ZUNoZWNrb3V0UmVt
YXJrLA0KICAgIElTTlVMTChMRUZUKENBU1Qobi5oa19yZW1hcmsgQVMgTlZBUkNIQVIoMjAwKSks
IDIwMCksICcnKSBBUyBuSGtSZW1hcmssDQogICAgQ0FTVChJU05VTEwobi5pc2hvdXNldXNlLCAw
KSBBUyBJTlQpIEFTIG5Ib3VzZVVzZSwNCiAgICBJU05VTEwoQ0FTVChkLnRyYW51bmtpZCBBUyBO
VkFSQ0hBUigzMikpLCAnJykgQVMgZFRyYW5JZCwNCiAgICBMVFJJTShSVFJJTShJU05VTEwoQ0FT
VChkZy5maXJzdF9uYW1lIEFTIE5WQVJDSEFSKDEwMCkpLCAnJykgKyAnICcgKyBJU05VTEwoQ0FT
VChkZy5sYXN0X25hbWUgQVMgTlZBUkNIQVIoMTAwKSksICcnKSkpIEFTIGRHdWVzdE5hbWUsDQog
ICAgSVNOVUxMKENBU1QoZC5yZXNlcnZhdGlvbl9ubyBBUyBOVkFSQ0hBUig2NCkpLCAnJykgQVMg
ZFJlc2VydmF0aW9uTm8sDQogICAgSVNOVUxMKENBU1QoZC5mb2xpb19ubyBBUyBOVkFSQ0hBUig2
NCkpLCAnJykgQVMgZEZvbGlvTm8sDQogICAgSVNOVUxMKENPTlZFUlQoVkFSQ0hBUigxMCksIGQu
Y2hraW5fZGF0ZSwgMjMpLCAnJykgQVMgZENoZWNrSW4sDQogICAgSVNOVUxMKENPTlZFUlQoVkFS
Q0hBUigxMCksIGQuY2hrb3V0X2RhdGUsIDIzKSwgJycpIEFTIGRDaGVja091dCwNCiAgICBJU05V
TEwoZC5ub29mYWR1bHRzLCAwKSBBUyBkQWR1bHRzLA0KICAgIElTTlVMTChkLm5vb2ZjaGlsZHJl
biwgMCkgQVMgZENoaWxkcmVuLA0KICAgIElTTlVMTChkLm5vb2ZpbmZhbnQsIDApIEFTIGRJbmZh
bnRzLA0KICAgIElTTlVMTChMRUZUKENBU1QoZC5lYXJseV9jaGVja2luX3JlbWFyayBBUyBOVkFS
Q0hBUigyMDApKSwgMjAwKSwgJycpIEFTIGRFYXJseUNoZWNraW5SZW1hcmssDQogICAgSVNOVUxM
KExFRlQoQ0FTVChkLmxhdGVfY2hlY2tvdXRfcmVtYXJrIEFTIE5WQVJDSEFSKDIwMCkpLCAyMDAp
LCAnJykgQVMgZExhdGVDaGVja291dFJlbWFyaywNCiAgICBJU05VTEwoTEVGVChDQVNUKGQuaGtf
cmVtYXJrIEFTIE5WQVJDSEFSKDIwMCkpLCAyMDApLCAnJykgQVMgZEhrUmVtYXJrLA0KICAgIENB
U1QoSVNOVUxMKGQuaXNob3VzZXVzZSwgMCkgQVMgSU5UKSBBUyBkSG91c2VVc2UNCkZST00gZGJv
LmNmcm9vbV9tYXN0ZXIgcg0KTEVGVCBKT0lOIGRiby5jZnJvb210eXBlX21hc3RlciBydCBPTiBy
dC5yb29tdHlwZXVua2lkID0gci5yb29tdHlwZXVua2lkDQpPVVRFUiBBUFBMWSAoDQogICAgU0VM
RUNUIFRPUCAxIGMuY2xlYW5yb29tdHJhbnVua2lkLCBjLmRpcnR5X2RhdGV0aW1lLCBjLmNsZWFu
X2RhdGV0aW1lLCBjLmRpcnR5X3JlYXNvbg0KICAgIEZST00gZGJvLmZkY2xlYW5fcm9vbV90cmFu
IGMNCiAgICBXSEVSRSBjLnJvb211bmtpZCA9IHIucm9vbXVua2lkIEFORCBjLmRpcnR5X2RhdGV0
aW1lIElTIE5PVCBOVUxMDQogICAgT1JERVIgQlkgYy5jbGVhbnJvb210cmFudW5raWQgREVTQw0K
KSBjbA0KT1VURVIgQVBQTFkgKA0KICAgIFNFTEVDVCBUT1AgMSB0aS50cmFudW5raWQsIHRpLmd1
ZXN0dW5raWQsIHRpLnJlc2VydmF0aW9uX25vLCB0aS5mb2xpb19ubywgdGkuY2hraW5fZGF0ZSwg
dGkuY2hrb3V0X2RhdGUsDQogICAgICAgIHRpLm5vb2ZhZHVsdHMsIHRpLm5vb2ZjaGlsZHJlbiwg
dGkubm9vZmluZmFudCwgdGkuZWFybHlfY2hlY2tpbl9yZW1hcmssIHRpLmxhdGVfY2hlY2tvdXRf
cmVtYXJrLCB0aS5oa19yZW1hcmssIHRpLmlzaG91c2V1c2UNCiAgICBGUk9NIGRiby5mZHRyYW5f
aW5mbyB0aQ0KICAgIFdIRVJFIHRpLnJvb211bmtpZCA9IHIucm9vbXVua2lkDQogICAgICBBTkQg
SVNOVUxMKHRpLmlzY2FuY2VsLCAwKSA9IDAgQU5EIElTTlVMTCh0aS5pc3ZvaWQsIDApID0gMCBB
TkQgSVNOVUxMKHRpLmlzbm9zaG93LCAwKSA9IDANCiAgICAgIEFORCB0aS5zdGF0dXN1bmtpZCA9
IDIgQU5EIElTTlVMTCh0aS5pc2NoZWNrb3V0LCAwKSA9IDANCiAgICAgIEFORCB0aS5jaGtpbl9k
YXRlID49IERBVEVBREQoREFZLCAtMzY1LCBAdG9kYXkpIEFORCB0aS5jaGtpbl9kYXRlIDwgQHRv
bW9ycm93DQogICAgICBBTkQgdGkuY2hrb3V0X2RhdGUgPj0gREFURUFERChEQVksIC05MCwgQHRv
ZGF5KQ0KICAgIE9SREVSIEJZIENBU0UgV0hFTiB0aS5jaGtvdXRfZGF0ZSA+PSBAdG9kYXkgVEhF
TiAwIEVMU0UgMSBFTkQgQVNDLCB0aS5jaGtpbl9kYXRlIERFU0MsIHRpLnRyYW51bmtpZCBERVND
DQopIGgNCkxFRlQgSk9JTiBkYm8uZmRndWVzdF9tYXN0ZXIgaGcgT04gaGcuZ3Vlc3R1bmtpZCA9
IGguZ3Vlc3R1bmtpZA0KT1VURVIgQVBQTFkgKA0KICAgIFNFTEVDVCBUT1AgMSB0aS50cmFudW5r
aWQsIHRpLmd1ZXN0dW5raWQsIHRpLnJlc2VydmF0aW9uX25vLCB0aS5mb2xpb19ubywgdGkuY2hr
aW5fZGF0ZSwgdGkuY2hrb3V0X2RhdGUsDQogICAgICAgIHRpLm5vb2ZhZHVsdHMsIHRpLm5vb2Zj
aGlsZHJlbiwgdGkubm9vZmluZmFudCwgdGkuZWFybHlfY2hlY2tpbl9yZW1hcmssIHRpLmxhdGVf
Y2hlY2tvdXRfcmVtYXJrLCB0aS5oa19yZW1hcmssIHRpLmlzaG91c2V1c2UNCiAgICBGUk9NIGRi
by5mZHRyYW5faW5mbyB0aQ0KICAgIFdIRVJFIHRpLnJvb211bmtpZCA9IHIucm9vbXVua2lkDQog
ICAgICBBTkQgSVNOVUxMKHRpLmlzY2FuY2VsLCAwKSA9IDAgQU5EIElTTlVMTCh0aS5pc3ZvaWQs
IDApID0gMCBBTkQgSVNOVUxMKHRpLmlzbm9zaG93LCAwKSA9IDANCiAgICAgIEFORCB0aS5zdGF0
dXN1bmtpZCA9IDcgQU5EIElTTlVMTCh0aS5pc2NoZWNrb3V0LCAwKSA9IDANCiAgICAgIEFORCB0
aS5jaGtpbl9kYXRlID49IEB0b2RheSBBTkQgdGkuY2hraW5fZGF0ZSA8IERBVEVBREQoREFZLCAy
LCBAdG9kYXkpDQogICAgT1JERVIgQlkgdGkuY2hraW5fZGF0ZSBBU0MsIHRpLnRyYW51bmtpZCBB
U0MNCikgbg0KTEVGVCBKT0lOIGRiby5mZGd1ZXN0X21hc3RlciBuZyBPTiBuZy5ndWVzdHVua2lk
ID0gbi5ndWVzdHVua2lkDQpPVVRFUiBBUFBMWSAoDQogICAgU0VMRUNUIFRPUCAxIHRpLnRyYW51
bmtpZCwgdGkuZ3Vlc3R1bmtpZCwgdGkucmVzZXJ2YXRpb25fbm8sIHRpLmZvbGlvX25vLCB0aS5j
aGtpbl9kYXRlLCB0aS5jaGtvdXRfZGF0ZSwNCiAgICAgICAgdGkubm9vZmFkdWx0cywgdGkubm9v
ZmNoaWxkcmVuLCB0aS5ub29maW5mYW50LCB0aS5lYXJseV9jaGVja2luX3JlbWFyaywgdGkubGF0
ZV9jaGVja291dF9yZW1hcmssIHRpLmhrX3JlbWFyaywgdGkuaXNob3VzZXVzZQ0KICAgIEZST00g
ZGJvLmZkdHJhbl9pbmZvIHRpDQogICAgV0hFUkUgdGkucm9vbXVua2lkID0gci5yb29tdW5raWQN
CiAgICAgIEFORCBJU05VTEwodGkuaXNjYW5jZWwsIDApID0gMCBBTkQgSVNOVUxMKHRpLmlzdm9p
ZCwgMCkgPSAwIEFORCBJU05VTEwodGkuaXNub3Nob3csIDApID0gMA0KICAgICAgQU5EIChJU05V
TEwodGkuaXNjaGVja291dCwgMCkgPSAxIE9SIHRpLnN0YXR1c3Vua2lkID0gMykNCiAgICAgIEFO
RCBJU05VTEwodGkuc3RhdHVzdW5raWQsIDApIDw+IDUNCiAgICAgIEFORCB0aS5jaGtvdXRfZGF0
ZSA+PSBAdG9kYXkgQU5EIHRpLmNoa291dF9kYXRlIDwgQHRvbW9ycm93DQogICAgT1JERVIgQlkg
dGkuY2hrb3V0X2RhdGUgREVTQywgdGkudHJhbnVua2lkIERFU0MNCikgZA0KTEVGVCBKT0lOIGRi
by5mZGd1ZXN0X21hc3RlciBkZyBPTiBkZy5ndWVzdHVua2lkID0gZC5ndWVzdHVua2lkDQpMRUZU
IEpPSU4gYWN0aXZlQmxvY2tzIGIgT04gYi5yb29tdW5raWQgPSByLnJvb211bmtpZA0KTEVGVCBK
T0lOIGRiby5jZmRlc2t1c2VyX21hc3RlciBidSBPTiBidS51c2VydW5raWQgPSBiLmNoa2luX3Vz
ZXJ1bmtpZA0KV0hFUkUgSVNOVUxMKHIuaXNhY3RpdmUsIDEpID0gMQ0KICBBTkQgSVNOVUxMKHIu
aXNkZWxldGVkLCAnTicpIE5PVCBJTiAoJ1knLCAnMScpDQogIEFORCBJU05VTEwoci5pc3ZpcnR1
YWxyb29tLCAwKSA9IDANCk9SREVSIEJZIHIubmFtZSBBU0M7DQonQA0KDQojIDMtdGllciBsaXZl
IHNjaGVkdWxlZCBjaGVja291dCAmIGFycml2YWwgZm9yZWNhc3QuDQojIE0wNDM6IFNpbmdsZSBN
WVQgQGJ1c2luZXNzRGF0ZSBwYXJhbWV0ZXIuDQojIE0wODQ6IFJFQUQgQ09NTUlUVEVEICsgTE9D
S19USU1FT1VUIDUwMDBtcyAoemVybyBOT0xPQ0spLg0KIyBNMjE2OiBFeGNsdWRlcyBhbHJlYWR5
LWNoZWNrZWQtb3V0IHRyYW5zYWN0aW9ucyAoc3RhdHVzdW5raWQgPSAzIG9yIGlzY2hlY2tvdXQg
PSAxKS4NCiRmb3JlY2FzdFF1ZXJ5ID0gQCcNClNFVCBOT0NPVU5UIE9OOw0KU0VUIFRSQU5TQUNU
SU9OIElTT0xBVElPTiBMRVZFTCBSRUFEIENPTU1JVFRFRDsNClNFVCBMT0NLX1RJTUVPVVQgNTAw
MDsNCkRFQ0xBUkUgQHRvZGF5IERBVEUgPSBAYnVzaW5lc3NEYXRlOw0KREVDTEFSRSBAc3RhcnRE
YXRlIERBVEUgPSBEQVRFQUREKERBWSwgMSwgQHRvZGF5KTsNCkRFQ0xBUkUgQGVuZERhdGUgREFU
RSA9IERBVEVBREQoREFZLCBAZGF5c0FoZWFkLCBAdG9kYXkpOw0KV0lUSCBzZWxsYWJsZVJvb21z
IEFTICgNCiAgICBTRUxFQ1Qgci5yb29tdW5raWQNCiAgICBGUk9NIGRiby5jZnJvb21fbWFzdGVy
IHINCiAgICBXSEVSRSBJU05VTEwoci5pc2FjdGl2ZSwgMSkgPSAxDQogICAgICBBTkQgSVNOVUxM
KHIuaXNkZWxldGVkLCAnTicpIE5PVCBJTiAoJ1knLCAnMScpDQogICAgICBBTkQgSVNOVUxMKHIu
aXN2aXJ0dWFscm9vbSwgMCkgPSAwDQopLA0KY28gQVMgKA0KICAgIFNFTEVDVCBDQVNUKHRpLmNo
a291dF9kYXRlIEFTIERBVEUpIEFTIGQsIENPVU5UKERJU1RJTkNUIHRpLnJvb211bmtpZCkgQVMg
Y2hlY2tvdXRzDQogICAgRlJPTSBkYm8uZmR0cmFuX2luZm8gdGkNCiAgICBJTk5FUiBKT0lOIHNl
bGxhYmxlUm9vbXMgc3IgT04gc3Iucm9vbXVua2lkID0gdGkucm9vbXVua2lkDQogICAgV0hFUkUg
SVNOVUxMKHRpLmlzY2FuY2VsLCAwKSA9IDAgQU5EIElTTlVMTCh0aS5pc3ZvaWQsIDApID0gMCBB
TkQgSVNOVUxMKHRpLmlzbm9zaG93LCAwKSA9IDANCiAgICAgIEFORCBJU05VTEwodGkuc3RhdHVz
dW5raWQsIDApIE5PVCBJTiAoMywgNSkgQU5EIElTTlVMTCh0aS5pc2NoZWNrb3V0LCAwKSA9IDAN
CiAgICAgIEFORCB0aS5jaGtvdXRfZGF0ZSA+PSBAc3RhcnREYXRlIEFORCB0aS5jaGtvdXRfZGF0
ZSA8IERBVEVBREQoREFZLCAxLCBAZW5kRGF0ZSkNCiAgICBHUk9VUCBCWSBDQVNUKHRpLmNoa291
dF9kYXRlIEFTIERBVEUpDQopLA0KYXJyIEFTICgNCiAgICBTRUxFQ1QgQ0FTVCh0aS5jaGtpbl9k
YXRlIEFTIERBVEUpIEFTIGQsIENPVU5UKERJU1RJTkNUIHRpLnJvb211bmtpZCkgQVMgYXJyaXZh
bHMNCiAgICBGUk9NIGRiby5mZHRyYW5faW5mbyB0aQ0KICAgIElOTkVSIEpPSU4gc2VsbGFibGVS
b29tcyBzciBPTiBzci5yb29tdW5raWQgPSB0aS5yb29tdW5raWQNCiAgICBXSEVSRSBJU05VTEwo
dGkuaXNjYW5jZWwsIDApID0gMCBBTkQgSVNOVUxMKHRpLmlzdm9pZCwgMCkgPSAwIEFORCBJU05V
TEwodGkuaXNub3Nob3csIDApID0gMA0KICAgICAgQU5EIElTTlVMTCh0aS5zdGF0dXN1bmtpZCwg
MCkgTk9UIElOICgzLCA1KSBBTkQgSVNOVUxMKHRpLmlzY2hlY2tvdXQsIDApID0gMA0KICAgICAg
QU5EIHRpLmNoa2luX2RhdGUgPj0gQHN0YXJ0RGF0ZSBBTkQgdGkuY2hraW5fZGF0ZSA8IERBVEVB
REQoREFZLCAxLCBAZW5kRGF0ZSkNCiAgICBHUk9VUCBCWSBDQVNUKHRpLmNoa2luX2RhdGUgQVMg
REFURSkNCikNClNFTEVDVA0KICAgIENPTlZFUlQoVkFSQ0hBUigxMCksIENPQUxFU0NFKGNvLmQs
IGFyci5kKSwgMjMpIEFTIGZvcmVjYXN0RGF0ZSwNCiAgICBJU05VTEwoY28uY2hlY2tvdXRzLCAw
KSBBUyBjaGVja291dHMsDQogICAgSVNOVUxMKGFyci5hcnJpdmFscywgMCkgQVMgYXJyaXZhbHMN
CkZST00gY28NCkZVTEwgT1VURVIgSk9JTiBhcnIgT04gYXJyLmQgPSBjby5kDQpPUkRFUiBCWSBD
T0FMRVNDRShjby5kLCBhcnIuZCk7DQonQA0KDQojIE0wNDMgKyBNMDQwOiBTaW5nbGUgTVlUIGJ1
c2luZXNzIGRhdGUgYW5kIG1vbm90b25pYyBVVEMgZXh0cmFjdGlvbiB0aW1lc3RhbXAgcGVyIHJ1
bi4NCiRteXROb3cgPSBHZXQtTXl0Tm93DQokYnVzaW5lc3NEYXRlID0gJG15dE5vdy5Ub1N0cmlu
ZygneXl5eS1NTS1kZCcpDQokdG9kYXlNeXQgPSAkYnVzaW5lc3NEYXRlDQokYnVzaW5lc3NEYXRl
UGFyYW0gPSBbZGF0ZXRpbWVdOjpQYXJzZUV4YWN0KCRidXNpbmVzc0RhdGUsICd5eXl5LU1NLWRk
JywgW0dsb2JhbGl6YXRpb24uQ3VsdHVyZUluZm9dOjpJbnZhcmlhbnRDdWx0dXJlKQ0KJGV4dHJh
Y3RlZEF0ID0gW0RhdGVUaW1lXTo6VXRjTm93LlRvU3RyaW5nKCd5eXl5LU1NLWRkVEhIOm1tOnNz
LmZmZlonKQ0KJGNvbmZpZ1Njb3BlSGFzaCA9IEdldC1TaGEyNTZIZXggKCJ7MH18ezF9fHsyfXx2
NSIgLWYgJEFwaUVuZHBvaW50LlRvTG93ZXJJbnZhcmlhbnQoKSwgJFNxbFNlcnZlci5UcmltKCku
VG9Mb3dlckludmFyaWFudCgpLCAkRGF0YWJhc2UuVHJpbSgpLlRvTG93ZXJJbnZhcmlhbnQoKSkN
Cg0KJHNxbEJzdHIgPSBbSW50UHRyXTo6WmVybw0KJHRva0JzdHIgPSBbSW50UHRyXTo6WmVybw0K
JHBsYWluUGFzcyA9ICcnDQokcGxhaW5Ub2tlbiA9ICcnDQokcGhhc2UgPSAnaW5pdCcNCiRzdGF0
ZSA9IFJlYWQtU3luY1N0YXRlIC1FeHBlY3RlZFNjb3BlSGFzaCAkY29uZmlnU2NvcGVIYXNoDQoN
CnRyeSB7DQogICAgJHBoYXNlID0gJ2NyZWRlbnRpYWxzJw0KICAgIGlmICgkU3FsUGFzc3dvcmQp
IHsNCiAgICAgICAgJHNxbEJzdHIgPSBbU3lzdGVtLlJ1bnRpbWUuSW50ZXJvcFNlcnZpY2VzLk1h
cnNoYWxdOjpTZWN1cmVTdHJpbmdUb0JTVFIoJFNxbFBhc3N3b3JkKQ0KICAgICAgICAkcGxhaW5Q
YXNzID0gW1N5c3RlbS5SdW50aW1lLkludGVyb3BTZXJ2aWNlcy5NYXJzaGFsXTo6UHRyVG9TdHJp
bmdCU1RSKCRzcWxCc3RyKQ0KICAgIH0gZWxzZSB7DQogICAgICAgICRwbGFpblBhc3MgPSBSZWFk
LURwYXBpU2VjcmV0RmlsZSAtUGF0aCAkc3FsUGFzc3dvcmRGaWxlDQogICAgfQ0KDQogICAgaWYg
KCRBcGlUb2tlbikgew0KICAgICAgICAkdG9rQnN0ciA9IFtTeXN0ZW0uUnVudGltZS5JbnRlcm9w
U2VydmljZXMuTWFyc2hhbF06OlNlY3VyZVN0cmluZ1RvQlNUUigkQXBpVG9rZW4pDQogICAgICAg
ICRwbGFpblRva2VuID0gW1N5c3RlbS5SdW50aW1lLkludGVyb3BTZXJ2aWNlcy5NYXJzaGFsXTo6
UHRyVG9TdHJpbmdCU1RSKCR0b2tCc3RyKQ0KICAgIH0NCg0KICAgIGlmICgtbm90ICREcnlSdW4p
IHsgU3luYy1Ib3RlbFB1YmxpY0lwIC1TdGF0ZSAkaG90ZWxJcFN0YXRlIC1Ub2tlbiAkcGxhaW5U
b2tlbiB9DQoNCiAgICAkY2FkZW5jZSA9IFJlc29sdmUtU3luY0NhZGVuY2UgLU15dE5vdyAkbXl0
Tm93IC1TdGF0ZSAkc3RhdGUgLUZvcmNlRnVsbEZvcmVjYXN0IChbYm9vbF0kRm9yY2VGdWxsRm9y
ZWNhc3QpDQogICAgJGZvcmVjYXN0VGllciA9IFtzdHJpbmddJGNhZGVuY2UuRm9yZWNhc3RUaWVy
DQogICAgJGRheXNBaGVhZCA9IFtpbnRdJGNhZGVuY2UuRGF5c0FoZWFkDQogICAgJGZ1bGxSZWNv
bmNpbGUgPSBbYm9vbF0kY2FkZW5jZS5GdWxsUmVjb25jaWxlDQogICAgJGRhaWx5RHVlID0gW2Jv
b2xdJGNhZGVuY2UuRGFpbHlEdWUNCiAgICAkaG91cmx5RHVlID0gW2Jvb2xdJGNhZGVuY2UuSG91
cmx5RHVlDQoNCiAgICAjIE0wODk6IEtlZXAgVHJ1c3RTZXJ2ZXJDZXJ0aWZpY2F0ZT0kdHJ1ZSBm
b3IgbG9jYWwgaG90ZWwgTEFOIGVaZWUgU1FMIFNlcnZlciAoc2VsZi1zaWduZWQgY2VydCkuDQog
ICAgJGJ1aWxkZXIgPSBOZXctT2JqZWN0IFN5c3RlbS5EYXRhLlNxbENsaWVudC5TcWxDb25uZWN0
aW9uU3RyaW5nQnVpbGRlcg0KICAgICRidWlsZGVyWydEYXRhIFNvdXJjZSddID0gJFNxbFNlcnZl
cg0KICAgICRidWlsZGVyWydJbml0aWFsIENhdGFsb2cnXSA9ICREYXRhYmFzZQ0KICAgICRidWls
ZGVyWydVc2VyIElEJ10gPSAkU3FsVXNlcg0KICAgICRidWlsZGVyWydQYXNzd29yZCddID0gJHBs
YWluUGFzcw0KICAgICRidWlsZGVyWydBcHBsaWNhdGlvbkludGVudCddID0gJ1JlYWRPbmx5Jw0K
ICAgICRidWlsZGVyWydBcHBsaWNhdGlvbiBOYW1lJ10gPSAnbXlvYS1lemVlLXN5bmMnDQogICAg
JGJ1aWxkZXJbJ0VuY3J5cHQnXSA9ICR0cnVlDQogICAgJGJ1aWxkZXJbJ1RydXN0U2VydmVyQ2Vy
dGlmaWNhdGUnXSA9ICR0cnVlDQogICAgJGJ1aWxkZXJbJ0Nvbm5lY3QgVGltZW91dCddID0gMTUN
Cg0KICAgICRpdGVtcyA9IE5ldy1PYmplY3QgU3lzdGVtLkNvbGxlY3Rpb25zLkdlbmVyaWMuTGlz
dFtvYmplY3RdDQogICAgJGJsb2NrZWRSb29tcyA9IE5ldy1PYmplY3QgU3lzdGVtLkNvbGxlY3Rp
b25zLkdlbmVyaWMuTGlzdFtvYmplY3RdDQogICAgJGZ1dHVyZUJ5RGF0ZSA9IEB7fQ0KICAgICRm
b3JlY2FzdEZhaWxlZCA9ICRmYWxzZQ0KDQogICAgJHBoYXNlID0gJ3NxbF9yb29tcycNCiAgICBJ
bnZva2UtU3FsV2l0aFJldHJ5IC1BY3Rpb24gew0KICAgICAgICAkaXRlbXMuQ2xlYXIoKQ0KICAg
ICAgICAkYmxvY2tlZFJvb21zLkNsZWFyKCkNCiAgICAgICAgJGNvbm4gPSBOZXctT2JqZWN0IFN5
c3RlbS5EYXRhLlNxbENsaWVudC5TcWxDb25uZWN0aW9uKCRidWlsZGVyLkNvbm5lY3Rpb25TdHJp
bmcpDQogICAgICAgICRjb25uLk9wZW4oKQ0KICAgICAgICB0cnkgew0KICAgICAgICAgICAgJGNt
ZCA9ICRjb25uLkNyZWF0ZUNvbW1hbmQoKQ0KICAgICAgICAgICAgJGNtZC5Db21tYW5kVGV4dCA9
ICRyZWFkT25seVF1ZXJ5DQogICAgICAgICAgICAkY21kLkNvbW1hbmRUaW1lb3V0ID0gNjANCiAg
ICAgICAgICAgIFt2b2lkXSRjbWQuUGFyYW1ldGVycy5BZGQoJ0BidXNpbmVzc0RhdGUnLCBbU3lz
dGVtLkRhdGEuU3FsRGJUeXBlXTo6RGF0ZSkNCiAgICAgICAgICAgICRjbWQuUGFyYW1ldGVyc1sn
QGJ1c2luZXNzRGF0ZSddLlZhbHVlID0gJGJ1c2luZXNzRGF0ZVBhcmFtDQogICAgICAgICAgICAk
cmVhZGVyID0gJGNtZC5FeGVjdXRlUmVhZGVyKCkNCiAgICAgICAgICAgIHRyeSB7DQogICAgICAg
ICAgICAgICAgd2hpbGUgKCRyZWFkZXIuUmVhZCgpKSB7DQogICAgICAgICAgICAgICAgICAgICRp
bkhvdXNlID0gR2V0LVN0YXlJbmZvIC1SZWFkZXIgJHJlYWRlciAtUHJlZml4ICdoJw0KICAgICAg
ICAgICAgICAgICAgICAkbmV4dCA9IEdldC1TdGF5SW5mbyAtUmVhZGVyICRyZWFkZXIgLVByZWZp
eCAnbicNCiAgICAgICAgICAgICAgICAgICAgJGRlcGFydGVkID0gR2V0LVN0YXlJbmZvIC1SZWFk
ZXIgJHJlYWRlciAtUHJlZml4ICdkJw0KICAgICAgICAgICAgICAgICAgICAkZ3Vlc3QgPSAkaW5I
b3VzZQ0KICAgICAgICAgICAgICAgICAgICAkbmV4dEFycml2YWwgPSAkbmV4dA0KICAgICAgICAg
ICAgICAgICAgICBpZiAoLW5vdCAkZ3Vlc3QgLWFuZCAkbmV4dCAtYW5kICRuZXh0LmNoZWNrSW4g
LWVxICRidXNpbmVzc0RhdGUpIHsgJGd1ZXN0ID0gJG5leHQ7ICRuZXh0QXJyaXZhbCA9ICRudWxs
IH0NCiAgICAgICAgICAgICAgICAgICAgaWYgKC1ub3QgJGd1ZXN0IC1hbmQgJGRlcGFydGVkKSB7
ICRndWVzdCA9ICRkZXBhcnRlZCB9DQogICAgICAgICAgICAgICAgICAgICRkZXBhcnRlZEd1ZXN0
ID0gJGRlcGFydGVkDQogICAgICAgICAgICAgICAgICAgIGlmICgkZ3Vlc3QgLWFuZCAkZGVwYXJ0
ZWQgLWFuZCAkZ3Vlc3QudHJhbklkIC1lcSAkZGVwYXJ0ZWQudHJhbklkKSB7ICRkZXBhcnRlZEd1
ZXN0ID0gJG51bGwgfQ0KICAgICAgICAgICAgICAgICAgICAkcmVzTm8gPSAnJw0KICAgICAgICAg
ICAgICAgICAgICAkY291bnQgPSAwDQogICAgICAgICAgICAgICAgICAgIGlmICgkZ3Vlc3QpIHsg
JHJlc05vID0gJGd1ZXN0LnJlc2VydmF0aW9uTm87ICRjb3VudCA9ICRndWVzdC5hZHVsdHMgKyAk
Z3Vlc3QuY2hpbGRyZW4gfQ0KICAgICAgICAgICAgICAgICAgICAkaXNCbG9ja2VkID0gKFtzdHJp
bmddJHJlYWRlclsnYmxvY2tTdGF0dXMnXSAtZXEgJ29vbycpDQogICAgICAgICAgICAgICAgICAg
ICRibG9ja2VkQnkgPSBbc3RyaW5nXSRyZWFkZXJbJ2Jsb2NrZWRCeSddDQogICAgICAgICAgICAg
ICAgICAgICRibG9ja2VkQXQgPSBbc3RyaW5nXSRyZWFkZXJbJ2Jsb2NrZWRBdCddDQogICAgICAg
ICAgICAgICAgICAgICRibG9ja1JlYXNvbiA9IFtzdHJpbmddJHJlYWRlclsnYmxvY2tSZWFzb24n
XQ0KICAgICAgICAgICAgICAgICAgICBpZiAoJGlzQmxvY2tlZCkgew0KICAgICAgICAgICAgICAg
ICAgICAgICAgJGJsb2NrZWRSb29tcy5BZGQoW1BTQ3VzdG9tT2JqZWN0XUB7DQogICAgICAgICAg
ICAgICAgICAgICAgICAgICAgcm9vbU5vICAgICAgPSBbc3RyaW5nXSRyZWFkZXJbJ3Jvb21Obydd
DQogICAgICAgICAgICAgICAgICAgICAgICAgICAgYmxvY2tlZEJ5ICAgPSAkYmxvY2tlZEJ5DQog
ICAgICAgICAgICAgICAgICAgICAgICAgICAgYmxvY2tlZEF0ICAgPSAkYmxvY2tlZEF0DQogICAg
ICAgICAgICAgICAgICAgICAgICAgICAgYmxvY2tSZWFzb24gPSAkYmxvY2tSZWFzb24NCiAgICAg
ICAgICAgICAgICAgICAgICAgIH0pDQogICAgICAgICAgICAgICAgICAgIH0NCiAgICAgICAgICAg
ICAgICAgICAgJGl0ZW1zLkFkZChbUFNDdXN0b21PYmplY3RdQHsNCiAgICAgICAgICAgICAgICAg
ICAgICAgIHBtc1Jvb21JZCAgICAgICAgPSBbc3RyaW5nXSRyZWFkZXJbJ3Btc1Jvb21JZCddDQog
ICAgICAgICAgICAgICAgICAgICAgICByb29tTm8gICAgICAgICAgID0gW3N0cmluZ10kcmVhZGVy
Wydyb29tTm8nXQ0KICAgICAgICAgICAgICAgICAgICAgICAgcm9vbVR5cGUgICAgICAgICA9IFtz
dHJpbmddJHJlYWRlclsncm9vbVR5cGUnXQ0KICAgICAgICAgICAgICAgICAgICAgICAgcmVzZXJ2
YXRpb25TdGF0ZSA9IFtzdHJpbmddJHJlYWRlclsncmVzZXJ2YXRpb25TdGF0ZSddDQogICAgICAg
ICAgICAgICAgICAgICAgICBzdGF5S2luZCAgICAgICAgID0gW3N0cmluZ10kcmVhZGVyWydzdGF5
S2luZCddDQogICAgICAgICAgICAgICAgICAgICAgICBibG9ja1N0YXR1cyAgICAgID0gW3N0cmlu
Z10kcmVhZGVyWydibG9ja1N0YXR1cyddDQogICAgICAgICAgICAgICAgICAgICAgICBpc0Jsb2Nr
ZWQgICAgICAgID0gJGlzQmxvY2tlZA0KICAgICAgICAgICAgICAgICAgICAgICAgYmxvY2tlZEJ5
ICAgICAgICA9ICRibG9ja2VkQnkNCiAgICAgICAgICAgICAgICAgICAgICAgIGJsb2NrZWRBdCAg
ICAgICAgPSAkYmxvY2tlZEF0DQogICAgICAgICAgICAgICAgICAgICAgICBibG9ja1JlYXNvbiAg
ICAgID0gJGJsb2NrUmVhc29uDQogICAgICAgICAgICAgICAgICAgICAgICBjbGVhbkV2ZW50SWQg
ICAgID0gW3N0cmluZ10kcmVhZGVyWydjbGVhbkV2ZW50SWQnXQ0KICAgICAgICAgICAgICAgICAg
ICAgICAgY2xlYW5saW5lc3MgICAgICA9IFtzdHJpbmddJHJlYWRlclsnY2xlYW5saW5lc3MnXQ0K
ICAgICAgICAgICAgICAgICAgICAgICAgZGlydHlTaW5jZSAgICAgICA9IFtzdHJpbmddJHJlYWRl
clsnZGlydHlTaW5jZSddDQogICAgICAgICAgICAgICAgICAgICAgICBjbGVhbmVkQXQgICAgICAg
ID0gW3N0cmluZ10kcmVhZGVyWydjbGVhbmVkQXQnXQ0KICAgICAgICAgICAgICAgICAgICAgICAg
ZGlydHlSZWFzb24gICAgICA9IFtzdHJpbmddJHJlYWRlclsnZGlydHlSZWFzb24nXQ0KICAgICAg
ICAgICAgICAgICAgICAgICAgcmVzZXJ2YXRpb25ObyAgICA9ICRyZXNObw0KICAgICAgICAgICAg
ICAgICAgICAgICAgZ3Vlc3RDb3VudCAgICAgICA9ICRjb3VudA0KICAgICAgICAgICAgICAgICAg
ICAgICAgZ3Vlc3QgICAgICAgICAgICA9ICRndWVzdA0KICAgICAgICAgICAgICAgICAgICAgICAg
ZGVwYXJ0ZWRHdWVzdCAgICA9ICRkZXBhcnRlZEd1ZXN0DQogICAgICAgICAgICAgICAgICAgICAg
ICBuZXh0QXJyaXZhbCAgICAgID0gJG5leHRBcnJpdmFsDQogICAgICAgICAgICAgICAgICAgIH0p
DQogICAgICAgICAgICAgICAgfQ0KICAgICAgICAgICAgfSBmaW5hbGx5IHsNCiAgICAgICAgICAg
ICAgICAkcmVhZGVyLkNsb3NlKCkNCiAgICAgICAgICAgIH0NCiAgICAgICAgfSBmaW5hbGx5IHsN
CiAgICAgICAgICAgICRjb25uLkNsb3NlKCkNCiAgICAgICAgfQ0KICAgIH0NCg0KICAgICMgTTA4
ODogRm9yZWNhc3QgcXVlcnkgZmFpbHVyZSBpcyBpc29sYXRlZCBzbyBsaXZlIHJvb20tc3RhdHVz
IGRlbGl2ZXJ5IHN0aWxsIHN1Y2NlZWRzLg0KICAgICRwaGFzZSA9ICdzcWxfZm9yZWNhc3QnDQog
ICAgdHJ5IHsNCiAgICAgICAgSW52b2tlLVNxbFdpdGhSZXRyeSAtQWN0aW9uIHsNCiAgICAgICAg
ICAgICRmdXR1cmVCeURhdGUuQ2xlYXIoKQ0KICAgICAgICAgICAgJGZjb25uID0gTmV3LU9iamVj
dCBTeXN0ZW0uRGF0YS5TcWxDbGllbnQuU3FsQ29ubmVjdGlvbigkYnVpbGRlci5Db25uZWN0aW9u
U3RyaW5nKQ0KICAgICAgICAgICAgJGZjb25uLk9wZW4oKQ0KICAgICAgICAgICAgdHJ5IHsNCiAg
ICAgICAgICAgICAgICAkZmNtZCA9ICRmY29ubi5DcmVhdGVDb21tYW5kKCkNCiAgICAgICAgICAg
ICAgICAkZmNtZC5Db21tYW5kVGV4dCA9ICRmb3JlY2FzdFF1ZXJ5DQogICAgICAgICAgICAgICAg
JGZjbWQuQ29tbWFuZFRpbWVvdXQgPSA2MA0KICAgICAgICAgICAgICAgIFt2b2lkXSRmY21kLlBh
cmFtZXRlcnMuQWRkKCdAYnVzaW5lc3NEYXRlJywgW1N5c3RlbS5EYXRhLlNxbERiVHlwZV06OkRh
dGUpDQogICAgICAgICAgICAgICAgJGZjbWQuUGFyYW1ldGVyc1snQGJ1c2luZXNzRGF0ZSddLlZh
bHVlID0gJGJ1c2luZXNzRGF0ZVBhcmFtDQogICAgICAgICAgICAgICAgW3ZvaWRdJGZjbWQuUGFy
YW1ldGVycy5BZGQoJ0BkYXlzQWhlYWQnLCBbU3lzdGVtLkRhdGEuU3FsRGJUeXBlXTo6SW50KQ0K
ICAgICAgICAgICAgICAgICRmY21kLlBhcmFtZXRlcnNbJ0BkYXlzQWhlYWQnXS5WYWx1ZSA9ICRk
YXlzQWhlYWQNCiAgICAgICAgICAgICAgICAkZnJlYWRlciA9ICRmY21kLkV4ZWN1dGVSZWFkZXIo
KQ0KICAgICAgICAgICAgICAgIHRyeSB7DQogICAgICAgICAgICAgICAgICAgIHdoaWxlICgkZnJl
YWRlci5SZWFkKCkpIHsNCiAgICAgICAgICAgICAgICAgICAgICAgICRkS2V5ID0gW3N0cmluZ10k
ZnJlYWRlclsnZm9yZWNhc3REYXRlJ10NCiAgICAgICAgICAgICAgICAgICAgICAgICRmdXR1cmVC
eURhdGVbJGRLZXldID0gQHsNCiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjaGVja291dHMg
PSBbaW50XSRmcmVhZGVyWydjaGVja291dHMnXQ0KICAgICAgICAgICAgICAgICAgICAgICAgICAg
IGFycml2YWxzICA9IFtpbnRdJGZyZWFkZXJbJ2Fycml2YWxzJ10NCiAgICAgICAgICAgICAgICAg
ICAgICAgIH0NCiAgICAgICAgICAgICAgICAgICAgfQ0KICAgICAgICAgICAgICAgIH0gZmluYWxs
eSB7DQogICAgICAgICAgICAgICAgICAgICRmcmVhZGVyLkNsb3NlKCkNCiAgICAgICAgICAgICAg
ICB9DQogICAgICAgICAgICB9IGZpbmFsbHkgew0KICAgICAgICAgICAgICAgICRmY29ubi5DbG9z
ZSgpDQogICAgICAgICAgICB9DQogICAgICAgIH0NCiAgICB9IGNhdGNoIHsNCiAgICAgICAgJGZv
cmVjYXN0RmFpbGVkID0gJHRydWUNCiAgICAgICAgJGZFcnIgPSBGb3JtYXQtU2FuaXRpemVkRXJy
b3IgLU1lc3NhZ2UgJF8uRXhjZXB0aW9uLk1lc3NhZ2UgLVNlY3JldFRva2VuICRwbGFpblRva2Vu
IC1TZWNyZXRQYXNzICRwbGFpblBhc3MNCiAgICAgICAgJHN0YXRlLmxhc3RGYWlsdXJlID0gW29y
ZGVyZWRdQHsNCiAgICAgICAgICAgIHBoYXNlICAgICAgPSAnc3FsX2ZvcmVjYXN0Jw0KICAgICAg
ICAgICAgYXQgICAgICAgICA9ICRleHRyYWN0ZWRBdA0KICAgICAgICAgICAgZXJyb3JDbGFzcyA9
ICRfLkV4Y2VwdGlvbi5HZXRUeXBlKCkuTmFtZQ0KICAgICAgICAgICAgbWVzc2FnZSAgICA9ICRm
RXJyDQogICAgICAgIH0NCiAgICAgICAgJHdhcm5Nc2cgPSAoIlt7MH1dIFtNeUNpdGktSW50ZWdy
YXRlZC1QTVMtU3luY10gW1dBUk5dIEZvcmVjYXN0IFNRTCBmYWlsZWQ7IHByb2NlZWRpbmcgd2l0
aCByb29tLW9ubHkgZGVsaXZlcnk6IHsxfSIgLWYgJG15dE5vdy5Ub1N0cmluZygneXl5eS1NTS1k
ZCBISDptbTpzcycpLCAkZkVycikNCiAgICAgICAgV3JpdGUtV2FybmluZyAkd2Fybk1zZw0KICAg
ICAgICBXcml0ZS1TeW5jTG9nIC1NZXNzYWdlICR3YXJuTXNnDQogICAgfQ0KDQogICAgJGZvcmVj
YXN0Um93cyA9IE5ldy1PYmplY3QgU3lzdGVtLkNvbGxlY3Rpb25zLkdlbmVyaWMuTGlzdFtvYmpl
Y3RdDQogICAgaWYgKC1ub3QgJGZvcmVjYXN0RmFpbGVkKSB7DQogICAgICAgIGZvciAoJG9mZiA9
IDE7ICRvZmYgLWxlICRkYXlzQWhlYWQ7ICRvZmYrKykgew0KICAgICAgICAgICAgJGRLZXkgPSAk
YnVzaW5lc3NEYXRlUGFyYW0uQWRkRGF5cygkb2ZmKS5Ub1N0cmluZygneXl5eS1NTS1kZCcpDQog
ICAgICAgICAgICAkY291bnRzID0gaWYgKCRmdXR1cmVCeURhdGUuQ29udGFpbnNLZXkoJGRLZXkp
KSB7ICRmdXR1cmVCeURhdGVbJGRLZXldIH0gZWxzZSB7IEB7IGNoZWNrb3V0cyA9IDA7IGFycml2
YWxzID0gMCB9IH0NCiAgICAgICAgICAgICRmb3JlY2FzdFJvd3MuQWRkKFtQU0N1c3RvbU9iamVj
dF1Aew0KICAgICAgICAgICAgICAgIGRhdGUgICAgICA9ICRkS2V5DQogICAgICAgICAgICAgICAg
Y2hlY2tvdXRzID0gW2ludF0kY291bnRzLmNoZWNrb3V0cw0KICAgICAgICAgICAgICAgIGFycml2
YWxzICA9IFtpbnRdJGNvdW50cy5hcnJpdmFscw0KICAgICAgICAgICAgICAgIHRpZXIgICAgICA9
ICRmb3JlY2FzdFRpZXINCiAgICAgICAgICAgIH0pDQogICAgICAgIH0NCiAgICB9DQoNCiAgICAj
IERheSAwICh0b2RheSk6IGRlcml2ZWQgZnJvbSByb29tLXN0YXR1cyByb3dzIGFscmVhZHkgcmVh
ZCAoemVybyBleHRyYSBTUUwgcmVhZCkuDQogICAgIyBNMDM5OiBDb3VudCBhbGwgZGlzdGluY3Qg
c2FtZS1kYXkgZGVwYXJ0dXJlcyBpbmNsdWRpbmcgdHVybm92ZXJzIChhcnJpdmFsX2V4cGVjdGVk
X2FmdGVyX2NoZWNrb3V0IGFuZCByZW9jY3VwaWVkIHJvb21zIHdpdGggZGVwYXJ0ZWRHdWVzdCku
DQogICAgJHRvZGF5VG90YWwgPSAkaXRlbXMuQ291bnQNCiAgICAkdG9kYXlPY2N1cGllZCA9IDA7
ICR0b2RheUNoZWNrb3V0cyA9IDA7ICR0b2RheUFycml2YWxzID0gMDsgJHRvZGF5U3RheW92ZXJz
ID0gMA0KICAgIGZvcmVhY2ggKCRpdCBpbiAkaXRlbXMpIHsNCiAgICAgICAgJHJzID0gW3N0cmlu
Z10kaXQucmVzZXJ2YXRpb25TdGF0ZQ0KICAgICAgICAkc2sgPSBbc3RyaW5nXSRpdC5zdGF5S2lu
ZA0KICAgICAgICAkaW5Ib3VzZU5vdyA9ICgkcnMgLWVxICdvY2N1cGllZCcgLW9yICRycyAtZXEg
J3N0YXlvdmVyJyAtb3IgJHJzIC1lcSAnZHVlX291dCcpDQogICAgICAgIGlmICgkaW5Ib3VzZU5v
dykgeyAkdG9kYXlPY2N1cGllZCsrIH0NCiAgICAgICAgJGhhc0NoZWNrb3V0VG9kYXkgPSAoJHJz
IC1lcSAnZHVlX291dCcpIC1vciAoJHNrIC1lcSAnZGVwYXJ0ZWRfdG9kYXknKSAtb3IgKCRzayAt
ZXEgJ2Fycml2YWxfZXhwZWN0ZWRfYWZ0ZXJfY2hlY2tvdXQnKSAtb3IgKCRudWxsIC1uZSAkaXQu
ZGVwYXJ0ZWRHdWVzdCkNCiAgICAgICAgaWYgKCRoYXNDaGVja291dFRvZGF5KSB7ICR0b2RheUNo
ZWNrb3V0cysrIH0NCiAgICAgICAgaWYgKCRzayAtZXEgJ3N0YXlvdmVyJykgeyAkdG9kYXlTdGF5
b3ZlcnMrKyB9DQogICAgICAgICRhcnJpdmVkVG9kYXkgPSAoJHNrIC1lcSAnYXJyaXZhbF9jaGVj
a2VkX2luJykgLW9yICgkcnMgLWVxICdkdWVfaW4nKSAtb3IgKCRpdC5ndWVzdCAtYW5kIChbc3Ry
aW5nXSRpdC5ndWVzdC5jaGVja0luIC1lcSAkYnVzaW5lc3NEYXRlKSAtYW5kICRpbkhvdXNlTm93
KQ0KICAgICAgICBpZiAoJGFycml2ZWRUb2RheSkgeyAkdG9kYXlBcnJpdmFscysrIH0NCiAgICB9
DQogICAgJHRvZGF5Um93ID0gW1BTQ3VzdG9tT2JqZWN0XUB7DQogICAgICAgIGRhdGUgICAgICAg
ICAgPSAkYnVzaW5lc3NEYXRlDQogICAgICAgIHRvdGFsUm9vbXMgICAgPSAkdG9kYXlUb3RhbA0K
ICAgICAgICBvY2N1cGllZFJvb21zID0gJHRvZGF5T2NjdXBpZWQNCiAgICAgICAgb2NjdXBhbmN5
UGN0ICA9IChHZXQtTG9hZFBjdCAtT2NjdXBpZWQgJHRvZGF5T2NjdXBpZWQgLVRvdGFsICR0b2Rh
eVRvdGFsKQ0KICAgICAgICBjaGVja291dHMgICAgID0gJHRvZGF5Q2hlY2tvdXRzDQogICAgICAg
IGFycml2YWxzICAgICAgPSAkdG9kYXlBcnJpdmFscw0KICAgICAgICBzdGF5b3ZlcnMgICAgID0g
JHRvZGF5U3RheW92ZXJzDQogICAgICAgIHRpZXIgICAgICAgICAgPSAkKGlmICgkZnVsbFJlY29u
Y2lsZSAtYW5kIC1ub3QgJGZvcmVjYXN0RmFpbGVkKSB7ICdkYWlseScgfSBlbHNlIHsgJzVtaW4n
IH0pDQogICAgfQ0KICAgICRhbGxGb3JlY2FzdCA9IE5ldy1PYmplY3QgU3lzdGVtLkNvbGxlY3Rp
b25zLkdlbmVyaWMuTGlzdFtvYmplY3RdDQogICAgJGFsbEZvcmVjYXN0LkFkZCgkdG9kYXlSb3cp
DQogICAgZm9yZWFjaCAoJGYgaW4gJGZvcmVjYXN0Um93cykgeyAkYWxsRm9yZWNhc3QuQWRkKCRm
KSB9DQoNCiAgICBpZiAoJERyeVJ1bikgew0KICAgICAgICAkY291bnRzID0gJGl0ZW1zIHwgR3Jv
dXAtT2JqZWN0IC1Qcm9wZXJ0eSByZXNlcnZhdGlvblN0YXRlIHwgRm9yRWFjaC1PYmplY3QgeyAi
JCgkXy5OYW1lKT0kKCRfLkNvdW50KSIgfQ0KICAgICAgICBXcml0ZS1PdXRwdXQgKCJbTXlDaXRp
LUludGVncmF0ZWQtUE1TLVN5bmNdIERyeVJ1biBEYXRlPXswfSBSb29tcz17MX0gQmxvY2tlZD17
Mn0gU3RhdGVzPSh7M30pIEZvcmVjYXN0VGllcj17NH0gRm9yZWNhc3REYXlzPXs1fSBGb3JlY2Fz
dEZhaWxlZD17Nn0gVG9kYXlPY2N1cGllZD17N30vezh9IFRvZGF5Q089ezl9IiAtZiAkYnVzaW5l
c3NEYXRlLCAkaXRlbXMuQ291bnQsICRibG9ja2VkUm9vbXMuQ291bnQsICgkY291bnRzIC1qb2lu
ICcsICcpLCAkZm9yZWNhc3RUaWVyLCAkYWxsRm9yZWNhc3QuQ291bnQsICRmb3JlY2FzdEZhaWxl
ZCwgJHRvZGF5T2NjdXBpZWQsICR0b2RheVRvdGFsLCAkdG9kYXlDaGVja291dHMpDQogICAgICAg
IHJldHVybg0KICAgIH0NCg0KICAgICMgUGVyLXJvb20gYW5kIHBlci1kYXRlIGZpbmdlcnByaW50
cy4NCiAgICAkcm9vbUhhc2hlcyA9IEB7fQ0KICAgIGZvcmVhY2ggKCRpdCBpbiAkaXRlbXMpIHsg
JHJvb21IYXNoZXNbW3N0cmluZ10kaXQucm9vbU5vXSA9IEdldC1TaGEyNTZIZXggKENvbnZlcnRU
by1TdGFibGVKc29uICRpdCkgfQ0KICAgICRmb3JlY2FzdEhhc2hlcyA9IEB7fQ0KICAgIGZvcmVh
Y2ggKCRmIGluICRhbGxGb3JlY2FzdCkgew0KICAgICAgICBpZiAoJGYuUFNPYmplY3QuUHJvcGVy
dGllc1snb2NjdXBpZWRSb29tcyddKSB7DQogICAgICAgICAgICAkZm9yZWNhc3RIYXNoZXNbW3N0
cmluZ10kZi5kYXRlXSA9IEdldC1TaGEyNTZIZXggKCJ7MH18ezF9fHsyfXx7M318ezR9fHs1fSIg
LWYgJGYudG90YWxSb29tcywgJGYub2NjdXBpZWRSb29tcywgKFtkb3VibGVdJGYub2NjdXBhbmN5
UGN0KS5Ub1N0cmluZygnMC4wJywgW0dsb2JhbGl6YXRpb24uQ3VsdHVyZUluZm9dOjpJbnZhcmlh
bnRDdWx0dXJlKSwgJGYuY2hlY2tvdXRzLCAkZi5hcnJpdmFscywgJGYuc3RheW92ZXJzKQ0KICAg
ICAgICB9IGVsc2Ugew0KICAgICAgICAgICAgJGZvcmVjYXN0SGFzaGVzW1tzdHJpbmddJGYuZGF0
ZV0gPSBHZXQtU2hhMjU2SGV4ICgiY298ezB9fHsxfSIgLWYgJGYuY2hlY2tvdXRzLCAkZi5hcnJp
dmFscykNCiAgICAgICAgfQ0KICAgIH0NCg0KICAgICMgTTIxODogRGV0ZWN0IHJldGlyZWQvcmVt
b3ZlZCBQTVMgcm9vbXMgb25seSBvbiB2ZXJpZmllZCBub24tZW1wdHkgZnVsbCByZWNvbmNpbGlh
dGlvbi4NCiAgICAkcmV0aXJlZFJvb21zID0gQCgpDQogICAgaWYgKCRmdWxsUmVjb25jaWxlIC1h
bmQgJGl0ZW1zLkNvdW50IC1ndCAwKSB7DQogICAgICAgICRyZXRpcmVkUm9vbXMgPSBAKCRzdGF0
ZS5yb29tcy5LZXlzIHwgV2hlcmUtT2JqZWN0IHsgLW5vdCAkcm9vbUhhc2hlcy5Db250YWluc0tl
eSgkXykgfSkNCiAgICB9DQoNCiAgICBpZiAoJGZ1bGxSZWNvbmNpbGUpIHsNCiAgICAgICAgJHNl
bmRSb29tcyA9IEAoJGl0ZW1zLlRvQXJyYXkoKSkNCiAgICAgICAgJHNlbmRGb3JlY2FzdCA9IEAo
JGFsbEZvcmVjYXN0LlRvQXJyYXkoKSkNCiAgICAgICAgJGRlbHRhTW9kZSA9ICRmYWxzZQ0KICAg
IH0gZWxzZSB7DQogICAgICAgICRzZW5kUm9vbXMgPSBAKCRpdGVtcyB8IFdoZXJlLU9iamVjdCB7
ICgtbm90ICRzdGF0ZS5yb29tcy5Db250YWluc0tleShbc3RyaW5nXSRfLnJvb21ObykpIC1vciAo
JHN0YXRlLnJvb21zW1tzdHJpbmddJF8ucm9vbU5vXSAtbmUgJHJvb21IYXNoZXNbW3N0cmluZ10k
Xy5yb29tTm9dKSB9KQ0KICAgICAgICAkc2VuZEZvcmVjYXN0ID0gQCgkYWxsRm9yZWNhc3QgfCBX
aGVyZS1PYmplY3QgeyAoLW5vdCAkc3RhdGUuZm9yZWNhc3QuQ29udGFpbnNLZXkoW3N0cmluZ10k
Xy5kYXRlKSkgLW9yICgkc3RhdGUuZm9yZWNhc3RbW3N0cmluZ10kXy5kYXRlXSAtbmUgJGZvcmVj
YXN0SGFzaGVzW1tzdHJpbmddJF8uZGF0ZV0pIH0pDQogICAgICAgICRkZWx0YU1vZGUgPSAkdHJ1
ZQ0KICAgIH0NCiAgICAkc2VudFJvb21Ob3MgPSBAKCRzZW5kUm9vbXMgfCBGb3JFYWNoLU9iamVj
dCB7IFtzdHJpbmddJF8ucm9vbU5vIH0pDQogICAgJHNlbmRCbG9ja2VkID0gQCgkYmxvY2tlZFJv
b21zIHwgV2hlcmUtT2JqZWN0IHsgJHNlbnRSb29tTm9zIC1jb250YWlucyBbc3RyaW5nXSRfLnJv
b21ObyB9KQ0KDQogICAgJG5vd1N0YW1wID0gJG15dE5vdy5Ub1N0cmluZygneXl5eS1NTS1kZFRI
SDptbTpzcycpDQogICAgaWYgKC1ub3QgJGZ1bGxSZWNvbmNpbGUgLWFuZCAkc2VuZFJvb21zLkNv
dW50IC1lcSAwIC1hbmQgJHNlbmRGb3JlY2FzdC5Db3VudCAtZXEgMCAtYW5kICRyZXRpcmVkUm9v
bXMuQ291bnQgLWVxIDApIHsNCiAgICAgICAgIyBNMjg2OiBSZXdyaXRlIHN5bmMtc3RhdGUuanNv
biBvbmx5IHdoZW4gY2hlY2twb2ludCBtZXRhZGF0YSBhY3R1YWxseSBjaGFuZ2VkLg0KICAgICAg
ICAkc3RhdGVDaGFuZ2VkID0gJGZhbHNlDQogICAgICAgIGlmICgkaG91cmx5RHVlIC1hbmQgLW5v
dCAkZm9yZWNhc3RGYWlsZWQpIHsNCiAgICAgICAgICAgIGlmICgkc3RhdGUubGFzdEhvdXJseVNs
b3QgLW5lICRjYWRlbmNlLkN1cnJlbnRIb3VybHlTbG90KSB7DQogICAgICAgICAgICAgICAgJHN0
YXRlLmxhc3RIb3VybHlTbG90ID0gJGNhZGVuY2UuQ3VycmVudEhvdXJseVNsb3QNCiAgICAgICAg
ICAgICAgICAkc3RhdGUubGFzdEhvdXJseUZvcmVjYXN0QXQgPSAkbm93U3RhbXANCiAgICAgICAg
ICAgICAgICAkc3RhdGVDaGFuZ2VkID0gJHRydWUNCiAgICAgICAgICAgIH0NCiAgICAgICAgfQ0K
ICAgICAgICBpZiAoLW5vdCAkZm9yZWNhc3RGYWlsZWQgLWFuZCAkbnVsbCAtbmUgJHN0YXRlLmxh
c3RGYWlsdXJlKSB7DQogICAgICAgICAgICAkc3RhdGUubGFzdEZhaWx1cmUgPSAkbnVsbA0KICAg
ICAgICAgICAgJHN0YXRlQ2hhbmdlZCA9ICR0cnVlDQogICAgICAgIH0NCiAgICAgICAgaWYgKCRz
dGF0ZUNoYW5nZWQpIHsgV3JpdGUtU3luY1N0YXRlIC1TdGF0ZSAkc3RhdGUgfQ0KICAgICAgICAk
c2tpcE1zZyA9ICgiW3swfV0gW015Q2l0aS1JbnRlZ3JhdGVkLVBNUy1TeW5jXSBObyBjaGFuZ2Vz
IGRldGVjdGVkOyBza2lwcGVkIHVwbG9hZCAoVGllcj17MX0gRGF0ZT17Mn0pIiAtZiAkbXl0Tm93
LlRvU3RyaW5nKCd5eXl5LU1NLWRkIEhIOm1tOnNzJyksICRmb3JlY2FzdFRpZXIsICRidXNpbmVz
c0RhdGUpDQogICAgICAgIFdyaXRlLU91dHB1dCAkc2tpcE1zZw0KICAgICAgICBXcml0ZS1TeW5j
TG9nIC1NZXNzYWdlICRza2lwTXNnDQogICAgICAgIHJldHVybg0KICAgIH0NCg0KICAgICRwaGFz
ZSA9ICdodHRwX3VwbG9hZCcNCiAgICAkYm9keU9iaiA9IFtvcmRlcmVkXUB7DQogICAgICAgIGFj
dG9ySWQgICAgICAgICAgPSAnZXplZS13aW5kb3dzLXN5bmMnDQogICAgICAgIHNvdXJjZSAgICAg
ICAgICAgPSAnUE1TX05leHRHZW4nDQogICAgICAgIHJlYWRPbmx5VmVyaWZpZWQgPSAkdHJ1ZQ0K
ICAgICAgICBidXNpbmVzc0RhdGUgICAgID0gJGJ1c2luZXNzRGF0ZQ0KICAgICAgICBleHRyYWN0
ZWRBdCAgICAgID0gJGV4dHJhY3RlZEF0DQogICAgICAgIGFwcGx5T2NjdXBhbmN5ICAgPSBbYm9v
bF0kQXBwbHlPY2N1cGFuY3kNCiAgICAgICAgc2NoZW1hVmVyc2lvbiAgICA9IDUNCiAgICAgICAg
ZGVsdGFNb2RlICAgICAgICA9ICRkZWx0YU1vZGUNCiAgICAgICAgcm9vbXMgICAgICAgICAgICA9
IEAoJHNlbmRSb29tcykNCiAgICAgICAgYmxvY2tlZFJvb21zICAgICA9IEAoJHNlbmRCbG9ja2Vk
KQ0KICAgICAgICByZXRpcmVkUm9vbXMgICAgID0gQCgkcmV0aXJlZFJvb21zKQ0KICAgICAgICBm
b3JlY2FzdCAgICAgICAgID0gQCgkc2VuZEZvcmVjYXN0KQ0KICAgIH0NCg0KICAgICRqc29uQm9k
eSA9IENvbnZlcnRUby1Kc29uIC1JbnB1dE9iamVjdCAkYm9keU9iaiAtRGVwdGggOA0KICAgICRq
c29uQnl0ZXMgPSBbU3lzdGVtLlRleHQuRW5jb2RpbmddOjpVVEY4LkdldEJ5dGVzKCRqc29uQm9k
eSkNCiAgICAkaGVhZGVycyA9IEB7DQogICAgICAgICd4LWV6ZWUtdG9rZW4nID0gJHBsYWluVG9r
ZW4NCiAgICB9DQoNCiAgICAkcmVzcG9uc2UgPSBJbnZva2UtSHR0cFdpdGhSZXRyeSAtQWN0aW9u
IHsNCiAgICAgICAgSW52b2tlLVdlYlJlcXVlc3QgLVVzZUJhc2ljUGFyc2luZyAtTWV0aG9kIFBv
c3QgLVVyaSAiJEFwaUVuZHBvaW50L2FwaS9wbXMvZXplZS9zeW5jIiAtSGVhZGVycyAkaGVhZGVy
cyAtQ29udGVudFR5cGUgJ2FwcGxpY2F0aW9uL2pzb247IGNoYXJzZXQ9dXRmLTgnIC1Cb2R5ICRq
c29uQnl0ZXMgLVRpbWVvdXRTZWMgMzANCiAgICB9DQogICAgaWYgKFtpbnRdJHJlc3BvbnNlLlN0
YXR1c0NvZGUgLWx0IDIwMCAtb3IgW2ludF0kcmVzcG9uc2UuU3RhdHVzQ29kZSAtZ2UgMzAwKSB7
DQogICAgICAgIHRocm93ICgiTXlPQSBzeW5jIHVwbG9hZCBmYWlsZWQgd2l0aCBIVFRQICIgKyAk
cmVzcG9uc2UuU3RhdHVzQ29kZSkNCiAgICB9DQogICAgJHJlc3VsdCA9ICRyZXNwb25zZS5Db250
ZW50IHwgQ29udmVydEZyb20tSnNvbg0KDQogICAgIyBNMDg3OiBWYWxpZGF0ZSByZXNwb25zZSBv
ayBmbGFnIGFuZCBwZXItcm9vbSBhY2NlcHRlZC9yZWplY3RlZCBpZGVudGlmaWVycyBiZWZvcmUg
cGVyc2lzdGluZyBmaW5nZXJwcmludHMuDQogICAgaWYgKCRyZXN1bHQgLWFuZCAkcmVzdWx0LlBT
T2JqZWN0LlByb3BlcnRpZXNbJ29rJ10gLWFuZCAoLW5vdCBbYm9vbF0kcmVzdWx0Lm9rKSkgew0K
ICAgICAgICAkc3J2RXJyID0gaWYgKCRyZXN1bHQuUFNPYmplY3QuUHJvcGVydGllc1snZXJyb3In
XSAtYW5kICRyZXN1bHQuZXJyb3IpIHsgW3N0cmluZ10kcmVzdWx0LmVycm9yIH0gZWxzZSB7ICdT
ZXJ2ZXIgcmV0dXJuZWQgb2s9ZmFsc2UnIH0NCiAgICAgICAgdGhyb3cgKCJNeU9BIHN5bmMgcmVq
ZWN0ZWQgYnkgc2VydmVyOiAiICsgJHNydkVycikNCiAgICB9DQoNCiAgICAkcmVqZWN0ZWRSb29t
cyA9IEB7fQ0KICAgIGZvcmVhY2ggKCRyZWpGaWVsZCBpbiBAKCdyZWplY3RlZFJvb21zJywgJ3Vu
bWFwcGVkUm9vbXMnLCAndW5rbm93blJvb21zJykpIHsNCiAgICAgICAgaWYgKCRyZXN1bHQgLWFu
ZCAkcmVzdWx0LlBTT2JqZWN0LlByb3BlcnRpZXNbJHJlakZpZWxkXSAtYW5kICRyZXN1bHQuJHJl
akZpZWxkKSB7DQogICAgICAgICAgICBmb3JlYWNoICgkZW50cnkgaW4gQCgkcmVzdWx0LiRyZWpG
aWVsZCkpIHsNCiAgICAgICAgICAgICAgICAkck5vID0gaWYgKCRlbnRyeSAtaXMgW3N0cmluZ10p
IHsgJGVudHJ5IH0gZWxzZWlmICgkZW50cnkgLWFuZCAkZW50cnkuUFNPYmplY3QuUHJvcGVydGll
c1sncm9vbU5vJ10pIHsgW3N0cmluZ10kZW50cnkucm9vbU5vIH0gZWxzZSB7ICcnIH0NCiAgICAg
ICAgICAgICAgICBpZiAoJHJObykgeyAkcmVqZWN0ZWRSb29tc1skck5vXSA9ICR0cnVlIH0NCiAg
ICAgICAgICAgIH0NCiAgICAgICAgfQ0KICAgIH0NCiAgICAkaGFzRXhwbGljaXRBY2NlcHRlZCA9
ICgkcmVzdWx0IC1hbmQgJHJlc3VsdC5QU09iamVjdC5Qcm9wZXJ0aWVzWydhY2NlcHRlZFJvb21z
J10gLWFuZCAkbnVsbCAtbmUgJHJlc3VsdC5hY2NlcHRlZFJvb21zKQ0KICAgICRhY2NlcHRlZFJv
b21zID0gQHt9DQogICAgaWYgKCRoYXNFeHBsaWNpdEFjY2VwdGVkKSB7DQogICAgICAgIGZvcmVh
Y2ggKCRlbnRyeSBpbiBAKCRyZXN1bHQuYWNjZXB0ZWRSb29tcykpIHsNCiAgICAgICAgICAgICRy
Tm8gPSBpZiAoJGVudHJ5IC1pcyBbc3RyaW5nXSkgeyAkZW50cnkgfSBlbHNlaWYgKCRlbnRyeSAt
YW5kICRlbnRyeS5QU09iamVjdC5Qcm9wZXJ0aWVzWydyb29tTm8nXSkgeyBbc3RyaW5nXSRlbnRy
eS5yb29tTm8gfSBlbHNlIHsgJycgfQ0KICAgICAgICAgICAgaWYgKCRyTm8pIHsgJGFjY2VwdGVk
Um9vbXNbJHJOb10gPSAkdHJ1ZSB9DQogICAgICAgIH0NCiAgICB9DQoNCiAgICBpZiAoJGZ1bGxS
ZWNvbmNpbGUpIHsgJHN0YXRlLnJvb21zID0gQHt9IH0NCiAgICBmb3JlYWNoICgkbiBpbiAkcm9v
bUhhc2hlcy5LZXlzKSB7DQogICAgICAgIGlmICgkZnVsbFJlY29uY2lsZSAtb3IgJHNlbnRSb29t
Tm9zIC1jb250YWlucyAkbikgew0KICAgICAgICAgICAgJGlzQWNjZXB0ZWQgPSAoLW5vdCAkcmVq
ZWN0ZWRSb29tcy5Db250YWluc0tleSgkbikpIC1hbmQgKCgtbm90ICRoYXNFeHBsaWNpdEFjY2Vw
dGVkKSAtb3IgJGFjY2VwdGVkUm9vbXMuQ29udGFpbnNLZXkoJG4pKQ0KICAgICAgICAgICAgaWYg
KCRpc0FjY2VwdGVkKSB7DQogICAgICAgICAgICAgICAgJHN0YXRlLnJvb21zWyRuXSA9ICRyb29t
SGFzaGVzWyRuXQ0KICAgICAgICAgICAgfSBlbHNlIHsNCiAgICAgICAgICAgICAgICBpZiAoJHN0
YXRlLnJvb21zLkNvbnRhaW5zS2V5KCRuKSkgeyAkc3RhdGUucm9vbXMuUmVtb3ZlKCRuKSB9DQog
ICAgICAgICAgICB9DQogICAgICAgIH0NCiAgICB9DQogICAgaWYgKC1ub3QgJGRlbHRhTW9kZSkg
ew0KICAgICAgICBmb3JlYWNoICgkayBpbiBAKCRzdGF0ZS5yb29tcy5LZXlzKSkgeyBpZiAoLW5v
dCAkcm9vbUhhc2hlcy5Db250YWluc0tleSgkaykpIHsgJHN0YXRlLnJvb21zLlJlbW92ZSgkaykg
fSB9DQogICAgfQ0KDQogICAgJGZvcmVjYXN0QWNjZXB0ZWQgPSAkdHJ1ZQ0KICAgIGlmICgkcmVz
dWx0IC1hbmQgJHJlc3VsdC5QU09iamVjdC5Qcm9wZXJ0aWVzWydmb3JlY2FzdEFjY2VwdGVkJ10g
LWFuZCAoLW5vdCBbYm9vbF0kcmVzdWx0LmZvcmVjYXN0QWNjZXB0ZWQpKSB7DQogICAgICAgICRm
b3JlY2FzdEFjY2VwdGVkID0gJGZhbHNlDQogICAgfQ0KICAgIGlmICgkZm9yZWNhc3RBY2NlcHRl
ZCkgew0KICAgICAgICBmb3JlYWNoICgkZCBpbiAkZm9yZWNhc3RIYXNoZXMuS2V5cykgeyAkc3Rh
dGUuZm9yZWNhc3RbJGRdID0gJGZvcmVjYXN0SGFzaGVzWyRkXSB9DQogICAgICAgIGZvcmVhY2gg
KCRrIGluIEAoJHN0YXRlLmZvcmVjYXN0LktleXMpKSB7IGlmICgkayAtbHQgJHRvZGF5TXl0KSB7
ICRzdGF0ZS5mb3JlY2FzdC5SZW1vdmUoJGspIH0gfQ0KICAgIH0NCg0KICAgICMgTTA4OCArIE0y
MTcgKyBNMjgzOiBBZHZhbmNlIGVhY2ggdGllcidzIGNoZWNrcG9pbnQgT05MWSBhZnRlciBpdHMg
b3duIHN1Y2Nlc3NmdWwgdXBsb2FkLg0KICAgIGlmICgtbm90ICRmb3JlY2FzdEZhaWxlZCAtYW5k
ICRmb3JlY2FzdEFjY2VwdGVkKSB7DQogICAgICAgIGlmICgkZGFpbHlEdWUpIHsNCiAgICAgICAg
ICAgICRzdGF0ZS5sYXN0RGFpbHlGb3JlY2FzdERhdGUgPSBbc3RyaW5nXSRjYWRlbmNlLkRhaWx5
Q2hlY2twb2ludERhdGUNCiAgICAgICAgICAgICRzdGF0ZS5sYXN0SG91cmx5U2xvdCA9ICRjYWRl
bmNlLkN1cnJlbnRIb3VybHlTbG90DQogICAgICAgICAgICAkc3RhdGUubGFzdEhvdXJseUZvcmVj
YXN0QXQgPSAkbm93U3RhbXANCiAgICAgICAgfSBlbHNlaWYgKCRob3VybHlEdWUpIHsNCiAgICAg
ICAgICAgICRzdGF0ZS5sYXN0SG91cmx5U2xvdCA9ICRjYWRlbmNlLkN1cnJlbnRIb3VybHlTbG90
DQogICAgICAgICAgICAkc3RhdGUubGFzdEhvdXJseUZvcmVjYXN0QXQgPSAkbm93U3RhbXANCiAg
ICAgICAgfQ0KICAgICAgICAkc3RhdGUubGFzdEZhaWx1cmUgPSAkbnVsbA0KICAgIH0NCg0KICAg
ICMgTTIyMDogSG9ub3Igc2VydmVyLXJlcXVlc3RlZCBmdWxsIHJlY29uY2lsaWF0aW9uIG9uIG5l
eHQgcnVuIGlmIHByZXNlbnQuDQogICAgaWYgKCRyZXN1bHQgLWFuZCAoKCRyZXN1bHQuUFNPYmpl
Y3QuUHJvcGVydGllc1snZm9yY2VGdWxsU3luYyddIC1hbmQgW2Jvb2xdJHJlc3VsdC5mb3JjZUZ1
bGxTeW5jKSAtb3IgKCRyZXN1bHQuUFNPYmplY3QuUHJvcGVydGllc1sncmVjb25jaWxlUmVxdWVz
dGVkJ10gLWFuZCBbYm9vbF0kcmVzdWx0LnJlY29uY2lsZVJlcXVlc3RlZCkpKSB7DQogICAgICAg
ICRzdGF0ZS5sYXN0RGFpbHlGb3JlY2FzdERhdGUgPSAnJw0KICAgIH0NCg0KICAgICRzdGF0ZS5j
b25maWdTY29wZUhhc2ggPSAkY29uZmlnU2NvcGVIYXNoDQogICAgV3JpdGUtU3luY1N0YXRlIC1T
dGF0ZSAkc3RhdGUNCg0KICAgICRwcm9wID0geyBwYXJhbSgkbywgJG4pIGlmICgkbyAtYW5kICRv
LlBTT2JqZWN0LlByb3BlcnRpZXNbJG5dKSB7ICRvLlBTT2JqZWN0LlByb3BlcnRpZXNbJG5dLlZh
bHVlIH0gZWxzZSB7ICcnIH0gfQ0KICAgICRzdW1tYXJ5ID0gKCJbezB9XSBbTXlDaXRpLUludGVn
cmF0ZWQtUE1TLVN5bmNdIEJhdGNoPXsxfSBUaWVyPXsyfSBEZWx0YT17M30gU2VudFJvb21zPXs0
fS97NX0gUmVqZWN0ZWRSb29tcz17Nn0gUmV0aXJlZD17N30gU2VudEZvcmVjYXN0PXs4fSBQcm9j
ZXNzZWQ9ezl9IFVwZGF0ZWQ9ezEwfSBGb3JlY2FzdFVwZGF0ZWQ9ezExfSBTa2lwcGVkTm9DaGFu
Z2U9ezEyfSBCbG9ja2VkPXsxM30iIC1mICRteXROb3cuVG9TdHJpbmcoJ3l5eXktTU0tZGQgSEg6
bW06c3MnKSwgKCYgJHByb3AgJHJlc3VsdCAnc3luY0JhdGNoSWQnKSwgJGZvcmVjYXN0VGllciwg
JGRlbHRhTW9kZSwgJHNlbmRSb29tcy5Db3VudCwgJGl0ZW1zLkNvdW50LCAkcmVqZWN0ZWRSb29t
cy5Db3VudCwgJHJldGlyZWRSb29tcy5Db3VudCwgJHNlbmRGb3JlY2FzdC5Db3VudCwgKCYgJHBy
b3AgJHJlc3VsdCAncHJvY2Vzc2VkJyksICgmICRwcm9wICRyZXN1bHQgJ3VwZGF0ZWRSb29tcycp
LCAoJiAkcHJvcCAkcmVzdWx0ICdmb3JlY2FzdFVwZGF0ZWQnKSwgKCYgJHByb3AgJHJlc3VsdCAn
c2tpcHBlZE5vQ2hhbmdlJyksICRibG9ja2VkUm9vbXMuQ291bnQpDQogICAgV3JpdGUtT3V0cHV0
ICRzdW1tYXJ5DQogICAgV3JpdGUtU3luY0xvZyAtTWVzc2FnZSAkc3VtbWFyeQ0KfSBjYXRjaCB7
DQogICAgIyBNMDg4OiBEdXJhYmxlIHNhbml0aXplZCBmYWlsdXJlIGxvZ2dpbmcgdG8gYm90aCBz
eW5jLmxvZyBhbmQgc3luYy1zdGF0ZS5qc29uLg0KICAgICRzYW5pdGl6ZWQgPSBGb3JtYXQtU2Fu
aXRpemVkRXJyb3IgLU1lc3NhZ2UgJF8uRXhjZXB0aW9uLk1lc3NhZ2UgLVNlY3JldFRva2VuICRw
bGFpblRva2VuIC1TZWNyZXRQYXNzICRwbGFpblBhc3MNCiAgICAkZXJyU3RhbXAgPSAoR2V0LU15
dE5vdykuVG9TdHJpbmcoJ3l5eXktTU0tZGQgSEg6bW06c3MnKQ0KICAgICRlcnJMaW5lID0gKCJb
ezB9XSBbTXlDaXRpLUludGVncmF0ZWQtUE1TLVN5bmNdIFtFUlJPUl0gUGhhc2U9ezF9IFR5cGU9
ezJ9IE1lc3NhZ2U9ezN9IiAtZiAkZXJyU3RhbXAsICRwaGFzZSwgJF8uRXhjZXB0aW9uLkdldFR5
cGUoKS5OYW1lLCAkc2FuaXRpemVkKQ0KICAgIFdyaXRlLVN5bmNMb2cgLU1lc3NhZ2UgJGVyckxp
bmUNCiAgICB0cnkgew0KICAgICAgICAkcHJldlJldHJ5ID0gMA0KICAgICAgICBpZiAoJHN0YXRl
Lmxhc3RGYWlsdXJlIC1hbmQgJHN0YXRlLmxhc3RGYWlsdXJlLlBTT2JqZWN0IC1hbmQgJHN0YXRl
Lmxhc3RGYWlsdXJlLlBTT2JqZWN0LlByb3BlcnRpZXNbJ3JldHJ5Q291bnQnXSkgew0KICAgICAg
ICAgICAgJHByZXZSZXRyeSA9IFtpbnRdJHN0YXRlLmxhc3RGYWlsdXJlLnJldHJ5Q291bnQNCiAg
ICAgICAgfSBlbHNlaWYgKCRzdGF0ZS5sYXN0RmFpbHVyZSAtaXMgW1N5c3RlbS5Db2xsZWN0aW9u
cy5JRGljdGlvbmFyeV0gLWFuZCAkc3RhdGUubGFzdEZhaWx1cmUuQ29udGFpbnMoJ3JldHJ5Q291
bnQnKSkgew0KICAgICAgICAgICAgJHByZXZSZXRyeSA9IFtpbnRdJHN0YXRlLmxhc3RGYWlsdXJl
WydyZXRyeUNvdW50J10NCiAgICAgICAgfQ0KICAgICAgICAkc3RhdGUubGFzdEZhaWx1cmUgPSBb
b3JkZXJlZF1Aew0KICAgICAgICAgICAgcGhhc2UgICAgICA9ICRwaGFzZQ0KICAgICAgICAgICAg
YXQgICAgICAgICA9IFtEYXRlVGltZV06OlV0Y05vdy5Ub1N0cmluZygneXl5eS1NTS1kZFRISDpt
bTpzcy5mZmZaJykNCiAgICAgICAgICAgIHJldHJ5Q291bnQgPSAoJHByZXZSZXRyeSArIDEpDQog
ICAgICAgICAgICBlcnJvckNsYXNzID0gJF8uRXhjZXB0aW9uLkdldFR5cGUoKS5OYW1lDQogICAg
ICAgICAgICBtZXNzYWdlICAgID0gJHNhbml0aXplZA0KICAgICAgICB9DQogICAgICAgIFdyaXRl
LVN5bmNTdGF0ZSAtU3RhdGUgJHN0YXRlDQogICAgfSBjYXRjaCB7DQogICAgICAgIFdyaXRlLVdh
cm5pbmcgKCJGYWlsZWQgdG8gcGVyc2lzdCBmYWlsdXJlIHJlY29yZDogIiArICRfLkV4Y2VwdGlv
bi5NZXNzYWdlKQ0KICAgIH0NCiAgICB0aHJvdw0KfSBmaW5hbGx5IHsNCiAgICBpZiAoJHNxbEJz
dHIgLW5lIFtJbnRQdHJdOjpaZXJvKSB7IFtTeXN0ZW0uUnVudGltZS5JbnRlcm9wU2VydmljZXMu
TWFyc2hhbF06Olplcm9GcmVlQlNUUigkc3FsQnN0cikgfQ0KICAgIGlmICgkdG9rQnN0ciAtbmUg
W0ludFB0cl06Olplcm8pIHsgW1N5c3RlbS5SdW50aW1lLkludGVyb3BTZXJ2aWNlcy5NYXJzaGFs
XTo6WmVyb0ZyZWVCU1RSKCR0b2tCc3RyKSB9DQogICAgaWYgKCRzaGEyNTYpIHsgJHNoYTI1Ni5E
aXNwb3NlKCkgfQ0KfQ0KDQojIFNJRyAjIEJlZ2luIHNpZ25hdHVyZSBibG9jaw0KIyBNSUlrcGdZ
SktvWklodmNOQVFjQ29JSWtsekNDSkpNQ0FRRXhEekFOQmdsZ2hrZ0JaUU1FQWdFRkFEQjVCZ29y
DQojIEJnRUVBWUkzQWdFRW9Hc3dhVEEwQmdvckJnRUVBWUkzQWdFZU1DWUNBd0VBQUFRUUg4dzdZ
RmxMQ0U2M0pOTEcNCiMgS1g3elVRSUJBQUlCQUFJQkFBSUJBQUlCQURBeE1BMEdDV0NHU0FGbEF3
UUNBUVVBQkNEMHdTeVN5Z1F2dzFqVg0KIyBPTHEzc3NrOEpiaGlmTFZrcHNPbnVrWmxvUGVCS2FD
Q0NZd3dnZ1RDTUlJREtxQURBZ0VDQWhRRCtiSWRXTmR6DQojIG9STFIydmFDTUdVWkkvUSs2VEFO
QmdrcWhraUc5dzBCQVFzRkFEQm5NUXN3Q1FZRFZRUUdFd0pOV1RFaU1DQUcNCiMgQTFVRUNnd1pU
WGxEYVhScElFaHZkR1ZzSUV0MVlXeGhJRXgxYlhCMWNqRUxNQWtHQTFVRUN3d0NTVlF4SnpBbA0K
IyBCZ05WQkFNTUhrMTVRMmwwYVNCSWIzUmxiQ0JEYjJSbElGTnBaMjVwYm1jZ1VtOXZkREFlRncw
eU5qRXlNREl4DQojIE1EUTROVEJhRncweU9URXlNREV4TURRNE5UQmFNRlV4Q3pBSkJnTlZCQVlU
QWsxWk1TSXdJQVlEVlFRS0RCbE4NCiMgZVVOcGRHa2dTRzkwWld3Z1MzVmhiR0VnVEhWdGNIVnlN
UXN3Q1FZRFZRUUxEQUpKVkRFVk1CTUdBMVVFQXd3TQ0KIyBUWGxEYVhScElFaHZkR1ZzTUlJQm9q
QU5CZ2txaGtpRzl3MEJBUUVGQUFPQ0FZOEFNSUlCaWdLQ0FZRUF4T29MDQojIE5FWFVNeGpldU5r
YWZvWGc0THVZelptaU96bzQxWUw4eXpaaDZheFBKL2s5LzUyUDcramRma1d0aG9wTjdBY3gNCiMg
SWZaQllzTUdkbW5xWUFhd1orQmpsTklIWXlsUUduWXlhTkYwQThiMkdIN3AzaFNlWk5OZktxUXFJ
SW5PQWpjVw0KIyAwSGxORVlkbmtROUlDMzFuZ1RZenl4WlRhUE4zTnlydVdNNk8ydGRhcW51WXhV
TUZnTGxIVG9zTUdHY0JTQmJZDQojIEMwcEoyVDlld0N4ZzFLc1JVZHVVQklPT2RJajBXL3RFRjRT
TkpvZ3R4VWRWTU9sZFVtdStjenphODFtVnArdFkNCiMgbHFOK3ZRQXhTWUQ5RnhFc01VQkU2a21Q
enc2VkdzTytoRktjUENvcklxSFN6Nm5zSVdwdURqRHZaZVl1UGJzKw0KIyBTYmhhWitEVFBuYk5o
ek45VzJvTU9ERm5PYjh4ZDBycXBvakJoZ1pqODFtN2NXMkJYVzZ1cDNXTEl4bTdOdzhUDQojIHpn
dEZtOUYrVnBxVEZsM0ZmbjFoWkg2aTJGVzBFdzZiU3diL0RZV3Q4Tks4M1VCaWtoT253ZDgvZkdl
REFRc3INCiMgbDdVM1hGRFY3TFlkbEJxSVEvU3VkekdZTjJLVEJROS9odWpxWUdwVDVFa04yZndG
ZFVUZnFYR2FmZWMzQWdNQg0KIyBBQUdqZURCMk1Bd0dBMVVkRXdFQi93UUNNQUF3RGdZRFZSMFBB
UUgvQkFRREFnZUFNQllHQTFVZEpRRUIvd1FNDQojIE1Bb0dDQ3NHQVFVRkJ3TURNQjBHQTFVZERn
UVdCQlFLZHpEYm9udThlR2pNTFFuWlNZZElBMmt4RURBZkJnTlYNCiMgSFNNRUdEQVdnQlNUV2ZE
b3FxaXAvY3QvWlN2cDJHaFZkcVVobmpBTkJna3Foa2lHOXcwQkFRc0ZBQU9DQVlFQQ0KIyBWeWFh
SGZKeVlNOG5WQzh4cURGL3FpQTROYkd4UjZlSWhZWjZPQkNqVDdKUTBXRGFwT0dOYUpJcDBWcVM3
b0VkDQojIElGd1NVU3pQbUl3aGFCc1pOTjhBTUxEVjVWUzlnWHhBQ0VDNWJXNng5OUR6dlFhWG04
M2FDZlVMVlprTU0xclANCiMgdno3SEM2S2pTTUFsdE9RcVZOTGI4bTZ5enBseW9vdmtvOTBBaUhY
WUh5Z20zemdIYTlxSjBtMjBVYU93L1FBKw0KIyBmK1lsK0FYdmozNlZpU2hGL3Z0VWRFSUVCVEQy
Ri9pMnNkMVZOZm9objRzQ2kweXNEZk9rUTl5VVBxMWFHTHgzDQojIGJrZjlIRlNyY0h1bW9tbmc4
NTVPd0RXTEw4WVlQQkZMQitBbXNlanhVR3p4OG0xM3pHbnAyM3N5bXhPQ1E1V0UNCiMgR3NGQXp4
dzA0aGxZK0I0ZTdSZGxzRjJxV3Y3Y1VlZ0EvT0RrOUU5MUFCUzhMcUdYR3ZPeXkybmxSMnJYMHBN
cQ0KIyB4NzFCbDlBTGZLRkh6ZzdDQWpLWXo4K2NoUDZsNWRJN2Vyam15YVNIUDhVdWs1NmtVVWNo
aGlLZTFvS2dqak9pDQojIGMxbmNQakdqUkZRdUJwcXQ4OTBUaWRtdXFkRStYZHBMTzhnREhVNzZB
bHFTMnMxLzZrRGNBNDhIR2RNSUR0U0sNCiMgTUlJRXdqQ0NBeXFnQXdJQkFnSVVObGo4amQwa0dq
cE9TZVA0MWovR1RNclZBSG93RFFZSktvWklodmNOQVFFTA0KIyBCUUF3WnpFTE1Ba0dBMVVFQmhN
Q1RWa3hJakFnQmdOVkJBb01HVTE1UTJsMGFTQkliM1JsYkNCTGRXRnNZU0JNDQojIGRXMXdkWEl4
Q3pBSkJnTlZCQXNNQWtsVU1TY3dKUVlEVlFRRERCNU5lVU5wZEdrZ1NHOTBaV3dnUTI5a1pTQlQN
CiMgYVdkdWFXNW5JRkp2YjNRd0hoY05Nall4TWpBeU1UQTBPRFV3V2hjTk16WXhNVEk1TVRBME9E
VXdXakJuTVFzdw0KIyBDUVlEVlFRR0V3Sk5XVEVpTUNBR0ExVUVDZ3daVFhsRGFYUnBJRWh2ZEdW
c0lFdDFZV3hoSUV4MWJYQjFjakVMDQojIE1Ba0dBMVVFQ3d3Q1NWUXhKekFsQmdOVkJBTU1IazE1
UTJsMGFTQkliM1JsYkNCRGIyUmxJRk5wWjI1cGJtY2cNCiMgVW05dmREQ0NBYUl3RFFZSktvWklo
dmNOQVFFQkJRQURnZ0dQQURDQ0FZb0NnZ0dCQUx1M1J5akhic25UbzBZRw0KIyBlT1pYUFlSck5K
Q1dzRkxEWWVVVEFBRzVBWmNtNGYzVzgwYkdlYTRzVmRhVnVsSEFseDA2YXRVTjVkcGQvK2RPDQoj
IE5JS2tiWUdZeElNWTZMV1o1OFdIb09ubzFseFJObFdqYkNsR1pKRGdOSEs5MnZLK3RmV0lCelN3
bFR5WGxxM00NCiMgdlpyY3hYZklMMkFnQUl2YmpyTXdVc2VPa0FpNzA4WTNXWEc0T1NnNHB0Z1dI
Zk8vMVRXNU0zbm9ZUkVwZW5seA0KIyBTT2FYUUxlTUtZSGYzcWNvUzBRSXcwaWxMRHE0dCt0b3dD
SllxME0zSTVYVGFtSnRFSitkUVBBS2o4VXFPSnlJDQojIFBXcnl6QllCWng1UEJ4dlI3Nms4eHFW
K29sOG5Xa09ObkxhYzJ3VTJhWU9ZSlZ0SFNQYzFuTTJvMlJGWlBlMHMNCiMgV2RTYUJaZGtlUlBy
UTNLamd0ZWU1QmJJczdJY3RrN3R1dmRwNWZUTU56Y1JMY2pvNVJFajhFK0JBUjdFSzlrZw0KIyBM
citHdUo5SFBuK2luQ3psU2pNQTlheDNuZG1VVXdDc1N6aHhsKzllajh5SXNUc0s0eXRHS0VFMHhl
TFpRcWVTDQojIE5MbG5rbmJzbVowbWhNTDN1bWp5NFVUZFpDVFlrZGRWdE9EbkJ5Q210MFVLcXR4
Y1p3SURBUUFCbzJZd1pEQVMNCiMgQmdOVkhSTUJBZjhFQ0RBR0FRSC9BZ0VBTUE0R0ExVWREd0VC
L3dRRUF3SUJCakFkQmdOVkhRNEVGZ1FVazFudw0KIyA2S3FvcWYzTGYyVXI2ZGhvVlhhbElaNHdI
d1lEVlIwakJCZ3dGb0FVazFudzZLcW9xZjNMZjJVcjZkaG9WWGFsDQojIElaNHdEUVlKS29aSWh2
Y05BUUVMQlFBRGdnR0JBRzYxVUs5QVdwdWhNYmhkUlZBTkUvVTYvTGR3WFVvNDVreWwNCiMgL0Zk
Sjcrd0dqQmtScVM4T1dLODRiSEhSYTNsamYza0hzOFprRVV6bFQvOFBIV3FnWVEvSXFjK3IrT00r
dHdENg0KIyBYd1Yxc2hBdjVWTnVkMnhvM3lHblY4TVJURmhaSm1DUkRmMS9TMDgzNS9JUUY5YzVB
bFc2UEc5NURiN0gyZkg2DQojIEI4TnQrUG1HZWpHYW5hV0RiaWozTTlPY1lkamVSRTZscVpKYThQ
MktiaXAydEFILzh1dUJsbit3M2hUbm9uV20NCiMgSGJqdlUrTkJ5dXBQaUd0b2Fpb01uREhQV3l5
YmFJc2FtNDdKUEdNVGxTaG5WeDV6TThRTWdrL21GcndGQ1pEcA0KIyBpM1VqNGo3d1dJS0l1L05p
YjNvT1BHNVVRbTEydTc2NXJGT3lKelBtVmdXSkJvYnliS0RqVmxMZ2ZhN2ZGRnNLDQojIGg0ZGcz
aDhEeDNmZFJuY2syZjA3aVdyZ1dtaFByMkhwbytmL0ZkZy9MU2s3VFRjWkRhQXNXa0JNS3RwNWxC
R1ENCiMgYmpiVkx6WStHKzRzUHh5cmlYVy91SWRoWEFNaG45WVYrK2wyaWt0L1dxMXlDU1c5N2pC
aExVeStsSitQVktTLw0KIyBpcWRPRXd1WjJlR2NwTGZrZE8vT0JhdEliTnpxVERHQ0duQXdnaHBz
QWdFQk1IOHdaekVMTUFrR0ExVUVCaE1DDQojIFRWa3hJakFnQmdOVkJBb01HVTE1UTJsMGFTQkli
M1JsYkNCTGRXRnNZU0JNZFcxd2RYSXhDekFKQmdOVkJBc00NCiMgQWtsVU1TY3dKUVlEVlFRRERC
NU5lVU5wZEdrZ1NHOTBaV3dnUTI5a1pTQlRhV2R1YVc1bklGSnZiM1FDRkFQNQ0KIyBzaDFZMTNP
aEV0SGE5b0l3WlJrajlEN3BNQTBHQ1dDR1NBRmxBd1FDQVFVQW9JRytNQmtHQ1NxR1NJYjNEUUVK
DQojIEF6RU1CZ29yQmdFRUFZSTNBZ0VFTUJ3R0NTcUdTSWIzRFFFSkJURVBGdzB5TmpFeU1qa3dO
ak0xTURsYU1Cd0cNCiMgQ2lzR0FRUUJnamNDQVFzeERqQU1CZ29yQmdFRUFZSTNBZ0VWTUM4R0NT
cUdTSWIzRFFFSkJERWlCQ0RScXpQTw0KIyBpVmxNcnU0NExFbWFqSm5lMDZwN0pEOGVkdE5iYURp
UVJTSUdyekEwQmdvckJnRUVBWUkzQWdFTU1TWXdKS0FpDQojIGdTQk5lVU5wZEdrZ1NHOTBaV3dn
S0dsdUxXaHZkWE5sSUhOdlpuUjNZWEpsS1RBTkJna3Foa2lHOXcwQkFRRUYNCiMgQUFTQ0FZQytj
VEQzRmZ6NkZPdGlnb1hrRnV1SURIUVl2VWdvK1BtaUhwSlhqZjBjS016ZlBMRXR4UE9jckNjbA0K
IyBoRUVLSzNoYy9hVmlFekR1WEc2SWRRbEYxVHpVSnYzSE4vWjFsaTlBYVNLRVJvbjFtWEZSVjM4
THhOYkN5L3NaDQojIEFhZXZhZ3RXNzEwZEEzY09rM2NHMVg4WDBGZURCSmFiZ0crY2pFK1FIQTNL
UFpXMmZ2RDdkUmd6OGtKM0p5SUkNCiMgMGRUd2UxMnRlaVJDekQySG8xNmM4dGxrT251U0JWYzQ4
bXIwQnhqNjgzTE1qZE9WckV0SXM4Ukc0clJhZlZqOQ0KIyBIVk83MXhoR1RLc1dZYjEra1BmWmFV
TnNQSHVWYkJva0g5U3puYlR4ZEF2cjVjeVI0Sm44ZmdqcUhQazJ5QWhYDQojIEMwVGRvSElFU3lj
emJWdGhzMkwyR3RKdnVNb1BJZTlXbjlnUngyTVZVMzIyWkRHYVM5WjMra3VhYnhVUlQ2dlENCiMg
Wlpic1kzRUNnVDV2ZDJ6WE9ZSWYwZk9nMXhKUVIxbkY2ZDZicFNObHNqbDdKTmRCczU4bzVnVXZz
SnM3eXRFcw0KIyBnK0E4Y3F4Y2pUUWQxNjlkbTlTenBEbjI0bEc1YzcvQlhGSlVLbEdyMnhETmJq
REd4SlpwajRRaWxGblBFQk55DQojIGNvNS9RZVNoZ2hlQk1JSVhmUVlLS3dZQkJBR0NOd01EQVRH
Q0YyMHdnaGRwQmdrcWhraUc5dzBCQndLZ2doZGENCiMgTUlJWFZnSUJBekVQTUEwR0NXQ0dTQUZs
QXdRQ0FRVUFNSUdCQmdzcWhraUc5dzBCQ1JBQkJLQnlCSEF3YmdJQg0KIyBBUVlKWUlaSUFZYjli
QWNCTURFd0RRWUpZSVpJQVdVREJBSUJCUUFFSUFDWFhOYmFPYzM4aUpOd0IzeXRtYWR1DQojIDQ2
K3ZVQzBSTWJuekN3NkZ5YjN1QWhCcS85UXhYTnYxQWF1WlNnYTJOQnVPR0E4eU1ESTJNVEl5T1RB
Mk16VXcNCiMgT1ZvQ0NDQ2NsMEdjTlFVN29JSVRPakNDQnUwd2dnVFZvQU1DQVFJQ0VBaFAzRE5Q
ZmtWTzI4TVBqL21TR0RVdw0KIyBEUVlKS29aSWh2Y05BUUVMQlFBd2FURUxNQWtHQTFVRUJoTUNW
Vk14RnpBVkJnTlZCQW9URGtScFoybERaWEowDQojIExDQkpibU11TVVFd1B3WURWUVFERXpoRWFX
ZHBRMlZ5ZENCVWNuVnpkR1ZrSUVjMElGUnBiV1ZUZEdGdGNHbHUNCiMgWnlCU1UwRTBNRGsySUZO
SVFUSTFOaUF5TURJMUlFTkJNVEFlRncweU5qQTRNRFV3TURBd01EQmFGdzB6TnpFeA0KIyBNRFF5
TXpVNU5UbGFNR014Q3pBSkJnTlZCQVlUQWxWVE1SY3dGUVlEVlFRS0V3NUVhV2RwUTJWeWRDd2dT
VzVqDQojIExqRTdNRGtHQTFVRUF4TXlSR2xuYVVObGNuUWdVMGhCTWpVMklGSlRRVFF3T1RZZ1ZH
bHRaWE4wWVcxd0lGSmwNCiMgYzNCdmJtUmxjaUF5TURJMklERXdnZ0lpTUEwR0NTcUdTSWIzRFFF
QkFRVUFBNElDRHdBd2dnSUtBb0lDQVFDMg0KIyBlNmJ5eWY3TlN2alVtMHhscy8wNHhqRDRmQWtP
a2JuR1FpNytXcHg4MWlZeGZ6VmlheFNJY3R1SDNLU2w1WUVZDQojIHBNdUZnR3NBMzFOMkQ5QVRN
YmZaZHc1dWFBaHVXZXZRS2hEZFpJQjRObnFjZnBmcFdRWEppUW5EZEFFbEVUQysNCiMgYmhTRXZO
TEdiQThEdHdVcEZNUTR5eVlRU1Bxb21UOTJvc1FBdjZoQmk0N0FUWlM2SmZWV2U2WHhoRjRqSloz
aQ0KIyBTQXVmMkNyb3MxY3pSU21XUkhxTXY5QWZHWnZwOHlnWUVsaHVkcFFqdGNQcHdvT2w2UXJa
SlV5VjNpSU52TjRjDQojIE8wNXByR1YwZmtqRzQyNnhEcjJkM3o5bGNTSUhrZHZHUGRHVXJYZHhm
VmJnT1VWY3AyLzhJU0V6d0tQVysrV2ENCiMgK0UydWpJOTFFWnR1a0dXREoveFoyN2szb0hLRVhC
UkdmUlRxak9VK2pFM2JhLzUrK0pTRS83b05IbmpzNW1law0KIyBFeFlOOTZMVi9teFViQ0tKYjhw
Qk5ZNHIzdUQ3aEVtay9NODFYaFZnd0RBN2FNellDM0xaQmc5V1k1Qk1tYlNhDQojIHk1ZWNtdEp1
WGFCLzBuS1dtUW1WWmVxVFZEZ3NtekhQNU1RdWhBSmtpV051QzlNbUNnOVRaSFhiSjIveUxWU28N
CiMgdjlwMTZVRFRMdFQwK2FhMXZONzFmSGV1MXFNTGxMTkIzV09CL0FEQ3hyM1MvMWh4STkyWjZq
S2dFRUQvYnR3SQ0KIyB2YmZ1WGtOTmhnOE10RGc0M2M0dE1aYWU5RnZxTU90LzlQdm1BeEY5VE5J
c0lGQjhHNnliMzZaSlpHVUw4Ti9wDQojIEw5NzFEeUxYY0s2SE01UFluSDVYK2VWdGN6aENnSENW
UUNGNlhEQWxQUUlEQVFBQm80SUJsVENDQVpFd0RBWUQNCiMgVlIwVEFRSC9CQUl3QURBZEJnTlZI
UTRFRmdRVUZNbGppakF1MUVyN2JwVHo1dU5BZnZYc3plSXdId1lEVlIwag0KIyBCQmd3Rm9BVTcy
OVRTdW5rQm54Nnl1S1FWdll2MUVuc3kwNHdEZ1lEVlIwUEFRSC9CQVFEQWdlQU1CWUdBMVVkDQoj
IEpRRUIvd1FNTUFvR0NDc0dBUVVGQndNSU1JR1ZCZ2dyQmdFRkJRY0JBUVNCaURDQmhUQWtCZ2dy
QmdFRkJRY3cNCiMgQVlZWWFIUjBjRG92TDI5amMzQXVaR2xuYVdObGNuUXVZMjl0TUYwR0NDc0dB
UVVGQnpBQ2hsRm9kSFJ3T2k4dg0KIyBZMkZqWlhKMGN5NWthV2RwWTJWeWRDNWpiMjB2UkdsbmFV
TmxjblJVY25WemRHVmtSelJVYVcxbFUzUmhiWEJwDQojIGJtZFNVMEUwTURrMlUwaEJNalUyTWpB
eU5VTkJNUzVqY25Rd1h3WURWUjBmQkZnd1ZqQlVvRktnVUlaT2FIUjANCiMgY0RvdkwyTnliRE11
WkdsbmFXTmxjblF1WTI5dEwwUnBaMmxEWlhKMFZISjFjM1JsWkVjMFZHbHRaVk4wWVcxdw0KIyBh
VzVuVWxOQk5EQTVObE5JUVRJMU5qSXdNalZEUVRFdVkzSnNNQ0FHQTFVZElBUVpNQmN3Q0FZR1o0
RU1BUVFDDQojIE1Bc0dDV0NHU0FHRy9Xd0hBVEFOQmdrcWhraUc5dzBCQVFzRkFBT0NBZ0VBamNV
NllSNmRVZ3JmbWF3SmdINTkNCiMgS0VDeGE5Smk4c0VpMmcxMENCRGFNaXFzYXhXeVc1Y3dsVC82
WkY1c0Z6bmF6cVZzb0M4NVU5ZHFMT1lxUXdzdA0KIyArVVFRb05sREhnS1JMYTN4b2MrT1JlRnJl
RmhuVFhTRzBWcmQyRTJDWnFVZm0rNWErSGUxTUovaCt0Tkx1QSswDQojIFp6aG4vRm8rRkRZQUhX
Wkh4NFI3OVpzZlJGWWU5VWlYcFhCRGY2RGtVbzE4M1kzOE5ZbVIvWGZEWWY3WVorb1INCiMgOXQz
ZmxiRHdLK2hnR01zMGdOTnAxdzlaMkN5T3lJNW9yL3NTd29tQXVOUTBoV0M5eG9VNHN0RDhhV3NE
N1JrYw0KIyBtZ1ZSczZ2bElrM3pQS1EreWxjaGVXa01saitDb1ZSbEZFNTVwdjBaV0NhRnQwNGx3
UC9yZEdIRTlxRVZRWnR5DQojIFJFNDJveDdvTmdDL3IrWTRiU2xaM2R3OUsyeDF4THR1NlBrUEtl
TEJGanpLaWd3ZnFtM0htK2svK2xuTUU4RjUNCiMga1BaVGdpeTJITEVIa2xwcnlxczZRSG5QWHJS
TmVJemtBTXl5bG5STjhQMHdtaXJTMFdrVSt5d3BFV0ZaNFFOZw0KIyArOXhTNDN0VHVXOXgwZVho
N05EYzFQL3NWK3pXeEhYS0g4dEZ0MW5jSGRWenFyWmFZUHlZTUxTbjJUT1hhanZlDQojIEpXMUwz
am9pUVNQc1dSR3hrYkREVzE1akVSRkU0THZqbkd1Mk85ekQxbkxKU01kbFlaRWlrbDR3MncrcTRJ
Ti8NCiMgUitUSWUwSDRuZ0NJMW1vSkNUYmV2R0g0cHVuSXhNMVVvaTBubVgzWksrWGJSVDAxdW93
RTVWaVhXSG5nMFJncw0KIyBtclgvRWRZVW84MHIzVGZNbGtEMC9ZTXdnZ2EwTUlJRW5LQURBZ0VD
QWhBTng2eFhCZjhobVM1QVF5SU1Pa21HDQojIE1BMEdDU3FHU0liM0RRRUJDd1VBTUdJeEN6QUpC
Z05WQkFZVEFsVlRNUlV3RXdZRFZRUUtFd3hFYVdkcFEyVnkNCiMgZENCSmJtTXhHVEFYQmdOVkJB
c1RFSGQzZHk1a2FXZHBZMlZ5ZEM1amIyMHhJVEFmQmdOVkJBTVRHRVJwWjJsRA0KIyBaWEowSUZS
eWRYTjBaV1FnVW05dmRDQkhOREFlRncweU5UQTFNRGN3TURBd01EQmFGdzB6T0RBeE1UUXlNelU1
DQojIE5UbGFNR2t4Q3pBSkJnTlZCQVlUQWxWVE1SY3dGUVlEVlFRS0V3NUVhV2RwUTJWeWRDd2dT
VzVqTGpGQk1EOEcNCiMgQTFVRUF4TTRSR2xuYVVObGNuUWdWSEoxYzNSbFpDQkhOQ0JVYVcxbFUz
UmhiWEJwYm1jZ1VsTkJOREE1TmlCVA0KIyBTRUV5TlRZZ01qQXlOU0JEUVRFd2dnSWlNQTBHQ1Nx
R1NJYjNEUUVCQVFVQUE0SUNEd0F3Z2dJS0FvSUNBUUMwDQojIGVESFRDcGhCY3I0OFJzQWNySFhi
bzBab2RMUlJGNTFOclkwTmxMV1psb01zVk8xRGFoR1BOUmN5YkVLcStSdXcNCiMgT25QaG9mNnB2
RjR1R2p3anFOamZFdlVpNnd1aW01YmFwKzBsZ2xvTTJ6WDRrZnRuNUIxSXBZelRxcHlGUS80Qg0K
IyB0MG1BeEFIZUhZTm5ReHFYbVJpbnZ1Tmd4VkJkSmtmNzdTMnVQb0NqN0dIOEJMdXhCRzVBdmZ0
QmRzT0VDUzFVDQojIGt4QnZNZ0VkZ2tGaUROWWlPVHg0T3RpRmNNU2txVHRGMmhmUXozelFTa3Uy
V3MzSWZEUmViNmUzbW1kZ2xUY2ENCiMgYXJwczB3alVqc1p2a2dGa3JpSzl0VUtKbS9zODBGaW9j
U2sxVllMWmxEd0Z0K2NWRkJVUkpnNnpNVWpaYS96Yg0KIyBDY2xGODNiUlZGTGVHa3VBaEhpR1BN
dlNHbWhnYVR6VnloWW40cDArOHk5b0hSYVFUL2FvZkVuUzV4THJmeG5HDQojIHBUWGlVT2VTTHNK
eWdvTFBwNjZia0RYMVpsQWVTcFFsOTJRT01lUnh5a3ZxNmdieWxzWFFza0JCQm5HeTN0Vy8NCiMg
QU1PTUNaSVZOU2F6N0JYOFZ0WUdxTHQ5TW1lT3JlR1BSZHRCeDN5R09QK3J4M3JLV0RFSmxJcUxY
dkpXblkwdg0KIyA1eWRQcE9qTDZzMzZjend6c3VjdW9LczdZay9laGIvL1d4KzVrTXFJTVJ2VUJE
eDZ6MWV2Kzdwc05PZGdKTW9pDQojIHdPclVHMlpkU29RYlUyck1rcExpUTZiR1JpblpiSTRPTHU5
Qk1JRm0xVVVsOVZuZVBzNkJhYWVFV3ZqSlNqTm0NCiMgMnFBK3NkRlVlRVkwcVZqUEtPV3VnL0c2
WDV1QWl5bk03QnUyYXlCalV3SURBUUFCbzRJQlhUQ0NBVmt3RWdZRA0KIyBWUjBUQVFIL0JBZ3dC
Z0VCL3dJQkFEQWRCZ05WSFE0RUZnUVU3MjlUU3Vua0JueDZ5dUtRVnZZdjFFbnN5MDR3DQojIEh3
WURWUjBqQkJnd0ZvQVU3TmZqZ3RKeFhXUk0zeTVuUCtlNm1LNGNEMDh3RGdZRFZSMFBBUUgvQkFR
REFnR0cNCiMgTUJNR0ExVWRKUVFNTUFvR0NDc0dBUVVGQndNSU1IY0dDQ3NHQVFVRkJ3RUJCR3N3
YVRBa0JnZ3JCZ0VGQlFjdw0KIyBBWVlZYUhSMGNEb3ZMMjlqYzNBdVpHbG5hV05sY25RdVkyOXRN
RUVHQ0NzR0FRVUZCekFDaGpWb2RIUndPaTh2DQojIFkyRmpaWEowY3k1a2FXZHBZMlZ5ZEM1amIy
MHZSR2xuYVVObGNuUlVjblZ6ZEdWa1VtOXZkRWMwTG1OeWREQkQNCiMgQmdOVkhSOEVQREE2TURp
Z05xQTBoakpvZEhSd09pOHZZM0pzTXk1a2FXZHBZMlZ5ZEM1amIyMHZSR2xuYVVObA0KIyBjblJV
Y25WemRHVmtVbTl2ZEVjMExtTnliREFnQmdOVkhTQUVHVEFYTUFnR0JtZUJEQUVFQWpBTEJnbGdo
a2dCDQojIGh2MXNCd0V3RFFZSktvWklodmNOQVFFTEJRQURnZ0lCQUJmTyt4YUFIUDRIUFJGMmNU
Qzl2Z3ZJdFRTbWY4M1ENCiMgaDhXSUdqQi9UOE9iWEFaejhPanVoVXhqYWFGZGxlTU0wbEJyeVBU
UU0ycUVKUGUzNnp3YlNJL21TODNhZnNsMw0KIyBZVGorSVFoUUU3alUva1hqanl0SmdubjBodnJW
NmhxV0dkM3JMQVV0NnZKeTlsTURQalRMeExnWGY5cjVuV01RDQojIHdyOE15YjlyRVZLQ2hIeWZw
emVlNWtIMEY4SEFCQmdyMFVkcWlyWjdib3dlOVZqMkFJTUQ4bGl5cnVrWjJpQS8NCiMgd2RHMnRo
OXkxSXNBMFFGOGRUWHF2Y25UbXBmZVFoMzVrNXpPQ1BtU05xMVVINDEwQU5Wa280MytDZG11NHk4
MQ0KIyBoamFqVi9neGRFa014MU5LVTR1SFFjS2ZaeEF2QkFLcU1WdXF0ZTY5TTlKNkE0N092Z1Jh
UHMrMnlrZ2NHVjAwDQojIFRZcjJMcjN0eTlxSWlqYW5yVVIzYW56RXdsdnpaaWl5ZlRQakxibkZS
c2pzWWczOU9sVjhjaXBEb3E3K3FOTmoNCiMgcUZ6ZUd4Y3l0TDVUVExMNFphb0JkcWJoT2haM1pS
RFVwaFB2U1JtTVRoaTB2dzl2T0RSelc2QXhuSmxsMzhGMA0KIyBjdUpHN3VFQllUcHRNU2JoZGhH
UURwT1hncElVc1dUamQ2eHBSNm9hUWYvREpiZzNzNktDTFBBbFo2NlJ6SWc5DQojIHNDK05KcHVk
L3Y0KzdSV3NXQ2lLaTlFT0xMSGZNUjJaeUovK3hoQ3g5eUhieHRsNVRQYXUxai8xTUlEcE1QeDAN
CiMgTGNrVGV0aVN1RXRRdkxzTnozUWJwN3dHV3FiSWlPV0NuYjVXcXhMMy9CQVB2SVhLVWpQU3h5
WnNxOFdoYmFNMg0KIyB0c3pXa1BaUHViZGNNSUlGalRDQ0JIV2dBd0lCQWdJUURwc1lqdm5RTGVm
djIxRGlDRUFZV2pBTkJna3Foa2lHDQojIDl3MEJBUXdGQURCbE1Rc3dDUVlEVlFRR0V3SlZVekVW
TUJNR0ExVUVDaE1NUkdsbmFVTmxjblFnU1c1ak1Sa3cNCiMgRndZRFZRUUxFeEIzZDNjdVpHbG5h
V05sY25RdVkyOXRNU1F3SWdZRFZRUURFeHRFYVdkcFEyVnlkQ0JCYzNOMQ0KIyBjbVZrSUVsRUlG
SnZiM1FnUTBFd0hoY05Nakl3T0RBeE1EQXdNREF3V2hjTk16RXhNVEE1TWpNMU9UVTVXakJpDQoj
IE1Rc3dDUVlEVlFRR0V3SlZVekVWTUJNR0ExVUVDaE1NUkdsbmFVTmxjblFnU1c1ak1Sa3dGd1lE
VlFRTEV4QjMNCiMgZDNjdVpHbG5hV05sY25RdVkyOXRNU0V3SHdZRFZRUURFeGhFYVdkcFEyVnlk
Q0JVY25WemRHVmtJRkp2YjNRZw0KIyBSelF3Z2dJaU1BMEdDU3FHU0liM0RRRUJBUVVBQTRJQ0R3
QXdnZ0lLQW9JQ0FRQy81cEJ6YU42NzVGMUtQREFpDQojIE1Ha3o3TUtuSlM3SklUM3lpdGhad3VF
cHB6MVlxM2FhemE1N0c0UU54REFmOHh1a09CYnJWc2FYYlIycnNubnkNCiMgeWhIUzVGL1dCVHhT
RDFJZnhwNFZwWDYrbjZsWEZsbFZjcTlvazNEQ3NycDFtV3B6TXBUUkVFUVFMdCtDOHdlRQ0KIyA1
blE3YlhIaUxRd2I3aURWeVNBZFl5a3R6dXhlVHNpVCtDRmhtelRyQmNaZTdGc2F2T3ZKejgyc05F
QmZzWHBtDQojIDduZklTS2htVjFlZlZGaU9EQ3UzVDZjdzJWYnV5bnRkNDYzSlQxN2xOZWN4eTlx
VFh0eU9qNERhdHBHWVFKQjUNCiMgdzNqSHRySEV0V29ZT0FNUWpkalVONlF1QlgySTlZSStFSkZ3
cTFXQ1FUTFgyd1J6S202UkFYd2hUTlM4cmhzRA0KIyBkVjE0WnRrNk1VU2FNMEMvQ05kYVNhVEM1
cW1nWjkya0o3eWhUem0xRVZnWDl5UmNSbzlrOThGcGlIYVlkajFaDQojIFhVSjJoNG1YYVhwSThP
Q2lFaHRtbW5USzNrc2U1dzVqcnViVTc1S1NPcDQ5M0FEa1JTV0p0cHBFR1N0K3dKUzANCiMgMG1G
dDZ6UFp4ZDlMQkFETWZSeVZ3NC8zSWJLeUViZTdmL0xWakhBc1FXQ3FzV01ZUkpVYWRtSis5b0N3
Kytoaw0KIyBwalBSaVFmaHZiZm1RNlFZdUtaM0FlRVBsQXdoSGJKVUtTV0piT1VPVWxGSGRMNG1y
TFpCZGQ1NnJGK05QOG04DQojIDAwRVJFbHZsRUZEck1jWEtjaFlpQ2Q5OFRIVS9ZK3doWDhRZ1VX
dHZzYXVHaTAvQzFrVmZuU0Q4b1I3RndJK2kNCiMgc1g0S0pwbjE1R2t2bUIwdDlkbXBzaDNsR3dJ
REFRQUJvNElCT2pDQ0FUWXdEd1lEVlIwVEFRSC9CQVV3QXdFQg0KIyAvekFkQmdOVkhRNEVGZ1FV
N05mamd0SnhYV1JNM3k1blArZTZtSzRjRDA4d0h3WURWUjBqQkJnd0ZvQVVSZXVpDQojIHIvU1N5
NEl4TFZHTHA2Y2huZk50eUE4d0RnWURWUjBQQVFIL0JBUURBZ0dHTUhrR0NDc0dBUVVGQndFQkJH
MHcNCiMgYXpBa0JnZ3JCZ0VGQlFjd0FZWVlhSFIwY0RvdkwyOWpjM0F1WkdsbmFXTmxjblF1WTI5
dE1FTUdDQ3NHQVFVRg0KIyBCekFDaGpkb2RIUndPaTh2WTJGalpYSjBjeTVrYVdkcFkyVnlkQzVq
YjIwdlJHbG5hVU5sY25SQmMzTjFjbVZrDQojIFNVUlNiMjkwUTBFdVkzSjBNRVVHQTFVZEh3UStN
RHd3T3FBNG9EYUdOR2gwZEhBNkx5OWpjbXd6TG1ScFoybGoNCiMgWlhKMExtTnZiUzlFYVdkcFEy
VnlkRUZ6YzNWeVpXUkpSRkp2YjNSRFFTNWpjbXd3RVFZRFZSMGdCQW93Q0RBRw0KIyBCZ1JWSFNB
QU1BMEdDU3FHU0liM0RRRUJEQVVBQTRJQkFRQndvTDlEWEZYbk9GK2dvM1FiUGJZVzEvZS9Wd2U5
DQojIG1xeWhoeXpzaFY2cEdyc2krSWNhYVZRaTdhU0lkMjI5R2hUMEUwcDZMeTIzT08vMC80QzUr
S0gzOG5MZUpMeFMNCiMgQThoTzBDcmUraTFXei9uMDk2d3dlcHFMc2w3VXo5RkRSSnRESWV1V2Nx
Rkl0Sm5MblUrbkJnTVRkeWRFMU9kLw0KIyA2Rm1vOEw4dkM2YnA4alE4N1BjRHg0ZW8wa3hBR1RW
R2FtbFVzTGloVm83c3BOVTk2TEhjL1J6WTlIZGFYRlNNDQojIGIrK2hVRDM4ZGdsb2hKOXZ5dHNn
alRWZ0hBSUR5eUN3ckZpZ0RrQmp4Wmdpd2JKWjlWVnJ6eWVyYkhiT2J5TXQNCiMgOUg1eGFpTnJJ
djhTdUZRdEozN1lPdG53dG9lVy9WdlJYS3dZdzAyZmM3Y0JxWjlYcWw0bzRybVVNWUlEZkRDQw0K
IyBBM2dDQVFFd2ZUQnBNUXN3Q1FZRFZRUUdFd0pWVXpFWE1CVUdBMVVFQ2hNT1JHbG5hVU5sY25R
c0lFbHVZeTR4DQojIFFUQS9CZ05WQkFNVE9FUnBaMmxEWlhKMElGUnlkWE4wWldRZ1J6UWdWR2x0
WlZOMFlXMXdhVzVuSUZKVFFUUXcNCiMgT1RZZ1UwaEJNalUySURJd01qVWdRMEV4QWhBSVQ5d3pU
MzVGVHR2REQ0LzVraGcxTUEwR0NXQ0dTQUZsQXdRQw0KIyBBUVVBb0lIUk1Cb0dDU3FHU0liM0RR
RUpBekVOQmdzcWhraUc5dzBCQ1JBQkJEQWNCZ2txaGtpRzl3MEJDUVV4DQojIER4Y05Nall4TWpJ
NU1EWXpOVEE1V2pBckJnc3Foa2lHOXcwQkNSQUNEREVjTUJvd0dEQVdCQlJSMmF2YUEwbHoNCiMg
MkU5Q1pxeWtna2ptczJuRU9UQXZCZ2txaGtpRzl3MEJDUVF4SWdRZ1EvUUUzc2tXTEIyc3dwM2l4
SVJPZDhaUA0KIyAyeE1FV3BBaGVYeTNpTWdNb1hBd053WUxLb1pJaHZjTkFRa1FBaTh4S0RBbU1D
UXdJZ1FnTGFDZHAvUVRINS9uDQojIExiYkY1dW5KWldkVnJ3US9IcWRDekEwaElPRkI2L3d3RFFZ
SktvWklodmNOQVFFQkJRQUVnZ0lBZTNYb05VT3kNCiMgaHBVQmlSRVhQQVBnZmtsYS9tdmY0RDdn
VUFkTGJhT3BPVjROcTlxTVFuaGpUeSttWjVEL3p6NHpjTEI3TUxPYg0KIyB0bXpTVThZOVlIZEZN
OWJBdFphaDNuYUJaVUgrbmVqWTE4QnFDQXRLQW5PNkkrdURQdGVneW9qYy9jTEpVaUVjDQojIDE3
SldLRTIzdHMrNXFLUHIyV1ZJcGo2cmFpRVMvSnowb3RaM3lPZWJyQStnUndwMVllbldEVG8vaUkr
NWZyWUcNCiMgUURIcFJidVRQVG9ENm9xbEVrQjZYTzhzRHdTRlBZWEtoK09JVTVKU1NnMnY3elRS
WUJ5UkIzY1dDR2R2UzIzcA0KIyArQ2JVUVdzbGt2cXFsbGlsa1BsMmdzSklzSjJISmNQVStpZXE2
Tk55dklCelBVZ1NVQnZsSlhtY2JLMW92SlhBDQojIGJ0SVJLNGsyanhDVUZCZ3dNK2xqVEIwcVQz
MEd4TWJyZzFTZC9wOENoT0pab2tMVk51VmkrWExmU3FaTUlpVVINCiMgT2FpKzhMUmxySGxXVjJp
cm9PQ004a1E5ckRCTUEyUVUvdkxXTlhUaGRhZHB0U0pacnNSbjFtWURKL3VpZWZseA0KIyBSQUd4
OVE1Z2lXODdvcGtkN1FCOUhvTnZYZ0dnK2NrL3NiT2Ura01qNnBZay84K2hSVS9wcG5KZUs3RTVa
aFJqDQojIG5aeUVCelBjbGxlanlzdXZRdk8rakNta0tna3lrTERIa21meUluM3J1emNINnQwU2Rn
aGJIMi9EU1EyK1NBaDANCiMgOEVRSmoyN3o4R012MGxaUk1oaTk1NlljWGh5K0hQNGsycGZrdWtp
UDNncmNqeDJ4bWNST2p6OUk2MUt3Ky93Sw0KIyBmU012Ryt5YkhLVHBWVENMRDVucEIyQ3VpaEs2
UHZKYXFFTT0NCiMgU0lHICMgRW5kIHNpZ25hdHVyZSBibG9jaw0K
'@
$bundledSyncBytes = [Convert]::FromBase64String(($bundledSyncBase64 -replace '\s', ''))
$sha = [System.Security.Cryptography.SHA256]::Create()
$actualSha256 = ([BitConverter]::ToString($sha.ComputeHash($bundledSyncBytes))).Replace('-', '')
$sha.Dispose()
if ($actualSha256 -ne $bundledSyncSha256) { throw 'Bundled sync script is corrupted. Aborting.' }

$SourceSyncScript = Join-Path $env:TEMP ('MyCiti-Integrated-PMS-Sync-' + [guid]::NewGuid().ToString('N') + '.ps1')
[System.IO.File]::WriteAllBytes($SourceSyncScript, $bundledSyncBytes)
$srcSig = Get-AuthenticodeSignature -LiteralPath $SourceSyncScript
if ($srcSig.Status -ne 'Valid' -or $srcSig.SignerCertificate.Thumbprint -ne 'E9184996D5228DD9EFB8B0B921B9F7E173C0941D') {
    Remove-Item -LiteralPath $SourceSyncScript -Force -ErrorAction SilentlyContinue
    throw "Bundled sync script signature is not valid ($($srcSig.Status)). Aborting."
}

# Snapshot rollback state before touching live files (M078, M079)
$rollbackScript = $null
$policySnapshot = $null
$replacedScript = $false

try {
    # Step 1: Back up current script (skipping identical replacement, capping backups to MaxBackups) and install new signed script
    Write-Output "[1/4] Updating live eZee sync script in $InstallDir ..."
    if (-not (Test-Path -LiteralPath $InstallDir)) {
        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    }

    $skipCopy = $false
    if (Test-Path -LiteralPath $targetSyncScript) {
        $existingHash = (Get-FileHash -LiteralPath $targetSyncScript -Algorithm SHA256).Hash.ToUpperInvariant()
        if ($existingHash -eq $bundledSyncSha256) {
            Write-Output "      Installed script already matches bundled SHA-256 ($bundledSyncSha256); skipping redundant backup."
            $skipCopy = $true
        } else {
            $backup = Join-Path $InstallDir ('MyCiti-Integrated-PMS-Sync.backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.ps1')
            Copy-Item -LiteralPath $targetSyncScript -Destination $backup -Force
            $rollbackScript = $backup
            Write-Output "      Previous script backed up to $backup"
            # M282: Retain only the newest MaxBackups backup files
            $allBackups = @(Get-ChildItem -LiteralPath $InstallDir -Filter 'MyCiti-Integrated-PMS-Sync.backup-*.ps1' -File | Sort-Object LastWriteTime -Descending)
            if ($allBackups.Count -gt $MaxBackups) {
                $allBackups | Select-Object -Skip $MaxBackups | Remove-Item -Force -ErrorAction SilentlyContinue
            }
        }
    }

    if (-not $skipCopy) {
        Move-Item -LiteralPath $SourceSyncScript -Destination $targetSyncScript -Force
        $replacedScript = $true
    } else {
        Remove-Item -LiteralPath $SourceSyncScript -Force -ErrorAction SilentlyContinue
    }
    $dstSig = Get-AuthenticodeSignature -LiteralPath $targetSyncScript
    if ($dstSig.Status -ne 'Valid' -or $dstSig.SignerCertificate.Thumbprint -ne 'E9184996D5228DD9EFB8B0B921B9F7E173C0941D') {
        throw "Installed script signature verification failed ($($dstSig.Status))."
    }
    Write-Output ("      Installed script signature: {0} ({1})" -f $dstSig.Status, $dstSig.SignerCertificate.Thumbprint)
    Write-Output "      Existing config kept: $configPath"

    # M213: Revalidate tight NTFS ACLs across install directory, script, and config
    Set-InstallDirectoryAcl -DirectoryPath $InstallDir -ScriptPath $targetSyncScript -ConfigPath $configPath -TaskAccount $TaskUser

    # Step 2: Check & set DisableDomainCreds = 0 (M082)
    $policySnapshot = Set-DisableDomainCredsPolicy

    # Step 3: Grant & verify SeBatchLogonRight to the exact task account via secedit (M210, M211, M281)
    Write-Output "[3/4] Granting and verifying SeBatchLogonRight for $TaskUser ($targetSid) via secedit ..."
    Grant-SeBatchLogonRight -AccountName $TaskUser -SidValue $targetSid

    # Step 4: Keep/repair existing task or atomically re-register with -Force (NO pre-unregister) (M078, M081)
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File `"$targetSyncScript`"" -WorkingDirectory $InstallDir
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
    $bootTrigger = New-ScheduledTaskTrigger -AtStartup
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 4)

    if ($existing -and -not $TaskPassword) {
        if ($taskIssues.Count -gt 0) {
            Write-Output "[4/4] Repairing drifted scheduled task '$TaskName' settings/triggers in place ..."
            try {
                Set-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($trigger, $bootTrigger) -Settings $settings | Out-Null
                Enable-ScheduledTask -TaskName $TaskName | Out-Null
            } catch {
                throw ("Failed to repair scheduled task '$TaskName' without -TaskPassword (" + $_.Exception.Message + "). Re-run with -TaskPassword to re-register.")
            }
            $recheck = Test-ScheduledTaskDefinition -Task (Get-ScheduledTask -TaskName $TaskName) -ExpectedScriptPath $targetSyncScript
            if ($recheck.Count -gt 0) {
                throw ("Scheduled task still has issues after repair: " + ($recheck -join '; ') + ". Re-run with -TaskPassword.")
            }
        } else {
            Write-Output "[4/4] Keeping validated scheduled task '$TaskName' (LogonType=Password, enabled, every 5 minutes + startup) ..."
        }
    } else {
        Write-Output "[4/4] Registering scheduled task '$TaskName' (every 5 minutes, LogonType=Password) ..."
        $taskBstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($TaskPassword)
        try {
            $plainTaskPassword = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($taskBstr)
            Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($trigger, $bootTrigger) -Settings $settings -User $TaskUser -Password $plainTaskPassword -RunLevel Limited -Description 'MyCiti MyOA read-only eZee PMS_NextGen sync (every 5 minutes, LogonType Password).' -Force | Out-Null
        } finally {
            if ($taskBstr -ne [IntPtr]::Zero) { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($taskBstr) }
        }
    }

    # ==================== POST-UPDATE VERIFICATION (M083, M286) ====================
    # Let an in-flight run or 1-minute Hotel IP tick finish so the verification run is not dropped by MultipleInstances IgnoreNew.
    $forceFlag = Join-Path $InstallDir 'force-full-sync.flag'
    $idleBy = (Get-Date).AddSeconds(250)
    while ((Get-Date) -lt $idleBy -and [string](Get-ScheduledTask -TaskName $TaskName).State -eq 'Running') { Start-Sleep -Seconds 2 }
    $preInfo = Get-ScheduledTaskInfo -TaskName $TaskName
    $prevRunTime = $preInfo.LastRunTime
    $prevLogLen = if (Test-Path -LiteralPath $logPath) { (Get-Item -LiteralPath $logPath).Length } else { 0 }
    $verifyStart = Get-Date

    Write-Output "[Update-MyOA-EzeeSync] Triggering verification run (timeout ${VerifyTimeoutSec}s) ..."
    Set-Content -LiteralPath $forceFlag -Value '1' -Encoding ASCII
    Start-ScheduledTask -TaskName $TaskName
    $deadline = (Get-Date).AddSeconds($VerifyTimeoutSec)
    $startedNew = $false
    do {
        Start-Sleep -Seconds 3
        $curTask = Get-ScheduledTask -TaskName $TaskName
        $curInfo = Get-ScheduledTaskInfo -TaskName $TaskName
        if ($curInfo.LastRunTime -gt $prevRunTime) { $startedNew = $true }
        $done = $startedNew -and ([string]$curTask.State -ne 'Running')
    } while (-not $done -and (Get-Date) -lt $deadline)

    $info = Get-ScheduledTaskInfo -TaskName $TaskName
    $verifyTask = Get-ScheduledTask -TaskName $TaskName
    Write-Output ("[Update-MyOA-EzeeSync] Task '{0}' State={1} LogonType={2} LastRun={3} LastResult={4}" -f $verifyTask.TaskName, $verifyTask.State, $verifyTask.Principal.LogonType, $info.LastRunTime, $info.LastTaskResult)
    Write-Output ("[Update-MyOA-EzeeSync] Action: {0} {1}" -f $verifyTask.Actions[0].Execute, $verifyTask.Actions[0].Arguments)

    $tailLines = @()
    if (Test-Path -LiteralPath $logPath) {
        $tailLines = @(Get-Content -LiteralPath $logPath -Tail 5)
        Write-Output '[Update-MyOA-EzeeSync] Latest sync.log lines:'
        $tailLines | ForEach-Object { Write-Output ("  " + $_) }
    }

    if (-not $startedNew -or [string]$verifyTask.State -eq 'Running') {
        throw "Verification run did not complete within ${VerifyTimeoutSec}s (State=$($verifyTask.State), LastRun=$($info.LastRunTime), PrevRun=$prevRunTime)."
    }
    if ([int]$info.LastTaskResult -ne 0) {
        throw "Verification run failed with LastTaskResult=$($info.LastTaskResult)."
    }
    $curLogLen = if (Test-Path -LiteralPath $logPath) { (Get-Item -LiteralPath $logPath).Length } else { 0 }
    $lastLine = if ($tailLines.Count -gt 0) { [string]$tailLines[$tailLines.Count - 1] } else { '' }
    $freshLogOk = ($curLogLen -ne $prevLogLen -or ((Test-Path -LiteralPath $logPath) -and (Get-Item -LiteralPath $logPath).LastWriteTime -ge $verifyStart.AddSeconds(-2)))
    $lineLooksOk = ($lastLine -match '(Batch=|No changes detected; skipped upload)') -and ($lastLine -notmatch '\[ERROR\]')
    if (-not $freshLogOk -or -not $lineLooksOk) {
        throw "Verification run did not produce a fresh success/no-change sync.log record (LastLine='$lastLine')."
    }
    Write-Output '[Update-MyOA-EzeeSync] Verification PASSED.'

    # Add the 1-minute Hotel IP tick only after the new script is verified. The 5-minute PMS cadence is unchanged.
    try {
        $ipTask = Get-ScheduledTask -TaskName $TaskName
        $ipTriggers = @($ipTask.Triggers)
        $has1Min = $false
        foreach ($t in $ipTriggers) {
            if ($t.PSObject.Properties['Repetition'] -and $t.Repetition -and $t.Repetition.Interval -eq 'PT1M') { $has1Min = $true }
        }
        if (-not $has1Min) {
            $ipTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
            $nextTriggers = @($ipTriggers) + @($ipTrigger)
            if ($TaskPassword) {
                $ipTaskBstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($TaskPassword)
                try {
                    Set-ScheduledTask -TaskName $TaskName -Trigger $nextTriggers -User $TaskUser -Password ([System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($ipTaskBstr)) | Out-Null
                } finally {
                    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ipTaskBstr)
                }
            } else {
                Set-ScheduledTask -TaskName $TaskName -Trigger $nextTriggers | Out-Null
            }
        }
        Write-Output '[Update-MyOA-EzeeSync] Hotel IP check enabled every 1 minute; full PMS sync stays every 5 minutes.'
    } catch {
        Write-Warning ('[Update-MyOA-EzeeSync] Could not add the 1-minute Hotel IP tick (' + $_.Exception.Message + '). Hotel IP will sync every 5 minutes; re-run with -TaskPassword to enable 1-minute checks.')
    }
} catch {
    Write-Warning ("[Update-MyOA-EzeeSync] Update/verification failed: " + $_.Exception.Message + " -- rolling back ...")
    try {
        $staleFlag = Join-Path $InstallDir 'force-full-sync.flag'
        if (Test-Path -LiteralPath $staleFlag) { Remove-Item -LiteralPath $staleFlag -Force -ErrorAction SilentlyContinue }
        if ($replacedScript -and $rollbackScript -and (Test-Path -LiteralPath $rollbackScript)) {
            Copy-Item -LiteralPath $rollbackScript -Destination $targetSyncScript -Force
            Set-InstallDirectoryAcl -DirectoryPath $InstallDir -ScriptPath $targetSyncScript -ConfigPath $configPath -TaskAccount $TaskUser
            Write-Warning "[Update-MyOA-EzeeSync] Restored previous script from $rollbackScript"
        }
        Restore-DisableDomainCredsPolicy -PolicySnapshot $policySnapshot
    } catch {
        Write-Warning ("Rollback encountered an error: " + $_.Exception.Message)
    }
    throw
} finally {
    if (Test-Path -LiteralPath $SourceSyncScript) { Remove-Item -LiteralPath $SourceSyncScript -Force -ErrorAction SilentlyContinue }
}

# SIG # Begin signature block
# MIIkqAYJKoZIhvcNAQcCoIIkmTCCJJUCAQExDzANBglghkgBZQMEAgEFADB5Bgor
# BgEEAYI3AgEEoGswaTA0BgorBgEEAYI3AgEeMCYCAwEAAAQQH8w7YFlLCE63JNLG
# KX7zUQIBAAIBAAIBAAIBAAIBADAxMA0GCWCGSAFlAwQCAQUABCAOzGhZO+D3Xcm2
# TRkR7I7mSNWU9Xp5BDmTCGraXDZgDaCCCYwwggTCMIIDKqADAgECAhQD+bIdWNdz
# oRLR2vaCMGUZI/Q+6TANBgkqhkiG9w0BAQsFADBnMQswCQYDVQQGEwJNWTEiMCAG
# A1UECgwZTXlDaXRpIEhvdGVsIEt1YWxhIEx1bXB1cjELMAkGA1UECwwCSVQxJzAl
# BgNVBAMMHk15Q2l0aSBIb3RlbCBDb2RlIFNpZ25pbmcgUm9vdDAeFw0yNjEyMDIx
# MDQ4NTBaFw0yOTEyMDExMDQ4NTBaMFUxCzAJBgNVBAYTAk1ZMSIwIAYDVQQKDBlN
# eUNpdGkgSG90ZWwgS3VhbGEgTHVtcHVyMQswCQYDVQQLDAJJVDEVMBMGA1UEAwwM
# TXlDaXRpIEhvdGVsMIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAxOoL
# NEXUMxjeuNkafoXg4LuYzZmiOzo41YL8yzZh6axPJ/k9/52P7+jdfkWthopN7Acx
# IfZBYsMGdmnqYAawZ+BjlNIHYylQGnYyaNF0A8b2GH7p3hSeZNNfKqQqIInOAjcW
# 0HlNEYdnkQ9IC31ngTYzyxZTaPN3NyruWM6O2tdaqnuYxUMFgLlHTosMGGcBSBbY
# C0pJ2T9ewCxg1KsRUduUBIOOdIj0W/tEF4SNJogtxUdVMOldUmu+czza81mVp+tY
# lqN+vQAxSYD9FxEsMUBE6kmPzw6VGsO+hFKcPCorIqHSz6nsIWpuDjDvZeYuPbs+
# SbhaZ+DTPnbNhzN9W2oMODFnOb8xd0rqpojBhgZj81m7cW2BXW6up3WLIxm7Nw8T
# zgtFm9F+VpqTFl3Ffn1hZH6i2FW0Ew6bSwb/DYWt8NK83UBikhOnwd8/fGeDAQsr
# l7U3XFDV7LYdlBqIQ/SudzGYN2KTBQ9/hujqYGpT5EkN2fwFdUTfqXGafec3AgMB
# AAGjeDB2MAwGA1UdEwEB/wQCMAAwDgYDVR0PAQH/BAQDAgeAMBYGA1UdJQEB/wQM
# MAoGCCsGAQUFBwMDMB0GA1UdDgQWBBQKdzDbonu8eGjMLQnZSYdIA2kxEDAfBgNV
# HSMEGDAWgBSTWfDoqqip/ct/ZSvp2GhVdqUhnjANBgkqhkiG9w0BAQsFAAOCAYEA
# VyaaHfJyYM8nVC8xqDF/qiA4NbGxR6eIhYZ6OBCjT7JQ0WDapOGNaJIp0VqS7oEd
# IFwSUSzPmIwhaBsZNN8AMLDV5VS9gXxACEC5bW6x99DzvQaXm83aCfULVZkMM1rP
# vz7HC6KjSMAltOQqVNLb8m6yzplyoovko90AiHXYHygm3zgHa9qJ0m20UaOw/QA+
# f+Yl+AXvj36ViShF/vtUdEIEBTD2F/i2sd1VNfohn4sCi0ysDfOkQ9yUPq1aGLx3
# bkf9HFSrcHumomng855OwDWLL8YYPBFLB+AmsejxUGzx8m13zGnp23symxOCQ5WE
# GsFAzxw04hlY+B4e7RdlsF2qWv7cUegA/ODk9E91ABS8LqGXGvOyy2nlR2rX0pMq
# x71Bl9ALfKFHzg7CAjKYz8+chP6l5dI7erjmyaSHP8Uuk56kUUchhiKe1oKgjjOi
# c1ncPjGjRFQuBpqt890TidmuqdE+XdpLO8gDHU76AlqS2s1/6kDcA48HGdMIDtSK
# MIIEwjCCAyqgAwIBAgIUNlj8jd0kGjpOSeP41j/GTMrVAHowDQYJKoZIhvcNAQEL
# BQAwZzELMAkGA1UEBhMCTVkxIjAgBgNVBAoMGU15Q2l0aSBIb3RlbCBLdWFsYSBM
# dW1wdXIxCzAJBgNVBAsMAklUMScwJQYDVQQDDB5NeUNpdGkgSG90ZWwgQ29kZSBT
# aWduaW5nIFJvb3QwHhcNMjYxMjAyMTA0ODUwWhcNMzYxMTI5MTA0ODUwWjBnMQsw
# CQYDVQQGEwJNWTEiMCAGA1UECgwZTXlDaXRpIEhvdGVsIEt1YWxhIEx1bXB1cjEL
# MAkGA1UECwwCSVQxJzAlBgNVBAMMHk15Q2l0aSBIb3RlbCBDb2RlIFNpZ25pbmcg
# Um9vdDCCAaIwDQYJKoZIhvcNAQEBBQADggGPADCCAYoCggGBALu3RyjHbsnTo0YG
# eOZXPYRrNJCWsFLDYeUTAAG5AZcm4f3W80bGea4sVdaVulHAlx06atUN5dpd/+dO
# NIKkbYGYxIMY6LWZ58WHoOno1lxRNlWjbClGZJDgNHK92vK+tfWIBzSwlTyXlq3M
# vZrcxXfIL2AgAIvbjrMwUseOkAi708Y3WXG4OSg4ptgWHfO/1TW5M3noYREpenlx
# SOaXQLeMKYHf3qcoS0QIw0ilLDq4t+towCJYq0M3I5XTamJtEJ+dQPAKj8UqOJyI
# PWryzBYBZx5PBxvR76k8xqV+ol8nWkONnLac2wU2aYOYJVtHSPc1nM2o2RFZPe0s
# WdSaBZdkeRPrQ3Kjgtee5BbIs7Ictk7tuvdp5fTMNzcRLcjo5REj8E+BAR7EK9kg
# Lr+GuJ9HPn+inCzlSjMA9ax3ndmUUwCsSzhxl+9ej8yIsTsK4ytGKEE0xeLZQqeS
# NLlnknbsmZ0mhML3umjy4UTdZCTYkddVtODnByCmt0UKqtxcZwIDAQABo2YwZDAS
# BgNVHRMBAf8ECDAGAQH/AgEAMA4GA1UdDwEB/wQEAwIBBjAdBgNVHQ4EFgQUk1nw
# 6Kqoqf3Lf2Ur6dhoVXalIZ4wHwYDVR0jBBgwFoAUk1nw6Kqoqf3Lf2Ur6dhoVXal
# IZ4wDQYJKoZIhvcNAQELBQADggGBAG61UK9AWpuhMbhdRVANE/U6/LdwXUo45kyl
# /FdJ7+wGjBkRqS8OWK84bHHRa3ljf3kHs8ZkEUzlT/8PHWqgYQ/Iqc+r+OM+twD6
# XwV1shAv5VNud2xo3yGnV8MRTFhZJmCRDf1/S0835/IQF9c5AlW6PG95Db7H2fH6
# B8Nt+PmGejGanaWDbij3M9OcYdjeRE6lqZJa8P2Kbip2tAH/8uuBln+w3hTnonWm
# HbjvU+NByupPiGtoaioMnDHPWyybaIsam47JPGMTlShnVx5zM8QMgk/mFrwFCZDp
# i3Uj4j7wWIKIu/Nib3oOPG5UQm12u765rFOyJzPmVgWJBobybKDjVlLgfa7fFFsK
# h4dg3h8Dx3fdRnck2f07iWrgWmhPr2Hpo+f/Fdg/LSk7TTcZDaAsWkBMKtp5lBGQ
# bjbVLzY+G+4sPxyriXW/uIdhXAMhn9YV++l2ikt/Wq1yCSW97jBhLUy+lJ+PVKS/
# iqdOEwuZ2eGcpLfkdO/OBatIbNzqTDGCGnIwghpuAgEBMH8wZzELMAkGA1UEBhMC
# TVkxIjAgBgNVBAoMGU15Q2l0aSBIb3RlbCBLdWFsYSBMdW1wdXIxCzAJBgNVBAsM
# AklUMScwJQYDVQQDDB5NeUNpdGkgSG90ZWwgQ29kZSBTaWduaW5nIFJvb3QCFAP5
# sh1Y13OhEtHa9oIwZRkj9D7pMA0GCWCGSAFlAwQCAQUAoIG+MBkGCSqGSIb3DQEJ
# AzEMBgorBgEEAYI3AgEEMBwGCSqGSIb3DQEJBTEPFw0yNjEyMjkwNjM1MTBaMBwG
# CisGAQQBgjcCAQsxDjAMBgorBgEEAYI3AgEVMC8GCSqGSIb3DQEJBDEiBCA4WRi/
# 2VBD+2i7+zCv7by+G3a04TUZGqv4XIXvfTujyDA0BgorBgEEAYI3AgEMMSYwJKAi
# gSBNeUNpdGkgSG90ZWwgKGluLWhvdXNlIHNvZnR3YXJlKTANBgkqhkiG9w0BAQEF
# AASCAYBDllc0U+MvXrlKa6WCiX0kEArSpjiea4L55K9YY9HcHpcqy3mBSqUKHt0F
# CrrSGuZVDBj/0w7RqnF7yPJ5sC/hiqB3nCvqXelZqESWC1k4UaObOC6WIb64QLMe
# r5UCdH3+8ZMXJpXjIJBWv5wVowgAP5VaQRXVB73boPiXXOeFZlApI2bwgZKJ+hs1
# q1aKO08yF8tQoFwsMByNBLKz/+xqlf0f27ISwXzo7Y3geR5tC01+JFGOT3kSNOUd
# jlVZm0k/QvcgtXGD69YdmA9cgglukXJqlKvzYAlHKmdW0YngH3XD/qsqXxIdlrqd
# mumfxkB/+SxEFBNCqdL9y+Su/6SlIS34wFxOZRPLlPezaCF3WBivEBscYuEwKN1B
# ffkpmb1WEKjYFUlAUs/FMWfIGN1N8z55PE+rPNA2CoyC6J7wP/gYZjf8Yd18sm03
# VxXiy/Z5PpzEXlKbm+sJJDo8MWK06e4KsTZWYImuD0XPcYYQuncCCFGsASn1tFr6
# u074U+ihgheDMIIXfwYKKwYBBAGCNwMDATGCF28wghdrBgkqhkiG9w0BBwKgghdc
# MIIXWAIBAzEPMA0GCWCGSAFlAwQCAQUAMIGDBgsqhkiG9w0BCRABBKB0BHIwcAIB
# AQYJYIZIAYb9bAcBMDEwDQYJYIZIAWUDBAIBBQAEIDO96ihnOK28wuYoplRbGm91
# 5viGVEXCnmJta2Mu6ei+AhEAmQqJG7eiLg5DR+fxwbOtahgPMjAyNjEyMjkwNjM1
# MTBaAgkAjUTXjM8FOeGgghM6MIIG7TCCBNWgAwIBAgIQCE/cM09+RU7bww+P+ZIY
# NTANBgkqhkiG9w0BAQsFADBpMQswCQYDVQQGEwJVUzEXMBUGA1UEChMORGlnaUNl
# cnQsIEluYy4xQTA/BgNVBAMTOERpZ2lDZXJ0IFRydXN0ZWQgRzQgVGltZVN0YW1w
# aW5nIFJTQTQwOTYgU0hBMjU2IDIwMjUgQ0ExMB4XDTI2MDgwNTAwMDAwMFoXDTM3
# MTEwNDIzNTk1OVowYzELMAkGA1UEBhMCVVMxFzAVBgNVBAoTDkRpZ2lDZXJ0LCBJ
# bmMuMTswOQYDVQQDEzJEaWdpQ2VydCBTSEEyNTYgUlNBNDA5NiBUaW1lc3RhbXAg
# UmVzcG9uZGVyIDIwMjYgMTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoCggIB
# ALZ7pvLJ/s1K+NSbTGWz/TjGMPh8CQ6RucZCLv5anHzWJjF/NWJrFIhy24fcpKXl
# gRiky4WAawDfU3YP0BMxt9l3Dm5oCG5Z69AqEN1kgHg2epx+l+lZBcmJCcN0ASUR
# ML5uFIS80sZsDwO3BSkUxDjLJhBI+qiZP3aixAC/qEGLjsBNlLol9VZ7pfGEXiMl
# neJIC5/YKuizVzNFKZZEeoy/0B8Zm+nzKBgSWG52lCO1w+nCg6XpCtklTJXeIg28
# 3hw7TmmsZXR+SMbjbrEOvZ3fP2VxIgeR28Y90ZStd3F9VuA5RVynb/whITPAo9b7
# 5Zr4Ta6Mj3URm26QZYMn/FnbuTegcoRcFEZ9FOqM5T6MTdtr/n74lIT/ug0eeOzm
# Z6QTFg33otX+bFRsIolvykE1jive4PuESaT8zzVeFWDAMDtozNgLctkGD1ZjkEyZ
# tJrLl5ya0m5doH/ScpaZCZVl6pNUOCybMc/kxC6EAmSJY24L0yYKD1Nkddsnb/It
# VKi/2nXpQNMu1PT5prW83vV8d67WowuUs0HdY4H8AMLGvdL/WHEj3ZnqMqAQQP9u
# 3Ai9t+5eQ02GDwy0ODjdzi0xlp70W+ow63/0++YDEX1M0iwgUHwbrJvfpklkZQvw
# 3+kv3vUPItdwroczk9icflf55W1zOEKAcJVAIXpcMCU9AgMBAAGjggGVMIIBkTAM
# BgNVHRMBAf8EAjAAMB0GA1UdDgQWBBQUyWOKMC7USvtulPPm40B+9ezN4jAfBgNV
# HSMEGDAWgBTvb1NK6eQGfHrK4pBW9i/USezLTjAOBgNVHQ8BAf8EBAMCB4AwFgYD
# VR0lAQH/BAwwCgYIKwYBBQUHAwgwgZUGCCsGAQUFBwEBBIGIMIGFMCQGCCsGAQUF
# BzABhhhodHRwOi8vb2NzcC5kaWdpY2VydC5jb20wXQYIKwYBBQUHMAKGUWh0dHA6
# Ly9jYWNlcnRzLmRpZ2ljZXJ0LmNvbS9EaWdpQ2VydFRydXN0ZWRHNFRpbWVTdGFt
# cGluZ1JTQTQwOTZTSEEyNTYyMDI1Q0ExLmNydDBfBgNVHR8EWDBWMFSgUqBQhk5o
# dHRwOi8vY3JsMy5kaWdpY2VydC5jb20vRGlnaUNlcnRUcnVzdGVkRzRUaW1lU3Rh
# bXBpbmdSU0E0MDk2U0hBMjU2MjAyNUNBMS5jcmwwIAYDVR0gBBkwFzAIBgZngQwB
# BAIwCwYJYIZIAYb9bAcBMA0GCSqGSIb3DQEBCwUAA4ICAQCNxTphHp1SCt+ZrAmA
# fn0oQLFr0mLywSLaDXQIENoyKqxrFbJblzCVP/pkXmwXOdrOpWygLzlT12os5ipD
# Cy35RBCg2UMeApEtrfGhz45F4Wt4WGdNdIbRWt3YTYJmpR+b7lr4d7Uwn+H600u4
# D7RnOGf8Wj4UNgAdZkfHhHv1mx9EVh71SJelcEN/oORSjXzdjfw1iZH9d8Nh/thn
# 6hH23d+VsPAr6GAYyzSA02nXD1nYLI7Ijmiv+xLCiYC41DSFYL3GhTiy0PxpawPt
# GRyaBVGzq+UiTfM8pD7KVyF5aQyWP4KhVGUUTnmm/RlYJoW3TiXA/+t0YcT2oRVB
# m3JETjajHug2AL+v5jhtKVnd3D0rbHXEu27o+Q8p4sEWPMqKDB+qbceb6T/6WcwT
# wXmQ9lOCLLYcsQeSWmvKqzpAec9etE14jOQAzLKWdE3w/TCaKtLRaRT7LCkRYVnh
# A2D73FLje1O5b3HR5eHs0NzU/+xX7NbEdcofy0W3Wdwd1XOqtlpg/JgwtKfZM5dq
# O94lbUveOiJBI+xZEbGRsMNbXmMREUTgu+Oca7Y73MPWcslIx2VhkSKSXjDbD6rg
# g39H5Mh7QfieAIjWagkJNt68Yfim6cjEzVSiLSeZfdkr5dtFPTW6jATlWJdYeeDR
# GCyatf8R1hSjzSvdN8yWQPT9gzCCBrQwggScoAMCAQICEA3HrFcF/yGZLkBDIgw6
# SYYwDQYJKoZIhvcNAQELBQAwYjELMAkGA1UEBhMCVVMxFTATBgNVBAoTDERpZ2lD
# ZXJ0IEluYzEZMBcGA1UECxMQd3d3LmRpZ2ljZXJ0LmNvbTEhMB8GA1UEAxMYRGln
# aUNlcnQgVHJ1c3RlZCBSb290IEc0MB4XDTI1MDUwNzAwMDAwMFoXDTM4MDExNDIz
# NTk1OVowaTELMAkGA1UEBhMCVVMxFzAVBgNVBAoTDkRpZ2lDZXJ0LCBJbmMuMUEw
# PwYDVQQDEzhEaWdpQ2VydCBUcnVzdGVkIEc0IFRpbWVTdGFtcGluZyBSU0E0MDk2
# IFNIQTI1NiAyMDI1IENBMTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoCggIB
# ALR4MdMKmEFyvjxGwBysddujRmh0tFEXnU2tjQ2UtZmWgyxU7UNqEY81FzJsQqr5
# G7A6c+Gh/qm8Xi4aPCOo2N8S9SLrC6Kbltqn7SWCWgzbNfiR+2fkHUiljNOqnIVD
# /gG3SYDEAd4dg2dDGpeZGKe+42DFUF0mR/vtLa4+gKPsYfwEu7EEbkC9+0F2w4QJ
# LVSTEG8yAR2CQWIM1iI5PHg62IVwxKSpO0XaF9DPfNBKS7Zazch8NF5vp7eaZ2CV
# NxpqumzTCNSOxm+SAWSuIr21Qomb+zzQWKhxKTVVgtmUPAW35xUUFREmDrMxSNlr
# /NsJyUXzdtFUUt4aS4CEeIY8y9IaaGBpPNXKFifinT7zL2gdFpBP9qh8SdLnEut/
# GcalNeJQ55IuwnKCgs+nrpuQNfVmUB5KlCX3ZA4x5HHKS+rqBvKWxdCyQEEGcbLe
# 1b8Aw4wJkhU1JrPsFfxW1gaou30yZ46t4Y9F20HHfIY4/6vHespYMQmUiote8lad
# jS/nJ0+k6MvqzfpzPDOy5y6gqztiT96Fv/9bH7mQyogxG9QEPHrPV6/7umw052Ak
# yiLA6tQbZl1KhBtTasySkuJDpsZGKdlsjg4u70EwgWbVRSX1Wd4+zoFpp4Ra+MlK
# M2baoD6x0VR4RjSpWM8o5a6D8bpfm4CLKczsG7ZrIGNTAgMBAAGjggFdMIIBWTAS
# BgNVHRMBAf8ECDAGAQH/AgEAMB0GA1UdDgQWBBTvb1NK6eQGfHrK4pBW9i/USezL
# TjAfBgNVHSMEGDAWgBTs1+OC0nFdZEzfLmc/57qYrhwPTzAOBgNVHQ8BAf8EBAMC
# AYYwEwYDVR0lBAwwCgYIKwYBBQUHAwgwdwYIKwYBBQUHAQEEazBpMCQGCCsGAQUF
# BzABhhhodHRwOi8vb2NzcC5kaWdpY2VydC5jb20wQQYIKwYBBQUHMAKGNWh0dHA6
# Ly9jYWNlcnRzLmRpZ2ljZXJ0LmNvbS9EaWdpQ2VydFRydXN0ZWRSb290RzQuY3J0
# MEMGA1UdHwQ8MDowOKA2oDSGMmh0dHA6Ly9jcmwzLmRpZ2ljZXJ0LmNvbS9EaWdp
# Q2VydFRydXN0ZWRSb290RzQuY3JsMCAGA1UdIAQZMBcwCAYGZ4EMAQQCMAsGCWCG
# SAGG/WwHATANBgkqhkiG9w0BAQsFAAOCAgEAF877FoAc/gc9EXZxML2+C8i1NKZ/
# zdCHxYgaMH9Pw5tcBnPw6O6FTGNpoV2V4wzSUGvI9NAzaoQk97frPBtIj+ZLzdp+
# yXdhOP4hCFATuNT+ReOPK0mCefSG+tXqGpYZ3essBS3q8nL2UwM+NMvEuBd/2vmd
# YxDCvwzJv2sRUoKEfJ+nN57mQfQXwcAEGCvRR2qKtntujB71WPYAgwPyWLKu6Rna
# ID/B0ba2H3LUiwDRAXx1Neq9ydOal95CHfmTnM4I+ZI2rVQfjXQA1WSjjf4J2a7j
# LzWGNqNX+DF0SQzHU0pTi4dBwp9nEC8EAqoxW6q17r0z0noDjs6+BFo+z7bKSBwZ
# XTRNivYuve3L2oiKNqetRHdqfMTCW/NmKLJ9M+MtucVGyOxiDf06VXxyKkOirv6o
# 02OoXN4bFzK0vlNMsvhlqgF2puE6FndlENSmE+9JGYxOGLS/D284NHNboDGcmWXf
# wXRy4kbu4QFhOm0xJuF2EZAOk5eCkhSxZON3rGlHqhpB/8MluDezooIs8CVnrpHM
# iD2wL40mm53+/j7tFaxYKIqL0Q4ssd8xHZnIn/7GELH3IdvG2XlM9q7WP/UwgOkw
# /HQtyRN62JK4S1C8uw3PdBunvAZapsiI5YKdvlarEvf8EA+8hcpSM9LHJmyrxaFt
# oza2zNaQ9k+5t1wwggWNMIIEdaADAgECAhAOmxiO+dAt5+/bUOIIQBhaMA0GCSqG
# SIb3DQEBDAUAMGUxCzAJBgNVBAYTAlVTMRUwEwYDVQQKEwxEaWdpQ2VydCBJbmMx
# GTAXBgNVBAsTEHd3dy5kaWdpY2VydC5jb20xJDAiBgNVBAMTG0RpZ2lDZXJ0IEFz
# c3VyZWQgSUQgUm9vdCBDQTAeFw0yMjA4MDEwMDAwMDBaFw0zMTExMDkyMzU5NTla
# MGIxCzAJBgNVBAYTAlVTMRUwEwYDVQQKEwxEaWdpQ2VydCBJbmMxGTAXBgNVBAsT
# EHd3dy5kaWdpY2VydC5jb20xITAfBgNVBAMTGERpZ2lDZXJ0IFRydXN0ZWQgUm9v
# dCBHNDCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoCggIBAL/mkHNo3rvkXUo8
# MCIwaTPswqclLskhPfKK2FnC4SmnPVirdprNrnsbhA3EMB/zG6Q4FutWxpdtHauy
# efLKEdLkX9YFPFIPUh/GnhWlfr6fqVcWWVVyr2iTcMKyunWZanMylNEQRBAu34Lz
# B4TmdDttceItDBvuINXJIB1jKS3O7F5OyJP4IWGbNOsFxl7sWxq868nPzaw0QF+x
# embud8hIqGZXV59UWI4MK7dPpzDZVu7Ke13jrclPXuU15zHL2pNe3I6PgNq2kZhA
# kHnDeMe2scS1ahg4AxCN2NQ3pC4FfYj1gj4QkXCrVYJBMtfbBHMqbpEBfCFM1Lyu
# GwN1XXhm2ToxRJozQL8I11pJpMLmqaBn3aQnvKFPObURWBf3JFxGj2T3wWmIdph2
# PVldQnaHiZdpekjw4KISG2aadMreSx7nDmOu5tTvkpI6nj3cAORFJYm2mkQZK37A
# lLTSYW3rM9nF30sEAMx9HJXDj/chsrIRt7t/8tWMcCxBYKqxYxhElRp2Yn72gLD7
# 6GSmM9GJB+G9t+ZDpBi4pncB4Q+UDCEdslQpJYls5Q5SUUd0viastkF13nqsX40/
# ybzTQRESW+UQUOsxxcpyFiIJ33xMdT9j7CFfxCBRa2+xq4aLT8LWRV+dIPyhHsXA
# j6KxfgommfXkaS+YHS312amyHeUbAgMBAAGjggE6MIIBNjAPBgNVHRMBAf8EBTAD
# AQH/MB0GA1UdDgQWBBTs1+OC0nFdZEzfLmc/57qYrhwPTzAfBgNVHSMEGDAWgBRF
# 66Kv9JLLgjEtUYunpyGd823IDzAOBgNVHQ8BAf8EBAMCAYYweQYIKwYBBQUHAQEE
# bTBrMCQGCCsGAQUFBzABhhhodHRwOi8vb2NzcC5kaWdpY2VydC5jb20wQwYIKwYB
# BQUHMAKGN2h0dHA6Ly9jYWNlcnRzLmRpZ2ljZXJ0LmNvbS9EaWdpQ2VydEFzc3Vy
# ZWRJRFJvb3RDQS5jcnQwRQYDVR0fBD4wPDA6oDigNoY0aHR0cDovL2NybDMuZGln
# aWNlcnQuY29tL0RpZ2lDZXJ0QXNzdXJlZElEUm9vdENBLmNybDARBgNVHSAECjAI
# MAYGBFUdIAAwDQYJKoZIhvcNAQEMBQADggEBAHCgv0NcVec4X6CjdBs9thbX979X
# B72arKGHLOyFXqkauyL4hxppVCLtpIh3bb0aFPQTSnovLbc47/T/gLn4offyct4k
# vFIDyE7QKt76LVbP+fT3rDB6mouyXtTP0UNEm0Mh65ZyoUi0mcudT6cGAxN3J0TU
# 53/oWajwvy8LpunyNDzs9wPHh6jSTEAZNUZqaVSwuKFWjuyk1T3osdz9HNj0d1pc
# VIxv76FQPfx2CWiEn2/K2yCNNWAcAgPLILCsWKAOQGPFmCLBsln1VWvPJ6tsds5v
# Iy30fnFqI2si/xK4VC0nftg62fC2h5b9W9FcrBjDTZ9ztwGpn1eqXijiuZQxggN8
# MIIDeAIBATB9MGkxCzAJBgNVBAYTAlVTMRcwFQYDVQQKEw5EaWdpQ2VydCwgSW5j
# LjFBMD8GA1UEAxM4RGlnaUNlcnQgVHJ1c3RlZCBHNCBUaW1lU3RhbXBpbmcgUlNB
# NDA5NiBTSEEyNTYgMjAyNSBDQTECEAhP3DNPfkVO28MPj/mSGDUwDQYJYIZIAWUD
# BAIBBQCggdEwGgYJKoZIhvcNAQkDMQ0GCyqGSIb3DQEJEAEEMBwGCSqGSIb3DQEJ
# BTEPFw0yNjEyMjkwNjM1MTBaMCsGCyqGSIb3DQEJEAIMMRwwGjAYMBYEFFHZq9oD
# SXPYT0JmrKSCSOazacQ5MC8GCSqGSIb3DQEJBDEiBCBWSBI13SocgFHwzf4pgqqG
# t9Os/5KF4tkUq+TorD+3/jA3BgsqhkiG9w0BCRACLzEoMCYwJDAiBCAtoJ2n9BMf
# n+cttsXm6cllZ1WvBD8ep0LMDSEg4UHr/DANBgkqhkiG9w0BAQEFAASCAgApnuN1
# mpIz4z8K6MRjD6U55WxG+fQx9IpNplS/y1x/A6atZYQ+TjFSIth10i9MShqFgbFp
# l2vIKd5qdhCgGXe8XoUN6MRCHm/wJfb/BLBOWdjlwSOrL+0pvgO7Na0K3vIYvRQj
# MMUMo6f1GLqfT3uBgOtP4nWENeyRxO+GBhcc2/78OiEHCnGoLNWn1g1xF2F5Qs/J
# VXZ8mvjAweodhBQVRHH5JSoXOCZQh/FglftvR0w64loml5WqIk+aMNC6Mpb9xKnO
# FcqDREeDwwe8jRLDXyNhNvA2jLGnUvmTTt57iEvHuXm8ZbPuz3CoeyO04LhL8p/m
# K0mgtBj/2NF8vMvdiRSI3HVexzuIJKrA43BGRfNRStoPtS8ycTSqe6figEeV9puc
# EjWkAuF1tEKhSMNK2LywAbDCl4h2iTaWIhaF04l0UglGdbTbQnMUtdi2whi6BdDK
# n5IlgSNfkGhLRlsOlEq9M7CYgPkwbJVHx4mPXZrEITaLPwKc6iF7FRCaO/zV4Bqs
# qeI626nZQ+heCIbRdUYXY6wm8Wku25INDISD6WJ5HIA1H7KVYhC0NK7xsUoQkvyW
# q8xYIFhdjfBN3wLORSclpbETg8q+IkYL0UbvlJz8r4AGcJ0Q7zXUx99n1hvllq6d
# BERVR/SFHsrwDLX0Q6W466pnbWh6L0Eu11rSzQ==
# SIG # End signature block
