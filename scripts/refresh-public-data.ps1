$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $repoRoot

$branch = (& git branch --show-current).Trim()
if ($LASTEXITCODE -ne 0 -or -not $branch) {
    throw "Could not determine the current Git branch."
}
if ($branch -notin @("main", "master", "new-new-main")) {
    throw "Run scheduled refreshes from a Pages deployment branch, not '$branch'."
}

$workingTree = @(
    & git status --porcelain --untracked-files=all |
        Where-Object {
            $_ -notmatch "(__pycache__/.*\.pyc$|\.venv/.*\.pyc$)"
        }
)
if ($LASTEXITCODE -ne 0) {
    throw "Could not inspect the Git working tree."
}
if ($workingTree) {
    throw "The working tree must be clean before refreshing and publishing data."
}

$python = Join-Path $repoRoot ".venv\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $python)) {
    $pythonCommand = Get-Command python -ErrorAction Stop
    $python = $pythonCommand.Source
}

$tempDirectory = Join-Path ([System.IO.Path]::GetTempPath()) "rtvp-market-refresh"
New-Item -ItemType Directory -Path $tempDirectory -Force | Out-Null
$refreshOutputDirectory = Join-Path $tempDirectory ([guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $refreshOutputDirectory | Out-Null

Write-Host "Refreshing public data on branch '$branch' from this machine's network..."
& $python "-B" "scripts/refresh_public_data.py" `
    "--output-dir" $refreshOutputDirectory
if ($LASTEXITCODE -ne 0) {
    throw "The market-data refresh failed with exit code $LASTEXITCODE."
}

Copy-Item -Path (Join-Path $refreshOutputDirectory "data\*") `
    -Destination (Join-Path $repoRoot "data") -Recurse -Force
Copy-Item -Path (Join-Path $refreshOutputDirectory "docs-data\*") `
    -Destination (Join-Path $repoRoot "docs\data") -Recurse -Force
Remove-Item -LiteralPath (Join-Path $repoRoot "data\ocr_city_snapshots.csv") `
    -ErrorAction SilentlyContinue

& git add -- data docs/data
if ($LASTEXITCODE -ne 0) {
    throw "Could not stage generated catalog and published snapshot files."
}

& git diff --cached --quiet
if ($LASTEXITCODE -eq 0) {
    Write-Host "No generated data changes to publish."
    exit 0
}
if ($LASTEXITCODE -ne 1) {
    throw "Could not inspect staged data changes."
}

$timestamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd HH:mm 'UTC'")
& git commit -m "Refresh published RTVP market data ($timestamp)"
if ($LASTEXITCODE -ne 0) {
    throw "Could not commit refreshed market data."
}

& git push origin $branch
if ($LASTEXITCODE -ne 0) {
    throw "Could not push refreshed data; check the local Git credentials and remote."
}

Write-Host "Refreshed data was pushed; the GitHub Pages deployment will publish it."
