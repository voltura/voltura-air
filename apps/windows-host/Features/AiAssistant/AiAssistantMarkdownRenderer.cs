using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using Markdig;
using MarkdownTable = Markdig.Extensions.Tables.Table;
using MarkdownTableCell = Markdig.Extensions.Tables.TableCell;
using MarkdownTableRow = Markdig.Extensions.Tables.TableRow;
using Markdig.Syntax;
using Markdig.Syntax.Inlines;
using MarkdownInline = Markdig.Syntax.Inlines.Inline;
using MarkdownBlock = Markdig.Syntax.Block;
using WpfFontStyle = System.Windows.FontStyle;
using WpfFontFamily = System.Windows.Media.FontFamily;
using WpfPanel = System.Windows.Controls.Panel;

namespace VolturaAir.Host.Features.AiAssistant;

internal static class AiAssistantMarkdownRenderer
{
    private static readonly MarkdownPipeline Pipeline = new MarkdownPipelineBuilder()
        .UseEmphasisExtras()
        .UsePipeTables()
        .Build();

    internal static FrameworkElement Create(string markdown, IUrlOpenService urlOpenService)
    {
        var panel = new VolturaAir.Host.Ui.SpacingStackPanel { Spacing = 8 };
        MarkdownDocument document = Markdown.Parse(markdown, Pipeline);
        foreach (MarkdownBlock block in document)
        {
            AddBlock(panel, block, urlOpenService, 0);
        }
        return panel;
    }

    private static void AddBlock(WpfPanel panel, MarkdownBlock block, IUrlOpenService urlOpenService, int listDepth)
    {
        switch (block)
        {
            case ParagraphBlock paragraph:
                panel.Children.Add(CreateTextBlock(paragraph.Inline, urlOpenService));
                break;
            case HeadingBlock heading:
                TextBlock headingText = CreateTextBlock(heading.Inline, urlOpenService, heading: true);
                headingText.FontSize = heading.Level <= 2 ? 18 : 15;
                panel.Children.Add(headingText);
                break;
            case MarkdownTable table:
                panel.Children.Add(CreateTable(table, urlOpenService, listDepth));
                break;
            case ListBlock list:
                int index = int.TryParse(list.OrderedStart, out int orderedStart) ? orderedStart : 1;
                foreach (ListItemBlock item in list.OfType<ListItemBlock>())
                {
                    var row = new Grid { Margin = new Thickness(listDepth * 12, 0, 0, 0) };
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                    var marker = new TextBlock
                    {
                        Text = list.IsOrdered ? $"{index++}." : "•"
                    };
                    marker.SetResourceReference(TextBlock.ForegroundProperty, "TextBrush");
                    row.Children.Add(marker);
                    var content = new VolturaAir.Host.Ui.SpacingStackPanel { Spacing = 6 };
                    Grid.SetColumn(content, 2);
                    row.Children.Add(content);
                    foreach (MarkdownBlock child in item) AddBlock(content, child, urlOpenService, listDepth + 1);
                    panel.Children.Add(row);
                }
                break;
            case FencedCodeBlock fenced:
                panel.Children.Add(CreateCodeBlock(fenced.Lines.ToString()));
                break;
            case CodeBlock code:
                panel.Children.Add(CreateCodeBlock(code.Lines.ToString()));
                break;
            case QuoteBlock quote:
                var quoteBorder = new Border
                {
                    BorderThickness = new Thickness(3, 0, 0, 0),
                    Padding = new Thickness(10, 0, 0, 0)
                };
                quoteBorder.SetResourceReference(Border.BorderBrushProperty, "MutedTextBrush");
                var quotePanel = new VolturaAir.Host.Ui.SpacingStackPanel { Spacing = 6 };
                quoteBorder.Child = quotePanel;
                foreach (MarkdownBlock child in quote) AddBlock(quotePanel, child, urlOpenService, listDepth);
                panel.Children.Add(quoteBorder);
                break;
            case ContainerBlock container when block is not HtmlBlock:
                foreach (MarkdownBlock child in container) AddBlock(panel, child, urlOpenService, listDepth);
                break;
        }
    }

    private static Grid CreateTable(MarkdownTable table, IUrlOpenService urlOpenService, int listDepth)
    {
        var grid = new Grid();
        foreach (var row in table.OfType<MarkdownTableRow>())
        {
            var rowIndex = grid.RowDefinitions.Count;
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            int column = 0;
            foreach (var cell in row.OfType<MarkdownTableCell>())
            {
                if (column == grid.ColumnDefinitions.Count)
                {
                    grid.ColumnDefinitions.Add(new ColumnDefinition());
                }

                var content = new VolturaAir.Host.Ui.SpacingStackPanel { Spacing = 4, Margin = new Thickness(6, 4, 6, 4) };
                Grid.SetRow(content, rowIndex);
                Grid.SetColumn(content, column++);
                foreach (MarkdownBlock child in cell)
                {
                    if (row.IsHeader && child is ParagraphBlock header)
                    {
                        content.Children.Add(CreateTextBlock(header.Inline, urlOpenService, heading: true));
                    }
                    else
                    {
                        AddBlock(content, child, urlOpenService, listDepth);
                    }
                }
                if (row.IsHeader) content.SetResourceReference(WpfPanel.BackgroundProperty, "SurfaceBrush");
                grid.Children.Add(content);
            }
        }
        return grid;
    }

    private static TextBlock CreateTextBlock(ContainerInline? inline, IUrlOpenService urlOpenService, bool heading = false)
    {
        var text = new TextBlock
        {
            TextWrapping = TextWrapping.Wrap,
            FontWeight = heading ? FontWeights.SemiBold : FontWeights.Normal,
            LineHeight = 20
        };
        text.SetResourceReference(TextBlock.ForegroundProperty, "TextBrush");
        if (inline is not null) AddInlines(text.Inlines, inline, urlOpenService, text.FontWeight, FontStyles.Normal);
        return text;
    }

    private static void AddInlines(
        InlineCollection destination,
        ContainerInline container,
        IUrlOpenService urlOpenService,
        FontWeight weight,
        WpfFontStyle style,
        bool deleted = false)
    {
        Run StyledText(string value)
        {
            var run = new Run(value) { FontWeight = weight, FontStyle = style };
            if (deleted) run.TextDecorations = TextDecorations.Strikethrough;
            return run;
        }

        for (MarkdownInline? current = container.FirstChild; current is not null; current = current.NextSibling)
        {
            switch (current)
            {
                case LiteralInline literal:
                    destination.Add(StyledText(literal.Content.ToString()));
                    break;
                case HtmlEntityInline entity:
                    destination.Add(StyledText(entity.Transcoded.ToString()));
                    break;
                case AutolinkInline automatic:
                    var address = StyledText(automatic.Url);
                    if (!automatic.IsEmail && UrlOpenService.TryNormalize(automatic.Url, out _, out _, out _))
                    {
                        var hyperlink = CreateLink(automatic.Url, urlOpenService);
                        hyperlink.Inlines.Add(address);
                        destination.Add(hyperlink);
                    }
                    else
                    {
                        destination.Add(address);
                    }
                    break;
                case CodeInline code:
                    var mono = StyledText(code.Content);
                    mono.FontFamily = new WpfFontFamily("Cascadia Mono, Consolas");
                    destination.Add(mono);
                    break;
                case LineBreakInline:
                    destination.Add(new LineBreak());
                    break;
                case EmphasisInline { DelimiterChar: '~', DelimiterCount: 2 } removed:
                    AddInlines(destination, removed, urlOpenService, weight, style, deleted: true);
                    break;
                case EmphasisInline emphasis:
                    AddInlines(
                        destination,
                        emphasis,
                        urlOpenService,
                        emphasis.DelimiterCount >= 2 ? FontWeights.SemiBold : weight,
                        emphasis.DelimiterCount == 1 ? FontStyles.Italic : style,
                        deleted);
                    break;
                case LinkInline link when link.IsImage:
                    string alt = GetPlainText(link);
                    destination.Add(new Run(string.IsNullOrWhiteSpace(alt) ? "Image omitted" : $"Image omitted: {alt}")
                    {
                        FontStyle = FontStyles.Italic
                    });
                    break;
                case LinkInline link:
                    string? target = link.GetDynamicUrl?.Invoke() ?? link.Url;
                    if (target is not null && UrlOpenService.TryNormalize(target, out _, out _, out _))
                    {
                        var hyperlink = CreateLink(target, urlOpenService);
                        AddInlines(hyperlink.Inlines, link, urlOpenService, weight, style, deleted);
                        destination.Add(hyperlink);
                    }
                    else
                    {
                        AddInlines(destination, link, urlOpenService, weight, style, deleted);
                    }
                    break;
            }
        }
    }

    private static Hyperlink CreateLink(string target, IUrlOpenService urlOpenService)
    {
        var hyperlink = new Hyperlink { Cursor = System.Windows.Input.Cursors.Hand };
        hyperlink.Click += (_, _) => _ = urlOpenService.Execute(target);
        return hyperlink;
    }

    private static string GetPlainText(ContainerInline container)
    {
        var text = new System.Text.StringBuilder();
        for (MarkdownInline? current = container.FirstChild; current is not null; current = current.NextSibling)
        {
            if (current is LiteralInline literal) text.Append(literal.Content);
            else if (current is CodeInline code) text.Append(code.Content);
            else if (current is HtmlEntityInline entity) text.Append(entity.Transcoded);
            else if (current is AutolinkInline automatic) text.Append(automatic.Url);
            else if (current is LineBreakInline) text.Append(' ');
            else if (current is ContainerInline nested) text.Append(GetPlainText(nested));
        }
        return text.ToString();
    }

    private static Border CreateCodeBlock(string code)
    {
        var text = new TextBlock
        {
            Text = code,
            TextWrapping = TextWrapping.Wrap,
            FontFamily = new WpfFontFamily("Cascadia Mono, Consolas")
        };
        text.SetResourceReference(TextBlock.ForegroundProperty, "TextBrush");
        var border = new Border
        {
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(10, 8, 10, 8),
            Child = text
        };
        border.SetResourceReference(Border.BackgroundProperty, "SurfaceBrush");
        return border;
    }
}
