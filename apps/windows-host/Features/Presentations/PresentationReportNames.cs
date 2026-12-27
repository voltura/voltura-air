namespace VolturaAir.Host.Features.Presentations;

internal static class PresentationReportNames
{
    public const string DefaultName = "Presentation";

    public static string CreateDefaultName(
        IReadOnlyList<PresentationReport> existingReports,
        string deviceKey)
    {
        var usedNames = existingReports
            .Where(report => string.Equals(report.DeviceKey, deviceKey, StringComparison.Ordinal))
            .Select(DisplayName)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        for (var suffix = 0; suffix <= PresentationReportStore.MaxReportCount; suffix += 1)
        {
            var candidate = suffix == 0 ? DefaultName : $"{DefaultName} ({suffix})";
            if (!usedNames.Contains(candidate))
            {
                return candidate;
            }
        }

        throw new InvalidOperationException("No presentation name is available within the archive limit.");
    }

    public static string CreateInitialName(
        IReadOnlyList<PresentationReport> existingReports,
        string deviceKey,
        string? suggestedTitle)
    {
        var normalized = suggestedTitle?.Trim();
        return normalized is { Length: > 0 and <= 300 }
            ? normalized
            : CreateDefaultName(existingReports, deviceKey);
    }

    public static string DisplayName(PresentationReport report)
    {
        var localStart = report.StartedAt.ToOffset(TimeSpan.FromMinutes(report.UtcOffsetMinutes));
        var generatedWithDash = $"Presentation — {localStart:yyyy-MM-dd HH:mm} — {report.DeviceName}";
        var generatedWithHyphen = $"Presentation - {localStart:yyyy-MM-dd HH:mm} - {report.DeviceName}";
        return string.Equals(report.Title, generatedWithDash, StringComparison.Ordinal) ||
            string.Equals(report.Title, generatedWithHyphen, StringComparison.Ordinal)
            ? DefaultName
            : report.Title;
    }

    internal static string SessionSlideDetail(PresentationReport report, int index, string separator)
    {
        var next = index < report.Breaks.Count ? report.Breaks[index] : null;
        var previous = index > 0 ? report.Breaks[index - 1] : null;
        int? minimum = next?.SessionSlideMinimum;
        int? maximum = next?.SessionSlideMaximum;

        void Include(int number)
        {
            minimum = Math.Min(number, minimum ?? number);
            maximum = Math.Max(number, maximum ?? number);
        }

        if (minimum is null && report.SlideVisits is { Count: > 0 } visits)
        {
            // PowerPoint closes the current visit at break start and opens another on resume.
            foreach (var visit in visits)
            {
                if ((previous is null || visit.EnteredAt >= previous.EndedAt) &&
                    (next is null || visit.EnteredAt < next.StartedAt))
                {
                    Include(visit.SlideNumber);
                }
            }
        }
        else if (minimum is null && next is null)
        {
            // Local reports have aggregate slide totals and break checkpoints only.
            // A previous session's highest slide need not be the resume position.
            if (previous?.SlideNumberAtEnd is { } resumed)
            {
                Include(resumed);
            }
            foreach (var slide in report.Slides)
            {
                if (!report.Breaks.Any(entry =>
                    slide.SlideNumber >= entry.SessionSlideMinimum && slide.SlideNumber <= entry.SessionSlideMaximum))
                {
                    Include(slide.SlideNumber);
                }
            }
        }

        return minimum is null
            ? "No slide navigation recorded"
            : minimum == maximum ? $"Slide {minimum}" : $"Slides {minimum}{separator}{maximum}";
    }

    public static string SuggestedExportBaseName(PresentationReport report)
    {
        var localStart = report.StartedAt.ToOffset(TimeSpan.FromMinutes(report.UtcOffsetMinutes));
        return $"{DisplayName(report)} - {localStart:yyyy-MM-dd HH:mm} - {report.DeviceName}";
    }
}
