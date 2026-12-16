param(
  [Parameter(Mandatory = $true)]
  [string[]]$Paths,

  [string]$Repository = "boostemotion/aiswitch-plus",

  [string]$Tag = "",

  [switch]$LegacyCompatibility
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Net.Http
$repoRoot = Split-Path -Parent $PSScriptRoot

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

function Get-GitHubToken {
  $envToken = $env:GITHUB_TOKEN
  if (-not [string]::IsNullOrWhiteSpace($envToken)) {
    return $envToken.Trim()
  }

  $credentialInput = "protocol=https`nhost=github.com`n`n"
  $credential = $credentialInput | git credential fill 2>$null
  $passwordLine = $credential | Where-Object { $_ -like "password=*" } | Select-Object -First 1
  if (-not $passwordLine) {
    throw "No GitHub token is available. Set GITHUB_TOKEN or configure git credentials."
  }
  return $passwordLine.Substring("password=".Length)
}

function Get-GitHubErrorStatus {
  param([System.Management.Automation.ErrorRecord]$ErrorRecord)

  if ($ErrorRecord.Exception.Response) {
    return [int]$ErrorRecord.Exception.Response.StatusCode
  }
  $value = $ErrorRecord.Exception.Data["StatusCode"]
  if ($null -ne $value) {
    return [int]$value
  }
  return $null
}

function Invoke-GitHubApiOnce {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Uri,

    [ValidateSet("GET", "POST", "PATCH", "DELETE")]
    [string]$Method = "GET",

    [hashtable]$Headers,

    [string]$Body,

    [string]$ContentType = "application/json"
  )

  $client = $null
  $request = $null
  $response = $null
  $content = $null
  try {
    $client = [System.Net.Http.HttpClient]::new()
    $client.Timeout = [TimeSpan]::FromSeconds(30)
    $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::new($Method), $Uri)
    $request.Headers.TryAddWithoutValidation("Authorization", $Headers.Authorization) | Out-Null
    $request.Headers.TryAddWithoutValidation("Accept", $Headers.Accept) | Out-Null
    $request.Headers.TryAddWithoutValidation("X-GitHub-Api-Version", $Headers["X-GitHub-Api-Version"]) | Out-Null
    $request.Headers.TryAddWithoutValidation("User-Agent", $Headers["User-Agent"]) | Out-Null

    if ($PSBoundParameters.ContainsKey("Body")) {
      $bytes = [System.Text.Encoding]::UTF8.GetBytes($Body)
      $content = [System.Net.Http.ByteArrayContent]::new($bytes)
      $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse("$ContentType; charset=utf-8")
      $request.Content = $content
    }

    $response = $client.SendAsync($request).GetAwaiter().GetResult()
    $bodyText = if ($response.Content) { $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() } else { "" }
    if (-not $response.IsSuccessStatusCode) {
      $status = [int]$response.StatusCode
      $exception = [System.Exception]::new("GitHub API failed ($status): $bodyText")
      $exception.Data["StatusCode"] = $status
      throw $exception
    }
    if ([string]::IsNullOrWhiteSpace($bodyText)) {
      return
    }

    $parsed = $bodyText | ConvertFrom-Json
    if ($parsed -is [System.Array]) {
      foreach ($item in $parsed) {
        Write-Output $item
      }
    } else {
      Write-Output $parsed
    }
    return
  } finally {
    if ($response) { $response.Dispose() }
    if ($content) { $content.Dispose() }
    if ($request) { $request.Dispose() }
    if ($client) { $client.Dispose() }
  }
}

function Invoke-GitHubApi {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Uri,

    [ValidateSet("GET", "POST", "PATCH", "DELETE")]
    [string]$Method = "GET",

    [hashtable]$Headers,

    [string]$Body,

    [string]$ContentType = "application/json"
  )

  for ($attempt = 0; $attempt -lt 5; $attempt++) {
    try {
      $params = @{
        Uri = $Uri
        Method = $Method
        Headers = $Headers
      }
      if ($PSBoundParameters.ContainsKey("Body")) {
        $params.Body = $Body
        $params.ContentType = $ContentType
      }
      Invoke-GitHubApiOnce @params
      return
    } catch {
      $status = Get-GitHubErrorStatus -ErrorRecord $_
      $retryable = $Method -in @("GET", "PATCH", "DELETE") -and ($null -eq $status -or $status -ge 500)
      if (-not $retryable -or $attempt -eq 4) {
        throw
      }
      Start-Sleep -Milliseconds (500 * ($attempt + 1))
    }
  }
}
function Invoke-CurlUpload {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Uri,

    [Parameter(Mandatory = $true)]
    [System.IO.FileInfo]$File,

    [Parameter(Mandatory = $true)]
    [string]$ContentType,

    [Parameter(Mandatory = $true)]
    [hashtable]$Headers
  )

  $configPath = [System.IO.Path]::GetTempFileName()
  try {
    $config = @(
      "header = `"Authorization: $($Headers.Authorization)`"",
      "header = `"Accept: $($Headers.Accept)`"",
      "header = `"X-GitHub-Api-Version: $($Headers['X-GitHub-Api-Version'])`"",
      "header = `"User-Agent: $($Headers['User-Agent'])`""
    ) -join "`n"
    [System.IO.File]::WriteAllText($configPath, $config + "`n", [System.Text.UTF8Encoding]::new($false))

    $curlArgs = @(
      "--config", $configPath,
      "--silent", "--show-error", "--fail", "--location",
      "--connect-timeout", "30", "--max-time", "300",
      "--retry", "2", "--retry-delay", "2", "--retry-all-errors",
      "--request", "POST",
      "--header", "Content-Type: $ContentType",
      "--data-binary", "@$($File.FullName)",
      $Uri
    )
    $output = & curl.exe @curlArgs 2>&1
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
      throw "curl upload failed with exit code ${exitCode}: $($output -join ' ')"
    }
    return ($output -join "`n") | ConvertFrom-Json
  } finally {
    Remove-Item -LiteralPath $configPath -Force -ErrorAction SilentlyContinue
  }
}

function Upload-ReleaseAsset {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Uri,

    [Parameter(Mandatory = $true)]
    [System.IO.FileInfo]$File,

    [Parameter(Mandatory = $true)]
    [string]$ContentType,

    [Parameter(Mandatory = $true)]
    [hashtable]$Headers,

    [Parameter(Mandatory = $true)]
    [string]$AssetsUri
  )

  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    try {
      return Invoke-CurlUpload -Uri $Uri -File $File -ContentType $ContentType -Headers $Headers
    } catch {
      if ($attempt -eq 2) {
        throw
      }
      Start-Sleep -Seconds (2 * ($attempt + 1))

      try {
        $existing = @(Invoke-GitHubApi -Uri $AssetsUri -Headers $Headers | Where-Object { $_.name -eq $File.Name })
        if ($existing.Count -gt 0) {
          return $existing[0]
        }
      } catch {
        Write-Warning "Could not verify whether $($File.Name) reached GitHub after an upload error: $($_.Exception.Message)"
      }
    }
  }
}
$files = @()
foreach ($path in $Paths) {
  $file = Get-Item -LiteralPath $path -ErrorAction Stop
  if (-not $file.PSIsContainer) {
    $files += $file
  }
}
if ($files.Count -eq 0) {
  throw "No installer artifacts were supplied for GitHub Release upload."
}

$token = Get-GitHubToken
$headers = @{
  Authorization = "Bearer $token"
  Accept = "application/vnd.github+json"
  "X-GitHub-Api-Version" = "2022-11-28"
  "User-Agent" = "AIswitch-Windows-Build"
}

$package = [System.IO.File]::ReadAllText((Join-Path $repoRoot "package.json"), [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$displayVersion = if ($package.version -match '^(\d+\.\d+\.\d+)\+(\d+)$') {
  "$($Matches[1]).$($Matches[2])"
} else {
  $package.version
}
$versionTag = "v$displayVersion"
if ($LegacyCompatibility) {
  $Tag = "builds-latest"
} else {
  if ([string]::IsNullOrWhiteSpace($Tag)) { $Tag = $versionTag }
  if ($Tag -ne $versionTag) {
    throw "Versioned Release tag must match package.json: expected $versionTag, got $Tag"
  }
}
if ($Tag -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') {
  throw "Invalid GitHub Release tag: $Tag"
}

function Get-VersionReleaseNotes {
  param([string]$Version)
  $notesDir = Join-Path $repoRoot "docs/release-notes"
  $candidates = @(
    (Join-Path $notesDir "v$Version-zh.md"),
    (Join-Path $notesDir "v$Version.md"),
    (Join-Path $notesDir "v$Version-en.md")
  )
  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) {
      return ([System.IO.File]::ReadAllText($candidate, [System.Text.Encoding]::UTF8)).Trim()
    }
  }
  return ""
}

$manifestFiles = @($files | Where-Object { $_.Name -ieq "latest.json" })
if ($manifestFiles.Count -ne 1) {
  throw "Exactly one latest.json manifest is required for each GitHub Release publish."
}
$manifest = [System.IO.File]::ReadAllText($manifestFiles[0].FullName, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
if ([string]$manifest.version -ne $displayVersion) {
  throw "Manifest version $($manifest.version) does not match package version $displayVersion."
}
$expectedDownloadPrefix = "https://github.com/$Repository/releases/download/$Tag/"
foreach ($asset in @($manifest.assets)) {
  if (-not ([string]$asset.url).StartsWith($expectedDownloadPrefix, [StringComparison]::Ordinal)) {
    throw "Manifest asset URL does not target release tag ${Tag}: $($asset.url)"
  }
}
$sourceCommit = (& git -C $repoRoot rev-parse HEAD).Trim()
$shortCommit = (& git -C $repoRoot rev-parse --short HEAD).Trim()
$latestBuild = ($files | Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime
$assetLines = ($files | Sort-Object Name | ForEach-Object { "- " + $_.Name }) -join "`n"
$versionNotes = Get-VersionReleaseNotes -Version $displayVersion
$notesBlock = if ([string]::IsNullOrWhiteSpace($versionNotes)) {
  ""
} else {
  "$versionNotes`n`n---`n`n"
}
if ($LegacyCompatibility) {
  $releaseName = "AIswitch+ $displayVersion legacy updater compatibility"
  $releaseBody = @"
## AIswitch+ $displayVersion 旧版更新器兼容通道

此 Release 仅供仍读取 ``builds-latest/latest.json`` 的旧版 AIswitch+ 完成升级迁移，不作为版本历史使用。新版更新器会从 GitHub 的最新正式 Release 获取清单，并从 ``$versionTag`` 下载对应版本安装包。

### 本版本更新

$notesBlock## 构建信息

- 源码提交：$shortCommit
- 构建时间：$($latestBuild.ToString('yyyy-MM-dd HH:mm:ss'))
- 正式版本页：https://github.com/$Repository/releases/tag/$versionTag

### 兼容安装包

$assetLines
"@
} else {
  $releaseName = "AIswitch+ $displayVersion"
  $releaseBody = @"
$notesBlock## 构建信息

- 源码提交：$shortCommit
- 构建时间：$($latestBuild.ToString('yyyy-MM-dd HH:mm:ss'))
- 应用版本：$displayVersion
- 安装包：未签名，同时提供对应的 ``.sha256`` 校验文件

### 本次安装包

$assetLines

版本下载页：https://github.com/$Repository/releases/tag/$Tag
"@
}
$encodedTag = [uri]::EscapeDataString($Tag)
$release = $null
try {
  $release = Invoke-GitHubApi -Uri "https://api.github.com/repos/$Repository/releases/tags/$encodedTag" -Headers $headers
} catch {
  $status = Get-GitHubErrorStatus -ErrorRecord $_
  if ($status -ne 404) {
    throw
  }
}

if ($null -eq $release) {
  $createBody = @{
    tag_name = $Tag
    target_commitish = "main"
    name = $releaseName
    body = $releaseBody
    draft = $false
    prerelease = [bool]$LegacyCompatibility
    make_latest = if ($LegacyCompatibility) { "false" } else { "true" }
  } | ConvertTo-Json -Depth 4
  Write-Host "Creating GitHub Release $Tag"
  $release = Invoke-GitHubApi -Uri "https://api.github.com/repos/$Repository/releases" -Method POST -Headers $headers -Body $createBody
} else {
  $updateBody = @{
    name = $releaseName
    body = $releaseBody
    draft = $false
    prerelease = [bool]$LegacyCompatibility
    make_latest = if ($LegacyCompatibility) { "false" } else { "true" }
  } | ConvertTo-Json -Depth 4
  Write-Host "Updating GitHub Release $Tag"
  $release = Invoke-GitHubApi -Uri "https://api.github.com/repos/$Repository/releases/$($release.id)" -Method PATCH -Headers $headers -Body $updateBody
}



$assetsUri = "https://api.github.com/repos/$Repository/releases/$($release.id)/assets?per_page=100"


foreach ($file in ($files | Sort-Object Name)) {
  $assetName = $file.Name
  $hashName = "$assetName.sha256"
  $targetNames = @($assetName, $hashName)
  $currentAssets = @(Invoke-GitHubApi -Uri $assetsUri -Headers $headers)

  foreach ($targetName in $targetNames) {
    foreach ($asset in @($currentAssets | Where-Object { $_.name -eq $targetName })) {
      if ($asset.state -ne "uploaded") {
        Write-Host "Removing incomplete release asset $targetName"
        try {
          Invoke-GitHubApi -Uri "https://api.github.com/repos/$Repository/releases/assets/$($asset.id)" -Method DELETE -Headers $headers | Out-Null
        } catch {
          $status = Get-GitHubErrorStatus -ErrorRecord $_
          if ($status -ne 404) {
            throw
          }
        }
        $removed = $false
        for ($attempt = 0; $attempt -lt 20; $attempt++) {
          $remaining = @(Invoke-GitHubApi -Uri $assetsUri -Headers $headers | Where-Object { $_.name -eq $targetName })
          if ($remaining.Count -eq 0) {
            $removed = $true
            break
          }
          Start-Sleep -Milliseconds 500
        }
        if (-not $removed) {
          throw "GitHub did not remove incomplete asset $targetName"
        }
        continue
      }

      $archiveName = "__old-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmssfff'))-$($asset.id)"
      Write-Host "Replacing release asset $targetName"
      $renameBody = @{ name = $archiveName } | ConvertTo-Json
      try {
        Invoke-GitHubApi -Uri "https://api.github.com/repos/$Repository/releases/assets/$($asset.id)" -Method PATCH -Headers $headers -Body $renameBody | Out-Null
      } catch {
        $status = Get-GitHubErrorStatus -ErrorRecord $_
        if ($status -ne 404) {
          throw
        }
      }
    }
  }


  $contentType = switch ($file.Extension.ToLowerInvariant()) {
    ".exe" { "application/x-msdownload" }
    ".msi" { "application/x-msi" }
    default { "application/octet-stream" }
  }
  $encodedName = [uri]::EscapeDataString($assetName)
  $upload = Upload-ReleaseAsset -Uri "https://uploads.github.com/repos/$Repository/releases/$($release.id)/assets?name=$encodedName" -File $file -ContentType $contentType -Headers $headers -AssetsUri $assetsUri
  Write-Host "Uploaded $assetName ($([math]::Round($file.Length / 1MB, 2)) MiB): $($upload.browser_download_url | Select-Object -First 1)"

  $hash = Get-Sha256Hex -Path $file.FullName
  $hashFile = Join-Path ([System.IO.Path]::GetTempPath()) ("$assetName.sha256")
  try {
    [System.IO.File]::WriteAllText($hashFile, "$hash  $assetName`n", [System.Text.UTF8Encoding]::new($false))
    $encodedHashName = [uri]::EscapeDataString($hashName)
    $hashUpload = Upload-ReleaseAsset -Uri "https://uploads.github.com/repos/$Repository/releases/$($release.id)/assets?name=$encodedHashName" -File (Get-Item -LiteralPath $hashFile) -ContentType "text/plain" -Headers $headers -AssetsUri $assetsUri
    Write-Host "Uploaded ${hashName}: $($hashUpload.browser_download_url)"
  } finally {
    Remove-Item -LiteralPath $hashFile -Force -ErrorAction SilentlyContinue
  }
}

$finalAssets = @(Invoke-GitHubApi -Uri $assetsUri -Headers $headers)
$keepAssetNames = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
foreach ($file in $files) {
  [void]$keepAssetNames.Add($file.Name)
  [void]$keepAssetNames.Add("$($file.Name).sha256")
}
foreach ($asset in @($finalAssets | Where-Object {
  $name = [string]$_.name
  ($name -match '^AIswitch\+_.*\.(exe|msi)(?:\.sha256)?$') -and
    -not $keepAssetNames.Contains($name)
})) {
  try {
    Invoke-GitHubApi -Uri "https://api.github.com/repos/$Repository/releases/assets/$($asset.id)" -Method DELETE -Headers $headers | Out-Null
    Write-Host "Removed stale release asset $($asset.name)"
  } catch {
    $status = Get-GitHubErrorStatus -ErrorRecord $_
    if ($status -ne 404) {
      throw
    }
  }
}
foreach ($asset in @($finalAssets | Where-Object { $_.name -like "__old-*" })) {
  try {
    Invoke-GitHubApi -Uri "https://api.github.com/repos/$Repository/releases/assets/$($asset.id)" -Method DELETE -Headers $headers | Out-Null
  } catch {
    $status = Get-GitHubErrorStatus -ErrorRecord $_
    if ($status -ne 404) {
      Write-Warning "Could not remove archived asset $($asset.name): $($_.Exception.Message)"
    }
  }
}

Write-Host "GitHub Release ready: $($release.html_url)"