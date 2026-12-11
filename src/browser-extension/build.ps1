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
$utf8 = [Text.UTF8Encoding]::new($false)
$site = [uri]$origin
if ($site.Scheme -ne 'https' -or $site.UserInfo) { throw 'Expected an HTTPS Loom origin' }
$manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$manifest | Add-Member -NotePropertyName host_permissions -NotePropertyValue @("https://$($site.Host)/*")
$manifest | Add-Member -NotePropertyName content_security_policy -NotePropertyValue @{
    extension_pages = "script-src 'self'; object-src 'none'; frame-src $origin"
}
$portableManifest = $manifest | ConvertTo-Json -Depth 5
# Preserve the path-based identity of the folder already loaded in Edge.
$manifest.PSObject.Properties.Remove('key')
[IO.File]::WriteAllText((Join-Path $output 'manifest.json'), ($manifest | ConvertTo-Json -Depth 5), $utf8)
$popup = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'popup.html')).Replace('__LOOM_ORIGIN__', $origin)
[IO.File]::WriteAllText((Join-Path $output 'popup.html'), $popup, $utf8)
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'popup.js') -Destination (Join-Path $output 'popup.js')
Copy-Item -LiteralPath (Join-Path $root 'src/web/icons/icon-192.png') -Destination (Join-Path $output 'loom.png')
$files = 'popup.html', 'popup.js', 'loom.png' | ForEach-Object { Join-Path $output $_ }
$zipPath = Join-Path $root 'runtime/loom-browser-extension.zip'
Compress-Archive -LiteralPath $files -DestinationPath $zipPath -Force
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open($zipPath, 'Update')
try {
    $writer = [IO.StreamWriter]::new($zip.CreateEntry('manifest.json').Open(), $utf8)
    try { $writer.Write($portableManifest) } finally { $writer.Dispose() }
} finally { $zip.Dispose() }
foreach ($oldFile in 'launcher.js', 'instance.json') {
    $oldPath = Join-Path $output $oldFile
    if (Test-Path -LiteralPath $oldPath -PathType Leaf) { Remove-Item -LiteralPath $oldPath }
}
Write-Output $output
