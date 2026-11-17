# Build dist/: the plugin tgz plus the skill-bundle zip (SKILL.md + tgz).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json
$packed = $pkg.name -replace '^@', '' -replace '/', '-'
$tgz = "$packed-$($pkg.version).tgz"
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null
Push-Location $root
try {
  npm pack --pack-destination $dist --silent | Out-Null
  if (-not (Test-Path (Join-Path $dist $tgz))) { throw "npm pack did not produce $tgz" }
  $zip = Join-Path $dist 'notice-skill.zip'
  Compress-Archive -LiteralPath (Join-Path $root 'SKILL.md'), (Join-Path $dist $tgz) -DestinationPath $zip -Force
  Write-Host "built $tgz"
  Write-Host "built $zip"
} finally {
  Pop-Location
}
