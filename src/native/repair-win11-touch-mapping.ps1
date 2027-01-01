<#
.SYNOPSIS
  Auditable Windows 11 24H2 touch-to-monitor mapping repair for the Corsair Xeneon Edge.
  Backs up HKLM\SOFTWARE\Microsoft\Wisp\Pen\Digimon before binding the WCH touch digitizer
  (VID_27C0&PID_0859) strictly to DISPLAY\CRXED00 so taps stop jumping to the main monitor.
#>
param(
  [switch]$DryRun,
  [string]$BackupDir = (Join-Path $env:APPDATA 'Edge Studio\backups')
)

$ErrorActionPreference = 'Stop'
$DigimonKey = 'HKLM:\SOFTWARE\Microsoft\Wisp\Pen\Digimon'

$EdgeMonitor = Get-PnpDevice -Class Monitor -Status OK |
  Where-Object { $_.InstanceId -match 'CRXED00' -or $_.FriendlyName -match 'XENEON EDGE' } |
  Select-Object -First 1

$TouchDevice = Get-PnpDevice -Class HIDClass -Status OK |
  Where-Object { $_.InstanceId -match 'VID_27C0&PID_0859' } |
  Select-Object -First 1

if (-not $EdgeMonitor) { throw 'Corsair Xeneon Edge monitor (CRXED00) not detected.' }
if (-not $TouchDevice) { throw 'WCH TouchScreen digitizer (VID_27C0&PID_0859) not detected.' }

Write-Host "Detected Monitor: $($EdgeMonitor.InstanceId)"
Write-Host "Detected Touch:   $($TouchDevice.InstanceId)"

if ($DryRun) {
  Write-Host '[DryRun] Would back up Digimon registry key and map touch digitizer to CRXED00.'
  exit 0
}

$IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $IsAdmin) {
  Write-Error 'Administrator privileges required to update HKLM\SOFTWARE\Microsoft\Wisp\Pen\Digimon. Re-run elevated.'
  exit 1
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$Stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
$BackupFile = Join-Path $BackupDir "Digimon-backup-$Stamp.reg"
if (Test-Path $DigimonKey) {
  reg.exe export "HKLM\SOFTWARE\Microsoft\Wisp\Pen\Digimon" "$BackupFile" /y | Out-Null
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $BackupFile) -or (Get-Item $BackupFile).Length -le 0) {
    throw "Registry backup failed; aborting without modifying Digimon."
  }
  Write-Host "Backed up registry to: $BackupFile"
} else {
  New-Item -Path $DigimonKey -Force | Out-Null
  Write-Host "Created Digimon registry key (no prior key to back up)."
}

# Bind existing Digimon touch entry matching 27C0/0859 or create a HID device interface entry
$Props = Get-ItemProperty -Path $DigimonKey
$EntryName = $null
foreach ($p in $Props.PSObject.Properties) {
  if ($p.Name -match '27C0' -or $p.Name -match '0859') { $EntryName = $p.Name; break }
}
if (-not $EntryName) {
  $InterfaceId = $TouchDevice.InstanceId.ToLowerInvariant() -replace '\\', '#'
  $EntryName = "20-\\?\$InterfaceId#{4d1e55b2-f16f-11cf-88cb-001111000030}"
}
Set-ItemProperty -Path $DigimonKey -Name $EntryName -Value $EdgeMonitor.InstanceId -Type String
Write-Host "Bound $EntryName -> $($EdgeMonitor.InstanceId)"
Write-Host 'Sign out/in or replug the Xeneon Edge USB cable for Windows 11 touch routing to reload.'
