using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Threading;
using VolturaAir.Host.Features.Diagnostics;
using VolturaAir.Host.Ui;

namespace VolturaAir.Host.Tests;

public sealed partial class HostUiLayoutTests
{
    [Fact]
    public void ClipboardContentionShowsErrorToastWithoutThrowing()
    {
        RunOnStaThread(() =>
        {
            var resources = new ResourceDictionary();
            foreach (var name in new[] { "Danger", "Surface", "MutedText", "Text", "Border" })
            {
                resources[$"{name}Brush"] = System.Windows.Media.Brushes.Transparent;
            }
            var root = new Grid();
            using var toasts = new HostToastPresenter(root, new HostVisualFactory(resources), static () => "Voltura Air");
            var clipboard = new HostClipboardFeedback(new BusyClipboard(), toasts);

            clipboard.Copy("pairing link", "Copied link");

            var toast = Assert.IsType<HostToastLiveRegion>(Assert.Single(root.Children));
            Assert.Equal("Error", AutomationProperties.GetItemStatus(toast));
            Assert.DoesNotContain("pairing link", AutomationProperties.GetName(toast), StringComparison.Ordinal);
        });
    }

    [Fact]
    public void SelectingCurrentDiagnosticsSectionPreservesTheView()
    {
        RunOnStaThread(() =>
        {
            var logView = new Border();
            var creations = 0;
            var view = new DiagnosticsPageView(() =>
            {
                creations++;
                return logView;
            }, static () => new Border(), static () => new Border());
            var logButton = Assert.IsType<ToggleButton>(view.FindName("ApplicationLogButton"));
            var host = Assert.IsType<ContentControl>(view.FindName("ViewContent"));
            logButton.IsChecked = false;

            logButton.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));

            Assert.True(logButton.IsChecked);
            Assert.Same(logView, host.Content);
            Assert.Equal(1, creations);
        });
    }

    [Fact]
    public void ObsoleteDiagnosticsReadFailureDoesNotRenderOverNewFilter()
    {
        RunOnStaThread(() =>
        {
            var request = 1;
            var failureCount = 0;
            var rendered = 0;
            using var firstReadStarted = new ManualResetEventSlim();
            using var releaseFirstRead = new ManualResetEventSlim();
            using var refresh = new ApplicationLogRefreshSession<int, int>(
                Dispatcher.CurrentDispatcher,
                () => request,
                value =>
                {
                    if (value != 1) return value;
                    firstReadStarted.Set();
                    Assert.True(releaseFirstRead.Wait(TimeSpan.FromSeconds(5)));
                    throw new IOException("Old filter failed.");
                },
                (_, value) => rendered = value,
                _ => failureCount++);

            refresh.RequestRefresh();
            try
            {
                Assert.True(firstReadStarted.Wait(TimeSpan.FromSeconds(5)));
                request = 2;
                refresh.RequestRefresh();
            }
            finally
            {
                releaseFirstRead.Set();
            }

            WaitForWpf(() => rendered == 2, "refreshed Diagnostics view");
            Assert.Equal(0, failureCount);
        });
    }

    private sealed class BusyClipboard : IClipboardTextWriter
    {
        public void WriteText(string text) => throw new ClipboardBusyTestException();
    }

    private sealed class ClipboardBusyTestException() : ExternalException("Clipboard is busy.");
}
