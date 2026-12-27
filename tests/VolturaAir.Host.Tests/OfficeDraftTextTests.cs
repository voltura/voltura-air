using System.Xml.Linq;

namespace VolturaAir.Host.Tests;

public sealed class OfficeDraftTextTests
{
    private static readonly TextDestinationDraft Sample = new("test", DateTime.UnixEpoch, false);

    [Fact]
    public void SpreadsheetPreservesLiteralEscapeSequencesAndUnicode()
    {
        var xml = ParseExcel("A_x0041_ _x005F_ & <B> 😀\t=1+2");
        Assert.EndsWith("A_x005F_x0041_ _x005F_x005F_ & <B> 😀=1+2", xml.Root!.Value, StringComparison.Ordinal);
        Assert.DoesNotContain(xml.Descendants(), element => element.Name.LocalName == "f");
    }

    [Fact]
    public void SpreadsheetEncodesInvalidXmlControlsRatherThanCorruptingTheFile()
    {
        var xml = ParseExcel("A\u000BB\u000CC\u001FD");
        Assert.EndsWith("A_x000B_B_x000C_C_x001F_D", xml.Root!.Value, StringComparison.Ordinal);
    }

    [Fact]
    public void WordSupportsPastedLineAndPageBreaksAndContainsInvalidXmlCharacters()
    {
        var xml = XDocument.Parse(WordDraftDocument.BuildDocument("A\u000BB\u000CC\tD\u001FE 😀", false, Sample));
        XNamespace word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        Assert.Equal(2, xml.Descendants(word + "br").Count());
        Assert.Contains(xml.Descendants(word + "br"), line => (string?)line.Attribute(word + "type") == "page");
        Assert.Single(xml.Descendants(word + "tab"));
        Assert.EndsWith("ABCD\uFFFDE 😀", xml.Root!.Value, StringComparison.Ordinal);
    }

    private static XDocument ParseExcel(string text) =>
        XDocument.Parse(ExcelDraftWorkbook.BuildWorksheet(text, false, Sample));
}
