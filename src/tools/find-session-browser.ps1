param([Parameter(Mandatory)][string]$ProfileDirectory)
$ErrorActionPreference = 'Stop'
$directory = [regex]::Escape($ProfileDirectory)
$argument = '(?:^|\s)(?:"--user-data-dir=' + $directory + '"|--user-data-dir="' + $directory + '"|--user-data-dir=' + $directory + ')(?=\s|$)'
Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | ForEach-Object {
    $line = $_.CommandLine
    if ($line -match $argument -and $line -notmatch '(?:^|\s)--type=') {
        $port = if ($line -match '(?:^|\s)--remote-debugging-port=(\d+)(?=\s|$)') { [int]$Matches[1] } else { 0 }
        [pscustomobject]@{pid=$_.ProcessId; port=$port} | ConvertTo-Json -Compress
    }
}
