<#
.SYNOPSIS
  Edge Studio - Persistent Windows 11 Native Hardware, Touch & Telemetry Daemon.
  Compiles an in-memory C# Win32/COM bridge ONCE at startup (zero node-gyp, zero .exe install)
  and serves newline-delimited JSON-RPC over stdin/stdout (<3 ms dispatch latency).

  STRICT SONORA COEXISTENCE GUARANTEE:
  This daemon NEVER invokes IPolicyConfig::SetDefaultEndpoint and NEVER opens exclusive
  WASAPI streams. Audio mixer & peak meters operate purely in shared passive mode so
  Sonora's "Sonora DSP Bridge" / "VB-Audio Virtual Cable" routing is completely undisturbed.
#>
param(
  [switch]$SelfTest
)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$CSharpBridge = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace EdgeStudioNative {
  [StructLayout(LayoutKind.Sequential)]
  public struct GUID {
    public uint Data1; public ushort Data2; public ushort Data3;
    [MarshalAs(UnmanagedType.ByValArray, SizeConst = 8)] public byte[] Data4;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct SP_DEVICE_INTERFACE_DATA {
    public int cbSize;
    public Guid InterfaceClassGuid;
    public int Flags;
    public IntPtr Reserved;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct HIDD_ATTRIBUTES {
    public int Size;
    public ushort VendorID;
    public ushort ProductID;
    public ushort VersionNumber;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct HIDP_CAPS {
    public ushort Usage;
    public ushort UsagePage;
    public ushort InputReportByteLength;
    public ushort OutputReportByteLength;
    public ushort FeatureReportByteLength;
    [MarshalAs(UnmanagedType.ByValArray, SizeConst = 17)] public ushort[] Reserved;
    public ushort NumberLinkCollectionNodes;
    public ushort NumberInputButtonCaps;
    public ushort NumberInputValueCaps;
    public ushort NumberInputDataIndices;
    public ushort NumberOutputButtonCaps;
    public ushort NumberOutputValueCaps;
    public ushort NumberOutputDataIndices;
    public ushort NumberFeatureButtonCaps;
    public ushort NumberFeatureValueCaps;
    public ushort NumberFeatureDataIndices;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
  public struct PHYSICAL_MONITOR {
    public IntPtr hPhysicalMonitor;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szPhysicalMonitorDescription;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
  public struct MONITORINFOEX {
    public int cbSize;
    public RECT rcMonitor;
    public RECT rcWork;
    public int dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
  public struct DISPLAY_DEVICE {
    public int cb;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
    public int StateFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X, Y; }

  [StructLayout(LayoutKind.Sequential)]
  public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

  [StructLayout(LayoutKind.Sequential)]
  public struct MSLLHOOKSTRUCT {
    public POINT pt;
    public uint mouseData;
    public uint flags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MSG {
    public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam;
    public uint time; public POINT pt;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public ushort dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra;
    public uint dmFields;
    public int dmPositionX, dmPositionY;
    public uint dmDisplayOrientation, dmDisplayFixedOutput;
    public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public ushort dmLogPixels;
    public uint dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
    public uint dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
  }

  public static class HidAndDdc {
    public const ushort XENEON_VID = 0x1B1C;
    public const ushort XENEON_PID = 0x1D0D;
    public const ushort XENEON_USAGE_PAGE = 0xFF1B;
    public const ushort TOUCH_VID = 0x27C0;
    public const ushort TOUCH_PID = 0x0859;

    const int DIGCF_PRESENT = 0x02;
    const int DIGCF_DEVICEINTERFACE = 0x10;
    const uint GENERIC_READ = 0x80000000;
    const uint GENERIC_WRITE = 0x40000000;
    const uint FILE_SHARE_READ = 1;
    const uint FILE_SHARE_WRITE = 2;
    const uint OPEN_EXISTING = 3;
    const uint FILE_FLAG_OVERLAPPED = 0x40000000;

    [DllImport("hid.dll")] static extern void HidD_GetHidGuid(out Guid hidGuid);
    [DllImport("hid.dll")] static extern bool HidD_GetAttributes(IntPtr handle, ref HIDD_ATTRIBUTES attr);
    [DllImport("hid.dll")] static extern bool HidD_GetPreparsedData(IntPtr handle, out IntPtr preparsed);
    [DllImport("hid.dll")] static extern bool HidD_FreePreparsedData(IntPtr preparsed);
    [DllImport("hid.dll")] static extern int HidP_GetCaps(IntPtr preparsed, out HIDP_CAPS caps);

    [DllImport("setupapi.dll", SetLastError = true)]
    static extern IntPtr SetupDiGetClassDevs(ref Guid classGuid, IntPtr enumerator, IntPtr hwndParent, int flags);
    [DllImport("setupapi.dll", SetLastError = true)]
    static extern bool SetupDiEnumDeviceInterfaces(IntPtr devInfo, IntPtr devInfoData, ref Guid ifaceGuid, uint idx, ref SP_DEVICE_INTERFACE_DATA data);
    [DllImport("setupapi.dll", CharSet = CharSet.Auto, SetLastError = true)]
    static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr devInfo, ref SP_DEVICE_INTERFACE_DATA data, IntPtr detail, int detailSize, out int reqSize, IntPtr devInfoData);
    [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr devInfo);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sec, uint disp, uint flags, IntPtr tmpl);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadFile(IntPtr h, IntPtr buf, uint len, out uint read, ref NativeOverlapped ov);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteFile(IntPtr h, IntPtr buf, uint len, out uint written, ref NativeOverlapped ov);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetOverlappedResult(IntPtr h, ref NativeOverlapped ov, out uint xfer, bool wait);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CancelIoEx(IntPtr h, ref NativeOverlapped ov);

    [DllImport("dxva2.dll", SetLastError = true)] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr hMon, out uint count);
    [DllImport("dxva2.dll", SetLastError = true)] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr hMon, uint size, [Out] PHYSICAL_MONITOR[] arr);
    [DllImport("dxva2.dll", SetLastError = true)] static extern bool DestroyPhysicalMonitors(uint size, PHYSICAL_MONITOR[] arr);
    [DllImport("dxva2.dll", SetLastError = true)] static extern bool GetVCPFeatureAndVCPFeatureReply(IntPtr hMon, byte code, out int pvct, out uint cur, out uint max);
    [DllImport("dxva2.dll", SetLastError = true)] static extern bool SetVCPFeature(IntPtr hMon, byte code, uint val);
    [DllImport("dxva2.dll", SetLastError = true)] static extern bool GetCapabilitiesStringLength(IntPtr hMon, out uint len);
    [DllImport("dxva2.dll", SetLastError = true)] static extern bool CapabilitiesRequestAndCapabilitiesReply(IntPtr hMon, StringBuilder sb, uint len);

    delegate bool MonitorEnumProc(IntPtr hMon, IntPtr hdc, ref RECT rc, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc cb, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] static extern bool GetMonitorInfo(IntPtr hMon, ref MONITORINFOEX info);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] static extern bool EnumDisplayDevices(string dev, uint num, ref DISPLAY_DEVICE dd, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] static extern bool EnumDisplaySettings(string dev, int modeNum, ref DEVMODE dm);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] static extern int ChangeDisplaySettingsEx(string dev, ref DEVMODE dm, IntPtr hwnd, uint flags, IntPtr param);

    public static string FindHidPath(ushort vid, ushort pid, ushort usagePageFilter) {
      Guid g;
      HidD_GetHidGuid(out g);
      IntPtr info = SetupDiGetClassDevs(ref g, IntPtr.Zero, IntPtr.Zero, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
      if (info == new IntPtr(-1)) return null;
      try {
        uint idx = 0;
        var ifData = new SP_DEVICE_INTERFACE_DATA();
        ifData.cbSize = Marshal.SizeOf(typeof(SP_DEVICE_INTERFACE_DATA));
        while (SetupDiEnumDeviceInterfaces(info, IntPtr.Zero, ref g, idx++, ref ifData)) {
          int req = 0;
          SetupDiGetDeviceInterfaceDetail(info, ref ifData, IntPtr.Zero, 0, out req, IntPtr.Zero);
          if (req <= 0) continue;
          IntPtr detail = Marshal.AllocHGlobal(req);
          try {
            Marshal.WriteInt32(detail, IntPtr.Size == 8 ? 8 : 6);
            if (!SetupDiGetDeviceInterfaceDetail(info, ref ifData, detail, req, out req, IntPtr.Zero)) continue;
            string path = Marshal.PtrToStringAuto(IntPtr.Add(detail, 4));
            IntPtr h = CreateFile(path, 0, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
            if (h == new IntPtr(-1)) continue;
            try {
              var attr = new HIDD_ATTRIBUTES();
              attr.Size = Marshal.SizeOf(typeof(HIDD_ATTRIBUTES));
              if (!HidD_GetAttributes(h, ref attr)) continue;
              if (attr.VendorID != vid || attr.ProductID != pid) continue;
              if (usagePageFilter != 0) {
                IntPtr pp;
                if (!HidD_GetPreparsedData(h, out pp)) continue;
                try {
                  HIDP_CAPS caps;
                  if (HidP_GetCaps(pp, out caps) != 0x00110000) continue;
                  if (caps.UsagePage != usagePageFilter) continue;
                } finally { HidD_FreePreparsedData(pp); }
              }
              return path;
            } finally { CloseHandle(h); }
          } finally { Marshal.FreeHGlobal(detail); }
        }
      } finally { SetupDiDestroyDeviceInfoList(info); }
      return null;
    }

    public static byte[] TransactHid(byte[] txFrame, int timeoutMs) {
      string path = FindHidPath(XENEON_VID, XENEON_PID, XENEON_USAGE_PAGE);
      if (path == null) throw new InvalidOperationException("Corsair Xeneon Edge HID (1b1c:1d0d FF1B) not found");
      using (var mtx = new Mutex(false, "Global\\EdgeStudioHardwareLock")) {
        bool locked = false;
        try {
          try { locked = mtx.WaitOne(5000); } catch (AbandonedMutexException) { locked = true; }
          if (!locked) throw new TimeoutException("Hardware lock busy (another Edge Studio writer active)");
          IntPtr h = CreateFile(path, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, IntPtr.Zero);
          if (h == new IntPtr(-1)) throw new IOException("Cannot open HID control handle (is iCUE holding it?) err=" + Marshal.GetLastWin32Error());
          try {
            GCHandle txPin = GCHandle.Alloc(txFrame, GCHandleType.Pinned);
            try {
              using (var evW = new ManualResetEvent(false)) {
                var ovW = new NativeOverlapped { EventHandle = evW.SafeWaitHandle.DangerousGetHandle() };
                uint written = 0;
                if (!WriteFile(h, txPin.AddrOfPinnedObject(), (uint)txFrame.Length, out written, ref ovW)) {
                  int err = Marshal.GetLastWin32Error();
                  if (err != 997) throw new IOException("HID WriteFile failed err=" + err);
                  if (!evW.WaitOne(1000)) {
                    CancelIoEx(h, ref ovW);
                    uint cancelled = 0;
                    GetOverlappedResult(h, ref ovW, out cancelled, true);
                    throw new TimeoutException("HID write timeout");
                  }
                  GetOverlappedResult(h, ref ovW, out written, false);
                }
              }
            } finally { txPin.Free(); }
            byte[] rx = new byte[64];
            GCHandle rxPin = GCHandle.Alloc(rx, GCHandleType.Pinned);
            try {
              using (var evR = new ManualResetEvent(false)) {
                var ovR = new NativeOverlapped { EventHandle = evR.SafeWaitHandle.DangerousGetHandle() };
                uint read = 0;
                if (!ReadFile(h, rxPin.AddrOfPinnedObject(), 64, out read, ref ovR)) {
                  int err = Marshal.GetLastWin32Error();
                  if (err != 997) throw new IOException("HID ReadFile failed err=" + err);
                  if (!evR.WaitOne(timeoutMs)) {
                    CancelIoEx(h, ref ovR);
                    uint cancelled = 0;
                    GetOverlappedResult(h, ref ovR, out cancelled, true);
                    throw new TimeoutException("HID read timeout after " + timeoutMs + "ms");
                  }
                  GetOverlappedResult(h, ref ovR, out read, false);
                }
              }
            } finally { rxPin.Free(); }
            return rx;
          } finally { CloseHandle(h); }
        } finally {
          if (locked) mtx.ReleaseMutex();
        }
      }
    }

    public static string FindEdgeMonitorGdiDevice() {
      string found = null;
      EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hMon, IntPtr hdc, ref RECT rc, IntPtr data) => {
        var mi = new MONITORINFOEX();
        mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
        if (!GetMonitorInfo(hMon, ref mi)) return true;
        for (uint devIdx = 0; ; devIdx++) {
          var dd = new DISPLAY_DEVICE();
          dd.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICE));
          if (!EnumDisplayDevices(mi.szDevice, devIdx, ref dd, 0)) break;
          if ((dd.DeviceID ?? "").IndexOf("CRXED00", StringComparison.OrdinalIgnoreCase) >= 0 ||
              (dd.DeviceString ?? "").IndexOf("XENEON EDGE", StringComparison.OrdinalIgnoreCase) >= 0) {
            found = mi.szDevice;
            return false;
          }
        }
        return true;
      }, IntPtr.Zero);
      return found;
    }

    private static T WithEdgePhysicalMonitor<T>(Func<IntPtr, T> action) {
      string targetDev = FindEdgeMonitorGdiDevice();
      if (targetDev == null) throw new InvalidOperationException("Xeneon Edge display (CRXED00) not found");
      IntPtr match = IntPtr.Zero;
      EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hMon, IntPtr hdc, ref RECT rc, IntPtr data) => {
        var mi = new MONITORINFOEX();
        mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
        if (GetMonitorInfo(hMon, ref mi) && mi.szDevice == targetDev) { match = hMon; return false; }
        return true;
      }, IntPtr.Zero);
      if (match == IntPtr.Zero) throw new InvalidOperationException("HMONITOR lookup failed for " + targetDev);
      uint count = 0;
      if (!GetNumberOfPhysicalMonitorsFromHMONITOR(match, out count) || count == 0)
        throw new InvalidOperationException("DDC/CI physical monitor handle unavailable");
      var arr = new PHYSICAL_MONITOR[count];
      if (!GetPhysicalMonitorsFromHMONITOR(match, count, arr))
        throw new InvalidOperationException("GetPhysicalMonitorsFromHMONITOR failed");
      try { return action(arr[0].hPhysicalMonitor); }
      finally { DestroyPhysicalMonitors(count, arr); }
    }

    public static int[] ReadVcp(byte code) {
      return WithEdgePhysicalMonitor(h => {
        int t; uint cur, max;
        if (!GetVCPFeatureAndVCPFeatureReply(h, code, out t, out cur, out max))
          throw new IOException("GetVCPFeature failed for 0x" + code.ToString("X2") + " err=" + Marshal.GetLastWin32Error());
        return new int[] { (int)cur, (int)max };
      });
    }

    public static bool WriteVcp(byte code, uint value) {
      return WithEdgePhysicalMonitor(h => {
        if (!SetVCPFeature(h, code, value))
          throw new IOException("SetVCPFeature failed for 0x" + code.ToString("X2") + " err=" + Marshal.GetLastWin32Error());
        return true;
      });
    }

    public static string ReadCapabilities() {
      return WithEdgePhysicalMonitor(h => {
        uint len = 0;
        if (!GetCapabilitiesStringLength(h, out len) || len == 0) return "";
        var sb = new StringBuilder((int)len + 4);
        CapabilitiesRequestAndCapabilitiesReply(h, sb, len);
        return sb.ToString();
      });
    }

    public static bool SetDisplayRotation(uint degrees) {
      string dev = FindEdgeMonitorGdiDevice();
      if (dev == null) return false;
      var dm = new DEVMODE();
      dm.dmSize = (ushort)Marshal.SizeOf(typeof(DEVMODE));
      if (!EnumDisplaySettings(dev, -1, ref dm)) return false;
      uint targetOrient = 0;
      if (degrees == 90) targetOrient = 1;
      else if (degrees == 180) targetOrient = 2;
      else if (degrees == 270) targetOrient = 3;
      bool oldPortrait = dm.dmDisplayOrientation == 1 || dm.dmDisplayOrientation == 3;
      bool newPortrait = targetOrient == 1 || targetOrient == 3;
      if (oldPortrait != newPortrait) {
        uint tmp = dm.dmPelsWidth;
        dm.dmPelsWidth = dm.dmPelsHeight;
        dm.dmPelsHeight = tmp;
      }
      dm.dmDisplayOrientation = targetOrient;
      dm.dmFields |= 0x00000080 | 0x00080000 | 0x00100000;
      return ChangeDisplaySettingsEx(dev, ref dm, IntPtr.Zero, 0x00000001, IntPtr.Zero) == 0;
    }
  }

  public static class DpiHelper {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    public static void EnablePerMonitorV2() {
      try {
        if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
      } catch { }
      try { SetProcessDPIAware(); } catch { }
    }
  }

  public static class WindowAndTouchGuard {
    const int GWL_EXSTYLE = -20;
    const int WS_EX_NOACTIVATE = 0x08000000;
    const int WS_EX_TOOLWINDOW = 0x00000080;
    const uint SWP_NOSIZE = 0x0001;
    const uint SWP_NOMOVE = 0x0002;
    const uint SWP_NOZORDER = 0x0004;
    const uint SWP_NOACTIVATE = 0x0010;
    const uint SWP_FRAMECHANGED = 0x0020;
    const int WH_MOUSE_LL = 14;
    const int WM_LBUTTONDOWN = 0x0201;
    const int WM_LBUTTONUP = 0x0202;
    const int WM_MOUSEMOVE = 0x0200;

    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int idx);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr hwnd, int idx, int val);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT pt);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, LowLevelMouseProc cb, IntPtr mod, uint tid);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] static extern bool PostThreadMessage(uint tid, uint msg, IntPtr wp, IntPtr lp);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string mod);
    [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    public static bool MediaTransport(string action) {
      byte vk = 0;
      if (action == "toggle" || action == "playpause") vk = 0xB3;
      else if (action == "next") vk = 0xB0;
      else if (action == "prev") vk = 0xB1;
      else return false;
      keybd_event(vk, 0, 0, UIntPtr.Zero);
      keybd_event(vk, 0, 2, UIntPtr.Zero);
      return true;
    }

    delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);
    static readonly object _guardLock = new object();
    static Thread _guardThread;
    static uint _guardThreadId;
    static IntPtr _hook = IntPtr.Zero;
    static LowLevelMouseProc _hookProc;
    static volatile bool _guardActive = false;
    static RECT _edgeRect;
    static POINT _lastMousePt;

    public static bool SetNoActivate(long hwndVal, bool enable) {
      var h = new IntPtr(hwndVal);
      int style = GetWindowLong(h, GWL_EXSTYLE);
      if (enable) style |= WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
      else style &= ~WS_EX_NOACTIVATE;
      SetWindowLong(h, GWL_EXSTYLE, style);
      return SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
    }

    public static bool SnapProcessWindow(string processName, int x, int y, int width, int height) {
      var procs = Process.GetProcessesByName(processName);
      foreach (var p in procs) {
        if (p.MainWindowHandle != IntPtr.Zero) {
          return SetWindowPos(p.MainWindowHandle, IntPtr.Zero, x, y, width, height, SWP_NOZORDER | SWP_NOACTIVATE);
        }
      }
      return false;
    }

    public static string GetForegroundProcessName() {
      IntPtr h = GetForegroundWindow();
      if (h == IntPtr.Zero) return "";
      uint pid = 0;
      GetWindowThreadProcessId(h, out pid);
      if (pid == 0) return "";
      try { return Process.GetProcessById((int)pid).ProcessName + ".exe"; } catch { return ""; }
    }

    public static uint GetIdleMs() {
      var lii = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
      if (!GetLastInputInfo(ref lii)) return 0;
      return unchecked((uint)Environment.TickCount - lii.dwTime);
    }

    public static bool SetCursorGuard(bool enable, int left, int top, int right, int bottom) {
      lock (_guardLock) {
        _edgeRect = new RECT { Left = left, Top = top, Right = right, Bottom = bottom };
        if (!enable) {
          _guardActive = false;
          uint tid = _guardThreadId;
          Thread t = _guardThread;
          if (tid != 0) PostThreadMessage(tid, 0x0012, IntPtr.Zero, IntPtr.Zero);
          if (t != null && t.IsAlive) t.Join(500);
          _guardThread = null;
          _guardThreadId = 0;
          return false;
        }
        if (_guardActive && _guardThread != null && _guardThread.IsAlive) return true;
        GetCursorPos(out _lastMousePt);
        _guardActive = true;
        using (var started = new ManualResetEvent(false)) {
          _guardThread = new Thread(() => {
            _guardThreadId = GetCurrentThreadId();
            _hookProc = (int code, IntPtr wp, IntPtr lp) => {
              if (code >= 0 && _guardActive) {
                var info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lp, typeof(MSLLHOOKSTRUCT));
                bool isTouchInjected = ((ulong)info.dwExtraInfo.ToInt64() & 0xFFFFFF00UL) == 0xFF515700UL;
                int msg = wp.ToInt32();
                if (!isTouchInjected && msg == WM_MOUSEMOVE) {
                  _lastMousePt = info.pt;
                } else if (isTouchInjected && (msg == WM_LBUTTONDOWN || msg == WM_LBUTTONUP)) {
                  RECT r = _edgeRect;
                  bool insideEdge = info.pt.X >= r.Left && info.pt.X <= r.Right &&
                                    info.pt.Y >= r.Top && info.pt.Y <= r.Bottom;
                  if (insideEdge) {
                    var restore = _lastMousePt;
                    ThreadPool.QueueUserWorkItem(_ => { Thread.Sleep(4); SetCursorPos(restore.X, restore.Y); });
                  }
                }
              }
              return CallNextHookEx(_hook, code, wp, lp);
            };
            _hook = SetWindowsHookEx(WH_MOUSE_LL, _hookProc, GetModuleHandle(null), 0);
            started.Set();
            MSG m;
            while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { }
            if (_hook != IntPtr.Zero) UnhookWindowsHookEx(_hook);
            _hook = IntPtr.Zero;
          });
          _guardThread.IsBackground = true;
          _guardThread.Start();
          started.WaitOne(500);
        }
        return true;
      }
    }
  }

  // Strictly passive/shared-mode Core Audio COM interfaces (NEVER calls SetDefaultEndpoint)
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom { }
  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection col);
    int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice dev);
  }
  [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection { int GetCount(out uint c); int Item(uint i, out IMMDevice d); }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid iid, int ctx, IntPtr param, [MarshalAs(UnmanagedType.IUnknown)] out object obj);
    int OpenPropertyStore(int access, out IPropertyStore props);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetState(out int state);
  }
  [StructLayout(LayoutKind.Sequential)] struct PROPERTYKEY { public Guid fmtid; public uint pid; }
  [StructLayout(LayoutKind.Explicit, Size = 24)] struct PROPVARIANT { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr pwsz; }
  [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    int GetCount(out uint c); int GetAt(uint i, out PROPERTYKEY pk); int GetValue(ref PROPERTYKEY k, out PROPVARIANT pv);
  }
  [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr n); int UnregisterControlChangeNotify(IntPtr n);
    int GetChannelCount(out uint c);
    int SetMasterVolumeLevel(float db, ref Guid ctx); int SetMasterVolumeLevelScalar(float lvl, ref Guid ctx);
    int GetMasterVolumeLevel(out float db); int GetMasterVolumeLevelScalar(out float lvl);
    int SetChannelVolumeLevel(uint ch, float db, ref Guid ctx); int SetChannelVolumeLevelScalar(uint ch, float lvl, ref Guid ctx);
    int GetChannelVolumeLevel(uint ch, out float db); int GetChannelVolumeLevelScalar(uint ch, out float lvl);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid ctx); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
  }
  [Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioMeterInformation { int GetPeakValue(out float peak); }

  [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 {
    int GetAudioSessionControl(ref Guid guid, uint flags, out IntPtr ctrl);
    int GetSimpleAudioVolume(ref Guid guid, uint flags, out ISimpleAudioVolume vol);
    int GetSessionEnumerator(out IAudioSessionEnumerator enumerator);
  }
  [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator {
    int GetCount(out int count);
    int GetSession(int idx, out IAudioSessionControl ctrl);
  }
  [Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl {
    int GetState(out int state);
    int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid ctx);
    int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
    int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid ctx);
    int GetGroupingParam(out Guid param);
    int SetGroupingParam(ref Guid param, ref Guid ctx);
    int RegisterAudioSessionNotification(IntPtr n);
    int UnregisterAudioSessionNotification(IntPtr n);
  }
  [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    int GetState(out int state);
    int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid ctx);
    int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
    int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid ctx);
    int GetGroupingParam(out Guid param);
    int SetGroupingParam(ref Guid param, ref Guid ctx);
    int RegisterAudioSessionNotification(IntPtr n);
    int UnregisterAudioSessionNotification(IntPtr n);
    int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetProcessId(out uint pid);
    int IsSystemSoundsSession();
    int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool optOut);
  }
  [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISimpleAudioVolume {
    int SetMasterVolume(float lvl, ref Guid ctx);
    int GetMasterVolume(out float lvl);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  public static class PassiveAudio {
    static string Esc(string s) {
      return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
    }

    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pvar);

    static string ReadFriendlyName(IMMDevice dev) {
      try {
        IPropertyStore ps;
        dev.OpenPropertyStore(0, out ps);
        var key = new PROPERTYKEY { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
        PROPVARIANT pv;
        ps.GetValue(ref key, out pv);
        try {
          return pv.pwsz != IntPtr.Zero ? Marshal.PtrToStringUni(pv.pwsz) : "Unknown Device";
        } finally {
          PropVariantClear(ref pv);
        }
      } catch { return "Unknown Device"; }
    }

    public static string GetDefaultEndpointSummary() {
      var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
      IMMDevice dev;
      en.GetDefaultAudioEndpoint(0, 1, out dev);
      string name = ReadFriendlyName(dev);
      string id = ""; dev.GetId(out id);
      Guid volId = typeof(IAudioEndpointVolume).GUID;
      object vo; dev.Activate(ref volId, 23, IntPtr.Zero, out vo);
      var vol = (IAudioEndpointVolume)vo;
      float lvl = 0; bool mute = false;
      vol.GetMasterVolumeLevelScalar(out lvl); vol.GetMute(out mute);
      Guid mId = typeof(IAudioMeterInformation).GUID;
      object mo; dev.Activate(ref mId, 23, IntPtr.Zero, out mo);
      float peak = 0; ((IAudioMeterInformation)mo).GetPeakValue(out peak);
      bool sonoraDsp = name.IndexOf("Sonora", StringComparison.OrdinalIgnoreCase) >= 0 ||
                       name.IndexOf("VB-Audio", StringComparison.OrdinalIgnoreCase) >= 0;
      return string.Format(CultureInfo.InvariantCulture, "{{\"name\":\"{0}\",\"id\":\"{1}\",\"volume\":{2},\"muted\":{3},\"peak\":{4},\"sonoraDspActive\":{5}}}",
        Esc(name), Esc(id),
        Math.Round(lvl * 100), mute ? "true" : "false", Math.Round(peak, 3), sonoraDsp ? "true" : "false");
    }

    public static string GetActiveSessionsJson() {
      var sb = new StringBuilder("[");
      try {
        var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
        IMMDevice dev; en.GetDefaultAudioEndpoint(0, 1, out dev);
        Guid mgrId = typeof(IAudioSessionManager2).GUID;
        object mo; dev.Activate(ref mgrId, 23, IntPtr.Zero, out mo);
        var mgr = (IAudioSessionManager2)mo;
        IAudioSessionEnumerator se;
        mgr.GetSessionEnumerator(out se);
        int count = 0; se.GetCount(out count);
        bool first = true;
        for (int i = 0; i < count; i++) {
          try {
            IAudioSessionControl c; se.GetSession(i, out c);
            var c2 = c as IAudioSessionControl2;
            var sv = c as ISimpleAudioVolume;
            if (c2 == null || sv == null) continue;
            uint pid = 0; c2.GetProcessId(out pid);
            string sid = ""; c2.GetSessionInstanceIdentifier(out sid);
            string name = "System Sounds";
            if (pid != 0) {
              try { name = Process.GetProcessById((int)pid).ProcessName; } catch { continue; }
            }
            float vol = 1f; bool mute = false;
            sv.GetMasterVolume(out vol); sv.GetMute(out mute);
            bool isSonora = name.IndexOf("Sonora", StringComparison.OrdinalIgnoreCase) >= 0;
            if (!first) sb.Append(",");
            first = false;
            sb.AppendFormat(CultureInfo.InvariantCulture, "{{\"id\":\"{0}\",\"pid\":{1},\"name\":\"{2}\",\"volume\":{3},\"muted\":{4},\"isSonora\":{5}}}",
              Esc(string.IsNullOrEmpty(sid) ? name : sid), pid, Esc(name), Math.Round(vol * 100), mute ? "true" : "false", isSonora ? "true" : "false");
          } catch { }
        }
      } catch { }
      sb.Append("]");
      return sb.ToString();
    }

    public static bool SetSessionVolume(string idOrName, int percent, int muteFlag) {
      var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
      IMMDevice dev; en.GetDefaultAudioEndpoint(0, 1, out dev);
      Guid mgrId = typeof(IAudioSessionManager2).GUID;
      object mo; dev.Activate(ref mgrId, 23, IntPtr.Zero, out mo);
      var mgr = (IAudioSessionManager2)mo;
      IAudioSessionEnumerator se;
      mgr.GetSessionEnumerator(out se);
      int count = 0; se.GetCount(out count);
      bool updated = false;
      Guid ctx = Guid.Empty;
      for (int i = 0; i < count; i++) {
        try {
          IAudioSessionControl c; se.GetSession(i, out c);
          var c2 = c as IAudioSessionControl2;
          var sv = c as ISimpleAudioVolume;
          if (c2 == null || sv == null) continue;
          uint pid = 0; c2.GetProcessId(out pid);
          string sid = ""; c2.GetSessionInstanceIdentifier(out sid);
          string name = pid == 0 ? "System Sounds" : "";
          if (pid != 0) {
            try { name = Process.GetProcessById((int)pid).ProcessName; } catch { continue; }
          }
          if (string.Equals(sid, idOrName, StringComparison.OrdinalIgnoreCase) ||
              string.Equals(name, idOrName, StringComparison.OrdinalIgnoreCase) ||
              pid.ToString() == idOrName) {
            if (percent >= 0) sv.SetMasterVolume(Math.Max(0f, Math.Min(1f, percent / 100f)), ref ctx);
            if (muteFlag == 0 || muteFlag == 1) sv.SetMute(muteFlag == 1, ref ctx);
            updated = true;
          }
        } catch { }
      }
      return updated;
    }

    public static bool SetMasterVolume(int percent) {
      var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
      IMMDevice dev; en.GetDefaultAudioEndpoint(0, 1, out dev);
      Guid volId = typeof(IAudioEndpointVolume).GUID;
      object vo; dev.Activate(ref volId, 23, IntPtr.Zero, out vo);
      Guid ctx = Guid.Empty;
      float s = Math.Max(0f, Math.Min(1f, percent / 100f));
      ((IAudioEndpointVolume)vo).SetMasterVolumeLevelScalar(s, ref ctx);
      return true;
    }

    public static bool ToggleMicMute() {
      var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
      IMMDevice dev; en.GetDefaultAudioEndpoint(1, 1, out dev);
      Guid volId = typeof(IAudioEndpointVolume).GUID;
      object vo; dev.Activate(ref volId, 23, IntPtr.Zero, out vo);
      var v = (IAudioEndpointVolume)vo;
      bool cur = false; v.GetMute(out cur);
      Guid ctx = Guid.Empty;
      v.SetMute(!cur, ref ctx);
      return !cur;
    }

    public static bool ToggleMasterMute() {
      var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
      IMMDevice dev; en.GetDefaultAudioEndpoint(0, 1, out dev);
      Guid volId = typeof(IAudioEndpointVolume).GUID;
      object vo; dev.Activate(ref volId, 23, IntPtr.Zero, out vo);
      var v = (IAudioEndpointVolume)vo;
      bool cur = false; v.GetMute(out cur);
      Guid ctx = Guid.Empty;
      v.SetMute(!cur, ref ctx);
      return !cur;
    }
  }
}
'@

Add-Type -TypeDefinition $CSharpBridge -Language CSharp
[EdgeStudioNative.DpiHelper]::EnablePerMonitorV2()

function Get-DigimonStatus {
  $digimonPath = 'HKLM:\SOFTWARE\Microsoft\Wisp\Pen\Digimon'
  $bindings = @()
  if (Test-Path $digimonPath) {
    $props = Get-ItemProperty -Path $digimonPath
    foreach ($p in $props.PSObject.Properties) {
      if ($p.Name -like 'PS*') { continue }
      $bindings += @{ key = $p.Name; target = [string]$p.Value }
    }
  }
  $edgeHit = $bindings | Where-Object { $_.target -match 'CRXED00' -or $_.key -match '27C0' -or $_.key -match '0859' }
  return @{
    path = $digimonPath
    bindingsCount = $bindings.Count
    edgeMapped = [bool]($edgeHit | Where-Object { $_.target -match 'CRXED00' })
    bindings = $bindings
  }
}

# ---------------------------------------------------------------------------
# Optional sensor source: LibreHardwareMonitor / OpenHardwareMonitor WMI.
# If LHM is running (Options > "Run on Windows startup" + WMI enabled by default),
# real CPU package temperature, fan RPMs and non-NVIDIA GPU data become available.
# ---------------------------------------------------------------------------
function Get-HardwareSensors {
  foreach ($ns in @('root/LibreHardwareMonitor', 'root/OpenHardwareMonitor')) {
    try {
      $sensors = Get-CimInstance -Namespace $ns -ClassName Sensor -ErrorAction Stop
    } catch { continue }
    if (-not $sensors) { continue }
    $cpuTemp = $sensors | Where-Object { $_.SensorType -eq 'Temperature' -and $_.Identifier -match '/(amdcpu|intelcpu)/' -and $_.Name -match 'Package|Tctl|Tdie|Core Average|CPU Total' } | Select-Object -First 1
    $fans = @($sensors | Where-Object { $_.SensorType -eq 'Fan' -and $_.Value -gt 0 } | Select-Object -First 8 | ForEach-Object { @{ name = $_.Name; rpm = [int]$_.Value } })
    $gpuLoad = $sensors | Where-Object { $_.SensorType -eq 'Load' -and $_.Identifier -match '/gpu' -and $_.Name -eq 'GPU Core' } | Select-Object -First 1
    $gpuTemp = $sensors | Where-Object { $_.SensorType -eq 'Temperature' -and $_.Identifier -match '/gpu' -and $_.Name -match 'GPU Core|GPU Hot Spot' } | Select-Object -First 1
    $gpuPower = $sensors | Where-Object { $_.SensorType -eq 'Power' -and $_.Identifier -match '/gpu' -and $_.Name -match 'GPU Package|GPU Power|GPU Core' } | Select-Object -First 1
    return @{
      source = ($ns -replace 'root/', '')
      cpuTempC = if ($cpuTemp) { [math]::Round([double]$cpuTemp.Value, 1) } else { $null }
      fans = $fans
      gpu = if ($gpuLoad -or $gpuTemp) { @{ loadPct = if ($gpuLoad) { [math]::Round([double]$gpuLoad.Value, 1) } else { $null }; tempC = if ($gpuTemp) { [math]::Round([double]$gpuTemp.Value, 1) } else { $null }; powerW = if ($gpuPower) { [math]::Round([double]$gpuPower.Value, 1) } else { $null } } } else { $null }
    }
  }
  return @{ source = $null; cpuTempC = $null; fans = @(); gpu = $null }
}

# ---------------------------------------------------------------------------
# Now Playing via the Windows media session API (same source as the volume flyout):
# works with Spotify, browsers, Apple Music, foobar2000, etc. Read-only.
# ---------------------------------------------------------------------------
$script:MediaReady = $false
$script:MediaManager = $null
$script:AsTaskGeneric = $null
function Initialize-MediaSession {
  if ($script:MediaReady) { return $true }
  try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $script:AsTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
    [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
    $script:MediaManager = Wait-WinRt ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    $script:MediaReady = [bool]$script:MediaManager
  } catch { $script:MediaReady = $false }
  return $script:MediaReady
}
function Wait-WinRt($Operation, [Type]$ResultType) {
  $task = $script:AsTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  if (-not $task.Wait(1500)) { throw 'WinRT call timed out' }
  return $task.Result
}
function Get-NowPlaying {
  if (-not (Initialize-MediaSession)) { return $null }
  try {
    $session = $script:MediaManager.GetCurrentSession()
    if (-not $session) { return $null }
    $props = Wait-WinRt ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    $info = $session.GetPlaybackInfo()
    $tl = $session.GetTimelineProperties()
    return @{
      title = [string]$props.Title
      artist = [string]$props.Artist
      album = [string]$props.AlbumTitle
      app = [string]$session.SourceAppUserModelId
      playing = ([string]$info.PlaybackStatus -eq 'Playing')
      positionSec = [int]$tl.Position.TotalSeconds
      durationSec = [int]$tl.EndTime.TotalSeconds
      hasArtwork = [bool]$props.Thumbnail
    }
  } catch { return $null }
}
function Get-NowPlayingArtwork {
  if (-not (Initialize-MediaSession)) { return @{ base64 = $null } }
  try {
    $session = $script:MediaManager.GetCurrentSession()
    if (-not $session) { return @{ base64 = $null } }
    $props = Wait-WinRt ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    if (-not $props.Thumbnail) { return @{ base64 = $null } }
    $stream = Wait-WinRt ($props.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    $size = [uint32]$stream.Size
    if ($size -le 0 -or $size -gt 4MB) { return @{ base64 = $null } }
    $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
    Wait-WinRt ($reader.LoadAsync($size)) ([uint32]) | Out-Null
    $bytes = New-Object byte[] $size
    $reader.ReadBytes($bytes)
    $mime = if ($stream.ContentType) { [string]$stream.ContentType } else { 'image/png' }
    return @{ base64 = [Convert]::ToBase64String($bytes); mime = $mime }
  } catch { return @{ base64 = $null } }
}

$script:SelfPid = $PID
$script:ParentPid = 0
try { $script:ParentPid = [int](Get-CimInstance Win32_Process -Filter "ProcessId=$PID" -ErrorAction Stop).ParentProcessId } catch {}

$script:TelemTick = 0
$script:CpuCache = 0
$script:OsCache = $null
$script:DiskCache = @()
$script:SysVolCache = $null
$script:NetCache = $null
$script:SensorsCache = @{ source = $null; cpuTempC = $null; fans = @(); gpu = $null }
$script:GpuCache = @()
$script:GpuNameCache = $null
$script:ProcsCache = @()

function ConvertTo-NullableDouble([string]$Raw) {
  if ([string]::IsNullOrWhiteSpace($Raw)) { return $null }
  $clean = ($Raw.Trim() -replace '[^0-9.+-]', '')
  if ([string]::IsNullOrWhiteSpace($clean)) { return $null }
  $val = 0.0
  if ([double]::TryParse($clean, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$val)) {
    return $val
  }
  return $null
}

function Get-TelemetrySnapshot {
  $script:TelemTick++
  $tick = $script:TelemTick

  if ($tick % 10 -eq 1) {
    try { $script:CpuCache = [int](Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average } catch {}
  }
  $cpuLoad = $script:CpuCache

  if ($tick % 3 -eq 1 -or $null -eq $script:OsCache) {
    try { $script:OsCache = Get-CimInstance Win32_OperatingSystem } catch {}
  }
  $os = $script:OsCache
  $ramTotalGb = if ($os) { [math]::Round($os.TotalVisibleMemorySize / 1MB, 2) } else { 0 }
  $ramFreeGb = if ($os) { [math]::Round($os.FreePhysicalMemory / 1MB, 2) } else { 0 }
  $ramUsedPct = if ($ramTotalGb -gt 0) { [math]::Round((($ramTotalGb - $ramFreeGb) / $ramTotalGb) * 100, 1) } else { 0 }

  if ($tick % 20 -eq 1) {
    $disks = @()
    try {
      Get-PhysicalDisk -ErrorAction SilentlyContinue | ForEach-Object {
        $rel = $_ | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue
        $disks += @{
          model = $_.FriendlyName
          mediaType = [string]$_.MediaType
          healthStatus = [string]$_.HealthStatus
          sizeGb = [math]::Round($_.Size / 1GB, 0)
          tempC = if ($rel -and $rel.Temperature) { [int]$rel.Temperature } else { $null }
          wearPct = if ($rel -and $rel.Wear -ne $null) { [int]$rel.Wear } else { $null }
          readErrors = if ($rel -and $rel.ReadErrorsUncorrected -ne $null) { [int]$rel.ReadErrorsUncorrected } else { 0 }
        }
      }
    } catch {}
    $script:DiskCache = $disks

    try {
      $vol = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$($env:SystemDrive)'"
      if ($vol -and $vol.Size -gt 0) {
        $script:SysVolCache = @{ freePct = [math]::Round(($vol.FreeSpace / $vol.Size) * 100, 1); usedGb = [math]::Round(($vol.Size - $vol.FreeSpace) / 1GB, 1) }
      }
    } catch {}
  }
  $disks = $script:DiskCache
  $systemVolume = $script:SysVolCache

  $net = $null
  if ($tick % 2 -eq 1) {
    try {
      $stats = Get-NetAdapterStatistics -ErrorAction Stop
      $script:NetCache = @{ rxBytes = [double]($stats | Measure-Object -Property ReceivedBytes -Sum).Sum; txBytes = [double]($stats | Measure-Object -Property SentBytes -Sum).Sum }
    } catch {}
    $net = $script:NetCache
  }

  if ($tick % 3 -eq 1) {
    $script:SensorsCache = Get-HardwareSensors

    $gpus = @()
    if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
      try {
        $smi = & nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,fan.speed --format=csv,noheader,nounits 2>$null
        foreach ($line in $smi) {
          $parts = $line -split ','
          if ($parts.Count -ge 7) {
            $gpus += @{
              name = $parts[0].Trim()
              loadPct = ConvertTo-NullableDouble $parts[1]
              vramUsedMb = ConvertTo-NullableDouble $parts[2]
              vramTotalMb = ConvertTo-NullableDouble $parts[3]
              tempC = ConvertTo-NullableDouble $parts[4]
              powerW = ConvertTo-NullableDouble $parts[5]
              fanPct = ConvertTo-NullableDouble $parts[6]
            }
          }
        }
      } catch {}
    }
    if ($gpus.Count -eq 0 -and $script:SensorsCache.gpu) {
      if (-not $script:GpuNameCache) {
        $script:GpuNameCache = 'GPU'
        try { $script:GpuNameCache = (Get-CimInstance Win32_VideoController | Select-Object -First 1).Name } catch {}
      }
      $sg = $script:SensorsCache.gpu
      $gpus += @{ name = $script:GpuNameCache; loadPct = $sg.loadPct; tempC = $sg.tempC; powerW = $sg.powerW; vramUsedMb = $null; vramTotalMb = $null; fanPct = $null }
    }
    $script:GpuCache = $gpus

    $procs = @()
    try {
      Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 8 | ForEach-Object {
        $procs += @{
          pid = $_.Id
          name = $_.ProcessName
          ramMb = [math]::Round($_.WorkingSet64 / 1MB, 1)
          cpuSec = [math]::Round($_.CPU, 1)
        }
      }
    } catch {}
    $script:ProcsCache = $procs
  }
  $sensors = $script:SensorsCache
  $gpus = $script:GpuCache
  $procs = $script:ProcsCache

  $sonoraRunning = [bool](Get-Process -Name 'Sonora' -ErrorAction SilentlyContinue)
  $audioObj = [pscustomobject]@{ sonoraDspActive = $false; name = '' }
  try {
    $audioJson = [EdgeStudioNative.PassiveAudio]::GetDefaultEndpointSummary()
    if ($audioJson) { $audioObj = $audioJson | ConvertFrom-Json }
  } catch {}

  return @{
    platform = 'win32'
    cpu = @{ loadPct = $cpuLoad }
    memory = @{ usedPct = $ramUsedPct; totalGb = $ramTotalGb; usedGb = [math]::Round($ramTotalGb - $ramFreeGb, 2) }
    gpus = @($gpus)
    disks = @($disks)
    systemVolume = $systemVolume
    net = $net
    sensors = $sensors
    media = Get-NowPlaying
    processes = $procs
    foregroundExe = [EdgeStudioNative.WindowAndTouchGuard]::GetForegroundProcessName()
    idleMs = [EdgeStudioNative.WindowAndTouchGuard]::GetIdleMs()
    sonora = @{
      running = $sonoraRunning
      dspActive = [bool]$audioObj.sonoraDspActive
      defaultOutput = $audioObj.name
    }
    audio = $audioObj
  }
}

if ($SelfTest) {
  @{ ok = $true; nativeLoaded = $true; digimon = Get-DigimonStatus } | ConvertTo-Json -Depth 6 -Compress
  exit 0
}

function Invoke-RpcMethod([string]$Method, $Params) {
  switch ($Method) {
    'hid_probe' {
      $p = [EdgeStudioNative.HidAndDdc]::FindHidPath(0x1B1C, 0x1D0D, 0xFF1B)
      $tp = [EdgeStudioNative.HidAndDdc]::FindHidPath(0x27C0, 0x0859, 0)
      $icue = [bool](Get-Process -Name 'iCUE' -ErrorAction SilentlyContinue)
      return @{ hidConnected = [bool]$p; hidPath = $p; touchConnected = [bool]$tp; ddcConnected = [bool]([EdgeStudioNative.HidAndDdc]::FindEdgeMonitorGdiDevice()); icueRunning = $icue; mode = 'win32-native' }
    }
    'hid_transact' {
      $tx = [Convert]::FromBase64String([string]$Params.frameBase64)
      $tout = if ($null -ne $Params.timeoutMs) { [int]$Params.timeoutMs } else { 3000 }
      $rx = [EdgeStudioNative.HidAndDdc]::TransactHid($tx, $tout)
      return @{ frameBase64 = [Convert]::ToBase64String($rx) }
    }
    'ddc_read' {
      $r = [EdgeStudioNative.HidAndDdc]::ReadVcp([byte]$Params.code)
      return @{ current = $r[0]; max = $r[1] }
    }
    'ddc_write' {
      $ok = [EdgeStudioNative.HidAndDdc]::WriteVcp([byte]$Params.code, [uint32]$Params.value)
      return @{ ok = $ok }
    }
    'ddc_capabilities' {
      return @{ capabilities = [EdgeStudioNative.HidAndDdc]::ReadCapabilities() }
    }
    'display_set_rotation' {
      return @{ ok = [EdgeStudioNative.HidAndDdc]::SetDisplayRotation([uint32]$Params.degrees) }
    }
    'icue_status' {
      $p = Get-Process -Name 'iCUE' -ErrorAction SilentlyContinue
      return @{ running = [bool]$p; pids = @($p | ForEach-Object { $_.Id }) }
    }
    'icue_stop' {
      Get-Process -Name 'iCUE' -ErrorAction SilentlyContinue | Stop-Process -Force
      return @{ ok = $true }
    }
    'touch_set_noactivate' {
      return @{ ok = [EdgeStudioNative.WindowAndTouchGuard]::SetNoActivate([long]$Params.hwnd, [bool]$Params.enable) }
    }
    'touch_set_cursor_guard' {
      $r = $Params.rect
      return @{ active = [EdgeStudioNative.WindowAndTouchGuard]::SetCursorGuard([bool]$Params.enable, [int]$r.left, [int]$r.top, [int]$r.right, [int]$r.bottom) }
    }
    'touch_inspect_digimon' { return Get-DigimonStatus }
    'window_snap_external' {
      $ok = [EdgeStudioNative.WindowAndTouchGuard]::SnapProcessWindow([string]$Params.processName, [int]$Params.x, [int]$Params.y, [int]$Params.width, [int]$Params.height)
      return @{ ok = $ok }
    }
    'audio_get_sessions' {
      $summary = $null
      $sessions = @()
      try { $summary = [EdgeStudioNative.PassiveAudio]::GetDefaultEndpointSummary() | ConvertFrom-Json } catch {}
      try { $sessions = [EdgeStudioNative.PassiveAudio]::GetActiveSessionsJson() | ConvertFrom-Json } catch {}
      return @{ default = $summary; sessions = @($sessions) }
    }
    'audio_set_session' {
      $vol = if ($null -ne $Params.volume) { [int]$Params.volume } else { -1 }
      $muteFlag = if ($null -ne $Params.muted) { if ([bool]$Params.muted) { 1 } else { 0 } } else { -1 }
      return @{ ok = [EdgeStudioNative.PassiveAudio]::SetSessionVolume([string]$Params.id, $vol, $muteFlag) }
    }
    'media_transport' {
      return @{ ok = [EdgeStudioNative.WindowAndTouchGuard]::MediaTransport([string]$Params.action) }
    }
    'process_terminate' {
      $targetPid = [int]$Params.pid
      if ($targetPid -le 4 -or $targetPid -eq $script:SelfPid -or ($script:ParentPid -gt 0 -and $targetPid -eq $script:ParentPid)) {
        throw "Refusing to terminate protected PID $targetPid"
      }
      $proc = Get-Process -Id $targetPid -ErrorAction Stop
      $blocked = @('csrss', 'lsass', 'wininit', 'services', 'svchost', 'explorer', 'smss', 'winlogon', 'edge studio')
      if ($blocked -contains $proc.ProcessName.ToLowerInvariant()) {
        throw "Refusing to terminate protected Windows process '$($proc.ProcessName)'"
      }
      Stop-Process -Id $targetPid -Force -ErrorAction Stop
      return @{ ok = $true; terminated = $proc.ProcessName; pid = $targetPid }
    }
    'audio_set_master_volume' {
      return @{ ok = [EdgeStudioNative.PassiveAudio]::SetMasterVolume([int]$Params.volume) }
    }
    'audio_toggle_mic_mute' {
      return @{ muted = [EdgeStudioNative.PassiveAudio]::ToggleMicMute() }
    }
    'audio_toggle_master_mute' {
      return @{ muted = [EdgeStudioNative.PassiveAudio]::ToggleMasterMute() }
    }
    'telemetry_snapshot' { return Get-TelemetrySnapshot }
    'media_now_playing' { return Get-NowPlaying }
    'media_artwork' { return Get-NowPlayingArtwork }
    'clipboard_set' { Set-Clipboard -Value ([string]$Params.text); return @{ ok = $true } }
    default { throw "Unknown RPC method: $Method" }
  }
}

# Main persistent stdin/stdout JSON-RPC loop
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $reqId = $null
  try {
    $req = $line | ConvertFrom-Json
    $reqId = $req.id
    $res = Invoke-RpcMethod -Method ([string]$req.method) -Params $req.params
    $out = @{ id = $reqId; ok = $true; result = $res } | ConvertTo-Json -Depth 8 -Compress
    [Console]::Out.WriteLine($out)
  } catch {
    $errOut = @{ id = $reqId; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Depth 4 -Compress
    [Console]::Out.WriteLine($errOut)
  }
  [Console]::Out.Flush()
}
