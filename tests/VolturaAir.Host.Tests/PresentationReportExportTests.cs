using System.IO.Compression;
using System.Text;
using VolturaAir.Host;
using VolturaAir.Host.Features.Presentations;

namespace VolturaAir.Host.Tests;

public sealed class PresentationReportExportTests
{
    [Fact]
    public void TimelineRowsPreserveIntermittentSessionsAndBreaks()
    {
        var report = CreateReport("Presentation");

        var rows = PresentationReportExports.BuildTimelineRows(report).Reverse().ToList();

        Assert.Equal(["Session 1", "Break 1", "Session 2"], rows.Select(row => row.Label));
        Assert.Equal([60d, 30d, 60d], rows.Select(row => row.DurationSeconds));
        Assert.Equal("Slides 1-2", rows[0].Detail);
    }

    [Fact]
    public void HtmlAndEmailExportsEscapeUntrustedReportText()
    {
        var report = CreateReport("<script>alert(1)</script>");
        using var directory = new TemporaryExportDirectory();
        var htmlPath = System.IO.Path.Combine(directory.Path, "report.html");

        PresentationReportExports.Write(htmlPath, [report], PresentationExportFormat.Html);
        var html = File.ReadAllText(htmlPath, Encoding.UTF8);
        var emailHtml = PresentationReportExports.BuildEmailHtml([report]);

        Assert.DoesNotContain("<script>", html, StringComparison.Ordinal);
        Assert.Contains("&lt;script&gt;", html, StringComparison.Ordinal);
        Assert.DoesNotContain("<script>", emailHtml, StringComparison.Ordinal);
        Assert.Contains("&lt;script&gt;", emailHtml, StringComparison.Ordinal);
        Assert.Contains("This email may contain sensitive information. Please handle it accordingly.", emailHtml, StringComparison.Ordinal);
        Assert.Contains("class=\"session\"", html, StringComparison.Ordinal);
        Assert.Contains("class=\"break\"", html, StringComparison.Ordinal);
    }

    [Fact]
    public void CsvAndExcelKeepFormulaLikeTitlesAsText()
    {
        var report = CreateReport("=HYPERLINK(\"https://example.test\")");
        using var directory = new TemporaryExportDirectory();
        var csvPath = System.IO.Path.Combine(directory.Path, "report.csv");
        var excelPath = System.IO.Path.Combine(directory.Path, "report.xlsx");

        PresentationReportExports.Write(csvPath, [report], PresentationExportFormat.Csv);
        PresentationReportExports.Write(excelPath, [report], PresentationExportFormat.Excel);

        var csv = File.ReadAllText(csvPath, Encoding.UTF8);
        Assert.Contains("\"'=HYPERLINK(\"\"https://example.test\"\")\"", csv, StringComparison.Ordinal);
        using var archive = ZipFile.OpenRead(excelPath);
        var worksheet = archive.GetEntry("xl/worksheets/sheet1.xml");
        Assert.NotNull(worksheet);
        using var reader = new StreamReader(worksheet!.Open(), Encoding.UTF8);
        var worksheetXml = reader.ReadToEnd();
        Assert.Contains("t=\"inlineStr\"", worksheetXml, StringComparison.Ordinal);
        Assert.DoesNotContain("<f>", worksheetXml, StringComparison.Ordinal);
        Assert.Contains("=HYPERLINK", worksheetXml, StringComparison.Ordinal);
    }

    [Fact]
    public void PdfAndTextExportsContainReportStructure()
    {
        var report = CreateReport("Physics 101");
        using var directory = new TemporaryExportDirectory();
        var pdfPath = System.IO.Path.Combine(directory.Path, "report.pdf");
        var textPath = System.IO.Path.Combine(directory.Path, "report.txt");

        PresentationReportExports.Write(pdfPath, [report], PresentationExportFormat.Pdf);
        PresentationReportExports.Write(textPath, [report], PresentationExportFormat.Text);

        var pdfHeader = new byte[8];
        using (var stream = File.OpenRead(pdfPath))
        {
            Assert.Equal(pdfHeader.Length, stream.Read(pdfHeader));
        }

        Assert.StartsWith("%PDF-1.4", Encoding.ASCII.GetString(pdfHeader), StringComparison.Ordinal);
        var text = File.ReadAllText(textPath, Encoding.UTF8);
        Assert.Contains("Physics 101", text, StringComparison.Ordinal);
        Assert.Contains("Session 1", text, StringComparison.Ordinal);
        Assert.Contains("Break 1", text, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(nameof(PresentationExportFormat.Excel))]
    [InlineData(nameof(PresentationExportFormat.Pdf))]
    public void OfficeExportsReplaceAnExistingDestination(string formatName)
    {
        var format = Enum.Parse<PresentationExportFormat>(formatName);
        var report = CreateReport("Replacement export");
        using var directory = new TemporaryExportDirectory();
        var path = System.IO.Path.Combine(
            directory.Path,
            "existing" + PresentationReportExports.Extension(format));
        File.WriteAllText(path, "previous export", Encoding.UTF8);

        PresentationReportExports.Write(path, [report], format);

        var header = new byte[4];
        using var stream = File.OpenRead(path);
        Assert.Equal(header.Length, stream.Read(header));
        Assert.Equal(
            format == PresentationExportFormat.Excel ? "PK\u0003\u0004" : "%PDF",
            Encoding.ASCII.GetString(header));
    }

    [Fact]
    public void TerminalBreakDoesNotCreateAnEmptyTrailingSession()
    {
        var report = CreateReport("Terminal break") with { EndedDuringBreak = true };

        var rows = PresentationReportExports.BuildTimelineRows(report).Reverse().ToList();

        Assert.Equal(1, report.SessionCount);
        Assert.Equal(["Session 1", "Break 1"], rows.Select(row => row.Label));
    }

    [Fact]
    public void EmailDraftArtifactsAreAgedAndCapacityBounded()
    {
        using var directory = new TemporaryExportDirectory();
        var now = new DateTime(2026, 7, 23, 12, 0, 0, DateTimeKind.Utc);
        var expired = System.IO.Path.Combine(directory.Path, "expired.eml");
        File.WriteAllText(expired, "expired", Encoding.UTF8);
        File.SetLastWriteTimeUtc(expired, now.AddDays(-8));
        for (var index = 0; index < 99; index++)
        {
            File.WriteAllText(System.IO.Path.Combine(directory.Path, $"{index}.eml"), "active", Encoding.UTF8);
        }

        PresentationReportSharing.PruneDraftArtifacts(directory.Path, now, requiredSlots: 1);

        Assert.False(File.Exists(expired));
        Assert.Throws<IOException>(() =>
            PresentationReportSharing.PruneDraftArtifacts(directory.Path, now, requiredSlots: 2));
    }

    [Fact]
    public async Task EmailDraftCleanupRunsImmediatelyAndIsOwned()
    {
        var cleanupRan = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var cleanup = new PresentationEmailDraftCleanup(
            NullAppLog.Instance,
            () => cleanupRan.TrySetResult(),
            TimeSpan.Zero,
            TimeSpan.FromHours(1));

        await cleanupRan.Task.WaitAsync(TimeSpan.FromSeconds(5));

        Assert.True(cleanupRan.Task.IsCompletedSuccessfully);
    }

    [Fact]
    public void PortableEmailDraftRejectsMissingRequestedAttachment()
    {
        using var directory = new TemporaryExportDirectory();
        var draftPath = System.IO.Path.Combine(directory.Path, "draft.eml");
        var missingPath = System.IO.Path.Combine(directory.Path, "missing.pptx");

        Assert.Throws<FileNotFoundException>(() =>
            PresentationEmailDraft.Write(
                draftPath,
                "Presentation",
                "<p>Statistics</p>",
                [missingPath]));
    }

    [Fact]
    public void EmailStopsBeforeDraftCreationWhenRequestedAttachmentIsMissing()
    {
        using var directory = new TemporaryExportDirectory();
        var missingPath = System.IO.Path.Combine(directory.Path, "missing.pptx");

        var result = PresentationReportSharing.EmailBody(
            [CreateReport("Presentation")],
            [missingPath]);

        Assert.False(result.Succeeded);
        Assert.Contains("no longer available", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void LinkedFileIsCollectedIndependentlyOfPresentationUrl()
    {
        using var directory = new TemporaryExportDirectory();
        var presentationPath = System.IO.Path.Combine(directory.Path, "slides.pptx");
        File.WriteAllText(presentationPath, "presentation", Encoding.UTF8);
        var report = CreateReport("Presentation") with
        {
            PresentationFilePath = presentationPath,
            PresentationUrl = "https://example.test/slides"
        };

        var files = PresentationsPageView.CollectAvailablePresentationFiles([report]);

        Assert.Equal([presentationPath], files);
    }

    [Fact]
    public void SingleFileAttachmentIsResolvedEvenWhenAUrlIsLinked()
    {
        var report = CreateReport("Presentation") with
        {
            PresentationFilePath = null,
            PresentationUrl = "https://example.test/slides"
        };
        var resolverCalled = false;

        var succeeded = PresentationsPageView.TryResolveRequestedPresentationFiles(
            [report],
            candidate =>
            {
                resolverCalled = true;
                Assert.Same(report, candidate);
                return @"C:\Presentations\Selected.pptx";
            },
            out var files);

        Assert.True(succeeded);
        Assert.True(resolverCalled);
        Assert.Equal([@"C:\Presentations\Selected.pptx"], files);
    }

    [Fact]
    public void ArchiveDateUsesOffsetCapturedWithReport()
    {
        var report = CreateReport("Presentation") with
        {
            StartedAt = new DateTimeOffset(2026, 7, 22, 23, 30, 0, TimeSpan.Zero),
            UtcOffsetMinutes = 120
        };

        var captured = PresentationsPageView.CapturedLocalDateTime(report);

        Assert.Equal(new DateTime(2026, 7, 23, 1, 30, 0), captured.DateTime);
        Assert.Equal(TimeSpan.FromHours(2), captured.Offset);
    }


    [Fact]
    public void SessionWithoutBreaksUsesTheRecordedSlides()
    {
        var report = CreateReport("Sample") with { Breaks = [], Slides = [new(5, 120)] };
        Assert.Equal("Slide 5", Assert.Single(PresentationReportExports.BuildTimelineRows(report)).Detail);
    }

    [Fact]
    public void ArchiveUsesTheRecordedRangeWhenThereIsNoBreak()
    {
        var report = CreateReport("Sample") with { Breaks = [], Slides = [new(5, 120)] };
        Assert.Equal("Slide 5", PresentationsPageView.SessionSlideDetail(report, 0));
    }

    [Fact]
    public void AReportWithoutSlidesDoesNotInventNavigation()
    {
        var report = CreateReport("Sample") with { Breaks = [], Slides = [] };
        Assert.Equal("No slide navigation recorded", Assert.Single(PresentationReportExports.BuildTimelineRows(report)).Detail);
    }

    [Fact]
    public void PowerPointVisitsBelongToTheirSessionsEvenWhenThePresenterGoesBackwards()
    {
        var saved = CreateReport("Sample");
        var report = saved with
        {
            Breaks = [saved.Breaks[0] with { SessionSlideMinimum = null, SessionSlideMaximum = null, SlideNumberAtStart = 11, SlideNumberAtEnd = 11 }],
            Slides = [new(3, 45), new(7, 40), new(11, 35)],
            SlideVisits = [
                new(7, saved.StartedAt, 40, "powerpoint"),
                new(11, saved.StartedAt.AddSeconds(40), 20, "keyboard"),
                new(11, saved.StartedAt.AddSeconds(90), 15, "powerpoint"),
                new(3, saved.StartedAt.AddSeconds(105), 45, "mouse")
            ]
        };
        Assert.True(PresentationStoredReportValidator.IsSafe(report));
        var sessions = PresentationReportExports.BuildTimelineRows(report).Where(row => row.Kind == "Session").Reverse();
        Assert.Equal(["Slides 7-11", "Slides 3-11"], sessions.Select(row => row.Detail));
    }

    [Fact]
    public void LocalSessionResumesFromTheSlideAtBreakEnd()
    {
        var saved = CreateReport("Sample");
        var report = saved with
        {
            Target = "google-slides",
            Breaks = [saved.Breaks[0] with { SessionSlideMinimum = 2, SessionSlideMaximum = 3, SlideNumberAtStart = 3, SlideNumberAtEnd = 1 }]
        };
        var resumed = PresentationReportExports.BuildTimelineRows(report).First();
        Assert.Equal("Slide 1", resumed.Detail);
        Assert.Equal("Slides 1-4", PresentationReportExports.BuildTimelineRows(report with
        {
            Slides = [.. report.Slides, new(4, 1)]
        }).First().Detail);
    }

    [Fact]
    public void TabularTimestampsRetainTheCapturedOffsetAndDate()
    {
        var start = new DateTimeOffset(2026, 8, 1, 23, 58, 0, TimeSpan.Zero);
        var report = CreateReport("Sample") with { StartedAt = start, EndedAt = start.AddSeconds(150), UtcOffsetMinutes = 120, Breaks = [] };
        string[] row = PresentationReportExports.BuildTabularRows([report]).ElementAt(1);
        Assert.Equal("2026-08-02T01:58:00.0000000+02:00", row[4]);
        Assert.Equal("2026-08-02T02:00:30.0000000+02:00", row[5]);
    }

    [Fact]
    public void LegacyGeneratedNamesMatchTheArchiveInExports()
    {
        var report = CreateReport("Presentation — 2026-07-23 08:00 — Presenter phone");
        Assert.Equal("Presentation", PresentationReportNames.DisplayName(report));
        Assert.DoesNotContain(report.Title, PresentationReportExports.BuildText([report]), StringComparison.Ordinal);
        Assert.All(PresentationReportExports.BuildTabularRows([report]).Skip(1), row => Assert.Equal("Presentation", row[1]));
        Assert.DoesNotContain(report.Title, PresentationReportExports.BuildEmailHtml([report]), StringComparison.Ordinal);
    }

    [Fact]
    public void ExcelFilterCoversEveryRow()
    {
        var sample = CreateReport("Sample");
        using var directory = new TemporaryExportDirectory();
        var path = Path.Combine(directory.Path, "report.xlsx");
        PresentationReportExports.Write(path, [sample, sample], PresentationExportFormat.Excel);
        using var archive = ZipFile.OpenRead(path);
        using var xml = archive.GetEntry("xl/worksheets/sheet1.xml")!.Open();
        var sheet = System.Xml.Linq.XDocument.Load(xml);
        var range = sheet.Descendants().Single(element => element.Name.LocalName == "autoFilter");
        Assert.Equal("A1:O9", (string?)range.Attribute("ref"));
    }

    [Fact]
    public void WorksheetEscapesControlCharactersAndKeepsLiteralExcelEscapeText()
    {
        using var directory = new TemporaryExportDirectory();
        var path = Path.Combine(directory.Path, "report.xlsx");
        PresentationReportExports.Write(path, [CreateReport("Literal _x0041_ & <B>\u000b€")], PresentationExportFormat.Excel);
        using var archive = ZipFile.OpenRead(path);
        using var xml = archive.GetEntry("xl/worksheets/sheet1.xml")!.Open();
        Assert.Contains("Literal _x005F_x0041_ & <B>_x000B_€", System.Xml.Linq.XDocument.Load(xml).Root!.Value, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("CON.review.pptx")]
    [InlineData("LPT2 .report")]
    [InlineData("COM¹.xlsx")]
    public void ReservedWindowsNamesStayInvalidWhenAnExtensionIsAdded(string name)
    {
        Assert.False(PresentationReportTitle.TryNormalize(name, "Existing", out _, out _));
        Assert.True(PresentationReportTitle.TryNormalize("Connection.1", "Existing", out _, out _));
    }

    [Fact]
    public void LongPortableEmailSubjectsRoundTripThroughIndependentlyDecodableWords()
    {
        using var directory = new TemporaryExportDirectory();
        var path = Path.Combine(directory.Path, "report.eml");
        string subject = string.Concat(Enumerable.Repeat("Möte – 👩🏾‍💻 ", 12));
        PresentationEmailDraft.Write(path, subject, "<p>Example</p>", []);
        var lines = File.ReadAllLines(path);
        var words = lines.SkipWhile(line => !line.StartsWith("Subject:", StringComparison.Ordinal))
            .TakeWhile(line => line.StartsWith("Subject:", StringComparison.Ordinal) || line.StartsWith(' ')).ToArray();
        var decoded = new StringBuilder();
        var strict = new UTF8Encoding(false, true);
        foreach (var line in words)
        {
            Assert.True(line.Length <= 76);
            var word = line[(line.IndexOf(' ') + 1)..];
            Assert.StartsWith("=?utf-8?B?", word, StringComparison.Ordinal);
            Assert.EndsWith("?=", word, StringComparison.Ordinal);
            decoded.Append(strict.GetString(Convert.FromBase64String(word[10..^2])));
        }
        Assert.Equal(subject, decoded.ToString());
    }

    [Fact]
    public void PortableEmailFoldsLongUnicodeAttachmentNames()
    {
        using var directory = new TemporaryExportDirectory();
        var path = Path.Combine(directory.Path, "report.eml");
        string name = new string('旅', 135) + ".pdf";
        var attachment = Path.Combine(directory.Path, name);
        File.WriteAllBytes(attachment, [1, 2, 3]);
        PresentationEmailDraft.Write(path, "Report", "<p>Example</p>", [attachment]);
        var lines = File.ReadAllLines(path);
        Assert.All(lines, line => Assert.True(line.Length <= 998));
        string assembled = string.Concat(lines.Where(line => line.StartsWith(" filename*", StringComparison.Ordinal))
            .Select(line => line[(line.IndexOf('=') + 1)..].TrimEnd(';')));
        Assert.Equal("UTF-8''" + Uri.EscapeDataString(name), assembled);
    }

    [Fact]
    public void PortablePdfPreservesWesternNamesAndConstrainedHeadings()
    {
        using var directory = new TemporaryExportDirectory();
        var path = Path.Combine(directory.Path, "report.pdf");
        PresentationReportExports.Write(path, [CreateReport("Möte i Åre — €"), CreateReport(new string('W', 60))], PresentationExportFormat.Pdf);
        var pdf = File.ReadAllText(path, Encoding.ASCII);
        Assert.Contains("/WinAnsiEncoding", pdf, StringComparison.Ordinal);
        Assert.Contains(@"M\366te i \305re \227 \200", pdf, StringComparison.Ordinal);
        Assert.DoesNotContain("22 Tf 0.06 0.1 0.12 rg 42 742 Td (" + new string('W', 60), pdf, StringComparison.Ordinal);
    }

    private static PresentationReport CreateReport(string title)
    {
        var start = new DateTimeOffset(2026, 7, 23, 8, 0, 0, TimeSpan.FromHours(2));
        return new(
            "report-1",
            "operation-1",
            title,
            "powerpoint",
            "device-key",
            "Presenter phone",
            start,
            start.AddSeconds(150),
            120,
            150,
            120,
            false,
            [
                new(
                    1,
                    60,
                    30,
                    start.AddSeconds(60),
                    start.AddSeconds(90),
                    1,
                    2,
                    2,
                    2)
            ],
            [
                new(1, 30),
                new(2, 40),
                new(3, 50)
            ],
            @"C:\Presentations\Physics 101.pptx",
            "https://example.test/presentation");
    }

    private sealed class TemporaryExportDirectory : IDisposable
    {
        public TemporaryExportDirectory()
        {
            Path = System.IO.Path.Combine(
                System.IO.Path.GetTempPath(),
                "VolturaAir.Tests",
                $"presentation-exports-{Guid.NewGuid():N}");
            Directory.CreateDirectory(Path);
        }

        public string Path { get; }

        public void Dispose()
        {
            if (Directory.Exists(Path))
            {
                Directory.Delete(Path, recursive: true);
            }
        }
    }
}
