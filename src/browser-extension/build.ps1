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
    extension_pages = "script-src 'self'; object-src 'none'; frame-src 'self' $origin"
}
$portableManifest = $manifest | ConvertTo-Json -Depth 5
$portableOrigin = $origin
# Preserve the path-based identity of the folder already loaded in Edge.
$manifest.PSObject.Properties.Remove('key')
if ($null -ne $config.extensionLoopbackPort) {
    $port = $config.extensionLoopbackPort
    if ($port -isnot [int] -and $port -isnot [long]) { throw 'Expected an integer loopback port' }
    if ($port -lt 1024 -or $port -gt 65535) { throw 'Invalid loopback port' }
    $origin = "http://127.0.0.1:$port"
    # Only embed this port. Do not request access to other services on the computer.
    $manifest.PSObject.Properties.Remove('host_permissions')
    $manifest.content_security_policy.extension_pages = "script-src 'self'; object-src 'none'; frame-src 'self' $origin"
}
[IO.File]::WriteAllText((Join-Path $output 'manifest.json'), ($manifest | ConvertTo-Json -Depth 5), $utf8)
$entries = @{'manifest.json' = $portableManifest}
foreach ($name in 'popup.html', 'sidepanel.html', 'floating.html', 'badge.html') {
    # Both private panel documents share the same bootstrap UI.
    $source = if ($name -eq 'sidepanel.html') { 'popup.html' } else { $name }
    $template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot $source))
    $entries[$name] = $template.Replace('__LOOM_ORIGIN__', $portableOrigin)
    [IO.File]::WriteAllText((Join-Path $output $name), $template.Replace('__LOOM_ORIGIN__', $origin), $utf8)
}
$scripts = 'popup.js', 'floating.js', 'background.js', 'badge.js', 'overlay.js'
foreach ($name in $scripts) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $output $name)
}
Copy-Item -LiteralPath (Join-Path $root 'src/web/icons/icon-192.png') -Destination (Join-Path $output 'loom.png')
$files = ($scripts + 'loom.png') | ForEach-Object { Join-Path $output $_ }
# Only copy the client-side files used by chat. Do not ship the web server,
# its configuration or any remote executable code in an extension page.
$web = Join-Path $root 'src/web'
$assets = @{'chat.html'='index.html'; 'vendor/katex.min.js'='node_modules/katex/dist/katex.min.js';
    'vendor/katex-LICENSE'='node_modules/katex/LICENSE'}
foreach ($name in 'app.js','pickers.js','code-token.js','phone-recommend.js','phone-follow.js',
    'call-queue.js','voice-player.js','voice-recorder.js','session-activity.js','artifact-viewer.js','business-chat-tabs.js',
    'styles.css','business.css','scrollbars.css','phone-recommend.css','phone-follow.css',
    'chat-board.mjs','manifest.webmanifest','icons/icon-192.png','icons/icon-512.png','icons/apple-touch-icon.png') {
    $assets[$name] = $name
}
foreach ($pattern in 'board-*.mjs', 'vendor/board-writing/*', 'vendor/xiaolai-3.126/*',
    'vendor/rough-*', 'vendor/chord-geometry.mjs', 'spatial/*.html','spatial/*.js','spatial/*.css','spatial/vendor/*') {
    foreach ($file in Get-ChildItem -File -Path (Join-Path $web $pattern)) {
        $relative = $file.FullName.Substring($web.Length + 1).Replace('\', '/')
        $assets[$relative] = $relative
    }
}
foreach ($name in $assets.Keys) {
    $path = Join-Path $output $name
    [void][IO.Directory]::CreateDirectory((Split-Path $path -Parent))
    $source = Join-Path $web $assets[$name]
    if ($name.EndsWith('.json.gz')) {
        # The HTTP server normally supplies Content-Encoding: gzip.
        $stream = [IO.Compression.GZipStream]::new([IO.File]::OpenRead($source), [IO.Compression.CompressionMode]::Decompress)
        try {
            $file = [IO.File]::Create($path)
            try { $stream.CopyTo($file) } finally { $file.Dispose() }
        } finally { $stream.Dispose() }
    } else {
        Copy-Item -LiteralPath $source -Destination $path
    }
}
$zipPath = Join-Path $root 'runtime/loom-browser-extension.zip'
Compress-Archive -LiteralPath $files -DestinationPath $zipPath -Force
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open($zipPath, 'Update')
try {
    foreach ($name in $assets.Keys) {
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $output $name), $name)
    }
    foreach ($name in $entries.Keys) {
        $writer = [IO.StreamWriter]::new($zip.CreateEntry($name).Open(), $utf8)
        try { $writer.Write($entries[$name]) } finally { $writer.Dispose() }
    }
} finally { $zip.Dispose() }
foreach ($oldFile in 'launcher.js', 'instance.json') {
    $oldPath = Join-Path $output $oldFile
    if (Test-Path -LiteralPath $oldPath -PathType Leaf) { Remove-Item -LiteralPath $oldPath }
}
Write-Output $output
