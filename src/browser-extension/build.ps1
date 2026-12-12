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
    $manifest.content_security_policy.extension_pages = "script-src 'self'; object-src 'none'; frame-src $origin"
}
[IO.File]::WriteAllText((Join-Path $output 'manifest.json'), ($manifest | ConvertTo-Json -Depth 5), $utf8)
$entries = @{'manifest.json' = $portableManifest}
foreach ($name in 'popup.html', 'badge.html') {
    $template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot $name))
    $entries[$name] = $template.Replace('__LOOM_ORIGIN__', $portableOrigin)
    [IO.File]::WriteAllText((Join-Path $output $name), $template.Replace('__LOOM_ORIGIN__', $origin), $utf8)
}
$scripts = 'popup.js', 'background.js', 'badge.js'
foreach ($name in $scripts) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $output $name)
}
Copy-Item -LiteralPath (Join-Path $root 'src/web/icons/icon-192.png') -Destination (Join-Path $output 'loom.png')
$files = ($scripts + 'loom.png') | ForEach-Object { Join-Path $output $_ }
$zipPath = Join-Path $root 'runtime/loom-browser-extension.zip'
Compress-Archive -LiteralPath $files -DestinationPath $zipPath -Force
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open($zipPath, 'Update')
try {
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
