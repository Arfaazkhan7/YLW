using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text;
using System.Threading;
using System.Windows.Automation;

record Target(string? AutomationId, string? Name, string? ControlType);
record Verification(Target? Target, string? Name, string? Value, bool? Selected);
record Request(string? Id, string? Operation, long? Handle, int? MaxElements, Target? Target, string? Text, string? Direction, string? Amount, string? WindowState, Verification? Verification);
record Rect(double X, double Y, double Width, double Height);
record Element(string Name, string AutomationId, string ControlType, Rect Bounds, bool Enabled, bool Visible);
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
  [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [StructLayout(LayoutKind.Sequential)] internal struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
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
  if (!CanAct(target, out var actionError)) { Write(new Response(false, actionError!)); return; }
  if (op == "invoke") { Write(Invoke(root, target, request.Verification)); return; }
  if (op == "set-value") { Write(SetValue(target, request.Text)); return; }
  if (op == "scroll") { Write(Scroll(target, request)); return; }
  if (op == "select-tab") { Write(SelectTab(target)); return; }
  if (op == "window-state") { Write(SetWindowState(target, request.WindowState)); return; }
  Write(new Response(false, "Unsupported native operation."));
} catch (Exception error) { Write(new Response(false, $"Native helper failed: {error.GetBaseException().Message}")); }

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
static IEnumerable<Element> Controls(IntPtr handle, int maximum) {
  var root = AutomationElement.FromHandle(handle); var condition = new PropertyCondition(AutomationElement.IsControlElementProperty, true);
  var all = root.FindAll(TreeScope.Descendants, condition); var values = new List<Element>();
  for (var i = 0; i < Math.Min(all.Count, maximum); i++) { var item = all[i]; var bounds = item.Current.BoundingRectangle; if (bounds.IsEmpty) continue; values.Add(new Element(item.Current.Name, item.Current.AutomationId, item.Current.ControlType.ProgrammaticName, new Rect(bounds.X, bounds.Y, bounds.Width, bounds.Height), item.Current.IsEnabled, !item.Current.IsOffscreen)); }
  return values;
}
static bool ValidRequest(Request request, out string? reason) {
  reason = null;
  var operation = request.Operation?.ToLowerInvariant();
  if (request.Id is null || request.Id.Length is < 1 or > 80 || !request.Id.All(ch => char.IsLetterOrDigit(ch) || ch is '_' or '-')) { reason = "Invalid request identifier."; return false; }
  if (operation is not ("foreground" or "windows" or "controls" or "focus" or "close-window" or "invoke" or "set-value" or "scroll" or "select-tab" or "window-state")) { reason = "Unsupported native operation."; return false; }
  if (operation == "close-window" && request.Handle is not > 0) { reason = "Closing requires an explicit window handle."; return false; }
  if (request.Handle is <= 0) { reason = "Invalid window handle."; return false; }
  if (request.MaxElements is < 1 or > 200) { reason = "Invalid maximum control count."; return false; }
  if (operation is "invoke" or "set-value" or "select-tab" or "window-state" && !ValidTarget(request.Target)) { reason = "A valid control selector is required."; return false; }
  if (request.Target is not null && !ValidTarget(request.Target)) { reason = "Invalid control selector."; return false; }
  if (operation == "set-value" && (request.Text is null || request.Text.Length > MaxTextLength)) { reason = "Text entry must be between 1 and 2000 characters."; return false; }
  if (operation == "scroll" && request.Direction is not null && request.Direction is not ("up" or "down" or "left" or "right")) { reason = "Invalid scroll direction."; return false; }
  if (operation == "scroll" && request.Amount is not null && request.Amount is not ("small" or "large")) { reason = "Invalid scroll amount."; return false; }
  if (operation == "window-state" && request.WindowState is not ("minimize" or "maximize" or "normal")) { reason = "Invalid window state."; return false; }
  return true;
}
static bool ValidTarget(Target? target) {
  if (target is null) return false;
  var values = new[] { target.AutomationId, target.Name, target.ControlType };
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
