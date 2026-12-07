param([Parameter(Mandatory=$true)][string]$Supervisor)
$ErrorActionPreference = 'Stop'

$assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Supervisor).Path))
$watchType = $assembly.GetType('HeartbeatWatch', $true)
$pulse = Join-Path ([IO.Path]::GetTempPath()) ('loom-heartbeat-' + [Guid]::NewGuid() + '.txt')
$state = @{ Now = 0L; Scans = 0; Pending = $false; AdvanceDuringScan = $false }
$clock = [Func[long]] { $state.Now }
$checkPending = [Func[bool]] {
    $state.Scans++
    if ($state.AdvanceDuringScan) {
        $state.Now += 17000
        [IO.File]::SetLastWriteTimeUtc($pulse, [IO.File]::GetLastWriteTimeUtc($pulse).AddSeconds(1))
    }
    return $state.Pending
}
function New-Watch {
    $constructor = $watchType.GetConstructor([type[]]@([string], [Func[long]], [Func[bool]]))
    $constructor.Invoke(@([string]$pulse, $clock, $checkPending))
}
function Expect-Healthy($watch) {
    $reason = $watch.TimeoutReason()
    if ($reason) { throw "Unexpected timeout at $($state.Now) ms: $reason" }
}
try {
    $watch = New-Watch
    $state.Now = 45000L
    Expect-Healthy $watch
    $state.Now++
    if ($watch.TimeoutReason() -notmatch 'lastHeartbeatUtc=none, filePresent=False, unchangedMs=45001, timeoutMs=45000') {
        throw 'Missing first heartbeat did not report the startup timeout'
    }

    $watch = New-Watch
    [IO.File]::WriteAllText($pulse, 'heartbeat')
    Expect-Healthy $watch
    $scans = $state.Scans
    $state.Now += 15000
    Expect-Healthy $watch
    if ($state.Scans -ne $scans) { throw 'A healthy heartbeat should not scan checkpoint requests' }

    $state.Now++
    $state.Pending = $true
    Expect-Healthy $watch
    $state.Pending = $false
    $state.AdvanceDuringScan = $true
    Expect-Healthy $watch
    if ($state.Scans -ne ($scans + 2)) { throw 'Expected both overdue samples to check for a checkpoint' }

    $state.AdvanceDuringScan = $false
    $state.Now += 15001
    $stamp = [IO.File]::GetLastWriteTimeUtc($pulse).ToString('o')
    $reason = $watch.TimeoutReason()
    if (!$reason -or !$reason.Contains("lastHeartbeatUtc=$stamp, filePresent=True, unchangedMs=15001, timeoutMs=15000, checkpointScanMs=0, pendingCheckpoint=false")) {
        throw "Expected a confirmed running timeout with diagnostics, got: $reason"
    }
    'Heartbeat startup, fast path, checkpoint protection, refresh during a slow scan and confirmed timeout passed.'
} finally {
    [IO.File]::Delete($pulse)
}
