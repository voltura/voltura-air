using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using Button = System.Windows.Controls.Button;
using HorizontalAlignment = System.Windows.HorizontalAlignment;
using Orientation = System.Windows.Controls.Orientation;
using Brush = System.Windows.Media.Brush;

namespace VolturaAir.Host.Ui;

internal sealed class HostVisualFactory(ResourceDictionary resources)
{
    public Brush Brush(string key) => (Brush)resources[key];

    public Style Style(object key) => (Style)resources[key];

    public Border CreateListRowShell(UIElement content)
    {
        return new Border
        {
            Background = Brush("SurfaceBrush"),
            BorderBrush = Brush("BorderBrush"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(14),
            Child = content
        };
    }

    public SettingsCheckBox CreateCheckBox(
        string text,
        bool isChecked,
        double? minimumWidth = null,
        bool fillAvailableWidth = false,
        Action? showInformation = null)
    {
        var checkBox = new SettingsCheckBox
        {
            Label = text,
            IsChecked = isChecked,
            HasInformation = showInformation is not null,
            Foreground = Brush("TextBrush"),
            HorizontalAlignment = fillAvailableWidth ? HorizontalAlignment.Stretch : HorizontalAlignment.Left
        };

        if (minimumWidth is { } width)
        {
            checkBox.MinWidth = width;
        }

        if (showInformation is not null)
        {
            checkBox.InformationRequested += (_, _) => showInformation();
        }

        return checkBox;
    }

    public ToggleButton CreateSegmentButton(string text, bool isChecked)
    {
        return new ToggleButton
        {
            Content = text,
            IsChecked = isChecked,
            Style = Style("SegmentButtonStyle")
        };
    }

    public static SpacingStackPanel CreateSegmentRow(params ToggleButton[] buttons)
    {
        var row = CreateHorizontalStack(UiTokens.SpaceSm);
        foreach (var button in buttons)
        {
            row.Children.Add(button);
        }

        return row;
    }

    public static void WireSegmentGroup(params ToggleButton[] buttons)
    {
        foreach (var button in buttons)
        {
            button.Click += (_, _) =>
            {
                foreach (var candidate in buttons)
                {
                    candidate.IsChecked = ReferenceEquals(candidate, button);
                }
            };
        }
    }

    public static SpacingStackPanel CreateVerticalStack(double spacing)
    {
        return new SpacingStackPanel { Spacing = spacing };
    }

    public static SpacingStackPanel CreateHorizontalStack(double spacing)
    {
        return new SpacingStackPanel
        {
            Orientation = Orientation.Horizontal,
            Spacing = spacing
        };
    }

    public static SpacingWrapPanel CreateWrap(double horizontalSpacing, double verticalSpacing)
    {
        return new SpacingWrapPanel
        {
            HorizontalSpacing = horizontalSpacing,
            VerticalSpacing = verticalSpacing
        };
    }

    public TextBlock CreateMutedText(string text)
    {
        return new TextBlock
        {
            Text = text,
            TextWrapping = TextWrapping.Wrap,
            Foreground = Brush("MutedTextBrush")
        };
    }

    public TextBlock CreateLabel(string text)
    {
        return new TextBlock
        {
            Text = text,
            FontWeight = FontWeights.SemiBold,
            Foreground = Brush("TextBrush")
        };
    }

    public Button CreateButton(string text, RoutedEventHandler handler, bool primary = false, bool danger = false)
    {
        var button = new Button
        {
            Content = text,
            Style = primary
                ? Style("PrimaryButtonStyle")
                : danger
                    ? Style("DangerButtonStyle")
                    : Style(typeof(Button))
        };
        button.Click += handler;
        return button;
    }
}
