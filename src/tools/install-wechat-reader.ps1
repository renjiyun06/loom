# Offline staging of the existing Windows x64 reader binaries. No service or account access.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Package,
    [string]$PythonHome = (Split-Path (Get-Command python.exe).Source)
)
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot)
$bundle = Join-Path $root 'runtime\wechat-reader'
if (Test-Path -LiteralPath $bundle) { throw 'A local reader runtime already exists. Refusing to overwrite it.' }
$hostDir = Join-Path $bundle 'host'
$native = Join-Path $Package 'native\active'
$pins = @{
    'wcdb_api.dll'='1536606B1B1B2A0DC9DE631A7F45504F5D466DE0979E50B3F94548AE124993D0'
    'WCDB.dll'='DE80DC7B9117076F7F77E5AB5D6EE8DC44F8D3829C10549A800AF2E4E219EBF8'
    'SDL2.dll'='DE23DB1694A3C7A4A735E7ECD3D214B2023CC2267922C6C35D30C7FC7370D677'
}
foreach ($file in $pins.Keys) {
    if ((Get-FileHash -LiteralPath (Join-Path $native $file)).Hash -ne $pins[$file]) { throw "Unexpected reader library: $file" }
}
$python = Join-Path $PythonHome 'python.exe'
$localHost = Join-Path $Package 'runtime\WeFlow.exe'
foreach ($file in @($python,$localHost)) {
    if ((Get-FileHash -LiteralPath $file).Hash -ne 'FDA7026477256845AFAB371E354C4D512896665F1761939CB5887D0A9DEC257A') {
        throw 'Expected the matching CPython 3.14.2 x64 runtime'
    }
}
foreach ($dir in 'host\DLLs','native') {
    New-Item -ItemType Directory -Path (Join-Path $bundle $dir) | Out-Null
}
foreach ($file in $pins.Keys) {
    $target = Join-Path $bundle "native\$file"
    Copy-Item -LiteralPath (Join-Path $native $file) -Destination $target
    if ((Get-FileHash -LiteralPath $target).Hash -ne $pins[$file]) { throw 'Staging failed' }
}
Copy-Item -LiteralPath (Join-Path $native 'provenance.json') -Destination $bundle
Copy-Item -LiteralPath $localHost -Destination $hostDir
foreach ($file in 'python314.dll','vcruntime140.dll','vcruntime140_1.dll','LICENSE.txt') {
    Copy-Item -LiteralPath (Join-Path $PythonHome $file) -Destination $hostDir
}
foreach ($file in '_ctypes.pyd','libffi-8.dll','_zstd.pyd','_hashlib.pyd','libcrypto-3.dll','_decimal.pyd','unicodedata.pyd','zlib1.dll','_bz2.pyd','_lzma.pyd','pyexpat.pyd','_elementtree.pyd') {
    Copy-Item -LiteralPath (Join-Path $PythonHome "DLLs\$file") -Destination (Join-Path $hostDir 'DLLs')
}
# Only library source, no machine packages, caches or customization hooks.
@'
from pathlib import Path
import sys, zipfile
base = Path(sys.base_prefix) / "Lib"
with zipfile.ZipFile(Path(sys.argv[1]) / "python314.zip", "x") as output:
    for file in sorted(base.rglob("*.py")):
        path = file.relative_to(base)
        if set(path.parts) & {"test","tests","site-packages","__pycache__","idlelib","tkinter","ensurepip","venv","turtledemo","sitecustomize.py","usercustomize.py"}:
            continue
        output.write(file, path.as_posix())
'@ | & $python -I -S -B - $hostDir
if ($LASTEXITCODE -ne 0) { throw 'Could not stage the Python standard library' }
@('python314.zip','DLLs','.','..\..\..\src\runtime') | Set-Content -Encoding Ascii -LiteralPath (Join-Path $hostDir 'python314._pth')
& (Join-Path $hostDir 'WeFlow.exe') -I -B -S -X utf8 -c "import ctypes, compression.zstd, windows_dpapi, wechat_reader.native_reader, hashlib, json, datetime; print('Isolated Python ready')"
if ($LASTEXITCODE -ne 0) { throw 'Reader runtime verification failed' }
