using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using VolturaAir.Host.Features.AiAssistant;
using WpfTextBlock = System.Windows.Controls.TextBlock;

namespace VolturaAir.Host.Tests;

public sealed class AiAssistantMarkdownRendererTests
{
    [Fact]
    public void KeepsImagesInertAndOpensLinksOnlyAfterClick()
    {
        RunOnStaThread(() =>
        {
            var urls = new RecordingUrlOpenService();
            FrameworkElement rendered = AiAssistantMarkdownRenderer.Create(
                "![private image](https://example.test/image.png) [Documentation](https://example.test/docs)",
                urls);
            Inline[] inlines = Descendants(rendered)
                .OfType<WpfTextBlock>()
                .SelectMany(text => text.Inlines.Cast<Inline>())
                .ToArray();

            Assert.Contains(inlines.OfType<Run>(), run => run.Text == "Image omitted: private image");
            Hyperlink link = Assert.Single(inlines.OfType<Hyperlink>());
            Assert.Empty(urls.Opened);

            link.RaiseEvent(new RoutedEventArgs(Hyperlink.ClickEvent));

            Assert.Equal(["https://example.test/docs"], urls.Opened);
        });
    }

    [Fact]
    public void DecodesEntitiesWithoutDeletingWordsOrPunctuation()
    {
        RunOnStaThread(() =>
        {
            var root = AiAssistantMarkdownRenderer.Create("Settings &amp; Tools &#x2192; Menu", new RecordingUrlOpenService());
            Assert.Equal("Settings & Tools → Menu", InlineText(Assert.Single(Descendants(root).OfType<WpfTextBlock>())));
        });
    }

    [Fact]
    public void AngleBracketWebAddressesRemainVisibleAndRequireAClick()
    {
        RunOnStaThread(() =>
        {
            var urls = new RecordingUrlOpenService();
            var root = AiAssistantMarkdownRenderer.Create("See <https://example.test/tips> for help.", urls);
            var text = Assert.Single(Descendants(root).OfType<WpfTextBlock>());
            Assert.Equal("See https://example.test/tips for help.", InlineText(text));
            Assert.Empty(urls.Opened);
            var link = Assert.Single(text.Inlines.OfType<Hyperlink>());
            link.RaiseEvent(new RoutedEventArgs(Hyperlink.ClickEvent));
            Assert.Equal(["https://example.test/tips"], urls.Opened);
        });
    }

    [Fact]
    public void NonWebAutolinksStayReadableAsPlainText()
    {
        RunOnStaThread(() =>
        {
            var urls = new RecordingUrlOpenService();
            var root = AiAssistantMarkdownRenderer.Create("Email <team@example.test> or see <ftp://example.test/file>.", urls);
            var text = Assert.Single(Descendants(root).OfType<WpfTextBlock>());
            Assert.Contains("team@example.test", InlineText(text), StringComparison.Ordinal);
            Assert.Contains("ftp://example.test/file", InlineText(text), StringComparison.Ordinal);
            Assert.Empty(text.Inlines.OfType<Hyperlink>());
            Assert.Empty(urls.Opened);
        });
    }

    [Fact]
    public void KeepsFormattedImageDescriptionsWithoutOpeningMedia()
    {
        RunOnStaThread(() =>
        {
            var urls = new RecordingUrlOpenService();
            var root = AiAssistantMarkdownRenderer.Create("![`Esc` and **Enter**](https://example.test/keys.png)", urls);
            var text = Assert.Single(Descendants(root).OfType<WpfTextBlock>());
            Assert.Equal("Image omitted: Esc and Enter", InlineText(text));
            Assert.Empty(text.Inlines.OfType<Hyperlink>());
            Assert.Empty(urls.Opened);
        });
    }

    [Fact]
    public void DeletedInstructionsAreStruckThroughRatherThanEmphasized()
    {
        RunOnStaThread(() =>
        {
            var root = AiAssistantMarkdownRenderer.Create("~~Old step~~ New step", new RecordingUrlOpenService());
            var text = Assert.Single(Descendants(root).OfType<WpfTextBlock>());
            var oldStep = Assert.Single(text.Inlines.OfType<Run>(), run => run.Text == "Old step");
            Assert.Contains(oldStep.TextDecorations, item => item.Location == TextDecorationLocation.Strikethrough);
            Assert.Equal(FontWeights.Normal, oldStep.FontWeight);
        });
    }

    [Fact]
    public void HeadingTextKeepsItsHeadingWeight()
    {
        RunOnStaThread(() =>
        {
            var root = AiAssistantMarkdownRenderer.Create("## Overview", new RecordingUrlOpenService());
            var heading = Assert.Single(Descendants(root).OfType<WpfTextBlock>());
            Assert.Equal(FontWeights.SemiBold, Assert.Single(heading.Inlines.OfType<Run>()).FontWeight);
        });
    }

    [Fact]
    public void PipeTablePreservesRowAndColumnRelationships()
    {
        RunOnStaThread(() =>
        {
            var root = AiAssistantMarkdownRenderer.Create("| Setting | Value |\n|---|---|\n| Camera | Off |\n| Audio | On |", new RecordingUrlOpenService());
            var table = Assert.Single(Descendants(root).OfType<Grid>());
            Assert.Equal(2, table.ColumnDefinitions.Count);
            Assert.Equal(3, table.RowDefinitions.Count);
            var value = Assert.Single(table.Children.Cast<UIElement>(), cell => Grid.GetRow(cell) == 1 && Grid.GetColumn(cell) == 1);
            Assert.Equal("Off", InlineText(Assert.Single(Descendants(value).OfType<WpfTextBlock>())));
        });
    }

    private static string InlineText(WpfTextBlock text) =>
        new TextRange(text.ContentStart, text.ContentEnd).Text;

    private static IEnumerable<DependencyObject> Descendants(DependencyObject root)
    {
        yield return root;
        if (root is not Panel panel) yield break;
        foreach (UIElement child in panel.Children)
        {
            foreach (DependencyObject descendant in Descendants(child)) yield return descendant;
        }
    }

    private static void RunOnStaThread(Action action)
    {
        Exception? failure = null;
        var thread = new Thread(() =>
        {
            try { action(); }
            catch (Exception exception) { failure = exception; }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        if (failure is not null) throw failure;
    }

    private sealed class RecordingUrlOpenService : IUrlOpenService
    {
        internal List<string> Opened { get; } = [];
        public UrlOpenExecutionResult Execute(string value)
        {
            Opened.Add(value);
            return new(true, "accepted", "Open request sent.", value);
        }
    }
}
