$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$config = Get-Content -LiteralPath (Join-Path $root 'config/web.local.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$origin = if ($config.publicOrigin) {
    ([uri]$config.publicOrigin).GetLeftPart('Authority')
} else {
    [UriBuilder]::new('https', $config.listenAddress, $config.port).Uri.GetLeftPart('Authority')
}
$output = Join-Path $root 'runtime/browser-extension'
[void][IO.Directory]::CreateDirectory($output)
foreach ($file in 'manifest.json', 'launcher.js') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination (Join-Path $output $file)
}
Copy-Item -LiteralPath (Join-Path $root 'src/web/icons/icon-192.png') -Destination (Join-Path $output 'loom.png')
$instance = @{origin = $origin} | ConvertTo-Json -Compress
[IO.File]::WriteAllText((Join-Path $output 'instance.json'), $instance, [Text.UTF8Encoding]::new($false))
$files = 'manifest.json', 'launcher.js', 'loom.png', 'instance.json' | ForEach-Object { Join-Path $output $_ }
Compress-Archive -LiteralPath $files -DestinationPath (Join-Path $root 'runtime/loom-browser-extension.zip') -Force
Write-Output $output
