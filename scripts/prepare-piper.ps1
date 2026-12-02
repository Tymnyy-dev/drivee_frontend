param([string]$SourceAssets)

$ErrorActionPreference = 'Stop'
$curl = "$env:SystemRoot/System32/curl.exe"
function Get-PublicArtifact([string]$Url, [string]$Target) {
    $header = "$Target.headers"
    $partial = "$Target.partial"
    for ($hop = 0; $hop -lt 8; $hop++) {
        $uri = [uri]$Url
        if ($uri.Scheme -ne 'https') { throw "Expected HTTPS" }
        $record = Resolve-DnsName $uri.Host -Type A -DnsOnly -QuickTimeout |
            Where-Object IPAddress | Select-Object -First 1
        if (!$record) { throw "No IPv4 address for $($uri.Host)" }
        $code = & $curl -fsS --retry 1 --connect-timeout 15 --max-time 600 --resolve "$($uri.Host):443:$($record.IPAddress)" -D $header -w '%{http_code}' -o $partial $Url
        if ($LASTEXITCODE -ne 0) { throw "Download failed from $($uri.Host)" }
        if ($code -match '^30[12378]$') {
            $location = Get-Content -LiteralPath $header | Where-Object { $_ -match '^location:' } | Select-Object -Last 1
            $Url = [uri]::new($uri, ($location -replace '^location:\s*','')).AbsoluteUri
            continue
        }
        if ($code -ne '200') { throw "Unexpected HTTP response $code from $($uri.Host)" }
        Move-Item -LiteralPath $partial -Destination $Target -Force
        Remove-Item -LiteralPath $header
        return
    }
    throw 'Too many redirects'
}
$root = $PSScriptRoot
$manifest = Get-Content -Raw (Join-Path $root 'piper-assets-sha256.json') | ConvertFrom-Json
$assets = Join-Path $root '../public/piper/assets'
function Test-Artifact($directory, $entry) {
    $file = Join-Path $directory $entry.path
    return (Test-Path -LiteralPath $file -PathType Leaf) -and
        ((Get-Item -LiteralPath $file).Length -eq $entry.bytes) -and
        ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $entry.sha256)
}
if (!($manifest | Where-Object { !(Test-Artifact $assets $_) })) {
    Write-Output 'All local Piper assets verified.'
    return
}
if ($SourceAssets) {
    foreach ($entry in $manifest) {
        if (!(Test-Artifact $SourceAssets $entry)) { throw "Asset failed validation: $($entry.path)" }
    }
    foreach ($entry in $manifest) {
        $target = Join-Path $assets $entry.path
        New-Item -ItemType Directory -Force (Split-Path -Parent $target) | Out-Null
        Copy-Item -LiteralPath (Join-Path $SourceAssets $entry.path) -Destination $target -Force
    }
    return
}
$download = (New-Item -ItemType Directory -Force (Join-Path $root '.piper-downloads')).FullName
$staging = (New-Item -ItemType Directory -Force (Join-Path $download 'staging')).FullName
$models = (New-Item -ItemType Directory -Force (Join-Path $staging 'model')).FullName
$ort = (New-Item -ItemType Directory -Force (Join-Path $staging 'ort')).FullName
$phonemize = (New-Item -ItemType Directory -Force (Join-Path $staging 'phonemize')).FullName
$npm = 'https://registry.npmjs.org'
Get-PublicArtifact "$npm/onnxruntime-web/-/onnxruntime-web-1.17.3.tgz" (Join-Path $download 'ort.tgz')
Get-PublicArtifact "$npm/@diffusionstudio/piper-wasm/-/piper-wasm-1.0.0.tgz" (Join-Path $download 'phonemize.tgz')
$tar = "$env:SystemRoot/System32/tar.exe"
& $tar -xf (Join-Path $download 'ort.tgz') -C $ort --strip-components 2 package/dist/ort.wasm.min.js package/dist/ort-wasm-simd.wasm package/dist/ort-wasm.wasm package/dist/ort-wasm-simd-threaded.wasm package/dist/ort-wasm-threaded.wasm
if ($LASTEXITCODE -ne 0) { throw 'Could not extract ONNX Runtime' }
& $tar -xf (Join-Path $download 'phonemize.tgz') -C $phonemize --strip-components 2 package/build/piper_phonemize.js package/build/piper_phonemize.wasm package/build/piper_phonemize.data
if ($LASTEXITCODE -ne 0) { throw 'Could not extract the phonemizer' }
$voice = 'https://huggingface.co/rhasspy/piper-voices/resolve/0ca208a/ru/ru_RU/denis/medium'
foreach ($file in @('MODEL_CARD','ru_RU-denis-medium.onnx.json','ru_RU-denis-medium.onnx')) {
    Get-PublicArtifact "$voice/$file" (Join-Path $models $file)
}
foreach ($entry in $manifest) {
    if (!(Test-Artifact $staging $entry)) { throw "Asset failed validation: $($entry.path)" }
}
foreach ($entry in $manifest) {
    $target = Join-Path $assets $entry.path
    New-Item -ItemType Directory -Force (Split-Path -Parent $target) | Out-Null
    Copy-Item -LiteralPath (Join-Path $staging $entry.path) -Destination $target -Force
}
