param(
    [int]$OwnerProcess,
    [int]$X,
    [int]$Y,
    [int]$Width,
    [int]$Height,
    [long]$TargetWindow
)

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;

public class BloomWindows {
    public delegate bool EnumProc(IntPtr h, IntPtr p);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left, Top, Right, Bottom;
    }

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumProc cb, IntPtr p);
    [DllImport("user32.dll")]
    public static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
}
'@

$script:targetRect = [System.Drawing.Rectangle]::new($X, $Y, $Width, $Height)
$script:region = New-Object System.Drawing.Region($script:targetRect)
$script:found = $false
$script:full = $false
$callback = [BloomWindows+EnumProc]{
    param($handle, $unused)

    if ($handle -eq [BloomWindows]::GetShellWindow() -or
        -not [BloomWindows]::IsWindowVisible($handle) -or
        [BloomWindows]::IsIconic($handle)) {
        return $true
    }

    $ownerId = [uint32]0
    [void][BloomWindows]::GetWindowThreadProcessId($handle, [ref]$ownerId)
    $r = New-Object BloomWindows+RECT
    [void][BloomWindows]::GetWindowRect($handle, [ref]$r)
    if ($ownerId -eq $OwnerProcess) {
        if ($handle.ToInt64() -eq $TargetWindow) {
            $script:found = $true
        }
        return $true
    }

    $cloaked = 0
    [void][BloomWindows]::DwmGetWindowAttribute($handle, 14, [ref]$cloaked, 4)
    if ($cloaked -ne 0) {
        return $true
    }

    $rect = [System.Drawing.Rectangle]::new($r.Left, $r.Top, $r.Right - $r.Left, $r.Bottom - $r.Top)
    # EnumWindows walks from front to back. Only windows above the plant cover it.
    if (-not $script:found) {
        $script:region.Exclude($rect)
    }
    foreach ($display in [System.Windows.Forms.Screen]::AllScreens) {
        $b = $display.Bounds
        if ($script:targetRect.IntersectsWith($b) -and
            $handle -eq [BloomWindows]::GetForegroundWindow() -and
            $rect.X -le $b.X -and $rect.Y -le $b.Y -and
            $rect.Right -ge $b.Right -and $rect.Bottom -ge $b.Bottom) {
            $script:full = $true
        }
    }
    return $true
}

[void][BloomWindows]::EnumWindows($callback, [IntPtr]::Zero)
$matrix = New-Object System.Drawing.Drawing2D.Matrix
$covered = $script:region.GetRegionScans($matrix).Length -eq 0
@{ covered = $covered; fullscreen = $script:full } | ConvertTo-Json -Compress
$matrix.Dispose()
$script:region.Dispose()
