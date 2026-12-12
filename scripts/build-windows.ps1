param(
  [ValidateSet("nsis", "msi", "all")]
  [string]$Bundle = "nsis",

  [ValidateRange(1, 32)]
  [int]$Jobs = 6,

  [ValidateRange(1, 64)]
  [int]$CodegenUnits = 8,

  [switch]$Offline,

  [switch]$BundleOnly,

  [switch]$NoPublish,

  [switch]$Sign,

  [string]$VcVars
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($VcVars)) {
  $VcVars = $env:AISWITCH_VCVARS64
}
if ([string]::IsNullOrWhiteSpace($VcVars)) {
  $VcVars = "D:\DevTools\aiswitch\vs-build-tools\VC\Auxiliary\Build\vcvars64.bat"
}
if (-not (Test-Path -LiteralPath $VcVars)) {
  throw "MSVC environment script not found: $VcVars. Set AISWITCH_VCVARS64 or pass -VcVars."
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$bundleArgs = if ($Bundle -eq "all") { @("nsis", "msi") } else { @($Bundle) }
$tauriCommand = if ($BundleOnly) { "bundle" } else { "build" }
$pnpmArgs = @(
  "exec", "tauri", $tauriCommand, "--ci",
  "--bundles"
) + $bundleArgs + @("--no-binary-patching")

if (-not $Sign) {
  $pnpmArgs += "--no-sign"
}
if (-not $BundleOnly) {
  $pnpmArgs += @("--", "--locked")
  if ($Offline) {
    $pnpmArgs += "--offline"
  }
}

$pnpmCommand = "pnpm " + ($pnpmArgs -join " ")
$cmd = "call `"$VcVars`" >nul && " +
  "set `"CARGO_BUILD_JOBS=$Jobs`" && " +
  "set `"CARGO_PROFILE_RELEASE_CODEGEN_UNITS=$CodegenUnits`" && " +
  "set `"CARGO_INCREMENTAL=0`" && " +
  $pnpmCommand

Write-Host $(if ($BundleOnly) { "Windows installer bundle" } else { "Windows installer build" }) -ForegroundColor Cyan
Write-Host "  bundle=$($bundleArgs -join ',') mode=$(if ($BundleOnly) { 'bundle-only' } else { 'build' }) jobs=$Jobs codegen-units=$CodegenUnits offline=$([bool]$Offline) sign=$([bool]$Sign)"
Write-Host "  MSVC=$VcVars"

Push-Location $repoRoot
try {
  & $env:ComSpec /d /s /c $cmd
  if ($LASTEXITCODE -ne 0) {
    throw "Installer command failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}

$releaseRoot = Join-Path $repoRoot "src-tauri\target\release"
$artifacts = @()
if ($Bundle -in @("nsis", "all")) {
  $artifacts += Get-ChildItem -LiteralPath (Join-Path $releaseRoot "bundle\nsis") -Filter "*-setup.exe" -File -ErrorAction SilentlyContinue
}
if ($Bundle -in @("msi", "all")) {
  $artifacts += Get-ChildItem -LiteralPath (Join-Path $releaseRoot "bundle\msi") -Filter "*.msi" -File -ErrorAction SilentlyContinue
}

if ($artifacts.Count -eq 0) {
  throw "The bundle command completed but no installer artifact was found."
}

$artifacts | Sort-Object LastWriteTime -Descending | ForEach-Object {
  Write-Host ("Artifact: {0} ({1:N2} MiB, {2:yyyy-MM-dd HH:mm:ss})" -f $_.FullName, ($_.Length / 1MB), $_.LastWriteTime)
}

if (-not $NoPublish) {
  $artifactPaths = @($artifacts | Sort-Object Name | ForEach-Object { $_.FullName })
  & (Join-Path $PSScriptRoot "publish-github-release.ps1") -Paths $artifactPaths
}