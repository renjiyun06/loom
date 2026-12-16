# The board reads only totals. Neither process nor network interface names
# leave this sampler. The parent closes the input pipe when there are no readers.
$ErrorActionPreference = 'Stop'
[Diagnostics.Process]::GetCurrentProcess().PriorityClass = 'BelowNormal'
$paths = @(
  '\PhysicalDisk(_Total)\% Idle Time'
  '\Network Interface(*)\Bytes Received/sec'
  '\Network Interface(*)\Bytes Sent/sec'
  '\GPU Engine(*)\Utilization Percentage'
)
Get-Counter -Counter $paths -SampleInterval 2 -Continuous -ErrorAction SilentlyContinue | ForEach-Object {
  $disk = $received = $sent = $gpu = $null
  $engines = @{}
  foreach ($sample in $_.CounterSamples) {
    if ($sample.Status -gt 1) { continue }
    $value = $sample.CookedValue
    switch -Wildcard ($sample.Path) {
      '*\% Idle Time' { $disk = 100 - $value }
      '*\Bytes Received/sec' { $received += $value }
      '*\Bytes Sent/sec' { $sent += $value }
      '*\Utilization Percentage' {
        # Processes using the same engine share its capacity. Take the
        # busiest engine, never add unrelated 3D and video percentages.
        if ($sample.InstanceName -match '^pid_\d+_(luid_.+_phys_\d+_eng_\d+)_engtype_') {
          $engine = $Matches[1]
          $engines[$engine] += $value
          if ($null -eq $gpu -or $engines[$engine] -gt $gpu) { $gpu = $engines[$engine] }
        }
      }
    }
  }
  $totals = @{disk=$disk; gpu=$gpu; received=$received; sent=$sent}
  [Console]::WriteLine(($totals | ConvertTo-Json -Compress))
  if ([Console]::ReadLine() -ne 'next') { exit }
}
