# scripts/update-core-cms.ps1
# Hebt die core-cms-Dependency in allen Kundenprojekten auf eine Version an,
# installiert und validiert mit tsc --noEmit. Committet/pusht NICHTS.
#
# Normalfall ist der automatische PR (Workflow .github/workflows/kundenprojekt-update.yml).
# Dieses Skript ist fuer lokale Tests, bevor ein Release rausgeht oder wenn der PR klemmt.
# Die Projektordner liegen als Geschwister neben core-cms (anders: -BaseDir).
#
# Beispiele:
#   .\scripts\update-core-cms.ps1 -Projects projekt-a,projekt-b               # neuester Tag
#   .\scripts\update-core-cms.ps1 -Version v0.5.0 -Projects projekt-a
#   .\scripts\update-core-cms.ps1 -Projects projekt-a -DryRun                 # nur anzeigen

param(
  [string]$Version,
  [Parameter(Mandatory = $true)][string[]]$Projects,
  [string]$BaseDir = (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent),
  [switch]$DryRun
)

$Repo = "github:wnt-it/core-cms"

# 1. Zielversion bestimmen (Default: hoechster Tag auf GitHub)
if (-not $Version) {
  $Version = (git ls-remote --tags --sort=-v:refname https://github.com/wnt-it/core-cms.git "v*" |
    Select-Object -First 1) -replace '.*refs/tags/', ''
}
if ($Version -notmatch '^v\d+\.\d+\.\d+$') {
  Write-Host "Ungueltige Version '$Version' (erwartet z.B. v0.5.0)" -ForegroundColor Red
  exit 1
}

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  core-cms Update -> $Version" -ForegroundColor Cyan
Write-Host "  Projekte: $($Projects -join ', ')$(if ($DryRun) { '  [DRY RUN]' })" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

$results = @()

foreach ($p in $Projects) {
  $path = Join-Path $BaseDir $p
  $pkgFile = Join-Path $path "package.json"
  $row = [ordered]@{ Projekt = $p; Vorher = "-"; Nachher = "-"; Status = "" }

  if (-not (Test-Path $pkgFile)) { $row.Status = "uebersprungen (kein package.json)"; $results += [pscustomobject]$row; continue }

  $pkg = Get-Content $pkgFile -Raw | ConvertFrom-Json
  $current = $pkg.dependencies.'core-cms'
  if (-not $current) { $row.Status = "uebersprungen (nutzt core-cms nicht)"; $results += [pscustomobject]$row; continue }

  $row.Vorher = $current -replace '.*#', ''
  $row.Nachher = $Version

  if ($row.Vorher -eq $Version) { $row.Status = "bereits aktuell"; $results += [pscustomobject]$row; continue }

  Write-Host "`n--- $p ($($row.Vorher) -> $Version)" -ForegroundColor Yellow

  Push-Location $path
  try {
    $dirty = git status --porcelain
    if ($dirty) { Write-Host "  [!] Working Tree nicht sauber - Aenderungen landen im selben Diff" -ForegroundColor DarkYellow }

    if ($DryRun) { $row.Status = "dry run"; $results += [pscustomobject]$row; continue }

    npm install "$Repo#$Version"
    if ($LASTEXITCODE -ne 0) { $row.Status = "FEHLER: npm install"; $results += [pscustomobject]$row; continue }

    npx tsc --noEmit
    if ($LASTEXITCODE -ne 0) { $row.Status = "FEHLER: tsc (Projekt braucht Anpassung)"; $results += [pscustomobject]$row; continue }

    $row.Status = "OK (nicht committed)"
  }
  finally { Pop-Location }
  $results += [pscustomobject]$row
}

Write-Host "`n==================== ZUSAMMENFASSUNG ====================" -ForegroundColor Cyan
$results | Format-Table -AutoSize
Write-Host "Nichts wurde committed oder gepusht. Pro Projekt pruefen, committen, pushen." -ForegroundColor Cyan
