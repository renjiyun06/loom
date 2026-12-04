param([Parameter(Mandatory)][string]$ProfileDirectory)
$ErrorActionPreference = 'Stop'
$profilePath = (Resolve-Path -LiteralPath $ProfileDirectory).ProviderPath
$managed = Join-Path $env:USERPROFILE '.agent-browser\browsers'
$browsers = @($env:AGENT_BROWSER_EXECUTABLE_PATH)
if (Test-Path -LiteralPath $managed) {
    $browsers += Get-ChildItem -LiteralPath $managed -Directory |
        Where-Object { $_.Name -match '^chrome-\d+(\.\d+){3}$' } |
        Sort-Object { [version]($_.Name.Substring(7)) } -Descending |
        ForEach-Object { Join-Path $_.FullName 'chrome-win64\chrome.exe' }
}
$browsers += Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
$chrome = $browsers | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
if (-not $chrome) { throw 'Chrome for the Zhihu profile is unavailable.' }

# The browser remains headed. Its windows belong to a separate Win32 desktop
# from the first instruction, including first-run, crash and profile dialogs.
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class ZhihuDesktop {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Startup {
        public int size;
        public string reserved, desktop, title;
        public int x, y, width, height, xChars, yChars, fill, flags;
        public short show, reservedSize;
        public IntPtr reservedData, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }

    [DllImport("user32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr security);
    [DllImport("user32")] public static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcess(string app, StringBuilder args, IntPtr processSecurity, IntPtr threadSecurity,
        bool inherit, uint flags, IntPtr environment, string directory, ref Startup startup, out ProcessInfo info);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);

    public static int Start(string exe, string profile, out IntPtr desktop) {
        string name = "Loom-Zhihu-" + Guid.NewGuid().ToString("N");
        desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0x1ff, IntPtr.Zero);
        if (desktop == IntPtr.Zero) throw new Win32Exception();
        var startup = new Startup { size = Marshal.SizeOf(typeof(Startup)), desktop = name };
        // No URL or startup window: a concurrent interactive owner of the profile
        // must never receive a request to open a window on its own desktop.
        var args = new StringBuilder("\"" + exe + "\" --user-data-dir=\"" + profile +
            "\" --no-startup-window --no-first-run --no-default-browser-check --remote-debugging-port=0");
        ProcessInfo info;
        if (!CreateProcess(exe, args, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, null, ref startup, out info))
            throw new Win32Exception();
        CloseHandle(info.thread);
        CloseHandle(info.process);
        return info.pid;
    }
}
'@

$desktopHandle = [IntPtr]::Zero
$portFile = Join-Path $profilePath 'DevToolsActivePort'
$oldEndpoint = if (Test-Path -LiteralPath $portFile) { [IO.File]::ReadAllText($portFile) }
try {
    $browserPid = [ZhihuDesktop]::Start($chrome, $profilePath, [ref]$desktopHandle)
    $process = Get-Process -Id $browserPid -ErrorAction SilentlyContinue
    $deadline = [DateTime]::UtcNow.AddSeconds(12)
    while ($process -and -not $process.HasExited -and [DateTime]::UtcNow -lt $deadline) {
        if (Test-Path -LiteralPath $portFile) {
            $endpoint = [IO.File]::ReadAllText($portFile)
            if ($endpoint -ne $oldEndpoint -and $endpoint -match '/devtools/browser/[a-fA-F0-9-]+') {
                $marker = Join-Path $profilePath 'LoomBackgroundBrowser.json'
                $temporary = "$marker.$browserPid.tmp"
                $identity = @{pid=$browserPid; endpoint=($endpoint.Trim() -split '\r?\n')[1]}
                [IO.File]::WriteAllText($temporary, ($identity | ConvertTo-Json -Compress))
                Move-Item -LiteralPath $temporary -Destination $marker -Force
                Write-Output $browserPid
                return
            }
        }
        Start-Sleep -Milliseconds 100
    }
    throw 'Could not start a background browser for this profile.'
} catch {
    if ($process -and -not $process.HasExited) { $process.Kill() }
    throw
} finally {
    if ($desktopHandle -ne [IntPtr]::Zero) { [void][ZhihuDesktop]::CloseDesktop($desktopHandle) }
}
