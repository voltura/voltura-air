using WpfToggleButton = System.Windows.Controls.Primitives.ToggleButton;
using WpfUserControl = System.Windows.Controls.UserControl;

namespace VolturaAir.Host.Features.Diagnostics;

public partial class DiagnosticsPageView : WpfUserControl
{
    internal DiagnosticsPageView(
        Func<System.Windows.UIElement> showApplicationLog,
        Func<System.Windows.UIElement> showSystemDetails,
        Func<System.Windows.UIElement> showUsageStatistics)
    {
        InitializeComponent();
        var segments = new (WpfToggleButton Button, Func<System.Windows.UIElement> CreateView)[]
        {
            (ApplicationLogButton, showApplicationLog),
            (SystemDetailsButton, showSystemDetails),
            (UsageStatisticsButton, showUsageStatistics)
        };
        var active = ApplicationLogButton;
        ViewContent.Content = showApplicationLog();

        foreach (var (button, createView) in segments)
        {
            button.Click += (_, _) =>
            {
                button.IsChecked = true;
                if (!ReferenceEquals(active, button))
                {
                    var view = createView();
                    active.IsChecked = false;
                    active = button;
                    ViewContent.Content = view;
                }
            };
        }
    }
}
