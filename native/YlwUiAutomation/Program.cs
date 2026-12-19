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
record Request(string? Id, string? Operation, long? Handle, int? MaxElements, Target? Target, string? Text, string? Direction, string? Amount, string? WindowState, Verification? Verification);
record Rect(double X, double Y, double Width, double Height);
record Element(string Name, string AutomationId, string ControlType, Rect Bounds, bool Enabled, bool Visible);
record UserContext(string ForegroundProcess, uint IdleSeconds);
record Response(bool Ok, string Message, object? Data = null);

static class Native {
  internal delegate bool EnumWindowsCallback(IntPtr handle, IntPtr parameter);
  [DllImport("user32.dll")] internal static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr parameter);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetWindowText(IntPtr handle, StringBuilder text, int maximum);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetWindowTextLength(IntPtr handle);
  [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] internal static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] internal static extern bool IsWindowEnabled(IntPtr hWnd);
  [DllImport("user32.dll")] internal static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] internal static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] internal static extern bool PostMessage(IntPtr handle, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", SetLastError = true)] internal static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] internal static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll", SetLastError = true)] internal static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("kernel32.dll")] internal static extern uint GetTickCount();
  [StructLayout(LayoutKind.Sequential)] internal struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] internal struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)] internal struct Input { public uint Type; public InputUnion Union; }
  [StructLayout(LayoutKind.Explicit, Size = 32)] internal struct InputUnion { [FieldOffset(0)] public KeyboardInput Keyboard; }
  [StructLayout(LayoutKind.Sequential)] internal struct KeyboardInput { public ushort VirtualKey; public ushort Scan; public uint Flags; public uint Time; public UIntPtr ExtraInfo; }
}

public static class Program {
private const int MaxTextLength = 2_000;
private static readonly Dictionary<string, ControlType> ControlTypes = new(StringComparer.OrdinalIgnoreCase) {
  ["button"] = ControlType.Button,
  ["checkbox"] = ControlType.CheckBox,
  ["edit"] = ControlType.Edit,
  ["hyperlink"] = ControlType.Hyperlink,
  ["listitem"] = ControlType.ListItem,
  ["menuitem"] = ControlType.MenuItem,
  ["tabitem"] = ControlType.TabItem,
    ["window"] = ControlType.Window,
};
  [STAThread]
public static void Main() {
try {
  var request = JsonSerializer.Deserialize<Request>(Console.In.ReadToEnd(), new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
      if (request is null) { Write(new Response(false, "Invalid native automation request.")); return; }
      if (!ValidRequest(request, out var reason)) { Write(new Response(false, reason ?? "Invalid native automation request.")); return; }
  var op = request.Operation!.ToLowerInvariant();
  if (op == "diagnostics") { Write(Diagnostics()); return; }
  if (op == "user-context") { Write(ReadUserContext()); return; }
  if (op == "windows") { Write(new Response(true, "Visible top-level windows enumerated.", Windows(Math.Clamp(request.MaxElements ?? 80, 1, 200)))); return; }
  var handle = request.Handle is > 0 ? new IntPtr(request.Handle.Value) : Native.GetForegroundWindow();
  if (handle == IntPtr.Zero || !Native.IsWindow(handle)) { Write(new Response(false, "The target window is no longer available.")); return; }
  if (op == "foreground") { Write(new Response(true, "Foreground window read.", Window(handle))); return; }
  if (op == "controls") { Write(new Response(true, "Accessible controls read.", Controls(handle, Math.Clamp(request.MaxElements ?? 80, 1, 200)))); return; }
  if (op == "focus") { Write(Focus(handle)); return; }
  if (op == "close-window") { Write(CloseWindow(handle)); return; }
  var root = AutomationElement.FromHandle(handle);
  if (op == "scroll" && request.Target is null) { Write(Scroll(root, request)); return; }
  if (request.Target is null) { Write(new Response(false, "This operation requires a structured control target.")); return; }
  var target = FindTarget(root, request.Target, out var targetError);
  if (target is null) { Write(new Response(false, targetError ?? "The requested control was not found.")); return; }
  if (op == "scroll-into-view") { Write(ScrollIntoView(target)); return; }
  if (!CanAct(target, out var actionError)) { Write(new Response(false, actionError!)); return; }
  if (op == "invoke") { Write(Invoke(root, target, request.Verification)); return; }
  if (op == "set-value") { Write(SetValue(target, request.Text)); return; }
  if (op == "read-value") { Write(ReadValue(target)); return; }
  if (op == "press-enter") { Write(PressAddressEnter(handle, target)); return; }
  if (op == "scroll") { Write(Scroll(target, request)); return; }
  if (op == "select-tab") { Write(SelectTab(target)); return; }
  if (op == "close-tab") { Write(CloseTab(root, target)); return; }
  if (op == "window-state") { Write(SetWindowState(target, request.WindowState)); return; }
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
    if (!Native.IsWindowVisible(handle) || Native.GetWindowTextLength(handle) <= 0) return true;
    try {
      var title = new StringBuilder(257);
      Native.GetWindowText(handle, title, title.Capacity);
      if (title.Length == 0) return true;
      Native.GetWindowRect(handle, out var rect);
      if (rect.Right <= rect.Left || rect.Bottom <= rect.Top) return true;
      Native.GetWindowThreadProcessId(handle, out var processId);
      var process = Process.GetProcessById((int)processId);
      results.Add(new { handle = handle.ToInt64(), processId, process = process.ProcessName, title = title.ToString(), bounds = new Rect(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top) });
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
  return new Response(true, "Local foreground process and input inactivity read.", new UserContext(processName, idleSeconds));
}
static IEnumerable<Element> Controls(IntPtr handle, int maximum) {
  var root = AutomationElement.FromHandle(handle); var condition = new PropertyCondition(AutomationElement.IsControlElementProperty, true);
  var all = root.FindAll(TreeScope.Descendants, condition); var values = new List<Element>();
  for (var i = 0; i < Math.Min(all.Count, 5_000) && values.Count < maximum; i++) { var item = all[i]; var bounds = item.Current.BoundingRectangle; if (bounds.IsEmpty) continue; values.Add(new Element(item.Current.Name, item.Current.AutomationId, item.Current.ControlType.ProgrammaticName, new Rect(bounds.X, bounds.Y, bounds.Width, bounds.Height), item.Current.IsEnabled, !item.Current.IsOffscreen)); }
  return values;
}
static bool ValidRequest(Request request, out string? reason) {
  reason = null;
  var operation = request.Operation?.ToLowerInvariant();
  if (request.Id is null || request.Id.Length is < 1 or > 80 || !request.Id.All(ch => char.IsLetterOrDigit(ch) || ch is '_' or '-')) { reason = "Invalid request identifier."; return false; }
  if (operation is not ("diagnostics" or "user-context" or "foreground" or "windows" or "controls" or "focus" or "close-window" or "invoke" or "set-value" or "read-value" or "press-enter" or "scroll" or "scroll-into-view" or "select-tab" or "close-tab" or "window-state")) { reason = "Unsupported native operation."; return false; }
  if (operation == "close-window" && request.Handle is not > 0) { reason = "Closing requires an explicit window handle."; return false; }
  if (operation == "press-enter" && request.Handle is not > 0) { reason = "Address entry requires an explicit window handle."; return false; }
  if (request.Handle is <= 0) { reason = "Invalid window handle."; return false; }
  if (request.MaxElements is < 1 or > 200) { reason = "Invalid maximum control count."; return false; }
  if (operation is "invoke" or "set-value" or "read-value" or "press-enter" or "select-tab" or "close-tab" or "window-state" && !ValidTarget(request.Target)) { reason = "A valid control selector is required."; return false; }
  if (request.Target is not null && !ValidTarget(request.Target)) { reason = "Invalid control selector."; return false; }
  if (operation == "set-value" && (request.Text is null || request.Text.Length > MaxTextLength)) { reason = "Text entry must be between 1 and 2000 characters."; return false; }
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
static Response Focus(IntPtr handle) {
  var requested = Native.SetForegroundWindow(handle);
  var focused = Native.GetForegroundWindow() == handle;
  return new Response(requested && focused, focused ? "Window focus verified." : "Windows did not grant foreground focus.", new { requested, focused });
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
  }).Take(2).ToArray();
  if (candidates.Length == 0) { error = "The requested control was not found in the selected window."; return null; }
  if (candidates.Length > 1) { error = "The requested control selector is ambiguous."; return null; }
  return candidates[0];
}
static bool CanAct(AutomationElement element, out string? error) {
  error = null;
  try {
    if (!element.Current.IsEnabled) { error = "The requested control is disabled."; return false; }
    if (element.Current.IsOffscreen || element.Current.BoundingRectangle.IsEmpty) { error = "The requested control is not visible."; return false; }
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
static Response Invoke(AutomationElement root, AutomationElement target, Verification? verification) {
  if (!target.TryGetCurrentPattern(InvokePattern.Pattern, out var pattern) || pattern is not InvokePattern invoke) return new Response(false, "The requested control cannot be invoked safely.");
  invoke.Invoke();
  if (verification is not null) return Verify(root, verification, "Invocation and requested postcondition verified.");
  return new Response(true, "Invocation pattern completed. No application-specific postcondition was requested.", new { target = Describe(target), verified = "invoke-pattern" });
}
static Response SetValue(AutomationElement target, string? text) {
  if (text is null || text.Length > MaxTextLength) return new Response(false, "Invalid text entry.");
  if (LooksSensitive(target)) return new Response(false, "Text entry into password or credential controls is blocked.");
  if (!target.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern) || pattern is not ValuePattern value || value.Current.IsReadOnly) return new Response(false, "The requested control does not accept editable text.");
  value.SetValue(text);
  var verified = value.Current.Value == text;
  return new Response(verified, verified ? "Text entry verified." : "The application did not retain the requested text.", new { target = Describe(target), verified = "value" });
}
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
static Response SelectTab(AutomationElement target) {
  if (target.Current.ControlType != ControlType.TabItem) return new Response(false, "Only TabItem controls may be selected through this operation.");
  if (!target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var pattern) || pattern is not SelectionItemPattern item) return new Response(false, "The requested tab is not selectable.");
  item.Select();
  var selected = item.Current.IsSelected;
  return new Response(selected, selected ? "Tab selection verified." : "The requested tab was not selected.", new { target = Describe(target), selected });
}
static Response CloseTab(AutomationElement root, AutomationElement target) {
  if (target.Current.ControlType != ControlType.TabItem) return new Response(false, "Only a uniquely selected tab may be closed.");
  var before = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem)).Count;
  var children = target.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
  var close = children.Cast<AutomationElement>().Where(item => item.Current.Name.StartsWith("Close", StringComparison.OrdinalIgnoreCase)).Take(2).ToArray();
  if (close.Length != 1) return new Response(false, "The selected tab has no unique accessible Close button.");
  if (!CanAct(close[0], out var error)) return new Response(false, error ?? "The selected tab cannot be acted on.");
  if (!close[0].TryGetCurrentPattern(InvokePattern.Pattern, out var pattern) || pattern is not InvokePattern invoke) return new Response(false, "The selected tab cannot be closed through its accessibility pattern.");
  invoke.Invoke();
  var after = before;
  for (var i = 0; i < 15; i++) {
    Thread.Sleep(100);
    after = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem)).Count;
    if (after < before) break;
  }
  return new Response(after < before, after < before ? "Tab close verified." : "The tab count did not decrease; closure was not verified.", new { before, after });
}
static Response SetWindowState(AutomationElement target, string? requested) {
  if (!target.TryGetCurrentPattern(WindowPattern.Pattern, out var pattern) || pattern is not WindowPattern window) return new Response(false, "The requested window does not support state changes.");
  var state = requested switch {
    "minimize" => WindowVisualState.Minimized,
    "maximize" => WindowVisualState.Maximized,
    "normal" => WindowVisualState.Normal,
    _ => throw new InvalidOperationException("Invalid window state."),
  };
  window.SetWindowVisualState(state);
  var verified = window.Current.WindowVisualState == state;
  return new Response(verified, verified ? "Window state verified." : "Windows did not apply the requested window state.", new { state = window.Current.WindowVisualState.ToString() });
}
static Response Verify(AutomationElement root, Verification verification, string success) {
  if (!ValidTarget(verification.Target)) return new Response(false, "Verification requires a valid control selector.");
  var target = FindTarget(root, verification.Target!, out var error);
  if (target is null) return new Response(false, error ?? "Verification target was not found.");
  try {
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
  return new Element(item.Current.Name, item.Current.AutomationId, item.Current.ControlType.ProgrammaticName, new Rect(bounds.X, bounds.Y, bounds.Width, bounds.Height), item.Current.IsEnabled, !item.Current.IsOffscreen);
}
static void Write(Response response) => Console.Out.Write(JsonSerializer.Serialize(response));
}
}
