<#
.SYNOPSIS
  Auditable Windows 11 24H2 touch-to-monitor mapping repair for the Corsair Xeneon Edge.
  Backs up HKLM\SOFTWARE\Microsoft\Wisp\Pen\Digimon before binding the WCH touch digitizer
  (VID_27C0&PID_0859) strictly to DISPLAY\CRXED00 so taps stop jumping to the main monitor.
#>
param(
  [switch]$DryRun,
  [string]$BackupDir = (Join-Path $env:APPDATA 'EdgeStudio\backups')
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
reg.exe export "HKLM\SOFTWARE\Microsoft\Wisp\Pen\Digimon" "$BackupFile" /y | Out-Null
Write-Host "Backed up registry to: $BackupFile"

# Bind existing Digimon touch entry matching 27C0/0859 or create the standard 20- entry
$Props = Get-ItemProperty -Path $DigimonKey
$EntryName = $null
foreach ($p in $Props.PSObject.Properties) {
  if ($p.Name -match '27C0' -or $p.Name -match '0859') { $EntryName = $p.Name; break }
}
if (-not $EntryName) {
  $EntryName = "20-$($TouchDevice.InstanceId)"
}
Set-ItemProperty -Path $DigimonKey -Name $EntryName -Value $EdgeMonitor.InstanceId -Type String
Write-Host "Bound $EntryName -> $($EdgeMonitor.InstanceId)"
Write-Host 'Sign out/in or replug the Xeneon Edge USB cable for Windows 11 touch routing to reload.'
