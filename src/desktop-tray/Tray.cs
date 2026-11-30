using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal sealed class DesktopTray : ApplicationContext
{
    private const int Show = 5;
    private const int Restore = 9;
    private static readonly Encoding Utf8 = new UTF8Encoding(false);

    private readonly Process engine;
    private readonly IntPtr window;
    private readonly string ipcDirectory;
    private readonly string readyFile;
    private readonly string stopFile;
    private readonly string readyToken;
    private readonly Icon icon;
    private readonly NotifyIcon tray;
    private readonly ContextMenuStrip menu;
    private readonly ToolStripMenuItem quitItem;
    private readonly System.Windows.Forms.Timer timer;
    private bool ready;

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string className, string windowName);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr handle);

    private DesktopTray(Process engine, IntPtr window, string ipcDirectory, string readyToken, string iconPath)
    {
        this.engine = engine;
        this.window = window;
        this.ipcDirectory = ipcDirectory;
        this.readyToken = readyToken;
        readyFile = Path.Combine(ipcDirectory, "desktop-tray-ready.txt");
        stopFile = Path.Combine(ipcDirectory, "stop.json");
        icon = LoadIcon(iconPath);
        menu = new ContextMenuStrip();
        menu.Items.Add("打开 Loom", null, delegate { ShowDesktop(); });
        quitItem = new ToolStripMenuItem("保存并退出", null, delegate { SaveAndQuit(); });
        menu.Items.Add(quitItem);
        tray = new NotifyIcon { Icon = icon, Text = "Loom", ContextMenuStrip = menu };
        tray.MouseDoubleClick += delegate(object sender, MouseEventArgs e) {
            if (e.Button == MouseButtons.Left) ShowDesktop();
        };
        timer = new System.Windows.Forms.Timer { Interval = 200 };
        timer.Tick += CheckDesktop;
        timer.Start();
    }

    [STAThread]
    public static int Main(string[] args)
    {
        int processId;
        long handle;
        if (args.Length != 5 ||
            !int.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out processId) || processId <= 0 ||
            !long.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out handle) || handle == 0 ||
            !Directory.Exists(args[2]) || string.IsNullOrEmpty(args[3])) return 2;

        string ipcDirectory = Path.GetFullPath(args[2]);
        try {
            using (var engine = Process.GetProcessById(processId))
            using (var mutex = new Mutex(false, @"Local\LoomDesktopTray-" + processId.ToString(CultureInfo.InvariantCulture))) {
                bool acquired;
                try { acquired = mutex.WaitOne(0); }
                catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) return 1;
                try {
                    var window = new IntPtr(handle);
                    if (!OwnsWindow(engine, window)) return 1;
                    Application.EnableVisualStyles();
                    using (var desktop = new DesktopTray(engine, window, ipcDirectory, args[3], args[4])) {
                        Application.Run(desktop);
                    }
                } finally { mutex.ReleaseMutex(); }
            }
            return 0;
        } catch (Exception error) {
            Log(ipcDirectory, error);
            return 1;
        }
    }

    private static bool OwnsWindow(Process engine, IntPtr window)
    {
        uint owner;
        return !engine.HasExited && GetWindowThreadProcessId(window, out owner) != 0 && owner == (uint)engine.Id;
    }

    private void CheckDesktop(object sender, EventArgs args)
    {
        try {
            if (!OwnsWindow(engine, window) || File.Exists(stopFile)) {
                ExitThread();
                return;
            }
            bool hasTray = FindWindow("Shell_TrayWnd", null) != IntPtr.Zero;
            if (hasTray == ready) return;
            tray.Visible = hasTray;
            if (hasTray) PublishText(readyFile, readyToken, true);
            else ClearReadiness();
            ready = hasTray;
        } catch (Exception error) {
            Log(ipcDirectory, error);
            ExitThread();
        }
    }

    private void ShowDesktop()
    {
        try {
            if (!OwnsWindow(engine, window) || !ShowWindowAsync(window, IsIconic(window) ? Restore : Show))
                throw new InvalidOperationException("织境窗口当前不可用。");
            SetForegroundWindow(window);
        } catch (Exception error) {
            Log(ipcDirectory, error);
            MessageBox.Show("无法打开织境窗口。", "Loom", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private void SaveAndQuit()
    {
        if (!quitItem.Enabled) return;
        try {
            if (!OwnsWindow(engine, window)) throw new InvalidOperationException("织境窗口已关闭。");
            PublishText(stopFile, "{}", false);
            quitItem.Enabled = false;
            ExitThread();
        } catch (Exception error) {
            Log(ipcDirectory, error);
            MessageBox.Show("无法请求保存并退出。" + Environment.NewLine + error.Message,
                "Loom", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private static void PublishText(string file, string text, bool replace)
    {
        if (!replace && File.Exists(file)) return;
        string temporary = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try {
            File.WriteAllText(temporary, text, Utf8);
            if (replace && File.Exists(file)) File.Replace(temporary, file, null);
            else {
                try { File.Move(temporary, file); }
                catch (IOException) { if (replace || !File.Exists(file)) throw; }
            }
        } finally { TryDelete(temporary); }
    }

    private static Icon LoadIcon(string imagePath)
    {
        try {
            using (var image = new Bitmap(imagePath))
            using (var scaled = new Bitmap(image, SystemInformation.SmallIconSize)) {
                IntPtr handle = scaled.GetHicon();
                try {
                    using (Icon borrowed = Icon.FromHandle(handle)) { return (Icon)borrowed.Clone(); }
                } finally { DestroyIcon(handle); }
            }
        } catch (Exception) { return (Icon)SystemIcons.Application.Clone(); }
    }

    private static void TryDelete(string file)
    {
        try { File.Delete(file); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private void ClearReadiness()
    {
        try {
            if (File.ReadAllText(readyFile, Utf8) == readyToken) TryDelete(readyFile);
        } catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static void Log(string directory, Exception error)
    {
        try {
            File.AppendAllText(Path.Combine(directory, "desktop-tray-error.log"),
                DateTimeOffset.UtcNow.ToString("o") + " " + error.Message + Environment.NewLine, Utf8);
        } catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) {
            timer.Dispose();
            tray.Dispose();
            menu.Dispose();
            icon.Dispose();
            ClearReadiness();
        }
        base.Dispose(disposing);
    }
}
