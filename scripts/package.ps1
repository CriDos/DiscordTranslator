param(
  [string]$OutputDir = "dist"
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$manifestPath = Join-Path $root "manifest.json"
$manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
$version = $manifest.version
if ($version -notmatch '^\d+\.\d+\.\d+(\.\d+)?$') {
  throw "Manifest version is not Chrome Web Store compatible: $version"
}
$packageDir = Join-Path $root $OutputDir
$zipPath = Join-Path $packageDir "discord-translator-$version.zip"
$stableTimestamp = [DateTime]::SpecifyKind([DateTime]"1980-01-01T00:00:00", [DateTimeKind]::Utc)

function Get-ProjectRelativePath {
  param(
    [Parameter(Mandatory = $true)][string]$BasePath,
    [Parameter(Mandatory = $true)][string]$FullPath
  )

  $base = [System.IO.Path]::GetFullPath($BasePath).TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar)
  $path = [System.IO.Path]::GetFullPath($FullPath)
  if (-not $path.StartsWith($base, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Path is outside project root: $FullPath"
  }

  return $path.Substring($base.Length).TrimStart([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar)
}

function Get-AllowedProjectFiles {
  param(
    [Parameter(Mandatory = $true)][string]$Directory
  )

  $allowedExtensions = @(".js", ".css", ".html", ".json", ".png")
  Get-ChildItem -LiteralPath $Directory -Recurse -File |
    Where-Object { $allowedExtensions -contains $_.Extension.ToLowerInvariant() } |
    ForEach-Object { Get-ProjectRelativePath -BasePath $root -FullPath $_.FullName } |
    Sort-Object
}

if (-not (Test-Path -LiteralPath $packageDir)) {
  New-Item -ItemType Directory -Path $packageDir | Out-Null
}

if (Test-Path -LiteralPath $zipPath) {
  Remove-Item -LiteralPath $zipPath
}

$files = @(
  "manifest.json",
  "README.md",
  "PRIVACY.md",
  "SECURITY.md",
  "CHANGELOG.md",
  "LICENSE"
)

$files += Get-AllowedProjectFiles -Directory (Join-Path $root "src")
$files += Get-AllowedProjectFiles -Directory (Join-Path $root "icons")
$files += Get-AllowedProjectFiles -Directory (Join-Path $root "_locales")
$files = $files | Sort-Object -Unique

$staging = Join-Path $packageDir "package"
if (Test-Path -LiteralPath $staging) {
  Remove-Item -LiteralPath $staging -Recurse
}
New-Item -ItemType Directory -Path $staging | Out-Null

foreach ($file in $files) {
  $source = Join-Path $root $file
  $target = Join-Path $staging $file
  $targetDir = Split-Path -Parent $target
  if (-not (Test-Path -LiteralPath $targetDir)) {
    New-Item -ItemType Directory -Path $targetDir | Out-Null
  }
  Copy-Item -LiteralPath $source -Destination $target
  (Get-Item -LiteralPath $target).LastWriteTimeUtc = $stableTimestamp
}

$packageItems = Get-ChildItem -LiteralPath $staging
Compress-Archive -LiteralPath $packageItems.FullName -DestinationPath $zipPath
Remove-Item -LiteralPath $staging -Recurse

Write-Host "Created $zipPath"
