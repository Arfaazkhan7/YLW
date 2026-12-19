using System;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;

namespace YlwUiAutomationTest;

public static class Program {
  [STAThread]
  public static void Main() {
    var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
    app.Run(new AutomationTestWindow());
  }
}

public sealed class AutomationTestWindow : Window {
  private readonly TextBlock status;

  public AutomationTestWindow() {
    Title = "YLW UI Automation Test";
    Width = 480;
    Height = 560;
    WindowStartupLocation = WindowStartupLocation.CenterScreen;
    AutomationProperties.SetAutomationId(this, "ylw-uia-test-window");

    var panel = new StackPanel { Margin = new Thickness(18) };
    status = new TextBlock { Text = "Ready", Margin = new Thickness(0, 0, 0, 10) };
    AutomationProperties.SetAutomationId(status, "status");
    AutomationProperties.SetName(status, "Ready");
    panel.Children.Add(status);

    var invoke = new Button { Content = "Invoke test action", Margin = new Thickness(0, 0, 0, 10), MinHeight = 28 };
    AutomationProperties.SetAutomationId(invoke, "invoke");
    AutomationProperties.SetName(invoke, "Invoke test action");
    invoke.Click += (_, _) => SetStatus("Invoked");
    panel.Children.Add(invoke);

    var editor = new TextBox { Text = "initial", Margin = new Thickness(0, 0, 0, 10), MinHeight = 26 };
    AutomationProperties.SetAutomationId(editor, "editor");
    AutomationProperties.SetName(editor, "Test editor");
    panel.Children.Add(editor);

    var password = new PasswordBox { Margin = new Thickness(0, 0, 0, 10), MinHeight = 26 };
    AutomationProperties.SetAutomationId(password, "password-editor");
    AutomationProperties.SetName(password, "Password test field");
    panel.Children.Add(password);

    var tabs = new TabControl { Height = 110, Margin = new Thickness(0, 0, 0, 10) };
    var alpha = new TabItem { Header = "Alpha", Content = new TextBlock { Text = "Alpha content", Margin = new Thickness(8) } };
    AutomationProperties.SetAutomationId(alpha, "tab-alpha");
    AutomationProperties.SetName(alpha, "Alpha");
    var beta = new TabItem { Header = "Beta", Content = new TextBlock { Text = "Beta content", Margin = new Thickness(8) } };
    AutomationProperties.SetAutomationId(beta, "tab-beta");
    AutomationProperties.SetName(beta, "Beta");
    tabs.Items.Add(alpha);
    tabs.Items.Add(beta);
    panel.Children.Add(tabs);

    var scroll = new ScrollViewer { Height = 250, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    AutomationProperties.SetAutomationId(scroll, "scroll-host");
    AutomationProperties.SetName(scroll, "Scrollable test content");
    var entries = new StackPanel();
    for (var i = 1; i <= 60; i++) entries.Children.Add(new TextBlock { Text = $"Scroll item {i}", Margin = new Thickness(4) });
    scroll.Content = entries;
    panel.Children.Add(scroll);
    Content = panel;
  }

  private void SetStatus(string value) {
    status.Text = value;
    AutomationProperties.SetName(status, value);
  }
}
