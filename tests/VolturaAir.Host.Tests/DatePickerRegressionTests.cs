using System.Globalization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using VolturaAir.Host.Ui;

namespace VolturaAir.Host.Tests;

public sealed partial class HostUiLayoutTests
{
    [Fact]
    public void GregorianCalendarGridDisplaysConsistentYearUnderThaiLocale()
    {
        var culture = CultureInfo.GetCultureInfo("th-TH");
        var date = new DateTime(2026, 7, 13);

        var displayCulture = HostCalendar.DateDisplayCulture(culture);

        Assert.IsAssignableFrom<GregorianCalendar>(displayCulture.DateTimeFormat.Calendar);
        Assert.Equal("2026", date.ToString("yyyy", displayCulture));
        Assert.Equal("2569", date.ToString("yyyy", culture));
    }

    [Fact]
    public void RangePickerHandlesLastCalendarMonthWithoutOverflow()
    {
        RunOnStaThread(() =>
        {
            var range = new ModernDateRangePicker(DateTime.MaxValue, DateTime.MaxValue);
            var root = Assert.IsType<Grid>(range.Content);
            var trigger = Assert.IsType<Button>(root.Children[0]);

            trigger.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));

            var popup = Assert.IsType<Popup>(root.Children[1]);
            var chrome = Assert.IsType<Border>(popup.Child);
            var panel = Assert.IsType<SpacingStackPanel>(chrome.Child);
            var navigation = Assert.IsType<Grid>(panel.Children[2]);
            var next = navigation.Children.OfType<Button>().Single(button => AutomationProperties.GetName(button) == "Next month");
            Assert.False(next.IsEnabled);
            Assert.Equal(DateTime.MaxValue.Date, range.SelectedEndDate);
        });
    }

    [Fact]
    public void EquivalentDateRangeDoesNotTriggerUnnecessaryRefresh()
    {
        RunOnStaThread(() =>
        {
            var date = new DateTime(2026, 7, 13);
            var range = new ModernDateRangePicker(date, date.AddDays(1));
            var changes = 0;
            range.DateRangeChanged += (_, _) => changes++;

            range.SetRange(date.AddDays(1), date);

            Assert.Equal(0, changes);
        });
    }
}
