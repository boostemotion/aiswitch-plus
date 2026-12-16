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

function Get-Sha256Hex {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Path
  )

  $sha = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($Path)
  try {
    return ([System.BitConverter]::ToString($sha.ComputeHash($stream))).Replace("-", "")
  } finally {
    $stream.Dispose()
    $sha.Dispose()
  }
}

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
$package = Get-Content -LiteralPath (Join-Path $repoRoot "package.json") -Raw | ConvertFrom-Json
$displayVersion = if ($package.version -match '^(\d+\.\d+\.\d+)\+(\d+)$') {
  "$($Matches[1]).$($Matches[2])"
} else {
  $package.version
}

$artifacts = @()
if ($Bundle -in @("nsis", "all")) {
  $latestNsis = Get-ChildItem -LiteralPath (Join-Path $releaseRoot "bundle\nsis") -Filter "*-setup.exe" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($null -ne $latestNsis) { $artifacts += $latestNsis }
}
if ($Bundle -in @("msi", "all")) {
  $latestMsi = Get-ChildItem -LiteralPath (Join-Path $releaseRoot "bundle\msi") -Filter "*.msi" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($null -ne $latestMsi) { $artifacts += $latestMsi }
}

$artifacts = @($artifacts | ForEach-Object {
  $artifact = $_
  if ($displayVersion -ne $package.version) {
    $targetName = if ($artifact.Name.Contains($package.version)) {
      $artifact.Name.Replace($package.version, $displayVersion)
    } elseif ($artifact.Name -match '^(AIswitch\+_)([^_]+)(_.*)$') {
      $Matches[1] + $displayVersion + $Matches[3]
    } else {
      $artifact.Name
    }
    if ($targetName -ne $artifact.Name) {
      $targetPath = Join-Path $artifact.DirectoryName $targetName
      if ([System.IO.File]::Exists($targetPath)) { [System.IO.File]::Delete($targetPath) }
      Move-Item -LiteralPath $artifact.FullName -Destination $targetPath -Force
      $artifact = Get-Item -LiteralPath $targetPath
    }
  }
  $artifact
})

if ($artifacts.Count -eq 0) {
  throw "The bundle command completed but no installer artifact was found."
}

$artifacts | Sort-Object LastWriteTime -Descending | ForEach-Object {
  Write-Host ("Artifact: {0} ({1:N2} MiB, {2:yyyy-MM-dd HH:mm:ss})" -f $_.FullName, ($_.Length / 1MB), $_.LastWriteTime)
}

$artifactPaths = @($artifacts | Sort-Object Name | ForEach-Object { $_.FullName })
$sourceCommit = (& git -C $repoRoot rev-parse --short HEAD).Trim()
$versionTag = "v$displayVersion"
$publishedAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")

function New-ReleaseManifest {
  param([string]$DownloadTag)

  $assets = @($artifacts | Sort-Object Name | ForEach-Object {
    $kind = if ($_.Extension -ieq ".msi") { "msi" } else { "nsis" }
    $encodedName = [uri]::EscapeDataString($_.Name)
    [ordered]@{
      platform = "windows-x64"
      kind = $kind
      name = $_.Name
      url = "https://github.com/boostemotion/aiswitch-plus/releases/download/$DownloadTag/$encodedName"
      sha256 = (Get-Sha256Hex -Path $_.FullName).ToLowerInvariant()
    }
  })
  ([ordered]@{
    version = $displayVersion
    packageVersion = $package.version
    notes = "AIswitch+ $displayVersion Windows 构建（$sourceCommit）"
    publishedAt = $publishedAt
    assets = $assets
  } | ConvertTo-Json -Depth 6)
}

$canonicalManifestDir = Join-Path $releaseRoot "release-manifest"
$legacyManifestDir = Join-Path $releaseRoot "release-manifest-legacy"
[void][IO.Directory]::CreateDirectory($canonicalManifestDir)
[void][IO.Directory]::CreateDirectory($legacyManifestDir)
$canonicalManifestPath = Join-Path $canonicalManifestDir "latest.json"
$legacyManifestPath = Join-Path $legacyManifestDir "latest.json"
[IO.File]::WriteAllText($canonicalManifestPath, (New-ReleaseManifest -DownloadTag $versionTag) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
[IO.File]::WriteAllText($legacyManifestPath, (New-ReleaseManifest -DownloadTag "builds-latest") + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))

if (-not $NoPublish) {
  $publisher = Join-Path $PSScriptRoot "publish-github-release.ps1"
  & $publisher -Paths ($artifactPaths + $canonicalManifestPath) -Tag $versionTag
  if ($LASTEXITCODE -ne 0) { throw "Versioned GitHub Release publish failed with exit code $LASTEXITCODE" }
  & $publisher -Paths ($artifactPaths + $legacyManifestPath) -Tag "builds-latest" -LegacyCompatibility
  if ($LASTEXITCODE -ne 0) { throw "Legacy compatibility mirror publish failed with exit code $LASTEXITCODE" }
}