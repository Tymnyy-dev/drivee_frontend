param([string]$ModelZip)

$ErrorActionPreference = 'Stop'
$model = 'vosk-model-small-ru-0.22'
$expected = '961D5FF98A17F4AA6DE69864D0AA71FA5BAC682301D2B5D17A3F24C5C99A46D4'
$voiceTempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$voiceTemp = Join-Path $voiceTempRoot ('buddee-vosk-' + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path $voiceTemp
try {
    if (!$ModelZip) {
        $ModelZip = Join-Path $voiceTemp "$model.zip"
        Invoke-WebRequest -Uri "https://alphacephei.com/vosk/models/$model.zip" -OutFile $ModelZip
    }
    if ((Get-FileHash -LiteralPath $ModelZip -Algorithm SHA256).Hash -ne $expected) {
        throw 'Vosk model SHA-256 mismatch.'
    }
    Expand-Archive -LiteralPath $ModelZip -DestinationPath $voiceTemp
    $archive = Join-Path $voiceTemp "$model.tar.gz"
    $tar = Join-Path $env:SystemRoot 'System32/tar.exe'
    if (!(Test-Path -LiteralPath $tar)) {
        $tar = (Get-Command tar -CommandType Application | Select-Object -First 1).Source
    }
    Push-Location -LiteralPath $voiceTemp
    try {
        & $tar -czf "$model.tar.gz" $model
        if ($LASTEXITCODE -ne 0) { throw 'Could not pack the Vosk model.' }
    } finally {
        Pop-Location
    }
    $publicModels = Join-Path $PSScriptRoot '../public/voice-models'
    $null = New-Item -ItemType Directory -Force -Path $publicModels
    Copy-Item -LiteralPath $archive -Destination (Join-Path $publicModels "$model.tar.gz")
    Get-FileHash -LiteralPath (Join-Path $publicModels "$model.tar.gz") -Algorithm SHA256
} finally {
    $resolved = (Resolve-Path -LiteralPath $voiceTemp).ProviderPath
    if ([IO.Path]::GetDirectoryName($resolved) -eq $voiceTempRoot.TrimEnd('\', '/')) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
