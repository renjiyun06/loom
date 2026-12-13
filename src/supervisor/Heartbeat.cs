using System;
using System.IO;
using System.Linq;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Web.Script.Serialization;

internal sealed class HeartbeatWatch {
    // Observe the existing thresholds, but do not use them as kill deadlines.
    const long SilenceLimit = 180000, ProbeInterval = 5000;
    readonly FileInfo pulse;
    readonly Func<long> elapsedMs;
    readonly Func<bool> hasPendingCheckpoint;
    readonly FileSystemInfo[] signals;
    readonly DateTime[] stamps;
    DateTime? lastWriteUtc;
    long lastPulse, lastSignal, nextProbe, nextReport, firstWarning;
    public bool Observing { get; private set; }
    public Action<string,string> Report { get; set; }

    public HeartbeatWatch(string path, Func<long> elapsedMs, Func<bool> hasPendingCheckpoint) {
        pulse = new FileInfo(path);
        this.elapsedMs = elapsedMs;
        this.hasPendingCheckpoint = hasPendingCheckpoint;
        lastSignal = lastPulse = elapsedMs();
        // Do not count incoming requests or supervisor-generated receipts as GT progress.
        signals = new FileSystemInfo[] {
            new DirectoryInfo(Path.Combine(pulse.DirectoryName, "checkpoint-saved")),
            new DirectoryInfo(Path.Combine(pulse.DirectoryName, "results"))
        }.Concat(Samples(pulse.DirectoryName)).ToArray();
        stamps = new DateTime[signals.Length];
        // Establish the baseline lazily. Unreadable or stale signals during
        // startup may extend the grace period but must never abort startup.
    }

    internal static IEnumerable<FileInfo> Samples(string ipc) {
        for(int i = 0; i < 4; i++) yield return new FileInfo(Path.Combine(ipc,"gt-health-"+i+".json"));
    }

    void ObserveSignals() {
        for(int i = 0; i < signals.Length; i++) {
            var signal = signals[i];
            signal.Refresh();
            if(!signal.Exists || signal.LastWriteTimeUtc == stamps[i]) continue;
            stamps[i] = signal.LastWriteTimeUtc;
            lastSignal = elapsedMs();
        }
    }

    void Notify(string kind, string detail) {
        // No failure of a diagnostic sink should make the supervisor leave its Job.
        try { if(Report != null) Report(kind, detail); } catch(Exception) { }
    }

    int TimeoutMs { get { return lastWriteUtc.HasValue ? 15000 : 45000; } }

    bool Overdue() {
        pulse.Refresh();
        long now = elapsedMs();
        if(pulse.Exists && pulse.LastWriteTimeUtc != lastWriteUtc) {
            long gap = now - lastPulse;
            lastWriteUtc = pulse.LastWriteTimeUtc;
            lastSignal = lastPulse = now;
            nextProbe = 0;
            if(Observing) {
                Observing = false;
                Notify("recovered","GT heartbeat resumed; observedGapMs="+gap);
            }
            return false;
        }
        return now - lastPulse > TimeoutMs;
    }

    bool Silent() {
        ObserveSignals();
        return elapsedMs() - lastSignal >= SilenceLimit;
    }

    bool? Pending() {
        try { return hasPendingCheckpoint(); }
        catch(Exception) { return null; }
    }

    public bool ConfirmTimeout() {
        return Observing && Pending() == false && Silent() && Overdue();
    }

    public string TimeoutReason() {
        if(!Overdue() || elapsedMs() < nextProbe) return null;
        long scanStart = elapsedMs();
        nextProbe = scanStart + ProbeInterval;
        bool? pending = Pending();
        long scanMs = elapsedMs() - scanStart;
        // Check again after potentially slow I/O. A checkpoint may have finished.
        if(!Overdue()) return null;
        bool silent = Silent();
        long now = elapsedMs();
        nextProbe = now + ProbeInterval;
        string facts = String.Format("lastHeartbeatUtc={0}, filePresent={1}, unchangedMs={2}, timeoutMs={3}, checkpointScanMs={4}, pendingCheckpoint={5}, noProgressMs={6}, limitMs={7}",
            lastWriteUtc.HasValue ? lastWriteUtc.Value.ToString("o") : "none", pulse.Exists,
            now-lastPulse, TimeoutMs, scanMs, pending.HasValue ? (pending.Value ? "true" : "false") : "unknown",
            now-lastSignal, SilenceLimit);
        if(!Observing) {
            Observing = true;
            firstWarning = now;
            nextReport = now + 15000;
            Notify("warning", "GT heartbeat overdue; keeping GT running ("+facts+")");
        } else if(pending == false && silent && now-firstWarning >= 10000) {
            Notify("final-check", facts);
            // A pulse, a new sample or a new save during diagnostics cancels closure.
            if(ConfirmTimeout()) return "GT heartbeat stopped; closing its supervised job ("+facts+")";
        } else if(now >= nextReport) {
            nextReport = now + (now-firstWarning < SilenceLimit ? 15000 : 300000);
            Notify("observing",facts);
        }
        return null;
    }
}

// Runs in the supervisor, including when no Smalltalk process can run.
// Keep cumulative counters so successive records show deltas without a blocking sample.
internal sealed class HeartbeatDiagnostics {
    readonly string logs, ipc, epoch;
    readonly int pid;
    readonly IntPtr process;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    const long LogLimit = 4 * 1024 * 1024;
    DateTime nextError;

    [StructLayout(LayoutKind.Sequential)] struct IO {
        public ulong reads, writes, other, readBytes, writeBytes, otherBytes;
    }
    [DllImport("kernel32.dll")] static extern bool GetProcessIoCounters(IntPtr handle, out IO counters);

    public HeartbeatDiagnostics(string logs, string ipc, string epoch, uint pid, IntPtr process) {
        this.logs = logs; this.ipc = ipc; this.epoch = epoch;
        this.pid = (int)pid; this.process = process;
    }

    object ProcessStats() {
        using(var p = Process.GetProcessById(pid)) {
            var threads = new List<object>();
            foreach(ProcessThread thread in p.Threads) {
                if(threads.Count >= 16) break;
                try {
                    var state = thread.ThreadState;
                    threads.Add(new { id=thread.Id, cpuMs=(long)thread.TotalProcessorTime.TotalMilliseconds,
                        state=state.ToString(), wait=state == ThreadState.Wait ? thread.WaitReason.ToString() : null });
                } catch(Exception) { } // A thread can exit between two reads.
            }
            return new { cpuMs=(long)p.TotalProcessorTime.TotalMilliseconds, workingSetBytes=p.WorkingSet64,
                privateBytes=p.PrivateMemorySize64, handles=p.HandleCount, threadCount=p.Threads.Count, threads };
        }
    }

    List<object> RecentSamples() {
        var samples = new List<object>();
        foreach(FileInfo file in HeartbeatWatch.Samples(ipc)) {
            try {
                if(!file.Exists || file.Length > 32768 || (file.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                using(var stream = new FileStream(file.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using(var reader = new StreamReader(stream)) {
                    var data = json.Deserialize<Dictionary<string,object>>(reader.ReadToEnd());
                    if(Object.Equals(data["epoch"],epoch)) samples.Add(data);
                }
            } catch(Exception) { } // Missing, incomplete or from a previous deployment.
        }
        return samples;
    }

    public void ReportError(string operation, Exception error) {
        if(DateTime.UtcNow < nextError) return;
        nextError = DateTime.UtcNow.AddMinutes(1);
        Record("monitor-error",operation+" unavailable: "+error.GetType().Name);
    }

    public void Record(string kind, string detail) {
        string at = DateTime.UtcNow.ToString("o");
        try {
            if(kind != "observing" && kind != "final-check")
                File.AppendAllText(Path.Combine(logs,"supervisor.log"),at+" "+detail+" [pid="+pid+", epoch="+epoch+"]"+Environment.NewLine);
        } catch(Exception) { }
        try {
            var data = new Dictionary<string,object> {
                {"at",at}, {"epoch",epoch}, {"pid",pid}, {"event",kind}, {"detail",detail}
            };
            if(kind != "closing" && kind != "exited") {
                try { data["gt"] = ProcessStats(); } catch(Exception e) { data["processError"]=e.GetType().Name; }
                IO counters;
                if(GetProcessIoCounters(process,out counters)) data["io"] = counters;
                try {
                    data["mailboxCountCapped"] = Directory.EnumerateFiles(Path.Combine(ipc,"mailbox"),"*.st").Take(100).Count();
                } catch(Exception) { }
                data["samples"] = RecentSamples();
            }
            string path = Path.Combine(logs,"heartbeat-incidents.jsonl");
            var file = new FileInfo(path);
            if(file.Exists && file.Length >= LogLimit) {
                if(File.Exists(path+".1")) File.Replace(path,path+".1",null);
                else File.Move(path,path+".1");
            }
            File.AppendAllText(path, json.Serialize(data)+Environment.NewLine);
        } catch(Exception e) {
            try { File.AppendAllText(Path.Combine(logs,"supervisor.log"),at+" Heartbeat diagnostic unavailable: "+e.GetType().Name+Environment.NewLine); }
            catch(Exception) { }
        }
    }
}
