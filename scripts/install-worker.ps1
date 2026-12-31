#Requires -Version 5.1
<#
.SYNOPSIS
  Install the Quantz worker (quantz-worker.exe) from GitHub Releases on Windows.

.DESCRIPTION
  Downloads quantz-worker-windows-amd64.exe for the latest (or a specific) Quantz release,
  verifies its SHA-256 against quantz-worker_SHA256SUMS.txt from the same release when that
  file is published, and installs it as quantz-worker.exe. Nothing is written to the
  install directory until the download and verification succeed.

.PARAMETER Version
  Release tag to install (for example "v0.1.0" or "0.1.0"). Default: the latest release.

.PARAMETER InstallDir
  Destination directory. Default: %LOCALAPPDATA%\Quantz\bin.

.PARAMETER AddToPath
  Append the install directory to the current user's PATH (takes effect in new terminals).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-worker.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-worker.ps1 -Version v0.1.0 -AddToPath

.NOTES
  After installing:
    quantz-worker serve --listen 127.0.0.1:8790 --workspace .
    quantz-worker enroll --api https://your-quantz-api --code CODE --name "My machine"
    quantz-worker connect --workspace .
#>
[CmdletBinding()]
param(
    [string]$Version = "latest",
    [string]$InstallDir = "",
    [switch]$AddToPath
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$Repo = "abgreplicationerr5-maker/Quantz"
$Asset = "quantz-worker-windows-amd64.exe"
$ChecksumsName = "quantz-worker_SHA256SUMS.txt"
$ApiBase = "https://api.github.com/repos/$Repo/releases"

# Windows PowerShell 5.1 defaults to old TLS settings; GitHub requires TLS 1.2+.
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
    # Newer runtimes ignore this; nothing to do.
}

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $InstallDir = Join-Path $env:LOCALAPPDATA "Quantz\bin"
}

$Headers = @{
    "User-Agent" = "quantz-install-worker"
    "Accept"     = "application/vnd.github+json"
}

function Write-Step {
    param([string]$Message)
    Write-Host $Message
}

function Resolve-Tag {
    param([string]$Requested)
    if ([string]::IsNullOrWhiteSpace($Requested) -or $Requested.ToLowerInvariant() -eq "latest") {
        Write-Step "Resolving the latest Quantz worker release..."
        try {
            $release = Invoke-RestMethod -Uri "$ApiBase/latest" -Headers $Headers -UseBasicParsing
        } catch {
            throw "Could not query $ApiBase/latest ($($_.Exception.Message)). Check your network connection, or pass -Version v0.1.0."
        }
        $tagProperty = $null
        if ($release) {
            $tagProperty = $release.PSObject.Properties['tag_name']
        }
        if (-not $tagProperty -or [string]::IsNullOrWhiteSpace([string]$tagProperty.Value)) {
            throw "The GitHub release response did not include a tag_name. Pass -Version v0.1.0 explicitly."
        }
        return [string]$tagProperty.Value
    }
    $trimmed = $Requested.Trim()
    if ($trimmed -match '^\d') {
        return "v$trimmed"
    }
    if ($trimmed -notmatch '^v') {
        throw "Invalid version '$Requested'. Use a release tag such as v0.1.0."
    }
    return $trimmed
}

$tag = Resolve-Tag -Requested $Version
$downloadBase = "https://github.com/$Repo/releases/download/$tag"
$assetUrl = "$downloadBase/$Asset"
$sumsUrl = "$downloadBase/$ChecksumsName"

$tempDir = Join-Path ([IO.Path]::GetTempPath()) ("quantz-worker-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

try {
    $exePath = Join-Path $tempDir $Asset
    Write-Step "Downloading $Asset ($tag)..."
    try {
        Invoke-WebRequest -Uri $assetUrl -OutFile $exePath -Headers @{ "User-Agent" = "quantz-install-worker" } -UseBasicParsing
    } catch {
        throw "Could not download $assetUrl ($($_.Exception.Message)). Check that release $tag exists and publishes $Asset."
    }

    # Checksum verification when the release publishes quantz-worker_SHA256SUMS.txt.
    $sumsPath = Join-Path $tempDir $ChecksumsName
    $haveSums = $false
    try {
        Invoke-WebRequest -Uri $sumsUrl -OutFile $sumsPath -Headers @{ "User-Agent" = "quantz-install-worker" } -UseBasicParsing
        $haveSums = $true
    } catch {
        Write-Warning "$ChecksumsName is not available for $tag; skipping checksum verification."
    }

    if ($haveSums -and (Test-Path -LiteralPath $sumsPath)) {
        $pattern = '^\s*([0-9a-fA-F]{64})\s+[*]?' + [regex]::Escape($Asset) + '\s*$'
        $match = $null
        foreach ($line in (Get-Content -LiteralPath $sumsPath)) {
            if ($line -match $pattern) {
                $match = $Matches[1]
                break
            }
        }
        if (-not $match) {
            Write-Warning "$ChecksumsName has no entry for $Asset; skipping checksum verification."
        } else {
            $expected = $match.ToLowerInvariant()
            $actual = (Get-FileHash -LiteralPath $exePath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actual -ne $expected) {
                throw "SHA-256 mismatch for ${Asset}: expected $expected, got $actual. Aborting without installing."
            }
            Write-Step "SHA-256 verified ($actual)."
        }
    }

    # Install only after the download and verification succeeded.
    if (-not (Test-Path -LiteralPath $InstallDir)) {
        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    }
    $target = Join-Path $InstallDir "quantz-worker.exe"
    Copy-Item -LiteralPath $exePath -Destination $target -Force
    Write-Step "Installed $target"

    try {
        & $target version
    } catch {
        Write-Warning "Installed the binary but could not run 'quantz-worker version': $($_.Exception.Message)"
    }

    if ($AddToPath) {
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $entries = @()
        if (-not [string]::IsNullOrWhiteSpace($userPath)) {
            $entries = @($userPath -split ';' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        }
        $normalizedInstall = $InstallDir.TrimEnd('\')
        $already = $false
        foreach ($entry in $entries) {
            if ($entry.TrimEnd('\').ToLowerInvariant() -eq $normalizedInstall.ToLowerInvariant()) {
                $already = $true
                break
            }
        }
        if ($already) {
            Write-Step "$InstallDir is already on your user PATH."
        } else {
            $newPath = (@($entries) + $InstallDir) -join ';'
            [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
            Write-Step "Added $InstallDir to your user PATH. Open a new terminal to use 'quantz-worker'."
        }
    } else {
        $onPath = $false
        foreach ($entry in @(($env:Path -split ';'))) {
            if ($entry.TrimEnd('\').ToLowerInvariant() -eq $InstallDir.TrimEnd('\').ToLowerInvariant()) {
                $onPath = $true
                break
            }
        }
        if (-not $onPath) {
            Write-Step ""
            Write-Step "Note: $InstallDir is not on your PATH. Re-run with -AddToPath, or run `"$target`" directly."
        }
    }

    Write-Step ""
    Write-Step "Next steps:"
    Write-Step "  quantz-worker serve --listen 127.0.0.1:8790 --workspace .   # local worker, connect from the editor"
    Write-Step "  quantz-worker enroll --api https://your-quantz-api --code CODE --name `"My machine`""
    Write-Step "  quantz-worker connect --workspace .                          # worker for a self-hosted server"
    Write-Step "  quantz-worker doctor                                         # check tools and hardware"
    Write-Step "Docs: https://github.com/$Repo#readme"
} finally {
    if (Test-Path -LiteralPath $tempDir) {
        Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
