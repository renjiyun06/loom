param([Parameter(Mandatory=$true)][string]$Supervisor)
$ErrorActionPreference = 'Stop'

$assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Supervisor).Path))
$watchType = $assembly.GetType('HeartbeatWatch', $true)
$fixture = [IO.Directory]::CreateDirectory((Join-Path ([IO.Path]::GetTempPath()) ('loom-heartbeat-' + [Guid]::NewGuid()))).FullName
$pulse = Join-Path $fixture 'runtime-heartbeat.txt'
$sample = Join-Path $fixture 'gt-health-2.json'
$state = @{ Now = 0L; Scans = 0; Pending = $false; AdvanceDuringScan = $false; Events = @(); FinalPulse = $false }
$clock = [Func[long]] { $state.Now }
$checkPending = [Func[bool]] {
    $state.Scans++
    if ($state.ScanError) { throw 'Checkpoint folder unavailable' }
    if ($state.AdvanceDuringScan) {
        $state.Now += 17000
        [IO.File]::SetLastWriteTimeUtc($pulse, [IO.File]::GetLastWriteTimeUtc($pulse).AddSeconds(1))
    }
    return $state.Pending
}
function New-Watch {
    $constructor = $watchType.GetConstructor([type[]]@([string], [Func[long]], [Func[bool]]))
    $instance = $constructor.Invoke(@([string]$pulse, $clock, $checkPending))
    $instance.Report = [Action[string,string]] {
        param($kind, $detail)
        $state.Events += "$kind $detail"
        if ($kind -eq 'final-check' -and $state.FinalPulse) {
            [IO.File]::SetLastWriteTimeUtc($pulse, [IO.File]::GetLastWriteTimeUtc($pulse).AddSeconds(1))
        }
    }
    $instance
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
    Expect-Healthy $watch
    if ($state.Events[-1] -notmatch 'warning .*lastHeartbeatUtc=none, filePresent=False, unchangedMs=45001, timeoutMs=45000') {
        throw 'Missing first pulse should warn and allow startup to finish'
    }
    [IO.File]::WriteAllText($pulse, 'heartbeat')
    Expect-Healthy $watch
    if ($watch.Observing -or $state.Events[-1] -notlike 'recovered *') { throw 'First pulse did not recover' }
    $scans = $state.Scans
    $state.Now += 15000
    Expect-Healthy $watch
    if ($state.Scans -ne $scans) { throw 'A healthy heartbeat should not scan checkpoint requests' }

    $state.Now++
    Expect-Healthy $watch
    if (!$watch.Observing -or $state.Events[-1] -notlike 'warning *') { throw 'Missing runtime warning' }
    # Both production stalls (17.6s and 20.4s) fit within the grace period.
    $state.Now += 2601
    Expect-Healthy $watch
    if ($state.Scans -ne ($scans + 1)) { throw 'Re-scanned the checkpoint directory on every tick' }
    $state.Now += 2899
    $state.AdvanceDuringScan = $true
    Expect-Healthy $watch
    if ($watch.Observing -or $state.Events[-1] -notlike 'recovered *') { throw 'Missed pulse during checkpoint scan' }
    $state.AdvanceDuringScan = $false

    $state.Now += 15001
    Expect-Healthy $watch
    $state.Now += 170000
    [IO.File]::WriteAllText($sample, '{}')
    Expect-Healthy $watch
    if ($state.Events[-1] -notlike 'observing *noProgressMs=0,*') { throw 'Secondary GT progress not recognized' }
    $state.Now += 179999
    Expect-Healthy $watch
    $state.Now += 5000
    $state.Pending = $true
    Expect-Healthy $watch
    if ($watch.ConfirmTimeout()) { throw 'Would interrupt a pending checkpoint' }
    $state.Pending = $false
    $state.ScanError = $true
    $state.Now += 5000
    Expect-Healthy $watch
    if ($watch.ConfirmTimeout()) { throw 'Would close with unknown checkpoint state' }
    $state.ScanError = $false
    $state.Now += 5000
    $state.FinalPulse = $true
    Expect-Healthy $watch
    if ($watch.Observing) { throw 'Missed pulse during final diagnostic collection' }
    $state.FinalPulse = $false

    $state.Now += 15001
    Expect-Healthy $watch
    $state.Now += 165000
    $reason = $watch.TimeoutReason()
    if ($reason -notlike '*unchangedMs=180001*pendingCheckpoint=false*noProgressMs=180001*' -or !$watch.ConfirmTimeout()) {
        throw "Expected confirmed silence, got: $reason"
    }
    [IO.File]::SetLastWriteTimeUtc($sample, [IO.File]::GetLastWriteTimeUtc($sample).AddSeconds(1))
    if ($watch.ConfirmTimeout()) { throw 'Missed a last-moment GT sample' }
    foreach ($name in @('results','checkpoint-saved')) {
        $state.Now += 180001
        [void][IO.Directory]::CreateDirectory((Join-Path $fixture $name))
        Expect-Healthy $watch
        if ($watch.ConfirmTimeout()) { throw "Would close while GT is updating $name" }
    }
    $state.Now += 180001
    [void][IO.Directory]::CreateDirectory((Join-Path $fixture 'mailbox'))
    if (!$watch.ConfirmTimeout()) { throw 'Incoming requests are not evidence of GT progress' }
    $watch = New-Watch
    $watch.Report = [Action[string,string]] { throw 'Diagnostic log unavailable' }
    Expect-Healthy $watch
    $state.Now += 15001
    Expect-Healthy $watch
    if (!$watch.Observing) { throw 'Log failure should not disable observation' }
    'Heartbeat warning, scan limits, GT progress, recovery races, checkpoint protection, sink failure and confirmed silence passed.'
} finally {
    [IO.File]::Delete($pulse)
    [IO.File]::Delete($sample)
    foreach ($name in @('results','checkpoint-saved','mailbox')) {
        $folder = Join-Path $fixture $name
        if ([IO.Directory]::Exists($folder)) { [IO.Directory]::Delete($folder) }
    }
    [IO.Directory]::Delete($fixture)
}
