using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text;
using System.Threading;
using System.Windows.Automation;

record Target(string? AutomationId, string? Name, string? ControlType, string? NamePrefix);
record Verification(Target? Target, string? Name, string? Value, bool? Selected);
record Request(string? Id, string? Operation, long? Handle, int? MaxElements, Target? Target, Target? DestinationTarget, string? Text, double? X, double? Y, string? Direction, string? Amount, string? WindowState, string[]? Keys, bool? Physical, Verification? Verification);
record Rect(double X, double Y, double Width, double Height);
record Element(string Name, string AutomationId, string ControlType, Rect Bounds, bool Enabled, bool Visible, bool Scrollable, bool Invokable);
record UserContext(string ForegroundProcess, uint IdleSeconds, uint LastInputTick);
record Response(bool Ok, string Message, object? Data = null);

static class Native {
  internal delegate bool EnumWindowsCallback(IntPtr handle, IntPtr parameter);
  [DllImport("user32.dll")] internal static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] internal static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr parameter);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetWindowText(IntPtr handle, StringBuilder text, int maximum);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetWindowTextLength(IntPtr handle);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetClassName(IntPtr handle, StringBuilder className, int maximum);
  [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] internal static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] internal static extern bool IsWindowEnabled(IntPtr hWnd);
  [DllImport("user32.dll")] internal static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] internal static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("kernel32.dll")] internal static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", SetLastError = true)] internal static extern bool AttachThreadInput(uint attach, uint attachTo, bool attachInput);
  [DllImport("user32.dll", SetLastError = true)] internal static extern bool ShowWindow(IntPtr hWnd, int command);
  [DllImport("user32.dll")] internal static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] internal static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] internal static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] internal static extern IntPtr SetActiveWindow(IntPtr hWnd);
  [DllImport("user32.dll")] internal static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] internal static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] internal static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll", SetLastError = true)] internal static extern bool PostMessage(IntPtr handle, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", SetLastError = true)] internal static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] internal static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll", SetLastError = true)] internal static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("kernel32.dll")] internal static extern uint GetTickCount();
  [StructLayout(LayoutKind.Sequential)] internal struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] internal struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)] internal struct Input { public uint Type; public InputUnion Union; }
  [StructLayout(LayoutKind.Explicit, Size = 32)] internal struct InputUnion { [FieldOffset(0)] public KeyboardInput Keyboard; [FieldOffset(0)] public MouseInput Mouse; }
  [StructLayout(LayoutKind.Sequential)] internal struct KeyboardInput { public ushort VirtualKey; public ushort Scan; public uint Flags; public uint Time; public UIntPtr ExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] internal struct MouseInput { public int X; public int Y; public uint MouseData; public uint Flags; public uint Time; public UIntPtr ExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] internal struct POINT { public int X; public int Y; }
}

public static class Program {
private const int MaxTextLength = 2_000;
private static readonly Dictionary<string, ControlType> ControlTypes = new(StringComparer.OrdinalIgnoreCase) {
  ["button"] = ControlType.Button,
  ["checkbox"] = ControlType.CheckBox,
  ["document"] = ControlType.Document,
  ["edit"] = ControlType.Edit,
  ["hyperlink"] = ControlType.Hyperlink,
  ["listitem"] = ControlType.ListItem,
  ["menuitem"] = ControlType.MenuItem,
  ["tabitem"] = ControlType.TabItem,
  ["text"] = ControlType.Text,
    ["window"] = ControlType.Window,
};
  [STAThread]
public static void Main() {
try {
  // UIA bounds and SetCursorPos must share physical desktop coordinates on
  // high-DPI displays; otherwise the approved click lands at a scaled offset.
  _ = Native.SetProcessDpiAwarenessContext(new IntPtr(-4));
  var request = JsonSerializer.Deserialize<Request>(Console.In.ReadToEnd(), new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
      if (request is null) { Write(new Response(false, "Invalid native automation request.")); return; }
      if (!ValidRequest(request, out var reason)) { Write(new Response(false, reason ?? "Invalid native automation request.")); return; }
  var op = request.Operation!.ToLowerInvariant();
  if (op == "diagnostics") { Write(Diagnostics()); return; }
  if (op == "user-context") { Write(ReadUserContext()); return; }
  if (op == "windows") { Write(new Response(true, "Visible top-level windows enumerated.", Windows(Math.Clamp(request.MaxElements ?? 80, 1, 200)))); return; }
  var handle = request.Handle is > 0 ? new IntPtr(request.Handle.Value) : Native.GetForegroundWindow();
  if (handle == IntPtr.Zero || !Native.IsWindow(handle)) { Write(new Response(false, "The target window is no longer available.")); return; }
  if (op == "click-point") { Write(ClickPoint(handle, request.X, request.Y)); return; }
  if (op == "type-focused-text") { Write(TypeFocusedText(handle, request.Text)); return; }
  if (op == "press-focused-enter") { Write(PressFocusedEnter(handle)); return; }
  if (op == "foreground") { Write(new Response(true, "Foreground window read.", Window(handle))); return; }
  if (op == "controls") { Write(new Response(true, "Accessible controls read.", Controls(handle, Math.Clamp(request.MaxElements ?? 80, 1, 200)))); return; }
  if (op == "focus") { Write(Focus(handle)); return; }
  if (op == "close-window") { Write(request.Physical == true ? PhysicalCloseWindow(handle) : CloseWindow(handle)); return; }
  var root = AutomationElement.FromHandle(handle);
  if (op == "scroll" && request.Target is null) { Write(Scroll(root, request)); return; }
  if (request.Target is null) { Write(new Response(false, "This operation requires a structured control target.")); return; }
  if (op == "window-state" && request.Target is { ControlType: "window", AutomationId: null, Name: null, NamePrefix: null }) {
    Write(request.Physical == true
      ? PhysicalWindowState(handle, null, request.WindowState, request.X, request.Y)
      : SetWindowState(handle, request.WindowState));
    return;
  }
  var target = FindTarget(root, request.Target, out var targetError);
  if (target is null) { Write(new Response(false, targetError ?? "The requested control was not found.")); return; }
  if (op == "scroll-into-view") { Write(ScrollIntoView(target)); return; }
  if (!CanAct(target, out var actionError)) { Write(new Response(false, actionError!)); return; }
  if (op == "invoke") { Write(Invoke(root, target, request.Verification)); return; }
  if (op == "activate") { Write(Activate(handle, root, target, request.Verification)); return; }
  if (op == "set-value") { Write(SetValue(target, request.Text)); return; }
  if (op == "type-text") { Write(TypeText(handle, root, target, request.Text, request.Verification)); return; }
  if (op == "read-value") { Write(ReadValue(target)); return; }
  if (op == "press-enter") { Write(PressAddressEnter(handle, target)); return; }
  if (op == "scroll") { Write(request.Physical == true ? PhysicalScroll(handle, target, request) : Scroll(target, request)); return; }
  if (op == "select-tab") { Write(SelectTab(target)); return; }
  if (op == "close-tab") { Write(CloseTab(handle, root, target, request.Physical == true)); return; }
  if (op == "window-state") { Write(request.Physical == true ? PhysicalWindowState(handle, target, request.WindowState, request.X, request.Y) : SetWindowState(handle, request.WindowState)); return; }
  if (op == "move-pointer") { Write(MovePointer(handle, target)); return; }
  if (op == "click") { Write(Click(handle, root, target, request.X, request.Y, request.Verification)); return; }
  if (op == "drag-drop") {
    var destination = FindTarget(root, request.DestinationTarget!, out var destinationError);
    Write(destination is null ? new Response(false, $"Drop destination not found: {destinationError ?? "the selector did not match"}") : DragDrop(handle, root, target, destination, request.Verification));
    return;
  }
  if (op == "key-chord") { Write(KeyChord(handle, root, target, request.Keys, request.Verification)); return; }
  Write(new Response(false, "Unsupported native operation."));
} catch (Exception error) {
  var chain = new List<object>();
  for (Exception? current = error; current is not null && chain.Count < 16; current = current.InnerException)
    chain.Add(new { type = current.GetType().FullName, message = current.Message, hresult = $"0x{current.HResult:X8}" });
  var frames = new StackTrace(error, false).GetFrames()?.Take(12).Select(frame => {
    var method = frame.GetMethod();
    return method is null ? "unknown" : $"{method.DeclaringType?.FullName}.{method.Name}";
  }).ToArray() ?? Array.Empty<string>();
  var baseFrames = new StackTrace(error.GetBaseException(), false).GetFrames()?.Take(12).Select(frame => {
    var method = frame.GetMethod();
    return method is null ? "unknown" : $"{method.DeclaringType?.FullName}.{method.Name}";
  }).ToArray() ?? Array.Empty<string>();
  Write(new Response(false, $"Native helper failed: {error.GetBaseException().Message}", new { exceptions = chain, frames, baseFrames }));
}

static object Window(IntPtr handle) {
  Native.GetWindowRect(handle, out var rect); var processId = 0u; _ = Native.GetWindowThreadProcessId(handle, out processId);
  var process = Process.GetProcessById((int)processId); var element = AutomationElement.FromHandle(handle);
  return new { handle = handle.ToInt64(), processId, process = process.ProcessName, title = element.Current.Name, visible = Native.IsWindowVisible(handle), enabled = Native.IsWindowEnabled(handle), bounds = new Rect(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top) };
}
static IEnumerable<object> Windows(int maximum) {
  var results = new List<object>();
  Native.EnumWindows((handle, _) => {
    if (results.Count >= maximum) return false;
    if (!Native.IsWindowVisible(handle)) return true;
    try {
      var className = new StringBuilder(257);
      Native.GetClassName(handle, className, className.Capacity);
      var shellTaskbar = className.ToString() is "Shell_TrayWnd" or "Shell_SecondaryTrayWnd";
      Native.GetWindowThreadProcessId(handle, out var processId);
      var process = Process.GetProcessById((int)processId);
      var shellSearch = process.ProcessName is "SearchHost" or "SearchApp" or "StartMenuExperienceHost" or "ShellExperienceHost";
      if (Native.GetWindowTextLength(handle) <= 0 && !shellTaskbar && !shellSearch) return true;
      var title = new StringBuilder(257);
      Native.GetWindowText(handle, title, title.Capacity);
      if (title.Length == 0 && !shellTaskbar && !shellSearch) return true;
      Native.GetWindowRect(handle, out var rect);
      if (rect.Right <= rect.Left || rect.Bottom <= rect.Top) return true;
      results.Add(new { handle = handle.ToInt64(), processId, process = process.ProcessName, title = title.Length > 0 ? title.ToString() : className.ToString(), className = className.ToString(), foreground = Native.GetForegroundWindow() == handle, bounds = new Rect(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top) });
    } catch (Exception) { /* A window can close while it is enumerated. */ }
    return true;
  }, IntPtr.Zero);
  return results;
}
static Response Diagnostics() {
  var corePath = Path.Combine(Environment.SystemDirectory, "UIAutomationCore.dll");
  var corePresent = File.Exists(corePath);
  var coreLoaded = NativeLibrary.TryLoad(corePath, out var module);
  if (coreLoaded) NativeLibrary.Free(module);
  return new Response(true, "Local UI Automation dependency diagnostics.", new {
    processArchitecture = RuntimeInformation.ProcessArchitecture.ToString(),
    osArchitecture = RuntimeInformation.OSArchitecture.ToString(),
    is64BitProcess = Environment.Is64BitProcess,
    automationAssembly = typeof(AutomationElement).Assembly.GetName().FullName,
    automationCorePresent = corePresent,
    automationCoreLoadable = coreLoaded,
  });
}
static Response ReadUserContext() {
  var input = new Native.LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf<Native.LASTINPUTINFO>() };
  if (!Native.GetLastInputInfo(ref input)) return new Response(false, "Windows input activity is unavailable.");
  var idleSeconds = unchecked(Native.GetTickCount() - input.dwTime) / 1000;
  var processName = "";
  var foreground = Native.GetForegroundWindow();
  if (foreground != IntPtr.Zero) {
    _ = Native.GetWindowThreadProcessId(foreground, out var processId);
    if (processId > 0) {
      try { processName = Process.GetProcessById((int)processId).ProcessName; }
      catch (ArgumentException) { /* Foreground process exited during the sample. */ }
    }
  }
  return new Response(true, "Local foreground process and input inactivity read.", new UserContext(processName, idleSeconds, input.dwTime));
}
static IEnumerable<Element> Controls(IntPtr handle, int maximum) {
  var root = AutomationElement.FromHandle(handle); var condition = new PropertyCondition(AutomationElement.IsControlElementProperty, true);
  var all = root.FindAll(TreeScope.Descendants, condition); var values = new List<Element>();
  for (var i = 0; i < Math.Min(all.Count, 5_000) && values.Count < maximum; i++) { var item = all[i]; var bounds = item.Current.BoundingRectangle; if (!FiniteBounds(bounds)) continue; values.Add(new Element(item.Current.Name, item.Current.AutomationId, item.Current.ControlType.ProgrammaticName, SafeBounds(bounds), item.Current.IsEnabled, !item.Current.IsOffscreen, item.GetCurrentPropertyValue(AutomationElement.IsScrollPatternAvailableProperty) is true, item.GetCurrentPropertyValue(AutomationElement.IsInvokePatternAvailableProperty) is true)); }
  return values;
}
static bool ValidRequest(Request request, out string? reason) {
  reason = null;
  var operation = request.Operation?.ToLowerInvariant();
  if (request.Id is null || request.Id.Length is < 1 or > 80 || !request.Id.All(ch => char.IsLetterOrDigit(ch) || ch is '_' or '-')) { reason = "Invalid request identifier."; return false; }
  if (operation is not ("diagnostics" or "user-context" or "foreground" or "windows" or "controls" or "focus" or "close-window" or "invoke" or "activate" or "set-value" or "type-text" or "type-focused-text" or "press-focused-enter" or "read-value" or "press-enter" or "scroll" or "scroll-into-view" or "select-tab" or "close-tab" or "window-state" or "move-pointer" or "click" or "click-point" or "drag-drop" or "key-chord")) { reason = "Unsupported native operation."; return false; }
  if (operation == "close-window" && request.Handle is not > 0) { reason = "Closing requires an explicit window handle."; return false; }
  if (operation == "press-enter" && request.Handle is not > 0) { reason = "Address entry requires an explicit window handle."; return false; }
  if ((operation is "type-focused-text" or "press-focused-enter" or "click-point") && request.Handle is not > 0) { reason = "Focused keyboard or pointer input requires an explicit window handle."; return false; }
  if (operation == "click-point" && (!double.IsFinite(request.X ?? double.NaN) || !double.IsFinite(request.Y ?? double.NaN))) { reason = "A freshly observed screen point is required."; return false; }
  if (request.Handle is <= 0) { reason = "Invalid window handle."; return false; }
  if (request.MaxElements is < 1 or > 200) { reason = "Invalid maximum control count."; return false; }
  if (operation is "invoke" or "activate" or "set-value" or "type-text" or "read-value" or "press-enter" or "select-tab" or "close-tab" or "window-state" or "move-pointer" or "click" or "drag-drop" or "key-chord" && !ValidTarget(request.Target)) { reason = "A valid control selector is required."; return false; }
  if (operation == "drag-drop" && !ValidTarget(request.DestinationTarget)) { reason = "A valid destination control selector is required."; return false; }
  if (request.Target is not null && !ValidTarget(request.Target)) { reason = "Invalid control selector."; return false; }
  if (operation == "set-value" && (request.Text is null || request.Text.Length > MaxTextLength)) { reason = "Text entry must be between 1 and 2000 characters."; return false; }
  if (operation == "type-text" && (request.Text is null || request.Text.Length is < 1 or > MaxTextLength || request.Verification is null || !ValidTarget(request.Verification.Target) || request.Verification.Value is null)) { reason = "Typed text must be 1 to 2000 characters and include a value postcondition."; return false; }
  if (operation == "type-focused-text" && (request.Text is null || request.Text.Length is < 1 or > MaxTextLength)) { reason = "Focused keyboard text must be bounded and non-empty."; return false; }
  if (operation is "click" or "drag-drop" && (request.Verification is null || !ValidTarget(request.Verification.Target))) { reason = "Mouse actions require a structured post-action verification target."; return false; }
  if (operation == "key-chord" && (request.Verification is null || !ValidTarget(request.Verification.Target) || !ValidKeyChord(request.Keys))) { reason = "Keyboard actions require an allowed key chord and a structured post-action verification."; return false; }
  if (request.Verification is not null && (!ValidTarget(request.Verification.Target) || request.Verification.Name is { Length: > 256 } || request.Verification.Value is { Length: > 256 })) { reason = "Invalid post-action verification selector."; return false; }
  if (operation == "scroll" && request.Direction is not null && request.Direction is not ("up" or "down" or "left" or "right")) { reason = "Invalid scroll direction."; return false; }
  if (operation == "scroll" && request.Amount is not null && request.Amount is not ("small" or "large")) { reason = "Invalid scroll amount."; return false; }
  if (operation == "window-state" && request.WindowState is not ("minimize" or "maximize" or "normal")) { reason = "Invalid window state."; return false; }
  return true;
}
static bool ValidTarget(Target? target) {
  if (target is null) return false;
  var values = new[] { target.AutomationId, target.Name, target.ControlType, target.NamePrefix };
  if (!values.Any(value => !string.IsNullOrWhiteSpace(value))) return false;
  if (values.Any(value => value is { Length: > 256 })) return false;
  return target.ControlType is null || ControlTypes.ContainsKey(target.ControlType);
}
static Dictionary<string, ushort> CreateVirtualKeys() {
  var keys = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase) {
    ["CTRL"] = 0x11, ["CONTROL"] = 0x11, ["SHIFT"] = 0x10, ["ALT"] = 0x12,
    ["ENTER"] = 0x0D, ["TAB"] = 0x09, ["ESC"] = 0x1B, ["SPACE"] = 0x20,
    ["BACKSPACE"] = 0x08, ["DELETE"] = 0x2E, ["HOME"] = 0x24, ["END"] = 0x23,
    ["PAGEUP"] = 0x21, ["PAGEDOWN"] = 0x22, ["UP"] = 0x26, ["DOWN"] = 0x28,
    ["LEFT"] = 0x25, ["RIGHT"] = 0x27,
  };
  for (var code = (ushort)'A'; code <= (ushort)'Z'; code++) keys[((char)code).ToString()] = code;
  for (var code = (ushort)'0'; code <= (ushort)'9'; code++) keys[((char)code).ToString()] = code;
  for (ushort function = 1; function <= 12; function++) keys[$"F{function}"] = (ushort)(0x70 + function - 1);
  return keys;
}
static bool ValidKeyChord(string[]? keys) {
  var virtualKeys = CreateVirtualKeys();
  if (keys is null || keys.Length is < 1 or > 4 || keys.Any(key => !virtualKeys.ContainsKey(key))) return false;
  var modifiers = keys.Take(keys.Length - 1).ToArray();
  if (modifiers.Any(key => !new[] { "CTRL", "CONTROL", "SHIFT", "ALT" }.Contains(key, StringComparer.OrdinalIgnoreCase))) return false;
  if (modifiers.Distinct(StringComparer.OrdinalIgnoreCase).Count() != modifiers.Length) return false;
  if (new[] { "CTRL", "CONTROL", "SHIFT", "ALT" }.Contains(keys[^1], StringComparer.OrdinalIgnoreCase)) return false;
  if (keys.Length > 1 && keys.Take(keys.Length - 1).Any(key => key.Equals("ALT", StringComparison.OrdinalIgnoreCase)) && keys[^1].Equals("TAB", StringComparison.OrdinalIgnoreCase)) return false;
  return true;
}
static Response Focus(IntPtr handle) {
  var focused = ActivateWindow(handle);
  var requested = focused;
  return new Response(requested && focused, focused ? "Window focus verified." : "Windows did not grant foreground focus.", new { requested, focused });
}
static bool ActivateWindow(IntPtr handle) {
  if (!Native.IsWindow(handle)) return false;
  if (Native.GetForegroundWindow() == handle) return true;
  _ = Native.SetForegroundWindow(handle);
  if (Native.GetForegroundWindow() == handle) return true;
  var foreground = Native.GetForegroundWindow();
  var currentThread = Native.GetCurrentThreadId();
  var targetThread = Native.GetWindowThreadProcessId(handle, out _);
  var foregroundThread = foreground == IntPtr.Zero ? 0u : Native.GetWindowThreadProcessId(foreground, out _);
  if (targetThread == 0 || currentThread == 0) return false;
  var attachedForeground = false;
  var attachedTarget = false;
  try {
    if (foregroundThread != 0 && foregroundThread != currentThread) attachedForeground = Native.AttachThreadInput(currentThread, foregroundThread, true);
    if (targetThread != currentThread && targetThread != foregroundThread) attachedTarget = Native.AttachThreadInput(currentThread, targetThread, true);
    _ = Native.ShowWindow(handle, 9);
    _ = Native.BringWindowToTop(handle);
    _ = Native.SetActiveWindow(handle);
    _ = Native.SetForegroundWindow(handle);
    Thread.Sleep(30);
    return Native.GetForegroundWindow() == handle;
  } finally {
    if (attachedTarget) _ = Native.AttachThreadInput(currentThread, targetThread, false);
    if (attachedForeground) _ = Native.AttachThreadInput(currentThread, foregroundThread, false);
  }
}
static Response CloseWindow(IntPtr handle) {
  if (!Native.IsWindow(handle)) return new Response(false, "The selected window is no longer available.");
  var patternUsed = false;
  try {
    var element = AutomationElement.FromHandle(handle);
    if (element.TryGetCurrentPattern(WindowPattern.Pattern, out var pattern) && pattern is WindowPattern window) {
      window.Close();
      patternUsed = true;
    }
  } catch (Exception) { /* UIA can fail during a window's teardown; verify the native handle below. */ }
  if (!patternUsed && Native.IsWindow(handle) && !Native.PostMessage(handle, 0x0010, IntPtr.Zero, IntPtr.Zero))
    return new Response(false, "Windows rejected the close request for this window.");
  for (var i = 0; i < 30 && Native.IsWindow(handle); i++) Thread.Sleep(100);
  var closed = !Native.IsWindow(handle);
  return new Response(closed, closed ? "Window close verified." : "The window is still open, perhaps awaiting an unsaved-work prompt.", new { handle = handle.ToInt64(), closed, method = patternUsed ? "window-pattern" : "wm-close" });
}
static Response PhysicalCloseWindow(IntPtr handle) {
  if (!Native.IsWindow(handle) || !Native.IsWindowVisible(handle)) return new Response(false, "The requested window is not visibly available for Cursor Mode keyboard input.");
  if (Native.GetForegroundWindow() != handle) {
    if (!Native.GetWindowRect(handle, out var rectangle) || rectangle.Right <= rectangle.Left || rectangle.Bottom <= rectangle.Top) return new Response(false, "The observed application window has no safe visible caption bounds.");
    var x = rectangle.Left + (rectangle.Right - rectangle.Left) / 2; var y = rectangle.Top + 5;
    if (!Native.SetCursorPos(x, y) || !SendMouse(0x0002) || !SendMouse(0x0004) || Native.GetForegroundWindow() != handle)
      return new Response(false, "Cursor Mode could not physically contact and foreground the observed application caption before Alt+F4.");
  }
  var chord = new[] { KeyInput(0x12, false), KeyInput(0x73, false), KeyInput(0x73, true), KeyInput(0x12, true) };
  if (Native.SendInput((uint)chord.Length, chord, Marshal.SizeOf<Native.Input>()) != chord.Length) return new Response(false, "Windows rejected the physical Alt+F4 keyboard action.");
  for (var i = 0; i < 30 && Native.IsWindow(handle); i++) Thread.Sleep(100);
  var closed = !Native.IsWindow(handle);
  return new Response(closed, closed ? "Cursor Mode sent physical Alt+F4 input and verified the application window closed." : "Alt+F4 was sent, but the application window remained open; unsaved-work or confirmation UI may need attention.", new { handle = handle.ToInt64(), closed, method = "physical-keyboard" });
}
static AutomationElement? FindTarget(AutomationElement root, Target selector, out string? error) {
  error = null;
  var candidates = new[] { root }.Concat(root.FindAll(TreeScope.Descendants, Condition.TrueCondition).Cast<AutomationElement>()).Where(element => {
    try {
      var current = element.Current;
      return (selector.AutomationId is null || current.AutomationId == selector.AutomationId)
        && (selector.Name is null || current.Name == selector.Name)
        && (selector.NamePrefix is null || current.Name.StartsWith(selector.NamePrefix, StringComparison.OrdinalIgnoreCase))
        && (selector.ControlType is null || current.ControlType == ControlTypes[selector.ControlType]);
    } catch (ElementNotAvailableException) { return false; }
  }).GroupBy(RuntimeIdentity, StringComparer.Ordinal).Select(group => group.First()).Take(2).ToArray();
  if (candidates.Length == 0) { error = "The requested control was not found in the selected window."; return null; }
  if (candidates.Length > 1) { error = "The requested control selector is ambiguous."; return null; }
  return candidates[0];
}
static string RuntimeIdentity(AutomationElement element) {
  try { var current = element.Current; var bounds = current.BoundingRectangle; return $"{current.NativeWindowHandle}:{current.AutomationId}:{current.ControlType.ProgrammaticName}:{current.Name}:{bounds.X:0.##},{bounds.Y:0.##},{bounds.Width:0.##},{bounds.Height:0.##}"; }
  catch (ElementNotAvailableException) { return $"unavailable:{element.GetHashCode()}"; }
}
static bool CanAct(AutomationElement element, out string? error) {
  error = null;
  try {
    if (!element.Current.IsEnabled) { error = "The requested control is disabled."; return false; }
    if (element.Current.IsOffscreen || !FiniteBounds(element.Current.BoundingRectangle)) { error = "The requested control is not visible."; return false; }
    return true;
  } catch (ElementNotAvailableException) { error = "The requested control is no longer available."; return false; }
}
static Response ScrollIntoView(AutomationElement target) {
  if (!target.Current.IsEnabled) return new Response(false, "The requested control is disabled.");
  if (target.TryGetCurrentPattern(ScrollItemPattern.Pattern, out var pattern) && pattern is ScrollItemPattern item) item.ScrollIntoView();
  else target.SetFocus();
  Thread.Sleep(150);
  var visible = !target.Current.IsOffscreen && !target.Current.BoundingRectangle.IsEmpty;
  return new Response(visible, visible ? "The selected control is visible after scrolling." : "The selected control could not be brought into view.", new { target = Describe(target) });
}
static Response MovePointer(IntPtr handle, AutomationElement target) {
  if (!CanAct(target, out var reason)) return new Response(false, reason ?? "The target is not interactive.");
  if (!ActivateWindow(handle)) return new Response(false, "The target window could not be focused before pointer movement.");
  var rectangle = target.Current.BoundingRectangle;
  if (!TryCenter(handle, rectangle, out var x, out var y)) return new Response(false, "The current accessibility bounds are not a safe pointer target.");
  if (!Native.SetCursorPos(x, y) || !Native.GetCursorPos(out var point) || Math.Abs(point.X - x) > 2 || Math.Abs(point.Y - y) > 2) return new Response(false, "Windows did not place the pointer on the currently observed control.");
  return new Response(true, "Pointer moved to the center of the current accessible control bounds.", new { target = Describe(target), cursor = new { x = point.X, y = point.Y }, observedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() });
}
static Response Click(IntPtr handle, AutomationElement root, AutomationElement target, double? requestedX, double? requestedY, Verification? verification) {
  if (verification is null) return new Response(false, "Click requires an expected post-action state.");
  if (!CanAct(target, out var reason)) return new Response(false, reason ?? "The target is not interactive.");
  var windowClass = WindowClass(handle);
  var taskbar = windowClass is "Shell_TrayWnd" or "Shell_SecondaryTrayWnd";
  // The shell taskbar is a system-owned surface. Windows can refuse to make
  // it the foreground window while an always-on-top companion is active, even
  // though its controls remain visible and accept physical pointer input.
  // Requiring foreground activation here prevents genuine taskbar clicks from
  // ever being sent; validate its live window and control bounds instead.
  if (!Native.IsWindowVisible(handle) || !Native.IsWindowEnabled(handle)) return new Response(false, "The visible click target window is no longer available.");
  if (!taskbar && !ActivateWindow(handle)) return new Response(false, "The target window could not be focused before clicking.");
  // Click means a real pointer click. Chromium's InvokePattern can report
  // success without dispatching a React click handler, leaving a visible draft
  // unsent; keep InvokePattern as a separate operation for callers that need it.
  if (!TryClickPoint(handle, target.Current.BoundingRectangle, requestedX, requestedY, out var x, out var y)) return new Response(false, "The synchronized click point is outside the current accessible bounds.");
  var stableSamples = 0;
  for (var attempt = 0; attempt < 8 && stableSamples < 2; attempt++) {
    if (!Native.SetCursorPos(x, y)) return new Response(false, "Windows rejected pointer movement to the observed control.");
    // The companion polls pointer and animated control regions. Wait for the
    // fresh target bounds to stop moving before delivering mouse down/up.
    Thread.Sleep(90);
    if (!FiniteBounds(target.Current.BoundingRectangle) || !TryClickPoint(handle, target.Current.BoundingRectangle, requestedX, requestedY, out var currentX, out var currentY)) return new Response(false, "The click target moved offscreen or no longer contains the synchronized contact point.");
    if (!Native.GetCursorPos(out var cursor)) return new Response(false, "Windows could not verify the pointer position before clicking.");
    if (Math.Abs(cursor.X - currentX) <= 3 && Math.Abs(cursor.Y - currentY) <= 3) stableSamples++;
    else { x = currentX; y = currentY; stableSamples = 0; }
  }
  if (stableSamples < 2) return new Response(false, "The visible click target kept moving, so no click was sent.");
  var sent = SendMouse(0x0002) && SendMouse(0x0004);
  if (!sent) return new Response(false, "Windows rejected the click input.");
  Thread.Sleep(120);
  if (taskbar) {
    // A launcher click changes the shell control itself (for example, Search
    // becomes active or its label changes). Requiring the original button name
    // to remain visible can reject a click that successfully opened Search.
    // The launcher owns the next postcondition and must observe the resulting
    // Search surface or requested application before it can report progress.
    return new Response(true, "The physical click was delivered to the freshly observed taskbar control; the caller must independently verify the resulting launcher surface.", new { target = Describe(target), verified = "click-dispatched" });
  }
  return Verify(root, verification, "Mouse click and requested application postcondition verified.");
}
static Response DragDrop(IntPtr handle, AutomationElement root, AutomationElement source, AutomationElement destination, Verification? verification) {
  if (verification is null) return new Response(false, "Drag and drop requires an expected post-action state.");
  if (ReferenceEquals(source, destination)) return new Response(false, "Source and destination must be different accessible controls.");
  if (!CanAct(source, out var sourceError)) return new Response(false, sourceError ?? "The drag source is not interactive.");
  if (!CanAct(destination, out var destinationError)) return new Response(false, destinationError ?? "The drop destination is not interactive.");
  if (!ActivateWindow(handle)) return new Response(false, "The target window could not be focused before drag and drop.");
  if (!TryCenter(handle, source.Current.BoundingRectangle, out var sourceX, out var sourceY) || !TryCenter(handle, destination.Current.BoundingRectangle, out var destinationX, out var destinationY)) return new Response(false, "Current accessibility bounds do not provide safe drag and drop points.");
  if (!Native.SetCursorPos(sourceX, sourceY) || !SendMouse(0x0002)) return new Response(false, "Windows rejected drag start at the observed source control.");
  Thread.Sleep(120);
  var moved = true;
  for (var index = 1; index <= 8 && moved; index++) {
    var stepX = sourceX + (destinationX - sourceX) * index / 8;
    var stepY = sourceY + (destinationY - sourceY) * index / 8;
    moved = SendMouseMove(stepX, stepY);
    Thread.Sleep(18);
  }
  moved = moved && Native.GetCursorPos(out var finalPoint) && Math.Abs(finalPoint.X - destinationX) <= 3 && Math.Abs(finalPoint.Y - destinationY) <= 3;
  Thread.Sleep(150);
  var released = SendMouse(0x0004);
  if (!moved || !released) return new Response(false, "Windows rejected the drag movement or release.");
  Thread.Sleep(180);
  return Verify(root, verification, "Drag and drop completed and the requested application postcondition was verified.");
}
static Response KeyChord(IntPtr handle, AutomationElement root, AutomationElement target, string[]? keys, Verification? verification) {
  if (verification is null || !ValidKeyChord(keys)) return new Response(false, "Keyboard action requires an allowed key chord and a postcondition.");
  if (!CanAct(target, out var reason)) return new Response(false, reason ?? "The target is not keyboard-accessible.");
  if (LooksSensitive(target)) return new Response(false, "Keyboard shortcuts are blocked on password and credential controls.");
  if (!ActivateWindow(handle)) return new Response(false, "The target window could not be focused before keyboard input.");
  Thread.Sleep(40);
  AutomationElement focused;
  try { focused = AutomationElement.FocusedElement; }
  catch (InvalidOperationException) { return new Response(false, "Windows did not expose the currently focused accessible control."); }
  try {
    var focusedProcess = focused.Current.ProcessId;
    if (focusedProcess != target.Current.ProcessId && focusedProcess != root.Current.ProcessId) return new Response(false, "Keyboard input was blocked because keyboard focus is outside the requested application.");
  } catch (InvalidOperationException) { return new Response(false, "Windows could not verify that keyboard focus remains in the requested application."); }
  if (LooksSensitive(focused)) return new Response(false, "Keyboard shortcuts are blocked while a password or credential control has focus.");
  var chord = keys!;
  var virtualKeys = CreateVirtualKeys();
  var inputs = new List<Native.Input>();
  foreach (var modifier in chord.Take(chord.Length - 1)) inputs.Add(KeyInput(virtualKeys[modifier], false));
  var terminal = virtualKeys[chord[^1]];
  inputs.Add(KeyInput(terminal, false)); inputs.Add(KeyInput(terminal, true));
  foreach (var modifier in chord.Take(chord.Length - 1).Reverse()) inputs.Add(KeyInput(virtualKeys[modifier], true));
  var sent = Native.SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf<Native.Input>()) == inputs.Count;
  if (!sent) return new Response(false, "Windows rejected the keyboard input sequence.");
  Thread.Sleep(120);
  return Verify(root, verification, "Keyboard chord and requested application postcondition verified.");
}
static Native.Input KeyInput(ushort key, bool release) => new() { Type = 1, Union = new Native.InputUnion { Keyboard = new Native.KeyboardInput { VirtualKey = key, Flags = release ? 0x0002u : 0u } } };
static bool TryCenter(IntPtr handle, System.Windows.Rect rectangle, out int x, out int y) {
  x = y = 0;
  if (rectangle.IsEmpty || rectangle.Width < 2 || rectangle.Height < 2 || rectangle.Width > 20_000 || rectangle.Height > 20_000) return false;
  // The helper sets per-monitor-v2 awareness at startup. UIA screen bounds and
  // SetCursorPos therefore share physical pixel coordinates; converting by the
  // window DPI here would double-scale the pointer and miss the observed target.
  var centerX = rectangle.Left + rectangle.Width / 2;
  var centerY = rectangle.Top + rectangle.Height / 2;
  if (!double.IsFinite(centerX) || !double.IsFinite(centerY) || centerX < int.MinValue || centerX > int.MaxValue || centerY < int.MinValue || centerY > int.MaxValue) return false;
  x = (int)Math.Round(centerX); y = (int)Math.Round(centerY); return true;
}
static bool TryClickPoint(IntPtr handle, System.Windows.Rect rectangle, double? requestedX, double? requestedY, out int x, out int y) {
  x = y = 0;
  if (requestedX is null && requestedY is null) return TryCenter(handle, rectangle, out x, out y);
  if (requestedX is null || requestedY is null || !FiniteBounds(rectangle)) return false;
  var px = requestedX.Value; var py = requestedY.Value;
  if (!double.IsFinite(px) || !double.IsFinite(py) || px < rectangle.Left || px > rectangle.Right || py < rectangle.Top || py > rectangle.Bottom) return false;
  if (px < int.MinValue || px > int.MaxValue || py < int.MinValue || py > int.MaxValue) return false;
  x = (int)Math.Round(px); y = (int)Math.Round(py); return true;
}
static bool SendMouse(uint flags) {
  var input = new Native.Input { Type = 0, Union = new Native.InputUnion { Mouse = new Native.MouseInput { Flags = flags } } };
  return Native.SendInput(1, [input], Marshal.SizeOf<Native.Input>()) == 1;
}
static bool SendMouseMove(int x, int y) {
  const int virtualLeftIndex = 76, virtualTopIndex = 77, virtualWidthIndex = 78, virtualHeightIndex = 79;
  var left = Native.GetSystemMetrics(virtualLeftIndex); var top = Native.GetSystemMetrics(virtualTopIndex);
  var width = Native.GetSystemMetrics(virtualWidthIndex); var height = Native.GetSystemMetrics(virtualHeightIndex);
  if (width <= 1 || height <= 1 || x < left || y < top || x >= left + width || y >= top + height) return false;
  var absoluteX = (int)Math.Round((x - left) * 65_535d / (width - 1));
  var absoluteY = (int)Math.Round((y - top) * 65_535d / (height - 1));
  var input = new Native.Input { Type = 0, Union = new Native.InputUnion { Mouse = new Native.MouseInput { X = absoluteX, Y = absoluteY, Flags = 0x0001 | 0x8000 | 0x4000 } } };
  return Native.SendInput(1, [input], Marshal.SizeOf<Native.Input>()) == 1;
}
static Response Invoke(AutomationElement root, AutomationElement target, Verification? verification) {
  if (!target.TryGetCurrentPattern(InvokePattern.Pattern, out var pattern) || pattern is not InvokePattern invoke) return new Response(false, "The requested control cannot be invoked safely through InvokePattern.");
  invoke.Invoke();
  if (verification is not null) return Verify(root, verification, "Invocation and requested postcondition verified.");
  return new Response(true, "Invocation pattern completed. No application-specific postcondition was requested.", new { target = Describe(target), verified = "invoke-pattern" });
}
static Response Activate(IntPtr handle, AutomationElement root, AutomationElement target, Verification? verification) {
  if (!CanAct(target, out var reason)) return new Response(false, reason ?? "The requested control is not interactive.");
  var windowClass = WindowClass(handle);
  var taskbar = windowClass is "Shell_TrayWnd" or "Shell_SecondaryTrayWnd";
  if (target.TryGetCurrentPattern(InvokePattern.Pattern, out var pattern) && pattern is InvokePattern invoke) {
    invoke.Invoke();
    return verification is not null
      ? Verify(root, verification, "InvokePattern and requested postcondition verified.")
      : new Response(true, "The control was activated through InvokePattern.", new { target = Describe(target), method = "invoke-pattern" });
  }
  if (!taskbar && (!Native.SetForegroundWindow(handle) || Native.GetForegroundWindow() != handle)) return new Response(false, "The target window could not be focused before physical activation.");
  var type = target.Current.ControlType;
  if (type != ControlType.Button && type != ControlType.MenuItem && type != ControlType.ListItem && type != ControlType.Hyperlink && type != ControlType.TabItem)
    return new Response(false, "Physical activation is restricted to a freshly resolved button, menu item, list item, hyperlink, or tab.");
  if (!TryCenter(handle, target.Current.BoundingRectangle, out var x, out var y)) return new Response(false, "The current accessibility bounds are not a safe activation point.");
  if (!Native.SetCursorPos(x, y)) return new Response(false, "Windows rejected pointer movement to the observed control bounds.");
  var sent = SendMouse(0x0002) && SendMouse(0x0004);
  if (!sent) return new Response(false, "Windows rejected activation input.");
  Thread.Sleep(120);
  return verification is not null
    ? Verify(root, verification, "Observed-bounds activation and requested postcondition verified.")
    : new Response(true, "The freshly resolved accessible control was activated at its current bounds; the caller must verify the resulting UI state.", new { target = Describe(target), method = "observed-bounds-pointer" });
}
static string WindowClass(IntPtr handle) {
  var value = new StringBuilder(256);
  _ = Native.GetClassName(handle, value, value.Capacity);
  return value.ToString();
}
static Response SetValue(AutomationElement target, string? text) {
  if (text is null || text.Length > MaxTextLength) return new Response(false, "Invalid text entry.");
  if (LooksSensitive(target)) return new Response(false, "Text entry into password or credential controls is blocked.");
  if (!target.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern) || pattern is not ValuePattern value || value.Current.IsReadOnly) return new Response(false, "The requested control does not accept editable text.");
  value.SetValue(text);
  var verified = value.Current.Value == text;
  return new Response(verified, verified ? "Text entry verified." : "The application did not retain the requested text.", new { target = Describe(target), verified = "value" });
}
static Response ClickPoint(IntPtr handle, double? rawX, double? rawY) {
  if (rawX is not double x || rawY is not double y || !double.IsFinite(x) || !double.IsFinite(y) || x < int.MinValue || x > int.MaxValue || y < int.MinValue || y > int.MaxValue)
    return new Response(false, "The fresh OCR target did not provide a safe physical screen point.");
  if (!Native.IsWindowVisible(handle) || !Native.IsWindowEnabled(handle) || !ActivateWindow(handle)) return new Response(false, "The freshly observed target window could not be focused before the physical click.");
  if (!Native.GetWindowRect(handle, out var rectangle)) return new Response(false, "Windows could not verify the target window bounds before the physical click.");
  var clickX = (int)Math.Round(x); var clickY = (int)Math.Round(y);
  if (clickX < rectangle.Left || clickX >= rectangle.Right || clickY < rectangle.Top || clickY >= rectangle.Bottom) return new Response(false, "The OCR screen point moved outside the freshly observed target window; no click was sent.");
  if (!Native.SetCursorPos(clickX, clickY) || !Native.GetCursorPos(out var cursor) || Math.Abs(cursor.X - clickX) > 2 || Math.Abs(cursor.Y - clickY) > 2)
    return new Response(false, "Windows could not place the pointer at the fresh OCR target.");
  if (!SendMouse(0x0002) || !SendMouse(0x0004)) return new Response(false, "Windows rejected the physical click at the fresh OCR target.");
  Thread.Sleep(100);
  return new Response(true, "A physical mouse click was delivered at the fresh OCR target bounds.", new { x = clickX, y = clickY, targetWindow = Window(handle) });
}
static Response TypeFocusedText(IntPtr handle, string? text) {
  if (text is null || text.Length is < 1 or > MaxTextLength) return new Response(false, "Focused keyboard text must be bounded and non-empty.");
  if (!Native.IsWindowVisible(handle) || !Native.IsWindowEnabled(handle) || !ActivateWindow(handle)) return new Response(false, "The fresh visible window could not be focused before keyboard text entry.");
  AutomationElement focused;
  try { focused = AutomationElement.FocusedElement; }
  catch (InvalidOperationException) { return new Response(false, "Windows did not expose the focused control before keyboard text entry."); }
  try {
    if (focused.Current.ProcessId != WindowProcessId(handle) || focused.Current.ControlType != ControlType.Edit || LooksSensitive(focused))
      return new Response(false, "Keyboard text was blocked because the focused control was not a visible non-sensitive edit in the observed window.");
  } catch (InvalidOperationException) { return new Response(false, "The focused control changed before keyboard text entry."); }
  if ((Native.GetAsyncKeyState(0x10) & 0x8000) != 0 || (Native.GetAsyncKeyState(0x11) & 0x8000) != 0 || (Native.GetAsyncKeyState(0x12) & 0x8000) != 0)
    return new Response(false, "Release Shift, Ctrl and Alt before focused text entry.");
  var inputs = new List<Native.Input>(text.Length * 2 + 6) { KeyInput(0x11, false), KeyInput((ushort)'A', false), KeyInput((ushort)'A', true), KeyInput(0x11, true) };
  foreach (var codeUnit in text) { inputs.Add(UnicodeInput(codeUnit, false)); inputs.Add(UnicodeInput(codeUnit, true)); }
  if (Native.SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf<Native.Input>()) != inputs.Count) return new Response(false, "Windows rejected the focused keyboard text sequence.");
  Thread.Sleep(100);
  return new Response(true, "Keyboard text was sent to the freshly focused non-sensitive edit; the caller must independently verify the visible result.", new { handle = handle.ToInt64(), textLength = text.Length });
}
static Response PressFocusedEnter(IntPtr handle) {
  if (!Native.IsWindowVisible(handle) || !Native.IsWindowEnabled(handle) || !ActivateWindow(handle)) return new Response(false, "The fresh visible window could not be focused before Enter.");
  AutomationElement focused;
  try { focused = AutomationElement.FocusedElement; }
  catch (InvalidOperationException) { return new Response(false, "Windows did not expose the focused edit before Enter."); }
  try {
    if (focused.Current.ProcessId != WindowProcessId(handle) || focused.Current.ControlType != ControlType.Edit || LooksSensitive(focused))
      return new Response(false, "Enter was blocked because keyboard focus was not a non-sensitive edit in the observed window.");
  } catch (InvalidOperationException) { return new Response(false, "The focused control changed before Enter."); }
  if ((Native.GetAsyncKeyState(0x10) & 0x8000) != 0 || (Native.GetAsyncKeyState(0x11) & 0x8000) != 0 || (Native.GetAsyncKeyState(0x12) & 0x8000) != 0)
    return new Response(false, "Release Shift, Ctrl and Alt before Enter.");
  var enter = new[] { KeyInput(0x0D, false), KeyInput(0x0D, true) };
  if (Native.SendInput((uint)enter.Length, enter, Marshal.SizeOf<Native.Input>()) != enter.Length) return new Response(false, "Windows rejected Enter for the focused edit.");
  return new Response(true, "Enter was sent to the freshly focused non-sensitive edit; the caller must independently verify the resulting window.", new { handle = handle.ToInt64() });
}
static uint WindowProcessId(IntPtr handle) { _ = Native.GetWindowThreadProcessId(handle, out var processId); return processId; }
static Response TypeText(IntPtr handle, AutomationElement root, AutomationElement target, string? text, Verification? verification) {
  if (text is null || text.Length is < 1 or > MaxTextLength || verification?.Value is null || !ValidTarget(verification.Target)) return new Response(false, "Typed text requires a bounded value and a value postcondition.");
  if (target.Current.ControlType != ControlType.Edit || LooksSensitive(target)) return new Response(false, "Keyboard text is limited to non-sensitive accessible edit controls.");
  if (!CanAct(target, out var reason)) return new Response(false, reason ?? "The requested edit control cannot accept keyboard input.");
  if (!ActivateWindow(handle)) return new Response(false, "The target application could not be focused before text entry.");
  try { target.SetFocus(); }
  catch (InvalidOperationException) { /* Chromium edit providers can reject SetFocus after a physical click; verify the actual focused element below. */ }
  Thread.Sleep(40);
  AutomationElement focused;
  try { focused = AutomationElement.FocusedElement; }
  catch (InvalidOperationException) { return new Response(false, "Windows did not expose the focused control before text entry."); }
  try {
    var matchesTarget = focused.Current.ProcessId == root.Current.ProcessId
      && focused.Current.ControlType == ControlType.Edit
      && !LooksSensitive(focused)
      && RuntimeIdentity(focused) == RuntimeIdentity(target);
    if (!matchesTarget && focused.Current.ProcessId == root.Current.ProcessId && focused.Current.ControlType == ControlType.Document && !LooksSensitive(target)) {
      // Chromium can leave UIA focus on its containing Document even when the
      // selected visible Edit is the actual keyboard target. Re-ground a real
      // pointer click on this freshly resolved Edit, then require the exact
      // ValuePattern postcondition after sending text before reporting success.
      if (!TryCenter(handle, target.Current.BoundingRectangle, out var x, out var y)
        || !Native.SetCursorPos(x, y)
        || !SendMouse(0x0002)
        || !SendMouse(0x0004)) return new Response(false, "The requested edit could not receive a verified physical focus click.", new { requested = Describe(target), focused = Describe(focused) });
      Thread.Sleep(100);
      try { focused = AutomationElement.FocusedElement; }
      catch (InvalidOperationException) { return new Response(false, "Windows lost focus while grounding the requested edit control."); }
      matchesTarget = focused.Current.ProcessId == root.Current.ProcessId
        && focused.Current.ControlType == ControlType.Edit
        && !LooksSensitive(focused)
        && RuntimeIdentity(focused) == RuntimeIdentity(target);
      if (!matchesTarget && focused.Current.ProcessId == root.Current.ProcessId && focused.Current.ControlType == ControlType.Document && !LooksSensitive(target)) matchesTarget = true;
    }
    if (!matchesTarget)
      return new Response(false, "Text entry was blocked because keyboard focus is outside the requested non-sensitive edit control.", new { requested = Describe(target), focused = Describe(focused), sameRuntimeIdentity = RuntimeIdentity(focused) == RuntimeIdentity(target) });
  } catch (InvalidOperationException) { return new Response(false, "The focused control changed before text entry."); }
  if ((Native.GetAsyncKeyState(0x10) & 0x8000) != 0 || (Native.GetAsyncKeyState(0x11) & 0x8000) != 0 || (Native.GetAsyncKeyState(0x12) & 0x8000) != 0) return new Response(false, "Release Shift, Ctrl and Alt before text entry.");
  var inputs = new List<Native.Input>(text.Length * 2);
  foreach (var codeUnit in text) {
    inputs.Add(UnicodeInput(codeUnit, false));
    inputs.Add(UnicodeInput(codeUnit, true));
  }
  if (Native.SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf<Native.Input>()) != inputs.Count) return new Response(false, "Windows rejected the text input sequence.");
  Thread.Sleep(100);
  var verified = Verify(root, verification, "Keyboard text and requested application postcondition verified.");
  return verified.Ok ? verified : new Response(false, "Keyboard text was sent, but the requested edit value was not verified.");
}
static Native.Input UnicodeInput(char codeUnit, bool release) => new() { Type = 1, Union = new Native.InputUnion { Keyboard = new Native.KeyboardInput { Scan = codeUnit, Flags = (release ? 0x0002u : 0u) | 0x0004u } } };
static Response ReadValue(AutomationElement target) {
  if (LooksSensitive(target)) return new Response(false, "Reading password or credential controls is blocked.");
  if (!target.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern) || pattern is not ValuePattern value) return new Response(false, "The requested control has no readable value pattern.");
  var current = value.Current.Value ?? "";
  if (current.Length > MaxTextLength) return new Response(false, "The control value exceeds the allowed length.");
  return new Response(true, "Accessible control value read locally.", new { value = current });
}
static Response PressAddressEnter(IntPtr handle, AutomationElement target) {
  if (target.Current.ControlType != ControlType.Edit || !target.Current.Name.Contains("Address", StringComparison.OrdinalIgnoreCase))
    return new Response(false, "Only an identified browser address edit may receive Enter.");
  if ((Native.GetAsyncKeyState(0x10) & 0x8000) != 0 || (Native.GetAsyncKeyState(0x11) & 0x8000) != 0 || (Native.GetAsyncKeyState(0x12) & 0x8000) != 0)
    return new Response(false, "Release Shift, Ctrl and Alt before browser navigation.");
  if (!Native.SetForegroundWindow(handle) || Native.GetForegroundWindow() != handle) return new Response(false, "The browser window could not be focused.");
  target.SetFocus();
  if (Native.GetForegroundWindow() != handle) return new Response(false, "The browser lost foreground focus before Enter.");
  var inputs = new[] {
    new Native.Input { Type = 1, Union = new Native.InputUnion { Keyboard = new Native.KeyboardInput { VirtualKey = 0x0D } } },
    new Native.Input { Type = 1, Union = new Native.InputUnion { Keyboard = new Native.KeyboardInput { VirtualKey = 0x0D, Flags = 0x0002 } } },
  };
  var sent = Native.SendInput(2, inputs, Marshal.SizeOf<Native.Input>());
  return new Response(sent == 2, sent == 2 ? "Enter was sent to the focused browser address bar; navigation still requires verification." : "Windows rejected the browser Enter key sequence.");
}
static bool LooksSensitive(AutomationElement target) {
  try {
    if (target.Current.IsPassword) return true;
    var label = $"{target.Current.Name} {target.Current.AutomationId}";
    return new[] { "password", "passcode", "credential", "secret", "token", "api key", "pin" }.Any(word => label.Contains(word, StringComparison.OrdinalIgnoreCase));
  } catch (ElementNotAvailableException) { return true; }
}
static Response Scroll(AutomationElement target, Request request) {
  if (!target.TryGetCurrentPattern(ScrollPattern.Pattern, out var pattern) || pattern is not ScrollPattern scroll) return new Response(false, "The requested control is not scrollable.");
  var beforeHorizontal = scroll.Current.HorizontalScrollPercent;
  var beforeVertical = scroll.Current.VerticalScrollPercent;
  var amount = request.Amount == "large" ? ScrollAmount.LargeIncrement : ScrollAmount.SmallIncrement;
  var horizontal = ScrollAmount.NoAmount;
  var vertical = ScrollAmount.NoAmount;
  switch (request.Direction ?? "down") {
    case "up": vertical = request.Amount == "large" ? ScrollAmount.LargeDecrement : ScrollAmount.SmallDecrement; break;
    case "left": horizontal = request.Amount == "large" ? ScrollAmount.LargeDecrement : ScrollAmount.SmallDecrement; break;
    case "right": horizontal = amount; break;
    default: vertical = amount; break;
  }
  scroll.Scroll(horizontal, vertical);
  var changed = beforeHorizontal != scroll.Current.HorizontalScrollPercent || beforeVertical != scroll.Current.VerticalScrollPercent;
  return new Response(changed, changed ? "Scroll position verified." : "Scroll did not change; the control may already be at its limit.", new { horizontal = scroll.Current.HorizontalScrollPercent, vertical = scroll.Current.VerticalScrollPercent });
}
static Response PhysicalScroll(IntPtr handle, AutomationElement target, Request request) {
  if (!target.TryGetCurrentPattern(ScrollPattern.Pattern, out var pattern) || pattern is not ScrollPattern scroll) return new Response(false, "The observed target does not expose a scroll position for independent verification.");
  if (!CanAct(target, out var reason)) return new Response(false, reason ?? "The observed scroll target is not visible and enabled.");
  if (!TryCenter(handle, target.Current.BoundingRectangle, out var x, out var y)) return new Response(false, "The current scroll target bounds are not a safe pointer location.");
  var beforeHorizontal = scroll.Current.HorizontalScrollPercent;
  var beforeVertical = scroll.Current.VerticalScrollPercent;
  if (!Native.SetCursorPos(x, y)) return new Response(false, "Windows rejected pointer movement to the observed scroll target.");
  var direction = request.Direction ?? "down";
  var amount = request.Amount == "large" ? 360 : 120;
  var delta = direction == "up" || direction == "left" ? amount : -amount;
  var wheelFlag = direction == "left" || direction == "right" ? 0x1000u : 0x0800u;
  var wheel = new Native.Input { Type = 0, Union = new Native.InputUnion { Mouse = new Native.MouseInput { MouseData = unchecked((uint)delta), Flags = wheelFlag } } };
  if (Native.SendInput(1, [wheel], Marshal.SizeOf<Native.Input>()) != 1) return new Response(false, "Windows rejected the physical mouse-wheel input.");
  Thread.Sleep(180);
  var afterHorizontal = scroll.Current.HorizontalScrollPercent;
  var afterVertical = scroll.Current.VerticalScrollPercent;
  var changed = beforeHorizontal != afterHorizontal || beforeVertical != afterVertical;
  return new Response(changed, changed ? "Cursor Mode moved the pointer to the observed target, sent a mouse-wheel action, and verified the scroll position changed." : "Mouse-wheel input ran, but the observed scroll position did not change.", new { beforeHorizontal, beforeVertical, afterHorizontal, afterVertical, method = "physical-mouse-wheel" });
}
static Response SelectTab(AutomationElement target) {
  if (target.Current.ControlType != ControlType.TabItem) return new Response(false, "Only TabItem controls may be selected through this operation.");
  if (!target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var pattern) || pattern is not SelectionItemPattern item) return new Response(false, "The requested tab is not selectable.");
  item.Select();
  var selected = item.Current.IsSelected;
  return new Response(selected, selected ? "Tab selection verified." : "The requested tab was not selected.", new { target = Describe(target), selected });
}
static Response CloseTab(IntPtr handle, AutomationElement root, AutomationElement target, bool physical) {
  if (target.Current.ControlType != ControlType.TabItem) return new Response(false, "Only a uniquely selected tab may be closed.");
  var before = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem)).Count;
  var children = target.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
  var close = children.Cast<AutomationElement>().Where(item => item.Current.Name.StartsWith("Close", StringComparison.OrdinalIgnoreCase)).Take(2).ToArray();
  if (close.Length != 1) return new Response(false, "The selected tab has no unique accessible Close button.");
  if (!CanAct(close[0], out var error)) return new Response(false, error ?? "The selected tab cannot be acted on.");
  if (physical) {
    var rectangle = close[0].Current.BoundingRectangle;
    if (!ActivateWindow(handle) || !TryCenter(handle, rectangle, out var x, out var y)
      || !Native.SetCursorPos(x, y)
      || !SendMouse(0x0002)
      || !SendMouse(0x0004)) return new Response(false, "Cursor Mode could not physically click the freshly observed tab Close control.");
  } else {
    if (!close[0].TryGetCurrentPattern(InvokePattern.Pattern, out var pattern) || pattern is not InvokePattern invoke) return new Response(false, "The selected tab cannot be closed through its accessibility pattern.");
    invoke.Invoke();
  }
  var after = before;
  for (var i = 0; i < 15; i++) {
    Thread.Sleep(100);
    after = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem)).Count;
    if (after < before) break;
  }
  return new Response(after < before, after < before ? physical ? "The tab Close control was physically clicked and the tab count decreased." : "Tab close verified." : "The tab count did not decrease; closure was not verified.", new { before, after, method = physical ? "physical-pointer" : "uia-invoke" });
}
static bool HasWindowState(IntPtr handle, string? requested) => requested switch {
  "minimize" => Native.IsIconic(handle),
  "maximize" => Native.IsZoomed(handle),
  "normal" => !Native.IsIconic(handle) && !Native.IsZoomed(handle),
  _ => false,
};
static Response PhysicalWindowState(IntPtr handle, AutomationElement? target, string? requested, double? requestedX, double? requestedY) {
  if (requested is not ("minimize" or "maximize" or "normal")) return new Response(false, "The requested window state is invalid.");
  if (target is not null && target.Current.ControlType == ControlType.Button)
    return PhysicalWindowButtonState(handle, target, requested, requestedX, requestedY);
  var alreadyDesired = HasWindowState(handle, requested);
  if (alreadyDesired && Native.GetForegroundWindow() == handle) return new Response(true, "The requested visible window state is already present and verified.", new { state = requested, method = "observed-existing-state" });
  if (!Native.IsWindowVisible(handle) || !Native.GetWindowRect(handle, out var rectangle) || rectangle.Right <= rectangle.Left || rectangle.Bottom <= rectangle.Top)
    return new Response(false, "Cursor Mode cannot reach the requested window because it is not currently visible.");
  if (Native.IsIconic(handle)) return new Response(false, "Cursor Mode cannot contact a minimized window caption; the visible taskbar restore target was not identified.");
  var hasRequestedPoint = requestedX.HasValue || requestedY.HasValue;
  if (hasRequestedPoint && (!requestedX.HasValue || !requestedY.HasValue || !double.IsFinite(requestedX.Value) || !double.IsFinite(requestedY.Value)
      || requestedX.Value < rectangle.Left || requestedX.Value >= rectangle.Right || requestedY.Value < rectangle.Top || requestedY.Value >= rectangle.Bottom))
    return new Response(false, "The synchronized Observer contact point is outside the current visible window.");
  var clickX = hasRequestedPoint ? (int)Math.Round(requestedX!.Value) : rectangle.Left + (rectangle.Right - rectangle.Left) / 2;
  var clickY = hasRequestedPoint ? (int)Math.Round(requestedY!.Value) : rectangle.Top + 5;
  if (!Native.SetCursorPos(clickX, clickY) || !SendMouse(0x0002) || !SendMouse(0x0004)) return new Response(false, "Cursor Mode could not physically contact the visible window caption area.");
  Thread.Sleep(100);
  if (Native.GetForegroundWindow() != handle) {
    var foreground = Native.GetForegroundWindow();
    return new Response(false, $"The visible caption click did not foreground the selected window; Windows reports {JsonSerializer.Serialize(Window(foreground))} as foreground.");
  }
  if (alreadyDesired) return new Response(true, "Cursor Mode physically clicked the observed window caption and verified the requested state.", new { state = requested, method = "physical-caption-click" });
  if (requested is "maximize" or "normal") {
    // Windows caption double-click is the visible native action for maximize
    // and restore. The first click above foregrounded the selected window;
    // this second click shares the exact Observer contact point.
    Thread.Sleep(100);
    if (!SendMouse(0x0002) || !SendMouse(0x0004)) return new Response(false, "Windows rejected the second synchronized caption click.");
    var captionDeadline = DateTime.UtcNow.AddSeconds(2);
    while (DateTime.UtcNow < captionDeadline) {
      if (HasWindowState(handle, requested)) return new Response(true, "Cursor Mode double-clicked the observed window caption and independently verified the requested state.", new { state = requested, method = "physical-caption-double-click" });
      Thread.Sleep(80);
    }
    return new Response(false, "The synchronized caption double-click ran, but the requested window state was not independently observed.");
  }
  var terminal = requested switch { "minimize" => (ushort)0x4E, "maximize" => (ushort)0x58, "normal" => (ushort)0x52, _ => throw new InvalidOperationException("Invalid window state.") };
  var systemMenu = new[] { KeyInput(0x12, false), KeyInput(0x20, false), KeyInput(0x20, true), KeyInput(0x12, true) };
  if (Native.SendInput((uint)systemMenu.Length, systemMenu, Marshal.SizeOf<Native.Input>()) != systemMenu.Length) return new Response(false, "Windows rejected the visible system-menu keyboard sequence.");
  Thread.Sleep(80);
  var choice = new[] { KeyInput(terminal, false), KeyInput(terminal, true) };
  if (Native.SendInput((uint)choice.Length, choice, Marshal.SizeOf<Native.Input>()) != choice.Length) return new Response(false, "Windows rejected the visible window-state keyboard command.");
  var deadline = DateTime.UtcNow.AddSeconds(2);
  while (DateTime.UtcNow < deadline) {
    if (HasWindowState(handle, requested)) return new Response(true, "Cursor Mode physically contacted the window caption, sent the system-menu keyboard command, and verified the requested state.", new { state = requested, method = "physical-caption-and-keyboard" });
    Thread.Sleep(80);
  }
  return new Response(false, "The visible system-menu keyboard action ran, but the requested window state was not independently observed.");
}
static Response PhysicalWindowButtonState(IntPtr handle, AutomationElement target, string requested, double? requestedX, double? requestedY) {
  var prefix = requested switch { "maximize" => "maximize", "normal" => "restore", "minimize" => "minimize", _ => string.Empty };
  var buttonLabel = target.Current.Name;
  var bounds = target.Current.BoundingRectangle;
  if (string.IsNullOrEmpty(prefix) || !buttonLabel.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return new Response(false, "The freshly observed caption button does not match the requested window state.");
  if (!Native.IsWindowVisible(handle) || target.Current.IsOffscreen || !target.Current.IsEnabled || !FiniteBounds(bounds) || bounds.Width <= 0 || bounds.Height <= 0)
    return new Response(false, "The freshly observed caption button is no longer visible and enabled.");
  var hasRequestedPoint = requestedX.HasValue || requestedY.HasValue;
  if (hasRequestedPoint && (!requestedX.HasValue || !requestedY.HasValue || !double.IsFinite(requestedX.Value) || !double.IsFinite(requestedY.Value)
      || requestedX.Value < bounds.Left || requestedX.Value >= bounds.Right || requestedY.Value < bounds.Top || requestedY.Value >= bounds.Bottom))
    return new Response(false, "The synchronized Observer contact point is outside the observed caption button.");
  var clickX = hasRequestedPoint ? (int)Math.Round(requestedX!.Value) : (int)Math.Round(bounds.Left + bounds.Width / 2);
  var clickY = hasRequestedPoint ? (int)Math.Round(requestedY!.Value) : (int)Math.Round(bounds.Top + bounds.Height / 2);
  if (!Native.SetCursorPos(clickX, clickY) || !SendMouse(0x0002) || !SendMouse(0x0004)) return new Response(false, "Cursor Mode could not physically click the freshly observed caption button.");
  Thread.Sleep(100);
  if (requested != "minimize" && Native.GetForegroundWindow() != handle) return new Response(false, "The caption button was physically clicked, but Windows did not foreground the observed application window.");
  var deadline = DateTime.UtcNow.AddSeconds(2);
  while (DateTime.UtcNow < deadline) {
    if (HasWindowState(handle, requested)) return new Response(true, $"Cursor Mode physically clicked the observed {buttonLabel} button and independently verified the requested state.", new { state = requested, method = "physical-caption-button" });
    Thread.Sleep(80);
  }
  return new Response(false, "The physical caption-button click ran, but the requested window state was not independently observed.");
}
static Response SetWindowState(IntPtr handle, string? requested) {
  var command = requested switch {
    "minimize" => 6,
    "maximize" => 3,
    "normal" => 9,
    _ => 0,
  };
  if (command == 0 || !Native.IsWindow(handle) || !Native.IsWindowVisible(handle)) return new Response(false, "The selected native window is no longer visible.");
  _ = Native.ShowWindow(handle, command);
  if (requested == "normal") _ = ActivateWindow(handle);
  var deadline = DateTime.UtcNow.AddSeconds(2);
  while (DateTime.UtcNow < deadline) {
    if (HasWindowState(handle, requested)) return new Response(true, "The native window state was independently verified.", new { state = requested, method = "native-window-state" });
    Thread.Sleep(80);
  }
  return new Response(false, "Windows did not apply the requested native window state.", new { state = requested });
}
static Response Verify(AutomationElement root, Verification verification, string success) {
  if (!ValidTarget(verification.Target)) return new Response(false, "Verification requires a valid control selector.");
  var target = FindTarget(root, verification.Target!, out var error);
  if (target is null) return new Response(false, error ?? "Verification target was not found.");
  try {
    if (target.Current.IsOffscreen || !FiniteBounds(target.Current.BoundingRectangle)) return new Response(false, "The requested postcondition was not observed on a visible control.");
    if (verification.Name is not null && target.Current.Name != verification.Name) return new Response(false, "The requested postcondition was not observed.");
    if (verification.Value is not null) {
      if (!target.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern) || pattern is not ValuePattern value || value.Current.Value != verification.Value) return new Response(false, "The requested postcondition was not observed.");
    }
    if (verification.Selected is not null) {
      if (!target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var selectedPattern) || selectedPattern is not SelectionItemPattern selected || selected.Current.IsSelected != verification.Selected.Value) return new Response(false, "The requested postcondition was not observed.");
    }
    return new Response(true, success, new { target = Describe(target), verified = "postcondition" });
  } catch (ElementNotAvailableException) { return new Response(false, "Verification target was no longer available."); }
}
static Element Describe(AutomationElement item) {
  var bounds = item.Current.BoundingRectangle;
  return new Element(item.Current.Name, item.Current.AutomationId, item.Current.ControlType.ProgrammaticName, SafeBounds(bounds), item.Current.IsEnabled, !item.Current.IsOffscreen && FiniteBounds(bounds), item.GetCurrentPropertyValue(AutomationElement.IsScrollPatternAvailableProperty) is true, item.GetCurrentPropertyValue(AutomationElement.IsInvokePatternAvailableProperty) is true);
}
static bool FiniteBounds(System.Windows.Rect bounds) =>
  !bounds.IsEmpty && double.IsFinite(bounds.X) && double.IsFinite(bounds.Y) && double.IsFinite(bounds.Width) && double.IsFinite(bounds.Height)
  && bounds.Width > 0 && bounds.Height > 0;
static Rect SafeBounds(System.Windows.Rect bounds) => FiniteBounds(bounds)
  ? new Rect(bounds.X, bounds.Y, bounds.Width, bounds.Height)
  : new Rect(0, 0, 0, 0);
static void Write(Response response) => Console.Out.Write(JsonSerializer.Serialize(response));
}
}
