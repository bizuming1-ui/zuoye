# Skydive Windows bridge
# A long-lived PowerShell process that performs screenshots, mouse and keyboard
# input and window management. It is started once by the Skydive server and
# receives one JSON request per line on stdin, answering with one JSON line on
# stdout. Staying resident avoids ~0.5 s of PowerShell start-up per GUI action.
# Works on PowerShell 7 and Windows PowerShell 5.1. Output is pure ASCII.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

if (-not ('SkyNative' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class SkyNative {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion u; }

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern short VkKeyScan(char ch);

  static int Size { get { return Marshal.SizeOf(typeof(INPUT)); } }

  static INPUT Key(ushort vk, ushort scan, uint flags) {
    INPUT i = new INPUT(); i.type = 1;
    i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags;
    return i;
  }
  static INPUT Mouse(uint flags, uint data) {
    INPUT i = new INPUT(); i.type = 0;
    i.u.mi.dwFlags = flags; i.u.mi.mouseData = data;
    return i;
  }
  static bool Ext(ushort vk) {
    return vk == 0x25 || vk == 0x26 || vk == 0x27 || vk == 0x28 || vk == 0x21 || vk == 0x22 ||
           vk == 0x23 || vk == 0x24 || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C;
  }

  public static void MouseButton(string button, bool down) {
    uint f;
    if (button == "right") f = down ? 0x0008u : 0x0010u;
    else if (button == "middle") f = down ? 0x0020u : 0x0040u;
    else f = down ? 0x0002u : 0x0004u;
    INPUT[] a = new INPUT[] { Mouse(f, 0) };
    SendInput(1, a, Size);
  }

  public static void Wheel(int delta, bool horizontal) {
    INPUT[] a = new INPUT[] { Mouse(horizontal ? 0x1000u : 0x0800u, unchecked((uint)delta)) };
    SendInput(1, a, Size);
  }

  // Types arbitrary Unicode text without depending on the keyboard layout.
  public static void TypeText(string s) {
    List<INPUT> list = new List<INPUT>();
    foreach (char c in s) {
      if (c == '\r') continue;
      if (c == '\n') { list.Add(Key(0x0D, 0, 0)); list.Add(Key(0x0D, 0, 2)); continue; }
      if (c == '\t') { list.Add(Key(0x09, 0, 0)); list.Add(Key(0x09, 0, 2)); continue; }
      list.Add(Key(0, (ushort)c, 0x0004));
      list.Add(Key(0, (ushort)c, 0x0006));
    }
    for (int i = 0; i < list.Count; i += 120) {
      int n = Math.Min(120, list.Count - i);
      INPUT[] arr = list.GetRange(i, n).ToArray();
      SendInput((uint)n, arr, Size);
      System.Threading.Thread.Sleep(4);
    }
  }

  // Presses all keys in order, then releases them in reverse order.
  public static void Chord(ushort[] vks) {
    List<INPUT> list = new List<INPUT>();
    foreach (ushort vk in vks) list.Add(Key(vk, 0, Ext(vk) ? 1u : 0u));
    for (int i = vks.Length - 1; i >= 0; i--) list.Add(Key(vks[i], 0, (Ext(vks[i]) ? 1u : 0u) | 2u));
    INPUT[] arr = list.ToArray();
    SendInput((uint)arr.Length, arr, Size);
  }
}
'@
}

[void][SkyNative]::SetProcessDPIAware()

$utf8 = New-Object System.Text.UTF8Encoding($false)
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$stdout = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$stdout.AutoFlush = $true

$nonAscii = [regex]'[^\x00-\x7F]'
$evaluator = [System.Text.RegularExpressions.MatchEvaluator]{ param($m) ('\u{0:x4}' -f [int][char]$m.Value) }

function Send($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 6
  $json = $nonAscii.Replace($json, $evaluator)
  $stdout.WriteLine($json)
}

$VK = @{
  ctrl = 0x11; control = 0x11; shift = 0x10; alt = 0x12; option = 0x12
  win = 0x5B; windows = 0x5B; super = 0x5B; meta = 0x5B; cmd = 0x5B; command = 0x5B
  enter = 0x0D; return = 0x0D; tab = 0x09; esc = 0x1B; escape = 0x1B; space = 0x20
  backspace = 0x08; delete = 0x2E; del = 0x2E; insert = 0x2D; home = 0x24; end = 0x23
  pageup = 0x21; pgup = 0x21; pagedown = 0x22; pgdn = 0x22
  up = 0x26; down = 0x28; left = 0x25; right = 0x27
  capslock = 0x14; printscreen = 0x2C; menu = 0x5D
}

function Get-ActiveTitle {
  $h = [SkyNative]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 512
  [void][SkyNative]::GetWindowText($h, $sb, 512)
  return $sb.ToString()
}

function Get-Cursor {
  $p = New-Object SkyNative+POINT
  [void][SkyNative]::GetCursorPos([ref]$p)
  return $p
}

function Do-Key($names) {
  $vks = New-Object 'System.Collections.Generic.List[uint16]'
  foreach ($n in @($names)) {
    $k = ([string]$n).Trim().ToLower()
    if ($VK.ContainsKey($k)) { $vks.Add([uint16]$VK[$k]) }
    elseif ($k -match '^f([1-9]|1[0-9]|2[0-4])$') { $vks.Add([uint16](0x70 + [int]$Matches[1] - 1)) }
    elseif ($k.Length -eq 1) {
      $r = [int][SkyNative]::VkKeyScan([char]$k)
      if ($r -eq -1) { throw "Unknown key: $n" }
      if ((($r -shr 8) -band 1) -eq 1) { $vks.Add([uint16]0x10) }
      $vks.Add([uint16]($r -band 0xFF))
    }
    else { throw "Unknown key: $n" }
  }
  [SkyNative]::Chord($vks.ToArray())
}

function Do-Click($x, $y, $button, $count) {
  [void][SkyNative]::SetCursorPos([int]$x, [int]$y)
  Start-Sleep -Milliseconds 25
  for ($i = 0; $i -lt $count; $i++) {
    [SkyNative]::MouseButton($button, $true)
    [SkyNative]::MouseButton($button, $false)
    if ($i -lt $count - 1) { Start-Sleep -Milliseconds 45 }
  }
}

function Do-Drag($x, $y, $tx, $ty) {
  [void][SkyNative]::SetCursorPos([int]$x, [int]$y)
  Start-Sleep -Milliseconds 40
  [SkyNative]::MouseButton('left', $true)
  $steps = 12
  for ($i = 1; $i -le $steps; $i++) {
    $cx = [int]($x + ($tx - $x) * $i / $steps)
    $cy = [int]($y + ($ty - $y) * $i / $steps)
    [void][SkyNative]::SetCursorPos($cx, $cy)
    Start-Sleep -Milliseconds 12
  }
  Start-Sleep -Milliseconds 40
  [SkyNative]::MouseButton('left', $false)
}

function Do-Shot($req) {
  $scr = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $w = $scr.Width; $h = $scr.Height
  $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($scr.Left, $scr.Top, 0, 0, $bmp.Size)
  $c = Get-Cursor
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 255, 59, 48), 2)
  $g.DrawEllipse($pen, $c.X - 9, $c.Y - 9, 18, 18)
  $pen.Dispose(); $g.Dispose()

  $edge = 1400; if ($req.maxEdge) { $edge = [int]$req.maxEdge }
  $quality = 78; if ($req.quality) { $quality = [int]$req.quality }
  $scale = [Math]::Min(1.0, $edge / [double][Math]::Max($w, $h))
  $sw = [int][Math]::Round($w * $scale); $sh = [int][Math]::Round($h * $scale)
  $out = $bmp
  if ($scale -lt 1.0) {
    $out = New-Object System.Drawing.Bitmap($sw, $sh, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g2 = [System.Drawing.Graphics]::FromImage($out)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g2.DrawImage($bmp, 0, 0, $sw, $sh)
    $g2.Dispose()
  }
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$quality)
  $ms = New-Object System.IO.MemoryStream
  $out.Save($ms, $codec, $ep)
  $b64 = [Convert]::ToBase64String($ms.ToArray())
  $ms.Dispose()
  if ($out -ne $bmp) { $out.Dispose() }
  $bmp.Dispose()
  return @{ ok = $true; b64 = $b64; mime = 'image/jpeg'; realW = $w; realH = $h; w = $sw; h = $sh; active = (Get-ActiveTitle); cx = $c.X; cy = $c.Y }
}

function Get-Windows {
  $list = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } |
    ForEach-Object { @{ pid = $_.Id; name = $_.ProcessName; title = $_.MainWindowTitle } })
  return $list
}

function Do-Focus($title) {
  $p = Get-Process | Where-Object {
    $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and
    ($_.MainWindowTitle.IndexOf($title, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
     $_.ProcessName.IndexOf($title, [StringComparison]::OrdinalIgnoreCase) -ge 0)
  } | Select-Object -First 1
  if (-not $p) { throw "No window matching '$title'" }
  if ([SkyNative]::IsIconic($p.MainWindowHandle)) { [void][SkyNative]::ShowWindowAsync($p.MainWindowHandle, 9) }
  [SkyNative]::Chord([uint16[]]@(0x12))
  [void][SkyNative]::SetForegroundWindow($p.MainWindowHandle)
  Start-Sleep -Milliseconds 120
  return $p.MainWindowTitle
}

Send @{ ready = $true; pid = $PID; ps = $PSVersionTable.PSVersion.ToString() }

while ($null -ne ($line = $stdin.ReadLine())) {
  if (-not $line.Trim()) { continue }
  $req = $null
  try {
    $req = $line | ConvertFrom-Json
    $res = $null
    switch ($req.cmd) {
      'ping'    { $res = @{ ok = $true } }
      'shot'    { $res = Do-Shot $req }
      'info'    {
        $scr = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $c = Get-Cursor
        $res = @{ ok = $true; realW = $scr.Width; realH = $scr.Height; active = (Get-ActiveTitle); cx = $c.X; cy = $c.Y }
      }
      'move'    { [void][SkyNative]::SetCursorPos([int]$req.x, [int]$req.y); $res = @{ ok = $true } }
      'click'   {
        $count = 1; if ($req.count) { $count = [int]$req.count }
        $btn = 'left'; if ($req.button) { $btn = [string]$req.button }
        Do-Click $req.x $req.y $btn $count
        $res = @{ ok = $true }
      }
      'drag'    { Do-Drag $req.x $req.y $req.tx $req.ty; $res = @{ ok = $true } }
      'scroll'  {
        if ($null -ne $req.x -and $null -ne $req.y) { [void][SkyNative]::SetCursorPos([int]$req.x, [int]$req.y); Start-Sleep -Milliseconds 20 }
        if ($req.dy) { [SkyNative]::Wheel([int](-120 * [double]$req.dy), $false) }
        if ($req.dx) { [SkyNative]::Wheel([int](120 * [double]$req.dx), $true) }
        $res = @{ ok = $true }
      }
      'type'    { [SkyNative]::TypeText([string]$req.text); $res = @{ ok = $true } }
      'key'     { Do-Key $req.keys; $res = @{ ok = $true } }
      'windows' { $res = @{ ok = $true; windows = @(Get-Windows) } }
      'focus'   { $t = Do-Focus ([string]$req.title); $res = @{ ok = $true; title = $t } }
      default   { throw "Unknown command: $($req.cmd)" }
    }
    $res['id'] = $req.id
    Send $res
  }
  catch {
    $rid = $null; if ($req) { $rid = $req.id }
    Send @{ id = $rid; ok = $false; error = $_.Exception.Message }
  }
}
