# MyCiti Operations App (MyOA) - Read-Only eZee PMS_NextGen Sync Script
# STRICT POLICY: READ-ONLY SELECT queries against PMS_NextGen only.
# NEVER writes, alters, or creates any table/row in PMS_NextGen.
# Encoding: UTF-8 with BOM + CRLF (Authenticode-signed by MyCiti Hotel).
# Runs every 5 minutes from the MyOA eZee sync scheduled task.
# Sends room status (Clean/Dirty; due_out, due_in, stayover, vacant, blocked) and live blocked rooms
# (who blocked the room in PMS, when it was blocked, and the reason).
# Also sends the live occupancy & checkout forecast: today (derived from the room rows) + tomorrow every 5 minutes,
# days 1-6 once per MYT hour, and days 1-69 once a day at 05:00 MYT (full reconciliation).
# Uploads only changed rooms/dates and skips the upload when nothing changed; full reconciliation runs daily at
# 05:00 MYT, on -ForceFullForecast, on config/destination change, on corrupt state recovery, or when requested by server.
# Local sync memory: sync-state.json next to this script.
# Hotel Wi-Fi IP: the scheduled task also ticks every minute. Ticks between 5-minute PMS runs only check whether the
# hotel's public IP changed and, if so, call POST /api/sync/hotel-ip. State: hotel-ip-state.json; log: hotel-ip.log.

[CmdletBinding()]
param(
    [Parameter(Mandatory = $false)]
    [string]$ConfigPath = '',

    [Parameter(Mandatory = $false)]
    [string]$BaseConfigPath = 'C:\myciti-sync\powershell\config.json',

    [Parameter(Mandatory = $false)]
    [string]$SqlServer,

    [Parameter(Mandatory = $false)]
    [string]$Database = 'PMS_NextGen',

    [Parameter(Mandatory = $false)]
    [string]$SqlUser,

    [Parameter(Mandatory = $false)]
    [SecureString]$SqlPassword,

    [Parameter(Mandatory = $false)]
    [string]$ApiEndpoint = 'https://myoa-server.mycitihotelkl.workers.dev',

    [Parameter(Mandatory = $false)]
    [SecureString]$ApiToken,

    [Parameter(Mandatory = $false)]
    [bool]$ApplyOccupancy = $true,

    [Parameter(Mandatory = $false)]
    [switch]$DryRun,

    [Parameter(Mandatory = $false)]
    [switch]$ForceFullForecast,

    [Parameter(Mandatory = $false)]
    [switch]$HotelIpOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
if (-not $ConfigPath) { $ConfigPath = Join-Path $scriptDir 'config.dpapi.json' }
$logPath = Join-Path $scriptDir 'sync.log'
$statePath = Join-Path $scriptDir 'sync-state.json'
$hotelIpStatePath = Join-Path $scriptDir 'hotel-ip-state.json'
$hotelIpLogPath = Join-Path $scriptDir 'hotel-ip.log'
$forceFullSyncFlag = Join-Path $scriptDir 'force-full-sync.flag'

# Ensure TLS 1.2 for Cloudflare Workers HTTPS on Windows PowerShell 5.1
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Security

function Write-SyncLog {
    param(
        [string]$Message,
        [int]$MaxBytes = 2097152
    )
    try {
        if (Test-Path -LiteralPath $logPath) {
            $fi = Get-Item -LiteralPath $logPath -ErrorAction SilentlyContinue
            if ($fi -and $fi.Length -ge $MaxBytes) {
                $rot = $logPath + '.1'
                if (Test-Path -LiteralPath $rot) { Remove-Item -LiteralPath $rot -Force -ErrorAction SilentlyContinue }
                Move-Item -LiteralPath $logPath -Destination $rot -Force -ErrorAction SilentlyContinue
            }
        }
        Add-Content -LiteralPath $logPath -Value $Message -Encoding UTF8
    } catch {
        Write-Warning ("Failed to write sync.log: " + $_.Exception.Message)
    }
}

function Format-SanitizedError {
    param(
        [string]$Message,
        [string]$SecretToken = '',
        [string]$SecretPass = ''
    )
    $s = if ($Message) { [string]$Message } else { 'Unknown error' }
    if ($SecretToken) { $s = $s.Replace($SecretToken, '[REDACTED]') }
    if ($SecretPass)  { $s = $s.Replace($SecretPass, '[REDACTED]') }
    $s = $s -replace '(?i)(password|pwd|x-ezee-token|x-sync-key|authorization|token)\s*[=:]\s*[^;\s,"'']+', '$1=[REDACTED]'
    if ($s.Length -gt 500) { $s = $s.Substring(0, 500) }
    return $s
}

# M285: Trim only the encoded wrapper; preserve meaningful whitespace in decrypted password (strip only trailing CR/LF).
function Read-DpapiSecretFile {
    param([string]$Path)
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    if ($bytes.Length -ge 24 -and $bytes[0] -eq 1 -and $bytes[1] -eq 0 -and $bytes[2] -eq 0 -and $bytes[3] -eq 0 -and $bytes[4] -eq 0xD0 -and $bytes[5] -eq 0x8C -and $bytes[6] -eq 0x9D -and $bytes[7] -eq 0xDF) {
        $raw = [System.Text.Encoding]::UTF8.GetString([System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser))
        return ($raw -replace '(\r\n|\r|\n)$', '')
    }
    $txt = [System.Text.Encoding]::UTF8.GetString($bytes).TrimStart([char]0xFEFF).Trim()
    if ($txt -match '^(?:[0-9a-fA-F]{2})+$' -and $txt.Length -ge 48) {
        $ss = ConvertTo-SecureString -String $txt
        $b = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss)
        try {
            $raw = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)
            return ($raw -replace '(\r\n|\r|\n)$', '')
        } finally {
            [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)
        }
    }
    $decoded = [Convert]::FromBase64String($txt)
    $raw = [System.Text.Encoding]::UTF8.GetString([System.Security.Cryptography.ProtectedData]::Unprotect($decoded, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser))
    return ($raw -replace '(\r\n|\r|\n)$', '')
}

# M284: Explicit configuration precedence: CLI > local config.dpapi.json > baseConfig > defaults.
$hasCliDatabase   = $PSBoundParameters.ContainsKey('Database')
$hasLocalDatabase = $false
$sqlPasswordFile  = $null

if (Test-Path -LiteralPath $ConfigPath) {
    $cfg = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($cfg.PSObject.Properties['BaseConfigPath'] -and $cfg.BaseConfigPath -and -not $PSBoundParameters.ContainsKey('BaseConfigPath')) {
        $BaseConfigPath = [string]$cfg.BaseConfigPath
    }
    if (-not $PSBoundParameters.ContainsKey('SqlServer') -and $cfg.PSObject.Properties['SqlServer'] -and $cfg.SqlServer) {
        $SqlServer = [string]$cfg.SqlServer
    }
    if (-not $hasCliDatabase -and $cfg.PSObject.Properties['Database'] -and $cfg.Database) {
        $Database = [string]$cfg.Database
        $hasLocalDatabase = $true
    }
    if (-not $PSBoundParameters.ContainsKey('SqlUser') -and $cfg.PSObject.Properties['SqlUser'] -and $cfg.SqlUser) {
        $SqlUser = [string]$cfg.SqlUser
    }
    if (-not $PSBoundParameters.ContainsKey('SqlPassword') -and $cfg.PSObject.Properties['SqlPasswordEnc'] -and $cfg.SqlPasswordEnc) {
        $SqlPassword = ConvertTo-SecureString -String ([string]$cfg.SqlPasswordEnc)
    }
    if (-not $SqlPassword -and $cfg.PSObject.Properties['SqlPasswordFile'] -and $cfg.SqlPasswordFile) {
        $sqlPasswordFile = [string]$cfg.SqlPasswordFile
    }
    if (-not $PSBoundParameters.ContainsKey('ApiEndpoint') -and $cfg.PSObject.Properties['ApiEndpoint'] -and $cfg.ApiEndpoint) {
        $ApiEndpoint = [string]$cfg.ApiEndpoint
    }
    if (-not $PSBoundParameters.ContainsKey('ApiToken') -and $cfg.PSObject.Properties['ApiTokenEnc'] -and $cfg.ApiTokenEnc) {
        $ApiToken = ConvertTo-SecureString -String ([string]$cfg.ApiTokenEnc)
    }
    if (-not $PSBoundParameters.ContainsKey('ApplyOccupancy') -and $cfg.PSObject.Properties['ApplyOccupancy'] -and $null -ne $cfg.ApplyOccupancy) {
        $ApplyOccupancy = [bool]$cfg.ApplyOccupancy
    }
}

# Read-only reuse of server/database/user/DPAPI passwordFile from baseConfig (never modifies it; never overrides CLI or local config)
if ($BaseConfigPath -and (Test-Path -LiteralPath $BaseConfigPath)) {
    $base = Get-Content -LiteralPath $BaseConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $SqlServer -and $base.PSObject.Properties['server'] -and $base.server) { $SqlServer = [string]$base.server }
    if (-not $hasCliDatabase -and -not $hasLocalDatabase -and $base.PSObject.Properties['database'] -and $base.database) { $Database = [string]$base.database }
    if (-not $SqlUser -and $base.PSObject.Properties['user'] -and $base.user) { $SqlUser = [string]$base.user }
    if (-not $SqlPassword -and -not $sqlPasswordFile -and $base.PSObject.Properties['passwordFile'] -and $base.passwordFile) {
        $pf = [Environment]::ExpandEnvironmentVariables([string]$base.passwordFile)
        if (-not [System.IO.Path]::IsPathRooted($pf)) {
            $pf = Join-Path (Split-Path -Parent $BaseConfigPath) $pf
        }
        $sqlPasswordFile = $pf
    }
}

if (-not $SqlServer) { throw 'SqlServer is required (pass -SqlServer or configure config.dpapi.json / baseConfig).' }
if (-not $SqlUser)   { throw 'SqlUser is required (pass -SqlUser or configure config.dpapi.json / baseConfig).' }
if (-not $SqlPassword -and -not $sqlPasswordFile) { throw 'SqlPassword or SqlPasswordFile is required.' }
if (-not $ApiEndpoint) { throw 'ApiEndpoint is required.' }

# M089: Strictly enforce HTTPS for the MyOA API endpoint before sending credentials or guest data.
$apiUri = $null
if (-not [System.Uri]::TryCreate($ApiEndpoint.Trim(), [System.UriKind]::Absolute, [ref]$apiUri) -or $apiUri.Scheme -ne 'https' -or -not $apiUri.Host) {
    throw "ApiEndpoint must be a valid https:// URL (got '$ApiEndpoint'). Refusing to transmit credentials or guest data over insecure transport."
}
$ApiEndpoint = $ApiEndpoint.Trim().TrimEnd('/')
if (-not $DryRun -and -not $ApiToken) { throw 'ApiToken is required (pass -ApiToken or configure config.dpapi.json).' }

# Hotel Wi-Fi public IP reporting. MyOA derives the IP from Cloudflare's CF-Connecting-IP; this client only
# observes its own public IP to avoid needless calls and caches the last reported value in hotel-ip-state.json.
function Write-HotelIpLog {
    param([string]$Message)
    try {
        if ((Test-Path -LiteralPath $hotelIpLogPath) -and (Get-Item -LiteralPath $hotelIpLogPath).Length -ge 262144) {
            Move-Item -LiteralPath $hotelIpLogPath -Destination ($hotelIpLogPath + '.1') -Force
        }
        Add-Content -LiteralPath $hotelIpLogPath -Value ('[' + [DateTime]::UtcNow.AddHours(8).ToString('yyyy-MM-dd HH:mm:ss') + ' MYT] ' + $Message) -Encoding UTF8
    } catch {
        Write-Warning ('Failed to write hotel-ip.log: ' + $_.Exception.Message)
    }
}

function Read-HotelIpState {
    $out = [ordered]@{ endpoint = ''; lastSentIp = ''; lastSentUtc = ''; lastFullSyncUtc = '' }
    if (Test-Path -LiteralPath $hotelIpStatePath) {
        try {
            $raw = Get-Content -LiteralPath $hotelIpStatePath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($raw -is [PSCustomObject]) {
                foreach ($k in @($out.Keys)) {
                    if ($raw.PSObject.Properties[$k] -and $raw.$k) {
                        $v = $raw.$k
                        $out[$k] = if ($v -is [DateTime]) { $v.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') } else { [string]$v }
                    }
                }
            }
        } catch {
            Write-HotelIpLog -Message 'hotel-ip-state.json unreadable; starting fresh'
        }
    }
    return $out
}

function Write-HotelIpState {
    param($State)
    try {
        $tmp = $hotelIpStatePath + '.tmp'
        Set-Content -LiteralPath $tmp -Value (ConvertTo-Json -InputObject $State -Compress) -Encoding UTF8
        Move-Item -LiteralPath $tmp -Destination $hotelIpStatePath -Force
    } catch {
        Write-HotelIpLog -Message ('Could not save hotel-ip-state.json: ' + $_.Exception.Message)
    }
}

function Get-SecondsSinceUtc {
    param([string]$Stamp)
    if (-not $Stamp) { return [double]::MaxValue }
    $parsed = [DateTime]::MinValue
    $styles = [System.Globalization.DateTimeStyles]'AdjustToUniversal, AssumeUniversal'
    if (-not [DateTime]::TryParse($Stamp, [System.Globalization.CultureInfo]::InvariantCulture, $styles, [ref]$parsed)) { return [double]::MaxValue }
    return ([DateTime]::UtcNow - $parsed).TotalSeconds
}

function Sync-HotelPublicIp {
    param($State, [string]$Token)
    if (-not $Token) { return }
    try {
        $trace = Invoke-WebRequest -UseBasicParsing -Method Get -Uri ($ApiEndpoint + '/cdn-cgi/trace') -TimeoutSec 10
        $content = if ($trace.Content -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($trace.Content) } else { [string]$trace.Content }
        $seen = ''
        foreach ($line in ($content -split '\n')) {
            $t = $line.Trim()
            if ($t.StartsWith('ip=')) { $seen = $t.Substring(3); break }
        }
        if (-not $seen) { throw 'Could not read public IP from Cloudflare trace.' }
        $sameEndpoint = ([string]$State.endpoint -eq $ApiEndpoint)
        $age = Get-SecondsSinceUtc -Stamp ([string]$State.lastSentUtc)
        # Unchanged IP: skip. Once an hour re-confirm so a cleared server value is restored (no server write when unchanged).
        if ($sameEndpoint -and ([string]$State.lastSentIp -eq $seen) -and $age -ge 0 -and $age -lt 3600) { return }

        $resp = Invoke-WebRequest -UseBasicParsing -Method Post -Uri ($ApiEndpoint + '/api/sync/hotel-ip') -Headers @{ 'X-Sync-Key' = $Token } -ContentType 'application/json' -Body '{}' -TimeoutSec 10
        if ([int]$resp.StatusCode -lt 200 -or [int]$resp.StatusCode -ge 300) { throw ('Hotel IP sync failed with HTTP ' + $resp.StatusCode) }
        $body = $resp.Content | ConvertFrom-Json
        if (-not ($body -and $body.PSObject.Properties['ip'] -and $body.ip)) { throw 'Hotel IP sync returned no IP.' }
        if (-not $sameEndpoint -or [string]$State.lastSentIp -ne $seen) {
            Write-HotelIpLog -Message ('Reported Hotel public IP ' + [string]$body.ip + ' to MyOA')
        }
        $State.endpoint = $ApiEndpoint
        $State.lastSentIp = $seen
        $State.lastSentUtc = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        Write-HotelIpState -State $State
    } catch {
        Write-HotelIpLog -Message ('Hotel IP sync skipped: ' + (Format-SanitizedError -Message $_.Exception.Message -SecretToken $Token))
    }
}

# A 1-minute tick on the same scheduled task only checks the Hotel IP; the full PMS sync keeps its 5-minute cadence.
$hotelIpState = Read-HotelIpState
$operatorRun = $PSBoundParameters.Count -gt 0
$forceFullRun = Test-Path -LiteralPath $forceFullSyncFlag
if ($forceFullRun -and -not $DryRun -and -not $HotelIpOnly) { Remove-Item -LiteralPath $forceFullSyncFlag -Force -ErrorAction SilentlyContinue }
$sinceFull = Get-SecondsSinceUtc -Stamp ([string]$hotelIpState.lastFullSyncUtc)
$ipOnlyTick = [bool]$HotelIpOnly -or ((-not $operatorRun) -and (-not $forceFullRun) -and $sinceFull -ge 0 -and $sinceFull -lt 270)
if ($ipOnlyTick) {
    if (-not $DryRun -and $ApiToken) {
        $ipBstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($ApiToken)
        try {
            Sync-HotelPublicIp -State $hotelIpState -Token ([System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($ipBstr))
        } finally {
            [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ipBstr)
        }
    }
    return
}
if (-not $DryRun) {
    $hotelIpState.lastFullSyncUtc = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
    Write-HotelIpState -State $hotelIpState
}


$sha256 = [System.Security.Cryptography.SHA256]::Create()
function Get-Sha256Hex {
    param([string]$Text)
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Text)
    return ([BitConverter]::ToString($sha256.ComputeHash($bytes)) -replace '-', '').ToLowerInvariant()
}

function Get-MytNow {
    try { return [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow, 'Singapore Standard Time') }
    catch { return [DateTime]::UtcNow.AddHours(8) }
}

function Get-LoadPct {
    param([int]$Occupied, [int]$Total)
    if ($Total -le 0) { return [double]0 }
    return [math]::Round((100.0 * $Occupied / $Total), 1)
}

function ConvertTo-StableJson {
    param($Value)
    return (ConvertTo-Json -InputObject $Value -Depth 8 -Compress)
}

# M086 + M219: Corrupt state recovery logs via Write-Warning (never Write-Output) and scopes fingerprints by target config.
function New-EmptySyncState {
    param([string]$ScopeHash = '', [bool]$CorruptRecovered = $false)
    return [ordered]@{
        stateVersion          = 2
        configScopeHash       = $ScopeHash
        lastDailyForecastDate = ''
        lastHourlyForecastAt  = ''
        lastHourlySlot        = ''
        rooms                 = @{}
        forecast              = @{}
        lastFailure           = $null
        corruptRecovered      = $CorruptRecovered
    }
}

function Read-SyncState {
    param([string]$ExpectedScopeHash = '')
    $state = New-EmptySyncState -ScopeHash $ExpectedScopeHash -CorruptRecovered $false
    if (Test-Path -LiteralPath $statePath) {
        try {
            $raw = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($null -eq $raw -or -not ($raw -is [PSCustomObject])) {
                throw 'sync-state.json root is not a JSON object'
            }
            $storedScope = if ($raw.PSObject.Properties['configScopeHash'] -and $raw.configScopeHash) { [string]$raw.configScopeHash } else { '' }
            if ($ExpectedScopeHash -and $storedScope -and $storedScope -ne $ExpectedScopeHash) {
                Write-Warning '[MyCiti-Integrated-PMS-Sync] Target configuration scope changed; forcing full reconciliation.'
                return (New-EmptySyncState -ScopeHash $ExpectedScopeHash -CorruptRecovered $true)
            }
            if ($raw.PSObject.Properties['lastDailyForecastDate'] -and $raw.lastDailyForecastDate) { $state.lastDailyForecastDate = [string]$raw.lastDailyForecastDate }
            if ($raw.PSObject.Properties['lastHourlyForecastAt'] -and $raw.lastHourlyForecastAt) { $state.lastHourlyForecastAt = [string]$raw.lastHourlyForecastAt }
            if ($raw.PSObject.Properties['lastHourlySlot'] -and $raw.lastHourlySlot) { $state.lastHourlySlot = [string]$raw.lastHourlySlot }
            if ($raw.PSObject.Properties['rooms'] -and $raw.rooms -is [PSCustomObject]) {
                foreach ($p in $raw.rooms.PSObject.Properties) { $state.rooms[$p.Name] = [string]$p.Value }
            }
            if ($raw.PSObject.Properties['forecast'] -and $raw.forecast -is [PSCustomObject]) {
                foreach ($p in $raw.forecast.PSObject.Properties) { $state.forecast[$p.Name] = [string]$p.Value }
            }
            if ($raw.PSObject.Properties['lastFailure'] -and $raw.lastFailure) {
                $state.lastFailure = $raw.lastFailure
            }
            if ($ExpectedScopeHash) { $state.configScopeHash = $ExpectedScopeHash }
        } catch {
            Write-Warning ('[MyCiti-Integrated-PMS-Sync] sync-state.json unreadable (' + $_.Exception.Message + '); recreating clean state for full reconciliation.')
            return (New-EmptySyncState -ScopeHash $ExpectedScopeHash -CorruptRecovered $true)
        }
    }
    return $state
}

function Write-SyncState {
    param($State)
    $toPersist = [ordered]@{
        stateVersion          = 2
        configScopeHash       = [string]$State.configScopeHash
        lastDailyForecastDate = [string]$State.lastDailyForecastDate
        lastHourlyForecastAt  = [string]$State.lastHourlyForecastAt
        lastHourlySlot        = [string]$State.lastHourlySlot
        rooms                 = $State.rooms
        forecast              = $State.forecast
        lastFailure           = $State.lastFailure
    }
    $tmp = $statePath + '.tmp'
    ($toPersist | ConvertTo-Json -Depth 6) | Set-Content -LiteralPath $tmp -Encoding UTF8
    Move-Item -LiteralPath $tmp -Destination $statePath -Force
}

# M094 + M217 + M283: Pure cadence decision function.
function Resolve-SyncCadence {
    param(
        [datetime]$MytNow,
        [System.Collections.IDictionary]$State,
        [bool]$ForceFullForecast = $false
    )
    $todayMyt = $MytNow.ToString('yyyy-MM-dd')
    $yesterdayMyt = $MytNow.AddDays(-1).ToString('yyyy-MM-dd')
    $currentHourlySlot = $MytNow.ToString('yyyy-MM-ddTHH')
    $lastDaily = if ($State.Contains('lastDailyForecastDate') -and $State['lastDailyForecastDate']) { [string]$State['lastDailyForecastDate'] } else { '' }
    $lastHourlySlot = if ($State.Contains('lastHourlySlot') -and $State['lastHourlySlot']) { [string]$State['lastHourlySlot'] } else { '' }
    $lastHourlyAt = if ($State.Contains('lastHourlyForecastAt') -and $State['lastHourlyForecastAt']) { [string]$State['lastHourlyForecastAt'] } else { '' }
    $isCorrupt = ($State.Contains('corruptRecovered') -and [bool]$State['corruptRecovered'])

    $needsInit = $isCorrupt -or (-not $lastDaily)
    $scheduledDailyDue = ($lastDaily -ne $todayMyt) -and ($MytNow.Hour -ge 5)
    $dailyDue = $ForceFullForecast -or $needsInit -or $scheduledDailyDue
    $markDailyComplete = $dailyDue -and ($MytNow.Hour -ge 5)
    $dailyCheckpointDate = if ($markDailyComplete) { $todayMyt } elseif ($needsInit) { $yesterdayMyt } else { $lastDaily }

    $hourlyDue = $false
    if (-not $dailyDue) {
        if ($lastHourlySlot) {
            $hourlyDue = ($lastHourlySlot -ne $currentHourlySlot)
        } elseif (-not $lastHourlyAt) {
            $hourlyDue = $true
        } else {
            $parsed = [datetime]::MinValue
            if ([datetime]::TryParse($lastHourlyAt, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$parsed)) {
                $parsedMyt = if ($parsed.Kind -eq [DateTimeKind]::Unspecified) { $parsed } else { $parsed.ToUniversalTime().AddHours(8) }
                $hourlyDue = ($parsedMyt.ToString('yyyy-MM-ddTHH') -ne $currentHourlySlot) -or (($MytNow - $parsedMyt).TotalMinutes -ge 60)
            } else {
                $hourlyDue = $true
            }
        }
    }

    if ($dailyDue) {
        $tier = 'daily'
        $days = 69
    } elseif ($hourlyDue) {
        $tier = 'hourly'
        $days = 6
    } else {
        $tier = '5min'
        $days = 1
    }

    return [PSCustomObject]@{
        TodayMyt            = $todayMyt
        CurrentHourlySlot   = $currentHourlySlot
        ForecastTier        = $tier
        DaysAhead           = $days
        FullReconcile       = [bool]$dailyDue
        DailyDue            = [bool]$dailyDue
        HourlyDue           = [bool]$hourlyDue
        MarkDailyComplete   = [bool]$markDailyComplete
        DailyCheckpointDate = $dailyCheckpointDate
    }
}

function Invoke-SqlWithRetry {
    param(
        [scriptblock]$Action,
        [int]$MaxAttempts = 3
    )
    $attempt = 0
    while ($true) {
        $attempt++
        try {
            return (& $Action)
        } catch [System.Data.SqlClient.SqlException] {
            $num = $_.Exception.Number
            $isTransient = ($num -in @(-2, 1205, 1222, 40197, 40501, 40613, 10053, 10054, 10060))
            if (-not $isTransient -or $attempt -ge $MaxAttempts) { throw }
            $delayMs = if ($attempt -eq 1) { 500 } else { 1500 }
            Start-Sleep -Milliseconds $delayMs
        }
    }
}

function Invoke-HttpWithRetry {
    param(
        [scriptblock]$Action,
        [int]$MaxAttempts = 3
    )
    $attempt = 0
    while ($true) {
        $attempt++
        try {
            return (& $Action)
        } catch {
            $statusCode = 0
            if ($_.Exception.PSObject.Properties['Response'] -and $_.Exception.Response) {
                try { $statusCode = [int]$_.Exception.Response.StatusCode } catch { $statusCode = 0 }
            }
            $isRetryable = ($statusCode -eq 0 -or $statusCode -eq 429 -or $statusCode -ge 500)
            if (-not $isRetryable -or $attempt -ge $MaxAttempts) { throw }
            $delayMs = if ($attempt -eq 1) { 1000 } else { 3000 }
            Start-Sleep -Milliseconds $delayMs
        }
    }
}

function Get-StayInfo {
    param($Reader, [string]$Prefix)
    $tranId = [string]$Reader[$Prefix + 'TranId']
    if (-not $tranId) { return $null }
    return [PSCustomObject]@{
        tranId             = $tranId
        guestName          = [string]$Reader[$Prefix + 'GuestName']
        reservationNo      = [string]$Reader[$Prefix + 'ReservationNo']
        folioNo            = [string]$Reader[$Prefix + 'FolioNo']
        checkIn            = [string]$Reader[$Prefix + 'CheckIn']
        checkOut           = [string]$Reader[$Prefix + 'CheckOut']
        adults             = [int]$Reader[$Prefix + 'Adults']
        children           = [int]$Reader[$Prefix + 'Children']
        infants            = [int]$Reader[$Prefix + 'Infants']
        earlyCheckinRemark = [string]$Reader[$Prefix + 'EarlyCheckinRemark']
        lateCheckoutRemark = [string]$Reader[$Prefix + 'LateCheckoutRemark']
        hkRemark           = [string]$Reader[$Prefix + 'HkRemark']
        houseUse           = ([int]$Reader[$Prefix + 'HouseUse'] -ne 0)
    }
}

# Strictly read-only query using verified PMS_NextGen schema.
# M043: Single MYT @businessDate parameter (no SQL GETDATE()).
# M084: READ COMMITTED + LOCK_TIMEOUT 5000ms (zero NOLOCK / READ UNCOMMITTED).
# M085: Explicit statusunkid = 2 AND ischeckout = 0 for in-house stays, retaining overdue active stays.
# M214: Indexed OUTER APPLY TOP 1 for latest cleaning event, 90-day block window scoped to rooms blocked today, bounded active-stay lookback.
# M215: Partitions consecutive block runs by (roomunkid, reason, chkin_userunkid) so distinct incidents are never merged.
$readOnlyQuery = @'
SET NOCOUNT ON;
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
SET LOCK_TIMEOUT 5000;
DECLARE @today DATE = @businessDate;
DECLARE @tomorrow DATE = DATEADD(DAY, 1, @today);
WITH blockedTodayRooms AS (
    SELECT DISTINCT tb0.roomunkid
    FROM dbo.fdtran_info tb0
    WHERE tb0.statusunkid = 5
      AND ISNULL(tb0.isvoid, 0) = 0
      AND ISNULL(tb0.iscancel, 0) = 0
      AND tb0.chkin_date >= @today
      AND tb0.chkin_date < @tomorrow
),
blockNights AS (
    SELECT tb.roomunkid,
        CAST(tb.chkin_date AS DATE) AS night,
        tb.tranunkid,
        tb.tran_date,
        tb.chkin_date,
        tb.chkin_userunkid,
        LEFT(LTRIM(RTRIM(ISNULL(CAST(tb.chkin_remark AS NVARCHAR(300)), ''))), 300) AS reason,
        ROW_NUMBER() OVER (PARTITION BY tb.roomunkid, CAST(tb.chkin_date AS DATE) ORDER BY tb.tranunkid DESC) AS rn
    FROM dbo.fdtran_info tb
    INNER JOIN blockedTodayRooms btr ON btr.roomunkid = tb.roomunkid
    WHERE tb.statusunkid = 5
      AND ISNULL(tb.isvoid, 0) = 0
      AND ISNULL(tb.iscancel, 0) = 0
      AND tb.chkin_date >= DATEADD(DAY, -90, @today)
      AND tb.chkin_date < @tomorrow
),
blockRuns AS (
    SELECT bn.*,
        DATEADD(DAY, -ROW_NUMBER() OVER (PARTITION BY bn.roomunkid, bn.reason, ISNULL(bn.chkin_userunkid, -1) ORDER BY bn.night), bn.night) AS grp
    FROM blockNights bn
    WHERE bn.rn = 1
),
activeBlocks AS (
    SELECT cur.roomunkid,
        cur.tranunkid,
        cur.reason AS currentReason,
        firstNight.chkin_userunkid,
        firstNight.reason AS firstReason,
        CASE
            WHEN firstNight.tran_date IS NULL OR CAST(firstNight.tran_date AS DATE) < firstNight.night THEN firstNight.chkin_date
            ELSE firstNight.tran_date
        END AS blockedAt
    FROM blockRuns cur
    CROSS APPLY (
        SELECT TOP 1 f.chkin_userunkid, f.reason, f.tran_date, f.chkin_date, f.night
        FROM blockRuns f
        WHERE f.roomunkid = cur.roomunkid
          AND f.reason = cur.reason
          AND ISNULL(f.chkin_userunkid, -1) = ISNULL(cur.chkin_userunkid, -1)
          AND f.grp = cur.grp
        ORDER BY f.night ASC
    ) firstNight
    WHERE cur.night = @today
)
SELECT
    CAST(r.roomunkid AS NVARCHAR(32)) AS pmsRoomId,
    LTRIM(RTRIM(CAST(r.name AS NVARCHAR(32)))) AS roomNo,
    LTRIM(RTRIM(CAST(ISNULL(rt.name, '') AS NVARCHAR(64)))) AS roomType,
    CASE
        WHEN b.tranunkid IS NOT NULL AND h.tranunkid IS NULL THEN 'vacant'
        WHEN h.tranunkid IS NOT NULL AND CAST(h.chkout_date AS DATE) <= @today THEN 'due_out'
        WHEN h.tranunkid IS NOT NULL AND CAST(h.chkin_date AS DATE) = @today THEN 'occupied'
        WHEN h.tranunkid IS NOT NULL THEN 'stayover'
        WHEN n.tranunkid IS NOT NULL AND CAST(n.chkin_date AS DATE) = @today THEN 'due_in'
        ELSE 'vacant'
    END AS reservationState,
    CASE
        WHEN b.tranunkid IS NOT NULL AND h.tranunkid IS NULL THEN 'blocked_ooo'
        WHEN h.tranunkid IS NOT NULL AND CAST(h.chkout_date AS DATE) <= @today THEN 'due_out'
        WHEN h.tranunkid IS NOT NULL AND CAST(h.chkin_date AS DATE) = @today THEN 'arrival_checked_in'
        WHEN h.tranunkid IS NOT NULL THEN 'stayover'
        WHEN n.tranunkid IS NOT NULL AND CAST(n.chkin_date AS DATE) = @today AND d.tranunkid IS NOT NULL THEN 'arrival_expected_after_checkout'
        WHEN n.tranunkid IS NOT NULL AND CAST(n.chkin_date AS DATE) = @today THEN 'arrival_expected'
        WHEN d.tranunkid IS NOT NULL THEN 'departed_today'
        ELSE 'vacant'
    END AS stayKind,
    CASE WHEN b.tranunkid IS NOT NULL THEN 'ooo' ELSE 'none' END AS blockStatus,
    LTRIM(RTRIM(ISNULL(CAST(bu.user_name AS NVARCHAR(120)), ''))) AS blockedBy,
    ISNULL(CONVERT(VARCHAR(19), b.blockedAt, 120), '') AS blockedAt,
    ISNULL(COALESCE(NULLIF(b.currentReason, ''), NULLIF(b.firstReason, '')), '') AS blockReason,
    ISNULL(CAST(cl.cleanroomtranunkid AS NVARCHAR(32)), '') AS cleanEventId,
    CASE WHEN cl.cleanroomtranunkid IS NULL THEN '' WHEN cl.clean_datetime IS NULL OR cl.clean_datetime < cl.dirty_datetime THEN 'dirty' ELSE 'clean' END AS cleanliness,
    ISNULL(CONVERT(VARCHAR(19), cl.dirty_datetime, 120), '') AS dirtySince,
    ISNULL(CONVERT(VARCHAR(19), cl.clean_datetime, 120), '') AS cleanedAt,
    ISNULL(LEFT(CAST(cl.dirty_reason AS NVARCHAR(120)), 120), '') AS dirtyReason,
    ISNULL(CAST(h.tranunkid AS NVARCHAR(32)), '') AS hTranId,
    LTRIM(RTRIM(ISNULL(CAST(hg.first_name AS NVARCHAR(100)), '') + ' ' + ISNULL(CAST(hg.last_name AS NVARCHAR(100)), ''))) AS hGuestName,
    ISNULL(CAST(h.reservation_no AS NVARCHAR(64)), '') AS hReservationNo,
    ISNULL(CAST(h.folio_no AS NVARCHAR(64)), '') AS hFolioNo,
    ISNULL(CONVERT(VARCHAR(10), h.chkin_date, 23), '') AS hCheckIn,
    ISNULL(CONVERT(VARCHAR(10), h.chkout_date, 23), '') AS hCheckOut,
    ISNULL(h.noofadults, 0) AS hAdults,
    ISNULL(h.noofchildren, 0) AS hChildren,
    ISNULL(h.noofinfant, 0) AS hInfants,
    ISNULL(LEFT(CAST(h.early_checkin_remark AS NVARCHAR(200)), 200), '') AS hEarlyCheckinRemark,
    ISNULL(LEFT(CAST(h.late_checkout_remark AS NVARCHAR(200)), 200), '') AS hLateCheckoutRemark,
    ISNULL(LEFT(CAST(h.hk_remark AS NVARCHAR(200)), 200), '') AS hHkRemark,
    CAST(ISNULL(h.ishouseuse, 0) AS INT) AS hHouseUse,
    ISNULL(CAST(n.tranunkid AS NVARCHAR(32)), '') AS nTranId,
    LTRIM(RTRIM(ISNULL(CAST(ng.first_name AS NVARCHAR(100)), '') + ' ' + ISNULL(CAST(ng.last_name AS NVARCHAR(100)), ''))) AS nGuestName,
    ISNULL(CAST(n.reservation_no AS NVARCHAR(64)), '') AS nReservationNo,
    ISNULL(CAST(n.folio_no AS NVARCHAR(64)), '') AS nFolioNo,
    ISNULL(CONVERT(VARCHAR(10), n.chkin_date, 23), '') AS nCheckIn,
    ISNULL(CONVERT(VARCHAR(10), n.chkout_date, 23), '') AS nCheckOut,
    ISNULL(n.noofadults, 0) AS nAdults,
    ISNULL(n.noofchildren, 0) AS nChildren,
    ISNULL(n.noofinfant, 0) AS nInfants,
    ISNULL(LEFT(CAST(n.early_checkin_remark AS NVARCHAR(200)), 200), '') AS nEarlyCheckinRemark,
    ISNULL(LEFT(CAST(n.late_checkout_remark AS NVARCHAR(200)), 200), '') AS nLateCheckoutRemark,
    ISNULL(LEFT(CAST(n.hk_remark AS NVARCHAR(200)), 200), '') AS nHkRemark,
    CAST(ISNULL(n.ishouseuse, 0) AS INT) AS nHouseUse,
    ISNULL(CAST(d.tranunkid AS NVARCHAR(32)), '') AS dTranId,
    LTRIM(RTRIM(ISNULL(CAST(dg.first_name AS NVARCHAR(100)), '') + ' ' + ISNULL(CAST(dg.last_name AS NVARCHAR(100)), ''))) AS dGuestName,
    ISNULL(CAST(d.reservation_no AS NVARCHAR(64)), '') AS dReservationNo,
    ISNULL(CAST(d.folio_no AS NVARCHAR(64)), '') AS dFolioNo,
    ISNULL(CONVERT(VARCHAR(10), d.chkin_date, 23), '') AS dCheckIn,
    ISNULL(CONVERT(VARCHAR(10), d.chkout_date, 23), '') AS dCheckOut,
    ISNULL(d.noofadults, 0) AS dAdults,
    ISNULL(d.noofchildren, 0) AS dChildren,
    ISNULL(d.noofinfant, 0) AS dInfants,
    ISNULL(LEFT(CAST(d.early_checkin_remark AS NVARCHAR(200)), 200), '') AS dEarlyCheckinRemark,
    ISNULL(LEFT(CAST(d.late_checkout_remark AS NVARCHAR(200)), 200), '') AS dLateCheckoutRemark,
    ISNULL(LEFT(CAST(d.hk_remark AS NVARCHAR(200)), 200), '') AS dHkRemark,
    CAST(ISNULL(d.ishouseuse, 0) AS INT) AS dHouseUse
FROM dbo.cfroom_master r
LEFT JOIN dbo.cfroomtype_master rt ON rt.roomtypeunkid = r.roomtypeunkid
OUTER APPLY (
    SELECT TOP 1 c.cleanroomtranunkid, c.dirty_datetime, c.clean_datetime, c.dirty_reason
    FROM dbo.fdclean_room_tran c
    WHERE c.roomunkid = r.roomunkid AND c.dirty_datetime IS NOT NULL
    ORDER BY c.cleanroomtranunkid DESC
) cl
OUTER APPLY (
    SELECT TOP 1 ti.tranunkid, ti.guestunkid, ti.reservation_no, ti.folio_no, ti.chkin_date, ti.chkout_date,
        ti.noofadults, ti.noofchildren, ti.noofinfant, ti.early_checkin_remark, ti.late_checkout_remark, ti.hk_remark, ti.ishouseuse
    FROM dbo.fdtran_info ti
    WHERE ti.roomunkid = r.roomunkid
      AND ISNULL(ti.iscancel, 0) = 0 AND ISNULL(ti.isvoid, 0) = 0 AND ISNULL(ti.isnoshow, 0) = 0
      AND ti.statusunkid = 2 AND ISNULL(ti.ischeckout, 0) = 0
      AND ti.chkin_date >= DATEADD(DAY, -365, @today) AND ti.chkin_date < @tomorrow
      AND ti.chkout_date >= DATEADD(DAY, -90, @today)
    ORDER BY CASE WHEN ti.chkout_date >= @today THEN 0 ELSE 1 END ASC, ti.chkin_date DESC, ti.tranunkid DESC
) h
LEFT JOIN dbo.fdguest_master hg ON hg.guestunkid = h.guestunkid
OUTER APPLY (
    SELECT TOP 1 ti.tranunkid, ti.guestunkid, ti.reservation_no, ti.folio_no, ti.chkin_date, ti.chkout_date,
        ti.noofadults, ti.noofchildren, ti.noofinfant, ti.early_checkin_remark, ti.late_checkout_remark, ti.hk_remark, ti.ishouseuse
    FROM dbo.fdtran_info ti
    WHERE ti.roomunkid = r.roomunkid
      AND ISNULL(ti.iscancel, 0) = 0 AND ISNULL(ti.isvoid, 0) = 0 AND ISNULL(ti.isnoshow, 0) = 0
      AND ti.statusunkid = 7 AND ISNULL(ti.ischeckout, 0) = 0
      AND ti.chkin_date >= @today AND ti.chkin_date < DATEADD(DAY, 2, @today)
    ORDER BY ti.chkin_date ASC, ti.tranunkid ASC
) n
LEFT JOIN dbo.fdguest_master ng ON ng.guestunkid = n.guestunkid
OUTER APPLY (
    SELECT TOP 1 ti.tranunkid, ti.guestunkid, ti.reservation_no, ti.folio_no, ti.chkin_date, ti.chkout_date,
        ti.noofadults, ti.noofchildren, ti.noofinfant, ti.early_checkin_remark, ti.late_checkout_remark, ti.hk_remark, ti.ishouseuse
    FROM dbo.fdtran_info ti
    WHERE ti.roomunkid = r.roomunkid
      AND ISNULL(ti.iscancel, 0) = 0 AND ISNULL(ti.isvoid, 0) = 0 AND ISNULL(ti.isnoshow, 0) = 0
      AND (ISNULL(ti.ischeckout, 0) = 1 OR ti.statusunkid = 3)
      AND ISNULL(ti.statusunkid, 0) <> 5
      AND ti.chkout_date >= @today AND ti.chkout_date < @tomorrow
    ORDER BY ti.chkout_date DESC, ti.tranunkid DESC
) d
LEFT JOIN dbo.fdguest_master dg ON dg.guestunkid = d.guestunkid
LEFT JOIN activeBlocks b ON b.roomunkid = r.roomunkid
LEFT JOIN dbo.cfdeskuser_master bu ON bu.userunkid = b.chkin_userunkid
WHERE ISNULL(r.isactive, 1) = 1
  AND ISNULL(r.isdeleted, 'N') NOT IN ('Y', '1')
  AND ISNULL(r.isvirtualroom, 0) = 0
ORDER BY r.name ASC;
'@

# 3-tier live scheduled checkout & arrival forecast.
# M043: Single MYT @businessDate parameter.
# M084: READ COMMITTED + LOCK_TIMEOUT 5000ms (zero NOLOCK).
# M216: Excludes already-checked-out transactions (statusunkid = 3 or ischeckout = 1).
$forecastQuery = @'
SET NOCOUNT ON;
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
SET LOCK_TIMEOUT 5000;
DECLARE @today DATE = @businessDate;
DECLARE @startDate DATE = DATEADD(DAY, 1, @today);
DECLARE @endDate DATE = DATEADD(DAY, @daysAhead, @today);
WITH sellableRooms AS (
    SELECT r.roomunkid
    FROM dbo.cfroom_master r
    WHERE ISNULL(r.isactive, 1) = 1
      AND ISNULL(r.isdeleted, 'N') NOT IN ('Y', '1')
      AND ISNULL(r.isvirtualroom, 0) = 0
),
co AS (
    SELECT CAST(ti.chkout_date AS DATE) AS d, COUNT(DISTINCT ti.roomunkid) AS checkouts
    FROM dbo.fdtran_info ti
    INNER JOIN sellableRooms sr ON sr.roomunkid = ti.roomunkid
    WHERE ISNULL(ti.iscancel, 0) = 0 AND ISNULL(ti.isvoid, 0) = 0 AND ISNULL(ti.isnoshow, 0) = 0
      AND ISNULL(ti.statusunkid, 0) NOT IN (3, 5) AND ISNULL(ti.ischeckout, 0) = 0
      AND ti.chkout_date >= @startDate AND ti.chkout_date < DATEADD(DAY, 1, @endDate)
    GROUP BY CAST(ti.chkout_date AS DATE)
),
arr AS (
    SELECT CAST(ti.chkin_date AS DATE) AS d, COUNT(DISTINCT ti.roomunkid) AS arrivals
    FROM dbo.fdtran_info ti
    INNER JOIN sellableRooms sr ON sr.roomunkid = ti.roomunkid
    WHERE ISNULL(ti.iscancel, 0) = 0 AND ISNULL(ti.isvoid, 0) = 0 AND ISNULL(ti.isnoshow, 0) = 0
      AND ISNULL(ti.statusunkid, 0) NOT IN (3, 5) AND ISNULL(ti.ischeckout, 0) = 0
      AND ti.chkin_date >= @startDate AND ti.chkin_date < DATEADD(DAY, 1, @endDate)
    GROUP BY CAST(ti.chkin_date AS DATE)
)
SELECT
    CONVERT(VARCHAR(10), COALESCE(co.d, arr.d), 23) AS forecastDate,
    ISNULL(co.checkouts, 0) AS checkouts,
    ISNULL(arr.arrivals, 0) AS arrivals
FROM co
FULL OUTER JOIN arr ON arr.d = co.d
ORDER BY COALESCE(co.d, arr.d);
'@

# M043 + M040: Single MYT business date and monotonic UTC extraction timestamp per run.
$mytNow = Get-MytNow
$businessDate = $mytNow.ToString('yyyy-MM-dd')
$todayMyt = $businessDate
$businessDateParam = [datetime]::ParseExact($businessDate, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
$extractedAt = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
$configScopeHash = Get-Sha256Hex ("{0}|{1}|{2}|v5" -f $ApiEndpoint.ToLowerInvariant(), $SqlServer.Trim().ToLowerInvariant(), $Database.Trim().ToLowerInvariant())

$sqlBstr = [IntPtr]::Zero
$tokBstr = [IntPtr]::Zero
$plainPass = ''
$plainToken = ''
$phase = 'init'
$state = Read-SyncState -ExpectedScopeHash $configScopeHash

try {
    $phase = 'credentials'
    if ($SqlPassword) {
        $sqlBstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($SqlPassword)
        $plainPass = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($sqlBstr)
    } else {
        $plainPass = Read-DpapiSecretFile -Path $sqlPasswordFile
    }

    if ($ApiToken) {
        $tokBstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($ApiToken)
        $plainToken = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokBstr)
    }

    if (-not $DryRun) { Sync-HotelPublicIp -State $hotelIpState -Token $plainToken }

    $cadence = Resolve-SyncCadence -MytNow $mytNow -State $state -ForceFullForecast ([bool]$ForceFullForecast)
    $forecastTier = [string]$cadence.ForecastTier
    $daysAhead = [int]$cadence.DaysAhead
    $fullReconcile = [bool]$cadence.FullReconcile
    $dailyDue = [bool]$cadence.DailyDue
    $hourlyDue = [bool]$cadence.HourlyDue

    # M089: Keep TrustServerCertificate=$true for local hotel LAN eZee SQL Server (self-signed cert).
    $builder = New-Object System.Data.SqlClient.SqlConnectionStringBuilder
    $builder['Data Source'] = $SqlServer
    $builder['Initial Catalog'] = $Database
    $builder['User ID'] = $SqlUser
    $builder['Password'] = $plainPass
    $builder['ApplicationIntent'] = 'ReadOnly'
    $builder['Application Name'] = 'myoa-ezee-sync'
    $builder['Encrypt'] = $true
    $builder['TrustServerCertificate'] = $true
    $builder['Connect Timeout'] = 15

    $items = New-Object System.Collections.Generic.List[object]
    $blockedRooms = New-Object System.Collections.Generic.List[object]
    $futureByDate = @{}
    $forecastFailed = $false

    $phase = 'sql_rooms'
    Invoke-SqlWithRetry -Action {
        $items.Clear()
        $blockedRooms.Clear()
        $conn = New-Object System.Data.SqlClient.SqlConnection($builder.ConnectionString)
        $conn.Open()
        try {
            $cmd = $conn.CreateCommand()
            $cmd.CommandText = $readOnlyQuery
            $cmd.CommandTimeout = 60
            [void]$cmd.Parameters.Add('@businessDate', [System.Data.SqlDbType]::Date)
            $cmd.Parameters['@businessDate'].Value = $businessDateParam
            $reader = $cmd.ExecuteReader()
            try {
                while ($reader.Read()) {
                    $inHouse = Get-StayInfo -Reader $reader -Prefix 'h'
                    $next = Get-StayInfo -Reader $reader -Prefix 'n'
                    $departed = Get-StayInfo -Reader $reader -Prefix 'd'
                    $guest = $inHouse
                    $nextArrival = $next
                    if (-not $guest -and $next -and $next.checkIn -eq $businessDate) { $guest = $next; $nextArrival = $null }
                    if (-not $guest -and $departed) { $guest = $departed }
                    $departedGuest = $departed
                    if ($guest -and $departed -and $guest.tranId -eq $departed.tranId) { $departedGuest = $null }
                    $resNo = ''
                    $count = 0
                    if ($guest) { $resNo = $guest.reservationNo; $count = $guest.adults + $guest.children }
                    $isBlocked = ([string]$reader['blockStatus'] -eq 'ooo')
                    $blockedBy = [string]$reader['blockedBy']
                    $blockedAt = [string]$reader['blockedAt']
                    $blockReason = [string]$reader['blockReason']
                    if ($isBlocked) {
                        $blockedRooms.Add([PSCustomObject]@{
                            roomNo      = [string]$reader['roomNo']
                            blockedBy   = $blockedBy
                            blockedAt   = $blockedAt
                            blockReason = $blockReason
                        })
                    }
                    $items.Add([PSCustomObject]@{
                        pmsRoomId        = [string]$reader['pmsRoomId']
                        roomNo           = [string]$reader['roomNo']
                        roomType         = [string]$reader['roomType']
                        reservationState = [string]$reader['reservationState']
                        stayKind         = [string]$reader['stayKind']
                        blockStatus      = [string]$reader['blockStatus']
                        isBlocked        = $isBlocked
                        blockedBy        = $blockedBy
                        blockedAt        = $blockedAt
                        blockReason      = $blockReason
                        cleanEventId     = [string]$reader['cleanEventId']
                        cleanliness      = [string]$reader['cleanliness']
                        dirtySince       = [string]$reader['dirtySince']
                        cleanedAt        = [string]$reader['cleanedAt']
                        dirtyReason      = [string]$reader['dirtyReason']
                        reservationNo    = $resNo
                        guestCount       = $count
                        guest            = $guest
                        departedGuest    = $departedGuest
                        nextArrival      = $nextArrival
                    })
                }
            } finally {
                $reader.Close()
            }
        } finally {
            $conn.Close()
        }
    }

    # M088: Forecast query failure is isolated so live room-status delivery still succeeds.
    $phase = 'sql_forecast'
    try {
        Invoke-SqlWithRetry -Action {
            $futureByDate.Clear()
            $fconn = New-Object System.Data.SqlClient.SqlConnection($builder.ConnectionString)
            $fconn.Open()
            try {
                $fcmd = $fconn.CreateCommand()
                $fcmd.CommandText = $forecastQuery
                $fcmd.CommandTimeout = 60
                [void]$fcmd.Parameters.Add('@businessDate', [System.Data.SqlDbType]::Date)
                $fcmd.Parameters['@businessDate'].Value = $businessDateParam
                [void]$fcmd.Parameters.Add('@daysAhead', [System.Data.SqlDbType]::Int)
                $fcmd.Parameters['@daysAhead'].Value = $daysAhead
                $freader = $fcmd.ExecuteReader()
                try {
                    while ($freader.Read()) {
                        $dKey = [string]$freader['forecastDate']
                        $futureByDate[$dKey] = @{
                            checkouts = [int]$freader['checkouts']
                            arrivals  = [int]$freader['arrivals']
                        }
                    }
                } finally {
                    $freader.Close()
                }
            } finally {
                $fconn.Close()
            }
        }
    } catch {
        $forecastFailed = $true
        $fErr = Format-SanitizedError -Message $_.Exception.Message -SecretToken $plainToken -SecretPass $plainPass
        $state.lastFailure = [ordered]@{
            phase      = 'sql_forecast'
            at         = $extractedAt
            errorClass = $_.Exception.GetType().Name
            message    = $fErr
        }
        $warnMsg = ("[{0}] [MyCiti-Integrated-PMS-Sync] [WARN] Forecast SQL failed; proceeding with room-only delivery: {1}" -f $mytNow.ToString('yyyy-MM-dd HH:mm:ss'), $fErr)
        Write-Warning $warnMsg
        Write-SyncLog -Message $warnMsg
    }

    $forecastRows = New-Object System.Collections.Generic.List[object]
    if (-not $forecastFailed) {
        for ($off = 1; $off -le $daysAhead; $off++) {
            $dKey = $businessDateParam.AddDays($off).ToString('yyyy-MM-dd')
            $counts = if ($futureByDate.ContainsKey($dKey)) { $futureByDate[$dKey] } else { @{ checkouts = 0; arrivals = 0 } }
            $forecastRows.Add([PSCustomObject]@{
                date      = $dKey
                checkouts = [int]$counts.checkouts
                arrivals  = [int]$counts.arrivals
                tier      = $forecastTier
            })
        }
    }

    # Day 0 (today): derived from room-status rows already read (zero extra SQL read).
    # M039: Count all distinct same-day departures including turnovers (arrival_expected_after_checkout and reoccupied rooms with departedGuest).
    $todayTotal = $items.Count
    $todayOccupied = 0; $todayCheckouts = 0; $todayArrivals = 0; $todayStayovers = 0
    foreach ($it in $items) {
        $rs = [string]$it.reservationState
        $sk = [string]$it.stayKind
        $inHouseNow = ($rs -eq 'occupied' -or $rs -eq 'stayover' -or $rs -eq 'due_out')
        if ($inHouseNow) { $todayOccupied++ }
        $hasCheckoutToday = ($rs -eq 'due_out') -or ($sk -eq 'departed_today') -or ($sk -eq 'arrival_expected_after_checkout') -or ($null -ne $it.departedGuest)
        if ($hasCheckoutToday) { $todayCheckouts++ }
        if ($sk -eq 'stayover') { $todayStayovers++ }
        $arrivedToday = ($sk -eq 'arrival_checked_in') -or ($rs -eq 'due_in') -or ($it.guest -and ([string]$it.guest.checkIn -eq $businessDate) -and $inHouseNow)
        if ($arrivedToday) { $todayArrivals++ }
    }
    $todayRow = [PSCustomObject]@{
        date          = $businessDate
        totalRooms    = $todayTotal
        occupiedRooms = $todayOccupied
        occupancyPct  = (Get-LoadPct -Occupied $todayOccupied -Total $todayTotal)
        checkouts     = $todayCheckouts
        arrivals      = $todayArrivals
        stayovers     = $todayStayovers
        tier          = $(if ($fullReconcile -and -not $forecastFailed) { 'daily' } else { '5min' })
    }
    $allForecast = New-Object System.Collections.Generic.List[object]
    $allForecast.Add($todayRow)
    foreach ($f in $forecastRows) { $allForecast.Add($f) }

    if ($DryRun) {
        $counts = $items | Group-Object -Property reservationState | ForEach-Object { "$($_.Name)=$($_.Count)" }
        Write-Output ("[MyCiti-Integrated-PMS-Sync] DryRun Date={0} Rooms={1} Blocked={2} States=({3}) ForecastTier={4} ForecastDays={5} ForecastFailed={6} TodayOccupied={7}/{8} TodayCO={9}" -f $businessDate, $items.Count, $blockedRooms.Count, ($counts -join ', '), $forecastTier, $allForecast.Count, $forecastFailed, $todayOccupied, $todayTotal, $todayCheckouts)
        return
    }

    # Per-room and per-date fingerprints.
    $roomHashes = @{}
    foreach ($it in $items) { $roomHashes[[string]$it.roomNo] = Get-Sha256Hex (ConvertTo-StableJson $it) }
    $forecastHashes = @{}
    foreach ($f in $allForecast) {
        if ($f.PSObject.Properties['occupiedRooms']) {
            $forecastHashes[[string]$f.date] = Get-Sha256Hex ("{0}|{1}|{2}|{3}|{4}|{5}" -f $f.totalRooms, $f.occupiedRooms, ([double]$f.occupancyPct).ToString('0.0', [Globalization.CultureInfo]::InvariantCulture), $f.checkouts, $f.arrivals, $f.stayovers)
        } else {
            $forecastHashes[[string]$f.date] = Get-Sha256Hex ("co|{0}|{1}" -f $f.checkouts, $f.arrivals)
        }
    }

    # M218: Detect retired/removed PMS rooms only on verified non-empty full reconciliation.
    $retiredRooms = @()
    if ($fullReconcile -and $items.Count -gt 0) {
        $retiredRooms = @($state.rooms.Keys | Where-Object { -not $roomHashes.ContainsKey($_) })
    }

    if ($fullReconcile) {
        $sendRooms = @($items.ToArray())
        $sendForecast = @($allForecast.ToArray())
        $deltaMode = $false
    } else {
        $sendRooms = @($items | Where-Object { (-not $state.rooms.ContainsKey([string]$_.roomNo)) -or ($state.rooms[[string]$_.roomNo] -ne $roomHashes[[string]$_.roomNo]) })
        $sendForecast = @($allForecast | Where-Object { (-not $state.forecast.ContainsKey([string]$_.date)) -or ($state.forecast[[string]$_.date] -ne $forecastHashes[[string]$_.date]) })
        $deltaMode = $true
    }
    $sentRoomNos = @($sendRooms | ForEach-Object { [string]$_.roomNo })
    $sendBlocked = @($blockedRooms | Where-Object { $sentRoomNos -contains [string]$_.roomNo })

    $nowStamp = $mytNow.ToString('yyyy-MM-ddTHH:mm:ss')
    if (-not $fullReconcile -and $sendRooms.Count -eq 0 -and $sendForecast.Count -eq 0 -and $retiredRooms.Count -eq 0) {
        # M286: Rewrite sync-state.json only when checkpoint metadata actually changed.
        $stateChanged = $false
        if ($hourlyDue -and -not $forecastFailed) {
            if ($state.lastHourlySlot -ne $cadence.CurrentHourlySlot) {
                $state.lastHourlySlot = $cadence.CurrentHourlySlot
                $state.lastHourlyForecastAt = $nowStamp
                $stateChanged = $true
            }
        }
        if (-not $forecastFailed -and $null -ne $state.lastFailure) {
            $state.lastFailure = $null
            $stateChanged = $true
        }
        if ($stateChanged) { Write-SyncState -State $state }
        $skipMsg = ("[{0}] [MyCiti-Integrated-PMS-Sync] No changes detected; skipped upload (Tier={1} Date={2})" -f $mytNow.ToString('yyyy-MM-dd HH:mm:ss'), $forecastTier, $businessDate)
        Write-Output $skipMsg
        Write-SyncLog -Message $skipMsg
        return
    }

    $phase = 'http_upload'
    $bodyObj = [ordered]@{
        actorId          = 'ezee-windows-sync'
        source           = 'PMS_NextGen'
        readOnlyVerified = $true
        businessDate     = $businessDate
        extractedAt      = $extractedAt
        applyOccupancy   = [bool]$ApplyOccupancy
        schemaVersion    = 5
        deltaMode        = $deltaMode
        rooms            = @($sendRooms)
        blockedRooms     = @($sendBlocked)
        retiredRooms     = @($retiredRooms)
        forecast         = @($sendForecast)
    }

    $jsonBody = ConvertTo-Json -InputObject $bodyObj -Depth 8
    $jsonBytes = [System.Text.Encoding]::UTF8.GetBytes($jsonBody)
    $headers = @{
        'x-ezee-token' = $plainToken
    }

    $response = Invoke-HttpWithRetry -Action {
        Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$ApiEndpoint/api/pms/ezee/sync" -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $jsonBytes -TimeoutSec 30
    }
    if ([int]$response.StatusCode -lt 200 -or [int]$response.StatusCode -ge 300) {
        throw ("MyOA sync upload failed with HTTP " + $response.StatusCode)
    }
    $result = $response.Content | ConvertFrom-Json

    # M087: Validate response ok flag and per-room accepted/rejected identifiers before persisting fingerprints.
    if ($result -and $result.PSObject.Properties['ok'] -and (-not [bool]$result.ok)) {
        $srvErr = if ($result.PSObject.Properties['error'] -and $result.error) { [string]$result.error } else { 'Server returned ok=false' }
        throw ("MyOA sync rejected by server: " + $srvErr)
    }

    $rejectedRooms = @{}
    foreach ($rejField in @('rejectedRooms', 'unmappedRooms', 'unknownRooms')) {
        if ($result -and $result.PSObject.Properties[$rejField] -and $result.$rejField) {
            foreach ($entry in @($result.$rejField)) {
                $rNo = if ($entry -is [string]) { $entry } elseif ($entry -and $entry.PSObject.Properties['roomNo']) { [string]$entry.roomNo } else { '' }
                if ($rNo) { $rejectedRooms[$rNo] = $true }
            }
        }
    }
    $hasExplicitAccepted = ($result -and $result.PSObject.Properties['acceptedRooms'] -and $null -ne $result.acceptedRooms)
    $acceptedRooms = @{}
    if ($hasExplicitAccepted) {
        foreach ($entry in @($result.acceptedRooms)) {
            $rNo = if ($entry -is [string]) { $entry } elseif ($entry -and $entry.PSObject.Properties['roomNo']) { [string]$entry.roomNo } else { '' }
            if ($rNo) { $acceptedRooms[$rNo] = $true }
        }
    }

    if ($fullReconcile) { $state.rooms = @{} }
    foreach ($n in $roomHashes.Keys) {
        if ($fullReconcile -or $sentRoomNos -contains $n) {
            $isAccepted = (-not $rejectedRooms.ContainsKey($n)) -and ((-not $hasExplicitAccepted) -or $acceptedRooms.ContainsKey($n))
            if ($isAccepted) {
                $state.rooms[$n] = $roomHashes[$n]
            } else {
                if ($state.rooms.ContainsKey($n)) { $state.rooms.Remove($n) }
            }
        }
    }
    if (-not $deltaMode) {
        foreach ($k in @($state.rooms.Keys)) { if (-not $roomHashes.ContainsKey($k)) { $state.rooms.Remove($k) } }
    }

    $forecastAccepted = $true
    if ($result -and $result.PSObject.Properties['forecastAccepted'] -and (-not [bool]$result.forecastAccepted)) {
        $forecastAccepted = $false
    }
    if ($forecastAccepted) {
        foreach ($d in $forecastHashes.Keys) { $state.forecast[$d] = $forecastHashes[$d] }
        foreach ($k in @($state.forecast.Keys)) { if ($k -lt $todayMyt) { $state.forecast.Remove($k) } }
    }

    # M088 + M217 + M283: Advance each tier's checkpoint ONLY after its own successful upload.
    if (-not $forecastFailed -and $forecastAccepted) {
        if ($dailyDue) {
            $state.lastDailyForecastDate = [string]$cadence.DailyCheckpointDate
            $state.lastHourlySlot = $cadence.CurrentHourlySlot
            $state.lastHourlyForecastAt = $nowStamp
        } elseif ($hourlyDue) {
            $state.lastHourlySlot = $cadence.CurrentHourlySlot
            $state.lastHourlyForecastAt = $nowStamp
        }
        $state.lastFailure = $null
    }

    # M220: Honor server-requested full reconciliation on next run if present.
    if ($result -and (($result.PSObject.Properties['forceFullSync'] -and [bool]$result.forceFullSync) -or ($result.PSObject.Properties['reconcileRequested'] -and [bool]$result.reconcileRequested))) {
        $state.lastDailyForecastDate = ''
    }

    $state.configScopeHash = $configScopeHash
    Write-SyncState -State $state

    $prop = { param($o, $n) if ($o -and $o.PSObject.Properties[$n]) { $o.PSObject.Properties[$n].Value } else { '' } }
    $summary = ("[{0}] [MyCiti-Integrated-PMS-Sync] Batch={1} Tier={2} Delta={3} SentRooms={4}/{5} RejectedRooms={6} Retired={7} SentForecast={8} Processed={9} Updated={10} ForecastUpdated={11} SkippedNoChange={12} Blocked={13}" -f $mytNow.ToString('yyyy-MM-dd HH:mm:ss'), (& $prop $result 'syncBatchId'), $forecastTier, $deltaMode, $sendRooms.Count, $items.Count, $rejectedRooms.Count, $retiredRooms.Count, $sendForecast.Count, (& $prop $result 'processed'), (& $prop $result 'updatedRooms'), (& $prop $result 'forecastUpdated'), (& $prop $result 'skippedNoChange'), $blockedRooms.Count)
    Write-Output $summary
    Write-SyncLog -Message $summary
} catch {
    # M088: Durable sanitized failure logging to both sync.log and sync-state.json.
    $sanitized = Format-SanitizedError -Message $_.Exception.Message -SecretToken $plainToken -SecretPass $plainPass
    $errStamp = (Get-MytNow).ToString('yyyy-MM-dd HH:mm:ss')
    $errLine = ("[{0}] [MyCiti-Integrated-PMS-Sync] [ERROR] Phase={1} Type={2} Message={3}" -f $errStamp, $phase, $_.Exception.GetType().Name, $sanitized)
    Write-SyncLog -Message $errLine
    try {
        $prevRetry = 0
        if ($state.lastFailure -and $state.lastFailure.PSObject -and $state.lastFailure.PSObject.Properties['retryCount']) {
            $prevRetry = [int]$state.lastFailure.retryCount
        } elseif ($state.lastFailure -is [System.Collections.IDictionary] -and $state.lastFailure.Contains('retryCount')) {
            $prevRetry = [int]$state.lastFailure['retryCount']
        }
        $state.lastFailure = [ordered]@{
            phase      = $phase
            at         = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
            retryCount = ($prevRetry + 1)
            errorClass = $_.Exception.GetType().Name
            message    = $sanitized
        }
        Write-SyncState -State $state
    } catch {
        Write-Warning ("Failed to persist failure record: " + $_.Exception.Message)
    }
    throw
} finally {
    if ($sqlBstr -ne [IntPtr]::Zero) { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($sqlBstr) }
    if ($tokBstr -ne [IntPtr]::Zero) { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokBstr) }
    if ($sha256) { $sha256.Dispose() }
}

# SIG # Begin signature block
# MIIkpgYJKoZIhvcNAQcCoIIklzCCJJMCAQExDzANBglghkgBZQMEAgEFADB5Bgor
# BgEEAYI3AgEEoGswaTA0BgorBgEEAYI3AgEeMCYCAwEAAAQQH8w7YFlLCE63JNLG
# KX7zUQIBAAIBAAIBAAIBAAIBADAxMA0GCWCGSAFlAwQCAQUABCD0wSySygQvw1jV
# OLq3ssk8JbhifLVkpsOnukZloPeBKaCCCYwwggTCMIIDKqADAgECAhQD+bIdWNdz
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
# iqdOEwuZ2eGcpLfkdO/OBatIbNzqTDGCGnAwghpsAgEBMH8wZzELMAkGA1UEBhMC
# TVkxIjAgBgNVBAoMGU15Q2l0aSBIb3RlbCBLdWFsYSBMdW1wdXIxCzAJBgNVBAsM
# AklUMScwJQYDVQQDDB5NeUNpdGkgSG90ZWwgQ29kZSBTaWduaW5nIFJvb3QCFAP5
# sh1Y13OhEtHa9oIwZRkj9D7pMA0GCWCGSAFlAwQCAQUAoIG+MBkGCSqGSIb3DQEJ
# AzEMBgorBgEEAYI3AgEEMBwGCSqGSIb3DQEJBTEPFw0yNjEyMjkwNjM1MDlaMBwG
# CisGAQQBgjcCAQsxDjAMBgorBgEEAYI3AgEVMC8GCSqGSIb3DQEJBDEiBCDRqzPO
# iVlMru44LEmajJne06p7JD8edtNbaDiQRSIGrzA0BgorBgEEAYI3AgEMMSYwJKAi
# gSBNeUNpdGkgSG90ZWwgKGluLWhvdXNlIHNvZnR3YXJlKTANBgkqhkiG9w0BAQEF
# AASCAYC+cTD3Ffz6FOtigoXkFuuIDHQYvUgo+PmiHpJXjf0cKMzfPLEtxPOcrCcl
# hEEKK3hc/aViEzDuXG6IdQlF1TzUJv3HN/Z1li9AaSKERon1mXFRV38LxNbCy/sZ
# AaevagtW710dA3cOk3cG1X8X0FeDBJabgG+cjE+QHA3KPZW2fvD7dRgz8kJ3JyII
# 0dTwe12teiRCzD2Ho16c8tlkOnuSBVc48mr0Bxj683LMjdOVrEtIs8RG4rRafVj9
# HVO71xhGTKsWYb1+kPfZaUNsPHuVbBokH9SznbTxdAvr5cyR4Jn8fgjqHPk2yAhX
# C0TdoHIESyczbVths2L2GtJvuMoPIe9Wn9gRx2MVU322ZDGaS9Z3+kuabxURT6vQ
# ZZbsY3ECgT5vd2zXOYIf0fOg1xJQR1nF6d6bpSNlsjl7JNdBs58o5gUvsJs7ytEs
# g+A8cqxcjTQd169dm9SzpDn24lG5c7/BXFJUKlGr2xDNbjDGxJZpj4QilFnPEBNy
# co5/QeShgheBMIIXfQYKKwYBBAGCNwMDATGCF20wghdpBgkqhkiG9w0BBwKgghda
# MIIXVgIBAzEPMA0GCWCGSAFlAwQCAQUAMIGBBgsqhkiG9w0BCRABBKByBHAwbgIB
# AQYJYIZIAYb9bAcBMDEwDQYJYIZIAWUDBAIBBQAEIACXXNbaOc38iJNwB3ytmadu
# 46+vUC0RMbnzCw6Fyb3uAhBq/9QxXNv1AauZSga2NBuOGA8yMDI2MTIyOTA2MzUw
# OVoCCCCcl0GcNQU7oIITOjCCBu0wggTVoAMCAQICEAhP3DNPfkVO28MPj/mSGDUw
# DQYJKoZIhvcNAQELBQAwaTELMAkGA1UEBhMCVVMxFzAVBgNVBAoTDkRpZ2lDZXJ0
# LCBJbmMuMUEwPwYDVQQDEzhEaWdpQ2VydCBUcnVzdGVkIEc0IFRpbWVTdGFtcGlu
# ZyBSU0E0MDk2IFNIQTI1NiAyMDI1IENBMTAeFw0yNjA4MDUwMDAwMDBaFw0zNzEx
# MDQyMzU5NTlaMGMxCzAJBgNVBAYTAlVTMRcwFQYDVQQKEw5EaWdpQ2VydCwgSW5j
# LjE7MDkGA1UEAxMyRGlnaUNlcnQgU0hBMjU2IFJTQTQwOTYgVGltZXN0YW1wIFJl
# c3BvbmRlciAyMDI2IDEwggIiMA0GCSqGSIb3DQEBAQUAA4ICDwAwggIKAoICAQC2
# e6byyf7NSvjUm0xls/04xjD4fAkOkbnGQi7+Wpx81iYxfzViaxSIctuH3KSl5YEY
# pMuFgGsA31N2D9ATMbfZdw5uaAhuWevQKhDdZIB4NnqcfpfpWQXJiQnDdAElETC+
# bhSEvNLGbA8DtwUpFMQ4yyYQSPqomT92osQAv6hBi47ATZS6JfVWe6XxhF4jJZ3i
# SAuf2Cros1czRSmWRHqMv9AfGZvp8ygYElhudpQjtcPpwoOl6QrZJUyV3iINvN4c
# O05prGV0fkjG426xDr2d3z9lcSIHkdvGPdGUrXdxfVbgOUVcp2/8ISEzwKPW++Wa
# +E2ujI91EZtukGWDJ/xZ27k3oHKEXBRGfRTqjOU+jE3ba/5++JSE/7oNHnjs5mek
# ExYN96LV/mxUbCKJb8pBNY4r3uD7hEmk/M81XhVgwDA7aMzYC3LZBg9WY5BMmbSa
# y5ecmtJuXaB/0nKWmQmVZeqTVDgsmzHP5MQuhAJkiWNuC9MmCg9TZHXbJ2/yLVSo
# v9p16UDTLtT0+aa1vN71fHeu1qMLlLNB3WOB/ADCxr3S/1hxI92Z6jKgEED/btwI
# vbfuXkNNhg8MtDg43c4tMZae9FvqMOt/9PvmAxF9TNIsIFB8G6yb36ZJZGUL8N/p
# L971DyLXcK6HM5PYnH5X+eVtczhCgHCVQCF6XDAlPQIDAQABo4IBlTCCAZEwDAYD
# VR0TAQH/BAIwADAdBgNVHQ4EFgQUFMljijAu1Er7bpTz5uNAfvXszeIwHwYDVR0j
# BBgwFoAU729TSunkBnx6yuKQVvYv1Ensy04wDgYDVR0PAQH/BAQDAgeAMBYGA1Ud
# JQEB/wQMMAoGCCsGAQUFBwMIMIGVBggrBgEFBQcBAQSBiDCBhTAkBggrBgEFBQcw
# AYYYaHR0cDovL29jc3AuZGlnaWNlcnQuY29tMF0GCCsGAQUFBzAChlFodHRwOi8v
# Y2FjZXJ0cy5kaWdpY2VydC5jb20vRGlnaUNlcnRUcnVzdGVkRzRUaW1lU3RhbXBp
# bmdSU0E0MDk2U0hBMjU2MjAyNUNBMS5jcnQwXwYDVR0fBFgwVjBUoFKgUIZOaHR0
# cDovL2NybDMuZGlnaWNlcnQuY29tL0RpZ2lDZXJ0VHJ1c3RlZEc0VGltZVN0YW1w
# aW5nUlNBNDA5NlNIQTI1NjIwMjVDQTEuY3JsMCAGA1UdIAQZMBcwCAYGZ4EMAQQC
# MAsGCWCGSAGG/WwHATANBgkqhkiG9w0BAQsFAAOCAgEAjcU6YR6dUgrfmawJgH59
# KECxa9Ji8sEi2g10CBDaMiqsaxWyW5cwlT/6ZF5sFznazqVsoC85U9dqLOYqQwst
# +UQQoNlDHgKRLa3xoc+OReFreFhnTXSG0Vrd2E2CZqUfm+5a+He1MJ/h+tNLuA+0
# Zzhn/Fo+FDYAHWZHx4R79ZsfRFYe9UiXpXBDf6DkUo183Y38NYmR/XfDYf7YZ+oR
# 9t3flbDwK+hgGMs0gNNp1w9Z2CyOyI5or/sSwomAuNQ0hWC9xoU4stD8aWsD7Rkc
# mgVRs6vlIk3zPKQ+ylcheWkMlj+CoVRlFE55pv0ZWCaFt04lwP/rdGHE9qEVQZty
# RE42ox7oNgC/r+Y4bSlZ3dw9K2x1xLtu6PkPKeLBFjzKigwfqm3Hm+k/+lnME8F5
# kPZTgiy2HLEHklpryqs6QHnPXrRNeIzkAMyylnRN8P0wmirS0WkU+ywpEWFZ4QNg
# +9xS43tTuW9x0eXh7NDc1P/sV+zWxHXKH8tFt1ncHdVzqrZaYPyYMLSn2TOXajve
# JW1L3joiQSPsWRGxkbDDW15jERFE4LvjnGu2O9zD1nLJSMdlYZEikl4w2w+q4IN/
# R+TIe0H4ngCI1moJCTbevGH4punIxM1Uoi0nmX3ZK+XbRT01uowE5ViXWHng0Rgs
# mrX/EdYUo80r3TfMlkD0/YMwgga0MIIEnKADAgECAhANx6xXBf8hmS5AQyIMOkmG
# MA0GCSqGSIb3DQEBCwUAMGIxCzAJBgNVBAYTAlVTMRUwEwYDVQQKEwxEaWdpQ2Vy
# dCBJbmMxGTAXBgNVBAsTEHd3dy5kaWdpY2VydC5jb20xITAfBgNVBAMTGERpZ2lD
# ZXJ0IFRydXN0ZWQgUm9vdCBHNDAeFw0yNTA1MDcwMDAwMDBaFw0zODAxMTQyMzU5
# NTlaMGkxCzAJBgNVBAYTAlVTMRcwFQYDVQQKEw5EaWdpQ2VydCwgSW5jLjFBMD8G
# A1UEAxM4RGlnaUNlcnQgVHJ1c3RlZCBHNCBUaW1lU3RhbXBpbmcgUlNBNDA5NiBT
# SEEyNTYgMjAyNSBDQTEwggIiMA0GCSqGSIb3DQEBAQUAA4ICDwAwggIKAoICAQC0
# eDHTCphBcr48RsAcrHXbo0ZodLRRF51NrY0NlLWZloMsVO1DahGPNRcybEKq+Ruw
# OnPhof6pvF4uGjwjqNjfEvUi6wuim5bap+0lgloM2zX4kftn5B1IpYzTqpyFQ/4B
# t0mAxAHeHYNnQxqXmRinvuNgxVBdJkf77S2uPoCj7GH8BLuxBG5AvftBdsOECS1U
# kxBvMgEdgkFiDNYiOTx4OtiFcMSkqTtF2hfQz3zQSku2Ws3IfDReb6e3mmdglTca
# arps0wjUjsZvkgFkriK9tUKJm/s80FiocSk1VYLZlDwFt+cVFBURJg6zMUjZa/zb
# CclF83bRVFLeGkuAhHiGPMvSGmhgaTzVyhYn4p0+8y9oHRaQT/aofEnS5xLrfxnG
# pTXiUOeSLsJygoLPp66bkDX1ZlAeSpQl92QOMeRxykvq6gbylsXQskBBBnGy3tW/
# AMOMCZIVNSaz7BX8VtYGqLt9MmeOreGPRdtBx3yGOP+rx3rKWDEJlIqLXvJWnY0v
# 5ydPpOjL6s36czwzsucuoKs7Yk/ehb//Wx+5kMqIMRvUBDx6z1ev+7psNOdgJMoi
# wOrUG2ZdSoQbU2rMkpLiQ6bGRinZbI4OLu9BMIFm1UUl9VnePs6BaaeEWvjJSjNm
# 2qA+sdFUeEY0qVjPKOWug/G6X5uAiynM7Bu2ayBjUwIDAQABo4IBXTCCAVkwEgYD
# VR0TAQH/BAgwBgEB/wIBADAdBgNVHQ4EFgQU729TSunkBnx6yuKQVvYv1Ensy04w
# HwYDVR0jBBgwFoAU7NfjgtJxXWRM3y5nP+e6mK4cD08wDgYDVR0PAQH/BAQDAgGG
# MBMGA1UdJQQMMAoGCCsGAQUFBwMIMHcGCCsGAQUFBwEBBGswaTAkBggrBgEFBQcw
# AYYYaHR0cDovL29jc3AuZGlnaWNlcnQuY29tMEEGCCsGAQUFBzAChjVodHRwOi8v
# Y2FjZXJ0cy5kaWdpY2VydC5jb20vRGlnaUNlcnRUcnVzdGVkUm9vdEc0LmNydDBD
# BgNVHR8EPDA6MDigNqA0hjJodHRwOi8vY3JsMy5kaWdpY2VydC5jb20vRGlnaUNl
# cnRUcnVzdGVkUm9vdEc0LmNybDAgBgNVHSAEGTAXMAgGBmeBDAEEAjALBglghkgB
# hv1sBwEwDQYJKoZIhvcNAQELBQADggIBABfO+xaAHP4HPRF2cTC9vgvItTSmf83Q
# h8WIGjB/T8ObXAZz8OjuhUxjaaFdleMM0lBryPTQM2qEJPe36zwbSI/mS83afsl3
# YTj+IQhQE7jU/kXjjytJgnn0hvrV6hqWGd3rLAUt6vJy9lMDPjTLxLgXf9r5nWMQ
# wr8Myb9rEVKChHyfpzee5kH0F8HABBgr0UdqirZ7bowe9Vj2AIMD8liyrukZ2iA/
# wdG2th9y1IsA0QF8dTXqvcnTmpfeQh35k5zOCPmSNq1UH410ANVko43+Cdmu4y81
# hjajV/gxdEkMx1NKU4uHQcKfZxAvBAKqMVuqte69M9J6A47OvgRaPs+2ykgcGV00
# TYr2Lr3ty9qIijanrUR3anzEwlvzZiiyfTPjLbnFRsjsYg39OlV8cipDoq7+qNNj
# qFzeGxcytL5TTLL4ZaoBdqbhOhZ3ZRDUphPvSRmMThi0vw9vODRzW6AxnJll38F0
# cuJG7uEBYTptMSbhdhGQDpOXgpIUsWTjd6xpR6oaQf/DJbg3s6KCLPAlZ66RzIg9
# sC+NJpud/v4+7RWsWCiKi9EOLLHfMR2ZyJ/+xhCx9yHbxtl5TPau1j/1MIDpMPx0
# LckTetiSuEtQvLsNz3Qbp7wGWqbIiOWCnb5WqxL3/BAPvIXKUjPSxyZsq8WhbaM2
# tszWkPZPubdcMIIFjTCCBHWgAwIBAgIQDpsYjvnQLefv21DiCEAYWjANBgkqhkiG
# 9w0BAQwFADBlMQswCQYDVQQGEwJVUzEVMBMGA1UEChMMRGlnaUNlcnQgSW5jMRkw
# FwYDVQQLExB3d3cuZGlnaWNlcnQuY29tMSQwIgYDVQQDExtEaWdpQ2VydCBBc3N1
# cmVkIElEIFJvb3QgQ0EwHhcNMjIwODAxMDAwMDAwWhcNMzExMTA5MjM1OTU5WjBi
# MQswCQYDVQQGEwJVUzEVMBMGA1UEChMMRGlnaUNlcnQgSW5jMRkwFwYDVQQLExB3
# d3cuZGlnaWNlcnQuY29tMSEwHwYDVQQDExhEaWdpQ2VydCBUcnVzdGVkIFJvb3Qg
# RzQwggIiMA0GCSqGSIb3DQEBAQUAA4ICDwAwggIKAoICAQC/5pBzaN675F1KPDAi
# MGkz7MKnJS7JIT3yithZwuEppz1Yq3aaza57G4QNxDAf8xukOBbrVsaXbR2rsnny
# yhHS5F/WBTxSD1Ifxp4VpX6+n6lXFllVcq9ok3DCsrp1mWpzMpTREEQQLt+C8weE
# 5nQ7bXHiLQwb7iDVySAdYyktzuxeTsiT+CFhmzTrBcZe7FsavOvJz82sNEBfsXpm
# 7nfISKhmV1efVFiODCu3T6cw2Vbuyntd463JT17lNecxy9qTXtyOj4DatpGYQJB5
# w3jHtrHEtWoYOAMQjdjUN6QuBX2I9YI+EJFwq1WCQTLX2wRzKm6RAXwhTNS8rhsD
# dV14Ztk6MUSaM0C/CNdaSaTC5qmgZ92kJ7yhTzm1EVgX9yRcRo9k98FpiHaYdj1Z
# XUJ2h4mXaXpI8OCiEhtmmnTK3kse5w5jrubU75KSOp493ADkRSWJtppEGSt+wJS0
# 0mFt6zPZxd9LBADMfRyVw4/3IbKyEbe7f/LVjHAsQWCqsWMYRJUadmJ+9oCw++hk
# pjPRiQfhvbfmQ6QYuKZ3AeEPlAwhHbJUKSWJbOUOUlFHdL4mrLZBdd56rF+NP8m8
# 00ERElvlEFDrMcXKchYiCd98THU/Y+whX8QgUWtvsauGi0/C1kVfnSD8oR7FwI+i
# sX4KJpn15GkvmB0t9dmpsh3lGwIDAQABo4IBOjCCATYwDwYDVR0TAQH/BAUwAwEB
# /zAdBgNVHQ4EFgQU7NfjgtJxXWRM3y5nP+e6mK4cD08wHwYDVR0jBBgwFoAUReui
# r/SSy4IxLVGLp6chnfNtyA8wDgYDVR0PAQH/BAQDAgGGMHkGCCsGAQUFBwEBBG0w
# azAkBggrBgEFBQcwAYYYaHR0cDovL29jc3AuZGlnaWNlcnQuY29tMEMGCCsGAQUF
# BzAChjdodHRwOi8vY2FjZXJ0cy5kaWdpY2VydC5jb20vRGlnaUNlcnRBc3N1cmVk
# SURSb290Q0EuY3J0MEUGA1UdHwQ+MDwwOqA4oDaGNGh0dHA6Ly9jcmwzLmRpZ2lj
# ZXJ0LmNvbS9EaWdpQ2VydEFzc3VyZWRJRFJvb3RDQS5jcmwwEQYDVR0gBAowCDAG
# BgRVHSAAMA0GCSqGSIb3DQEBDAUAA4IBAQBwoL9DXFXnOF+go3QbPbYW1/e/Vwe9
# mqyhhyzshV6pGrsi+IcaaVQi7aSId229GhT0E0p6Ly23OO/0/4C5+KH38nLeJLxS
# A8hO0Cre+i1Wz/n096wwepqLsl7Uz9FDRJtDIeuWcqFItJnLnU+nBgMTdydE1Od/
# 6Fmo8L8vC6bp8jQ87PcDx4eo0kxAGTVGamlUsLihVo7spNU96LHc/RzY9HdaXFSM
# b++hUD38dglohJ9vytsgjTVgHAIDyyCwrFigDkBjxZgiwbJZ9VVrzyerbHbObyMt
# 9H5xaiNrIv8SuFQtJ37YOtnwtoeW/VvRXKwYw02fc7cBqZ9Xql4o4rmUMYIDfDCC
# A3gCAQEwfTBpMQswCQYDVQQGEwJVUzEXMBUGA1UEChMORGlnaUNlcnQsIEluYy4x
# QTA/BgNVBAMTOERpZ2lDZXJ0IFRydXN0ZWQgRzQgVGltZVN0YW1waW5nIFJTQTQw
# OTYgU0hBMjU2IDIwMjUgQ0ExAhAIT9wzT35FTtvDD4/5khg1MA0GCWCGSAFlAwQC
# AQUAoIHRMBoGCSqGSIb3DQEJAzENBgsqhkiG9w0BCRABBDAcBgkqhkiG9w0BCQUx
# DxcNMjYxMjI5MDYzNTA5WjArBgsqhkiG9w0BCRACDDEcMBowGDAWBBRR2avaA0lz
# 2E9CZqykgkjms2nEOTAvBgkqhkiG9w0BCQQxIgQgQ/QE3skWLB2swp3ixIROd8ZP
# 2xMEWpAheXy3iMgMoXAwNwYLKoZIhvcNAQkQAi8xKDAmMCQwIgQgLaCdp/QTH5/n
# LbbF5unJZWdVrwQ/HqdCzA0hIOFB6/wwDQYJKoZIhvcNAQEBBQAEggIAe3XoNUOy
# hpUBiREXPAPgfkla/mvf4D7gUAdLbaOpOV4Nq9qMQnhjTy+mZ5D/zz4zcLB7MLOb
# tmzSU8Y9YHdFM9bAtZah3naBZUH+nejY18BqCAtKAnO6I+uDPtegyojc/cLJUiEc
# 17JWKE23ts+5qKPr2WVIpj6raiES/Jz0otZ3yOebrA+gRwp1YenWDTo/iI+5frYG
# QDHpRbuTPToD6oqlEkB6XO8sDwSFPYXKh+OIU5JSSg2v7zTRYByRB3cWCGdvS23p
# +CbUQWslkvqqllilkPl2gsJIsJ2HJcPU+ieq6NNyvIBzPUgSUBvlJXmcbK1ovJXA
# btIRK4k2jxCUFBgwM+ljTB0qT30GxMbrg1Sd/p8ChOJZokLVNuVi+XLfSqZMIiUR
# Oai+8LRlrHlWV2iroOCM8kQ9rDBMA2QU/vLWNXThdadptSJZrsRn1mYDJ/uieflx
# RAGx9Q5giW87opkd7QB9HoNvXgGg+ck/sbOe+kMj6pYk/8+hRU/ppnJeK7E5ZhRj
# nZyEBzPcllejysuvQvO+jCmkKgkykLDHkmfyIn3ruzcH6t0SdghbH2/DSQ2+SAh0
# 8EQJj27z8GMv0lZRMhi956YcXhy+HP4k2pfkukiP3grcjx2xmcROjz9I61Kw+/wK
# fSMvG+ybHKTpVTCLD5npB2CuihK6PvJaqEM=
# SIG # End signature block
