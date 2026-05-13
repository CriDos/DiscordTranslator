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
$packageDir = if ([System.IO.Path]::IsPathRooted($OutputDir)) {
  [System.IO.Path]::GetFullPath($OutputDir)
} else {
  Join-Path $root $OutputDir
}
$zipPath = Join-Path $packageDir "discord-translator-$version.zip"
$stableTimestamp = [DateTime]::SpecifyKind([DateTime]"1980-01-01T00:00:00", [DateTimeKind]::Utc)
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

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

  $relative = $path.Substring($base.Length).TrimStart([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar)
  return $relative.Replace([System.IO.Path]::DirectorySeparatorChar, "/").Replace([System.IO.Path]::AltDirectorySeparatorChar, "/")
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

Get-ChildItem -LiteralPath $packageDir -Filter "discord-translator-*.zip" -File |
  Remove-Item -Force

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

$archive = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($file in $files) {
    $source = Join-Path $root $file
    $entryName = $file.Replace("\", "/")
    $entry = $archive.CreateEntry($entryName, [System.IO.Compression.CompressionLevel]::Optimal)
    $entry.LastWriteTime = [DateTimeOffset]::new($stableTimestamp)

    $sourceStream = [System.IO.File]::OpenRead($source)
    try {
      $entryStream = $entry.Open()
      try {
        $sourceStream.CopyTo($entryStream)
      } finally {
        $entryStream.Dispose()
      }
    } finally {
      $sourceStream.Dispose()
    }
  }
} finally {
  $archive.Dispose()
}

Write-Host "Created $zipPath"
