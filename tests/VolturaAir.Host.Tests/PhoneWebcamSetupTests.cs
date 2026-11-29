using VolturaAir.Host.Features.PhoneWebcam;

namespace VolturaAir.Host.Tests;

public sealed class PhoneWebcamSetupTests
{
    [Theory]
    [InlineData("{\"installed\":true,\"cleanupRequired\":true,\"updateRequired\":false,\"revision\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"}", true, true, false, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")]
    [InlineData("{\"installed\":true,\"cleanupRequired\":true,\"updateRequired\":true,\"revision\":null}", true, true, true, null)]
    [InlineData("{\"installed\":false,\"cleanupRequired\":false,\"updateRequired\":false,\"revision\":null}", false, false, false, null)]
    [InlineData("{\"installed\":false,\"cleanupRequired\":true,\"updateRequired\":false,\"revision\":null}", false, true, false, null)]
    public void StatusAcceptsOnlyTheBoundedStateAndRevision(
        string json,
        bool expectedInstalled,
        bool expectedCleanupRequired,
        bool expectedUpdateRequired,
        string? expectedRevision)
    {
        Assert.True(PhoneWebcamSetup.TryReadStatus(
            json,
            out bool installed,
            out bool cleanupRequired,
            out bool updateRequired,
            out string? revision));
        Assert.Equal(expectedInstalled, installed);
        Assert.Equal(expectedCleanupRequired, cleanupRequired);
        Assert.Equal(expectedUpdateRequired, updateRequired);
        Assert.Equal(expectedRevision, revision);
    }

    [Theory]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("null")]
    [InlineData("[]")]
    [InlineData("\"status\"")]
    [InlineData("{\"installed\":\"true\",\"cleanupRequired\":true,\"updateRequired\":false}")]
    [InlineData("{\"installed\":true}")]
    [InlineData("{\"installed\":true,\"cleanupRequired\":false,\"updateRequired\":false,\"revision\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"}")]
    [InlineData("{\"installed\":false,\"cleanupRequired\":false,\"updateRequired\":true}")]
    [InlineData("{\"installed\":true,\"cleanupRequired\":true,\"updateRequired\":false,\"revision\":\"ABCDEF\"}")]
    [InlineData("{\"installed\":true,\"cleanupRequired\":true,\"updateRequired\":false,\"revision\":7}")]
    [InlineData("{\"installed\":true,\"cleanupRequired\":true,\"updateRequired\":false,\"revision\":\"\\uD800\"}")]
    [InlineData("{\"installed\":false,\"installed\":true,\"cleanupRequired\":true,\"updateRequired\":true}")]
    [InlineData("{\"other\":true}")]
    public void StatusRejectsMalformedOrWrongShapeOutput(string output)
    {
        Assert.False(PhoneWebcamSetup.TryReadStatus(output, out _, out _, out _, out _));
    }

    [Theory]
    [InlineData("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", true)]
    [InlineData("0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF", false)]
    [InlineData("short", false)]
    [InlineData("", false)]
    public void RevisionAcceptsOnlyLowercaseSha256(string output, bool expected)
    {
        Assert.Equal(expected, PhoneWebcamSetup.TryReadRevision(output, out _));
    }

    [Theory]
    [InlineData("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", true)]
    [InlineData("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", false)]
    [InlineData(null, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", false)]
    public void InstalledAndPackagedComponentRevisionsMustMatch(
        string? installedRevision,
        string packagedRevision,
        bool expected)
    {
        Assert.Equal(expected, PhoneWebcamSetup.IsCurrentRevision(installedRevision, packagedRevision));
    }

    [Fact]
    public async Task MissingOptionalHelperKeepsTheFeatureAvailableForMaintenanceGuidance()
    {
        var setup = new PhoneWebcamSetup(Path.Combine(Path.GetTempPath(), $"missing-webcam-{Guid.NewGuid():N}.exe"));

        PhoneWebcamFeatureStatus status = await setup.GetStatusAsync(CancellationToken.None);
        await using PhoneWebcamFeature feature = await PhoneWebcamFeature.CreateAsync(setup);

        Assert.Equal(PhoneWebcamFeatureState.NotInstalled, status.State);
        Assert.Equal(status, feature.Status);
    }

    [Fact]
    public async Task CanceledStatusCheckDoesNotReportAMissingInstallation()
    {
        var setup = new PhoneWebcamSetup(Path.Combine(Path.GetTempPath(), $"missing-webcam-{Guid.NewGuid():N}.exe"));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            setup.GetStatusAsync(new CancellationToken(canceled: true)));
    }

    [Fact]
    public async Task DirectoryInPlaceOfTheHelperIsAnUnverifiedInstallation()
    {
        var setup = new PhoneWebcamSetup(AppContext.BaseDirectory, (_, _, _) =>
            throw new InvalidOperationException("A directory cannot be launched."));

        Assert.Equal(
            PhoneWebcamFeatureState.Unavailable,
            (await setup.GetStatusAsync(CancellationToken.None)).State);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AbsentInstallationDoesNotLaunchThePackagedHelper(bool cleanupRequired)
    {
        string json = cleanupRequired
            ? """{"installed":false,"cleanupRequired":true,"updateRequired":false}"""
            : """{"installed":false,"cleanupRequired":false,"updateRequired":false}""";
        var setup = new PhoneWebcamSetup(Environment.ProcessPath, (_, command, _) =>
        {
            Assert.Equal("status", command);
            return Task.FromResult(new PhoneWebcamSetup.ProcessResult(1, json));
        });

        Assert.Equal(
            cleanupRequired ? PhoneWebcamFeatureState.NeedsCleanup : PhoneWebcamFeatureState.NotInstalled,
            (await setup.GetStatusAsync(CancellationToken.None)).State);
    }

    [Theory]
    [InlineData(1, 0)]
    [InlineData(0, 1)]
    public async Task FailedHelperCannotReportAReadyInstallation(int statusExit, int revisionExit)
    {
        string revision = new('a', 64);
        string status = $$"""{"installed":true,"cleanupRequired":true,"updateRequired":false,"revision":"{{revision}}"}""";
        var setup = new PhoneWebcamSetup(Environment.ProcessPath, (_, command, _) => Task.FromResult(
            command == "status"
                ? new PhoneWebcamSetup.ProcessResult(statusExit, status)
                : new PhoneWebcamSetup.ProcessResult(revisionExit, revision)));

        Assert.False((await setup.GetStatusAsync(CancellationToken.None)).IsInstalled);
    }

    [Theory]
    [InlineData('a', true)]
    [InlineData('b', false)]
    public async Task InstalledStatusComparesTheProtectedAndPackagedRevisions(char packagedDigit, bool current)
    {
        string installedRevision = new('a', 64);
        string status = $$"""{"installed":true,"cleanupRequired":true,"updateRequired":false,"revision":"{{installedRevision}}"}""";
        var setup = new PhoneWebcamSetup(Environment.ProcessPath, (_, command, _) => Task.FromResult(
            new PhoneWebcamSetup.ProcessResult(0, command == "status" ? status : new string(packagedDigit, 64))));

        Assert.Equal(
            current ? PhoneWebcamFeatureState.Installed : PhoneWebcamFeatureState.UpdateRequired,
            (await setup.GetStatusAsync(CancellationToken.None)).State);
    }

    [Fact]
    public async Task SetupOutputReaderRejectsOversizedOutputAndHonorsCancellation()
    {
        using var valid = new StringReader("valid");
        Assert.Equal("valid", await PhoneWebcamSetup.ReadHelperOutputAsync(valid, CancellationToken.None));
        using var oversized = new StringReader(new string('x', 4097));
        await Assert.ThrowsAsync<InvalidDataException>(() =>
            PhoneWebcamSetup.ReadHelperOutputAsync(oversized, CancellationToken.None));
        using var canceled = new StringReader("never read");
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            PhoneWebcamSetup.ReadHelperOutputAsync(canceled, new CancellationToken(canceled: true)));
    }
}
