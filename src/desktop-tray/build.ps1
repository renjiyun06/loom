param([string]$OutputPath)
$ErrorActionPreference = 'Stop'
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$output = if ($OutputPath) { [System.IO.Path]::GetFullPath($OutputPath) } else {
    Join-Path $root 'runtime\desktop-tray\LoomDesktopTray.exe'
}
New-Item -ItemType Directory -Path (Split-Path -Parent $output) -Force | Out-Null
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /r:System.Drawing.dll /r:System.Windows.Forms.dll "/out:$output" (Join-Path $PSScriptRoot 'Tray.cs')
if ($LASTEXITCODE -ne 0) { throw 'Desktop tray helper compilation failed' }
