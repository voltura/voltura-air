namespace VolturaAir.Host.Tests;

public sealed class FileManagerServiceTests : IAsyncLifetime
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "voltura-air-file-manager-tests", Guid.NewGuid().ToString("N"));

    public ValueTask InitializeAsync()
    {
        Directory.CreateDirectory(_root);
        return ValueTask.CompletedTask;
    }

    public ValueTask DisposeAsync()
    {
        if (Directory.Exists(_root))
        {
            foreach (var path in Directory.EnumerateFileSystemEntries(_root, "*", SearchOption.AllDirectories))
            {
                try { File.SetAttributes(path, FileAttributes.Normal); } catch (IOException) { }
            }
            Directory.Delete(_root, recursive: true);
        }
        return ValueTask.CompletedTask;
    }

    [Fact]
    public async Task CancelledSessionOpenDoesNotCommitAfterBlockedStorageReturns()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        using var locations = new BlockingLocationStore();
        await using var service = new FileManagerService(
            new FakePlatform(),
            left,
            right,
            locations,
            new MemoryJobJournal());
        using var cancellation = new CancellationTokenSource();

        var open = Task.Run(() => service.OpenSession("client-a", cancellation.Token));
        Assert.True(locations.LoadStarted.Wait(TimeSpan.FromSeconds(2)));

        cancellation.Cancel();
        locations.ReleaseLoad.Set();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => open);
        Assert.DoesNotContain("client-a", service.SessionClientIds);
    }

    [Fact]
    public async Task PagesAreBoundedOpaqueExhaustiveAndSortedAcrossBoundaries()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        for (var index = 0; index < 105; index++) Directory.CreateDirectory(Path.Combine(left, $"folder-{index:D3}"));
        for (var index = 0; index < 105; index++) File.WriteAllText(Path.Combine(left, $"file-{index:D3}.txt"), new string('x', index + 1));

        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");

        Assert.Equal(FileManagerProtocol.PageSize, session.Left.Entries.Length);
        Assert.Equal(210, session.Left.TotalCount);
        Assert.All(session.Left.Entries, entry => Assert.Equal("folder", entry.Kind));
        Assert.NotNull(session.Left.Continuation);
        Assert.DoesNotContain(left, session.Left.Continuation!, StringComparison.OrdinalIgnoreCase);

        Assert.True(service.TryGetPage("client-a", session.SessionId, "left", session.Left.Revision, session.Left.Continuation!, out var second, out var code));
        Assert.Equal("accepted", code);
        Assert.NotNull(second);
        Assert.Equal(100, second!.Entries.Length);
        Assert.Equal(5, second.Entries.TakeWhile(entry => entry.Kind == "folder").Count());
        Assert.NotNull(second.Continuation);

        Assert.True(service.TryGetPage("client-a", session.SessionId, "left", second.Revision, second.Continuation!, out var final, out code));
        Assert.Equal(10, final!.Entries.Length);
        Assert.Null(final.Continuation);

        Assert.True(service.TrySort("client-a", session.SessionId, "left", "size", descending: true, out var sorted, out code));
        Assert.Equal("size", sorted!.SortBy);
        Assert.True(sorted.Descending);
        Assert.All(sorted.Entries, entry => Assert.Equal("folder", entry.Kind));
        Assert.True(service.TryGetPage("client-a", session.SessionId, "left", sorted.Revision, sorted.Continuation!, out var sortedSecond, out code));
        Assert.Equal([105L, 104L, 103L], sortedSecond!.Entries.Where(entry => entry.Kind == "file").Take(3).Select(entry => entry.Size));
    }

    [Fact]
    public async Task DirectoryEnumerationStopsAtThePanelBudget()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        for (var index = 0; index < FileManagerProtocol.MaxEnumeratedEntriesPerPanel + 1; index++)
            File.WriteAllText(Path.Combine(left, $"file-{index:D4}.txt"), "x");

        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");

        Assert.Equal(FileManagerProtocol.MaxEnumeratedEntriesPerPanel, session.Left.TotalCount);
    }

    [Fact]
    public async Task ContinuationsAreSingleUseAndOldRevisionsAreRejected()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        for (var index = 0; index < 101; index++) File.WriteAllText(Path.Combine(left, $"file-{index:D3}.txt"), "x");

        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var continuation = session.Left.Continuation!;

        Assert.True(service.TryGetPage("client-a", session.SessionId, "left", session.Left.Revision, continuation, out _, out _));
        Assert.False(service.TryGetPage("client-a", session.SessionId, "left", session.Left.Revision, continuation, out _, out var duplicateCode));
        Assert.Equal("stale-panel", duplicateCode);

        Assert.True(service.TryRefresh("client-a", session.SessionId, "left", out var refreshed, out _));
        Assert.NotEqual(session.Left.Revision, refreshed!.Revision);
        Assert.False(service.TryGetPage("client-a", session.SessionId, "left", session.Left.Revision, continuation, out _, out var staleCode));
        Assert.Equal("stale-panel", staleCode);
    }

    [Fact]
    public async Task SelectAllTargetsTheCompleteRevisionNotOnlyLoadedEntries()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        for (var index = 0; index < 205; index++) File.WriteAllText(Path.Combine(left, $"file-{index:D3}.txt"), "x");
        var platform = new FakePlatform();
        await using var service = CreateService(left, right, out _, platform);
        var session = service.OpenSession("client-a");
        var excluded = session.Left.Entries[2].Id;

        var result = service.SetClipboard("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(true, [], [excluded]), move: false);

        Assert.True(result.Succeeded);
        Assert.Equal(204, platform.ClipboardPaths.Length);
        Assert.DoesNotContain(platform.ClipboardPaths, path => Path.GetFileName(path) == session.Left.Entries[2].Name);
    }

    [Fact]
    public async Task StaleRevisionPerformsNoClipboardAction()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "file.txt"), "x");
        var platform = new FakePlatform();
        await using var service = CreateService(left, right, out _, platform);
        var session = service.OpenSession("client-a");
        Assert.True(service.TryRefresh("client-a", session.SessionId, "left", out _, out _));

        var result = service.SetClipboard("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(true, [], []), move: false);

        Assert.False(result.Succeeded);
        Assert.Equal("stale-panel", result.Code);
        Assert.Empty(platform.ClipboardPaths);
    }

    [Fact]
    public async Task ExternalDirectoryChangeMakesTheCurrentRevisionStaleBeforeAnOperationStarts()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "first.txt"), "x");
        var platform = new FakePlatform();
        await using var service = CreateService(left, right, out _, platform);
        var session = service.OpenSession("client-a");
        File.WriteAllText(Path.Combine(left, "arrived.txt"), "new");

        var result = service.SetClipboard("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(true, [], []), move: false);

        Assert.False(result.Succeeded);
        Assert.Equal("stale-panel", result.Code);
        Assert.Empty(platform.ClipboardPaths);
    }

    [Fact]
    public async Task DirectCopyRejectsAStaleDestinationRevisionBeforeQueueing()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "file.txt"), "content");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        Assert.True(service.TryRefresh("client-a", session.SessionId, "right", out _, out _));

        var result = service.CreateJob(
            "client-a",
            session.SessionId,
            "left",
            session.Left.Revision,
            new FileManagerSelection(false, [source.Id], []),
            "copy",
            "right",
            null,
            session.Right.Revision);

        Assert.False(result.Succeeded);
        Assert.Equal("stale-panel", result.Code);
        Assert.Empty(service.GetJobs("client-a"));
        Assert.False(File.Exists(Path.Combine(right, "file.txt")));
    }

    [Fact]
    public async Task DeleteIsRejectedBeforeQueueingWhenAnyItemCannotBeRecycled()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "keep.txt"), "x");
        File.WriteAllText(Path.Combine(left, "reject.txt"), "x");
        var platform = new FakePlatform { RejectedRecycleName = "reject.txt" };
        await using var service = CreateService(left, right, out _, platform);
        var session = service.OpenSession("client-a");

        var result = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(true, [], []), "delete", null, null, null);

        Assert.False(result.Succeeded);
        Assert.Equal("cannot-recycle", result.Code);
        Assert.Empty(service.GetJobs("client-a"));
        Assert.Empty(platform.RecycledPaths);
    }

    [Fact]
    public async Task LastValidPanelLocationsAreRestoredPerDevice()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var nested = Directory.CreateDirectory(Path.Combine(left, "nested")).FullName;
        var store = new MemoryLocationStore();

        await using (var service = CreateService(left, right, out _, locations: store))
        {
            var session = service.OpenSession("client-a");
            var target = Assert.Single(session.Left.Entries, entry => entry.Name == "nested");
            Assert.True(service.TryNavigate("client-a", session.SessionId, "left", session.Left.Revision, target.Id, out _, out _));
        }

        await using var restoredService = CreateService(right, right, out _, locations: store);
        var restored = restoredService.OpenSession("client-a");
        Assert.Equal(nested, restored.Left.DisplayPath);
    }

    [Fact]
    public async Task ConflictsPauseOnlyTheOriginatingDevicesJobUntilResolved()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "same.txt"), "new");
        File.WriteAllText(Path.Combine(right, "same.txt"), "old");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);

        var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [source.Id], []), "copy", "right", null, session.Right.Revision);
        Assert.True(created.Succeeded);
        var attention = await WaitForJobAsync(service, "client-a", created.Job!.JobId, "needs-attention");

        Assert.Equal("same.txt", attention.ConflictName);
        Assert.Empty(service.GetJobs("client-b"));
        Assert.False(service.ResolveConflict("client-b", created.Job.JobId, "skip", applyToAll: false));
        Assert.True(service.ResolveConflict("client-a", created.Job.JobId, "skip", applyToAll: false));
        await WaitForJobAsync(service, "client-a", created.Job.JobId, "completed");
        Assert.Equal("old", File.ReadAllText(Path.Combine(right, "same.txt")));
    }

    [Theory]
    [InlineData(false, 2)]
    [InlineData(true, 1)]
    public async Task OnlyTheAcceptedConflictChoiceCanApplyToLaterItems(bool skipAll, int expectedPrompts)
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        foreach (var name in new[] { "one.txt", "two.txt" })
        {
            File.WriteAllText(Path.Combine(left, name), "incoming");
            File.WriteAllText(Path.Combine(right, name), "original");
        }
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        int prompts = 0;
        bool duplicateAccepted = false;
        service.JobChanged += (_, client) =>
        {
            var job = service.GetJobs(client).Single();
            if (job.State != "needs-attention") return;
            if (!service.ResolveConflict(client, job.JobId, "skip", skipAll)) return;
            Interlocked.Increment(ref prompts);
            duplicateAccepted |= service.ResolveConflict(client, job.JobId, "replace", applyToAll: true);
        };
        var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision,
            new FileManagerSelection(false, [.. session.Left.Entries.Select(item => item.Id)], []), "copy", "right", null, session.Right.Revision);
        await WaitForJobAsync(service, "client-a", created.Job!.JobId, "completed");
        Assert.Equal("original", File.ReadAllText(Path.Combine(right, "one.txt")));
        Assert.Equal("original", File.ReadAllText(Path.Combine(right, "two.txt")));
        Assert.False(duplicateAccepted);
        Assert.Equal(expectedPrompts, prompts);
    }

    [Fact]
    public async Task RecoveryDeletesRecordedTemporaryFilesAndReportsInterruptedOnlyToOwner()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var temporary = Path.Combine(right, "movie.part");
        File.WriteAllText(temporary, "partial");
        var destination = Path.Combine(right, "existing.txt");
        var backup = Path.Combine(right, "existing.txt.voltura-air-backup");
        File.WriteAllText(backup, "original");
        var journal = new MemoryJobJournal
        {
            Entries = [new FileJobJournalEntry("job-a", "client-a", "copy", [temporary], [new FileJobBackupEntry(destination, backup)])]
        };

        await using var service = new FileManagerService(new FakePlatform(), left, right, new MemoryLocationStore(), journal);

        Assert.False(File.Exists(temporary));
        Assert.Equal("original", File.ReadAllText(destination));
        Assert.False(File.Exists(backup));
        var interrupted = Assert.Single(service.GetJobs("client-a"));
        Assert.Equal("interrupted", interrupted.State);
        Assert.Empty(service.GetJobs("client-b"));
    }

    [Fact]
    public void CrossVolumeCleanupRequiresIdenticalContentAndAuthorization()
    {
        var source = Path.Combine(CreateDirectory("source"), "file.txt");
        var target = Path.Combine(CreateDirectory("target"), "file.txt");
        File.WriteAllText(source, "late");
        File.WriteAllText(target, "copy");
        Assert.Throws<IOException>(() => FileMoveCleanup.RemoveVerifiedCopy(source, target, action => action(), CancellationToken.None));
        Assert.Equal("late", File.ReadAllText(source));
        File.WriteAllText(target, "late");
        Assert.Throws<OperationCanceledException>(() => FileMoveCleanup.RemoveVerifiedCopy(source, target,
            _ => throw new OperationCanceledException(), CancellationToken.None));
        Assert.True(File.Exists(source));
        FileMoveCleanup.RemoveVerifiedCopy(source, target, action => action(), CancellationToken.None);
        Assert.False(File.Exists(source));
        Assert.Equal("late", File.ReadAllText(target));
    }

    [Fact]
    public async Task SessionPagesStayWithinWireBudgetWithoutSkippingLongNames()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        for (int i = 0; i < 120; i++)
        {
            string name = new string('界', 90) + i + ".txt";
            File.WriteAllText(Path.Combine(left, name), "a");
            File.WriteAllText(Path.Combine(right, name), "b");
        }
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var reply = new { type = "file.session.open.result", operationId = Guid.NewGuid(), succeeded = true, message = "Files opened.", session };
        Assert.True(System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(reply, JsonOptions.Wire).Length <= WebSocketTransport.MaxMessageBytes);
        var page = session.Left;
        var names = page.Entries.Select(entry => entry.Name).ToList();
        while (page.Continuation is { } continuation)
        {
            Assert.True(service.TryGetPage("client-a", session.SessionId, "left", page.Revision, continuation, out var next, out _));
            page = next!;
            Assert.True(System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(page, JsonOptions.Wire).Length < WebSocketTransport.MaxMessageBytes);
            names.AddRange(page.Entries.Select(entry => entry.Name));
        }
        Assert.Equal(120, names.Distinct().Count());
        Assert.Equal(120, names.Count);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CopyNeverReplacesAnUnconfirmedArrivalAndSupportsLongNames(bool race)
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        string name = new string('x', 220) + ".txt";
        File.WriteAllText(Path.Combine(left, name), "source");
        var destination = Path.Combine(right, name);
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        service.JobChanged += (_, client) =>
        {
            if (race && !File.Exists(destination) && service.GetJobs(client).Any(job => job.BytesCompleted > 0))
                File.WriteAllText(destination, "arrival");
        };
        var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision,
            new FileManagerSelection(false, [session.Left.Entries.Single().Id], []), "copy", "right", null, session.Right.Revision);
        await WaitForJobAsync(service, "client-a", created.Job!.JobId, race ? "failed" : "completed");
        Assert.Equal(race ? "arrival" : "source", File.ReadAllText(destination));
        Assert.Empty(Directory.GetFiles(right, "*.part"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ReplacementRetiresRollbackBeforePartialDirectoryCleanup(bool failCommit)
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var source = Directory.CreateDirectory(Path.Combine(left, "folder")).FullName;
        var target = Directory.CreateDirectory(Path.Combine(right, "folder")).FullName;
        File.WriteAllText(Path.Combine(source, "new"), "new");
        File.WriteAllText(Path.Combine(target, "old"), "old");
        File.WriteAllText(Path.Combine(target, "other"), "other");
        var journal = new MemoryJobJournal { FailCleanupCommit = failCommit };
        bool PartialCleanup(string path)
        {
            if (!path.EndsWith(".backup", StringComparison.Ordinal)) return true;
            File.Delete(Path.Combine(path, "old"));
            return false;
        }
        await using (var service = new FileManagerService(new FakePlatform(), left, right, new MemoryLocationStore(), journal, deleteTemporary: PartialCleanup))
        {
            var session = service.OpenSession("client-a");
            var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision,
                new FileManagerSelection(false, [session.Left.Entries.Single().Id], []), "move", "right", null, session.Right.Revision);
            await WaitForJobAsync(service, "client-a", created.Job!.JobId, "needs-attention");
            Assert.True(service.ResolveConflict("client-a", created.Job.JobId, "replace", false));
            await WaitForJobAsync(service, "client-a", created.Job.JobId, failCommit ? "failed" : "completed");
        }
        await using var recovered = new FileManagerService(new FakePlatform(), left, right, new MemoryLocationStore(), journal);
        Assert.Equal("new", File.ReadAllText(Path.Combine(failCommit ? source : target, "new")));
        Assert.Equal(failCommit, File.Exists(Path.Combine(target, "old")));
        Assert.Equal(failCommit, File.Exists(Path.Combine(target, "other")));
        Assert.Empty(Directory.GetDirectories(right, "*.backup"));
        Assert.Empty(journal.Entries);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task NestedCopiesStageOneJournaledTreeAndNeverPublishAnIncompleteFolder(bool fail)
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var source = Directory.CreateDirectory(Path.Combine(left, "folder", "nested")).FullName;
        for (int i = 0; i < 10; i++) File.WriteAllText(Path.Combine(source, $"{i}.txt"), "data");
        var target = Path.Combine(right, "folder");
        await using var service = CreateService(left, right, out var journal);
        var session = service.OpenSession("client-a");
        bool observed = false;
        service.JobChanged += (_, client) =>
        {
            if (service.GetJobs(client).Any(job => job is { State: "running", BytesCompleted: > 0, ItemsCompleted: 0 }))
            {
                string staged = Assert.Single(Assert.Single(journal.Entries).TemporaryPaths);
                Assert.True(Directory.Exists(staged));
                Assert.False(Directory.Exists(target));
                if (fail && !observed) throw new IOException("Simulated interruption inside the staged tree.");
                observed = true;
            }
        };
        var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision,
            new FileManagerSelection(false, [session.Left.Entries.Single().Id], []), "copy", "right", null, session.Right.Revision);
        await WaitForJobAsync(service, "client-a", created.Job!.JobId, fail ? "failed" : "completed");
        Assert.Empty(Directory.GetDirectories(right, "*.part"));
        if (fail) Assert.False(Directory.Exists(target));
        else
        {
            Assert.True(observed);
            Assert.Equal(10, Directory.GetFiles(Path.Combine(target, "nested")).Length);
            Assert.Equal("data", File.ReadAllText(Path.Combine(target, "nested", "9.txt")));
        }
    }

    [Theory]
    [InlineData("resume", "completed")]
    [InlineData("cancel", "canceled")]
    public async Task PauseDuringPreparationRemainsControllableWhenCopyIsReady(string action, string expectedState)
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "item.txt"), "source");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var paused = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        int requested = 0;
        service.JobChanged += (_, client) =>
        {
            var job = service.GetJobs(client).Single();
            if (job.State == "preparing" && job.BytesTotal > 0 && Interlocked.Exchange(ref requested, 1) == 0)
                paused.TrySetResult(service.ControlJob(client, job.JobId, "pause"));
        };
        var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision,
            new FileManagerSelection(false, [session.Left.Entries.Single().Id], []), "copy", "right", null, session.Right.Revision);
        Assert.True(await paused.Task.WaitAsync(TimeSpan.FromSeconds(5)));
        await Task.Delay(100);
        var waiting = Assert.Single(service.GetJobs("client-a"));
        Assert.Equal("paused", waiting.State);
        Assert.True(waiting.CanResume);
        Assert.False(waiting.CanPause);
        Assert.Empty(Directory.GetFileSystemEntries(right));
        Assert.True(service.ControlJob("client-a", created.Job!.JobId, action));
        await WaitForJobAsync(service, "client-a", waiting.JobId, expectedState);
        Assert.Equal(action == "resume", File.Exists(Path.Combine(right, "item.txt")));
        Assert.Equal("source", File.ReadAllText(Path.Combine(left, "item.txt")));
    }

    [Fact]
    public async Task CopyCommitsTheCompleteFileAndRemovesTemporaryOutput()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var content = new string('x', 1024 * 1024 + 17);
        File.WriteAllText(Path.Combine(left, "movie.bin"), content);
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);

        var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [source.Id], []), "copy", "right", null, session.Right.Revision);

        Assert.True(created.Succeeded);
        await WaitForJobAsync(service, "client-a", created.Job!.JobId, "completed");
        Assert.Equal(content, File.ReadAllText(Path.Combine(right, "movie.bin")));
        Assert.Empty(Directory.EnumerateFiles(right, "*.voltura-air-*.part"));
        Assert.True(File.Exists(Path.Combine(left, "movie.bin")));
    }

    [Fact]
    public async Task ProtectedSystemItemsAreHiddenByDefaultAndCanBeShownPerDevice()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        Directory.CreateDirectory(Path.Combine(left, "visible"));
        var protectedPath = Directory.CreateDirectory(Path.Combine(left, "protected")).FullName;
        File.SetAttributes(protectedPath, FileAttributes.Directory | FileAttributes.Hidden | FileAttributes.System);

        await using (var hiddenService = CreateService(left, right, out _, hideProtectedItems: _ => true))
        {
            var hidden = hiddenService.OpenSession("client-a");
            Assert.Equal(["visible"], hidden.Left.Entries.Select(entry => entry.Name));
            Assert.Equal(1, hidden.Left.TotalCount);
        }

        await using var shownService = CreateService(left, right, out _, hideProtectedItems: clientId => clientId != "client-a");
        var shown = shownService.OpenSession("client-a");
        Assert.Equal(["protected", "visible"], shown.Left.Entries.Select(entry => entry.Name));
        Assert.Contains(shown.Left.Entries, entry => entry.Name == "protected" && entry.Attributes.Contains("hidden") && entry.Attributes.Contains("system"));
    }

    [Fact]
    public async Task TerminalJobsCanOnlyBeDismissedByTheirOriginatingDevice()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "file.txt"), "content");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [source.Id], []), "copy", "right", null, session.Right.Revision);
        await WaitForJobAsync(service, "client-a", created.Job!.JobId, "completed");

        Assert.False(service.ControlJob("client-b", created.Job.JobId, "dismiss"));
        Assert.Single(service.GetJobs("client-a"));
        Assert.True(service.ControlJob("client-a", created.Job.JobId, "dismiss"));
        Assert.Empty(service.GetJobs("client-a"));
    }

    [Fact]
    public async Task CopyRejectsTheSameOrDescendantDestinationBeforeQueueing()
    {
        var root = CreateDirectory("root");
        var selectedDirectory = Directory.CreateDirectory(Path.Combine(root, "selected")).FullName;
        var descendant = Directory.CreateDirectory(Path.Combine(selectedDirectory, "child")).FullName;

        await using (var sameFolderService = CreateService(root, root, out _))
        {
            var session = sameFolderService.OpenSession("client-a");
            var source = Assert.Single(session.Left.Entries);
            var result = sameFolderService.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [source.Id], []), "copy", "right", null, session.Right.Revision);
            Assert.False(result.Succeeded);
            Assert.Equal("invalid-destination", result.Code);
            Assert.Empty(sameFolderService.GetJobs("client-a"));
        }

        await using var descendantService = CreateService(root, descendant, out _);
        var descendantSession = descendantService.OpenSession("client-a");
        var selected = Assert.Single(descendantSession.Left.Entries);
        var descendantResult = descendantService.CreateJob("client-a", descendantSession.SessionId, "left", descendantSession.Left.Revision, new FileManagerSelection(false, [selected.Id], []), "copy", "right", null, descendantSession.Right.Revision);
        Assert.False(descendantResult.Succeeded);
        Assert.Equal("invalid-destination", descendantResult.Code);
        Assert.True(Directory.Exists(selectedDirectory));
    }

    [Fact]
    public async Task ReplacePreservesTheExistingDestinationWhenTheSourceCannotBeRead()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var sourcePath = Path.Combine(left, "same.txt");
        File.WriteAllText(sourcePath, "new");
        File.WriteAllText(Path.Combine(right, "same.txt"), "old");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        using var sourceLock = new FileStream(sourcePath, FileMode.Open, FileAccess.ReadWrite, FileShare.None);

        var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [source.Id], []), "copy", "right", null, session.Right.Revision);
        await WaitForJobAsync(service, "client-a", created.Job!.JobId, "needs-attention");
        Assert.True(service.ResolveConflict("client-a", created.Job.JobId, "replace", applyToAll: false));
        await WaitForJobAsync(service, "client-a", created.Job.JobId, "failed");

        Assert.Equal("old", File.ReadAllText(Path.Combine(right, "same.txt")));
        Assert.Empty(Directory.EnumerateFileSystemEntries(right, "*.voltura-air-*.part"));
    }

    [Fact]
    public async Task PasteRejectsAStaleDestinationPanelBeforeReadingTheClipboard()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var clipboardSource = Path.Combine(right, "source.txt");
        File.WriteAllText(clipboardSource, "content");
        var platform = new FakePlatform();
        platform.SetFileClipboard([clipboardSource], move: false);
        await using var service = CreateService(left, right, out _, platform);
        var session = service.OpenSession("client-a");
        File.WriteAllText(Path.Combine(left, "arrived.txt"), "new");

        var result = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [], []), "paste", null, null, null);

        Assert.False(result.Succeeded);
        Assert.Equal("stale-panel", result.Code);
        Assert.Empty(service.GetJobs("client-a"));
    }

    [Fact]
    public async Task CancelingAQueuedJobRemovesItFromTheQueueImmediately()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "first.txt"), "new");
        File.WriteAllText(Path.Combine(left, "second.txt"), "second");
        File.WriteAllText(Path.Combine(right, "first.txt"), "old");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var first = Assert.Single(session.Left.Entries, entry => entry.Name == "first.txt");
        var second = Assert.Single(session.Left.Entries, entry => entry.Name == "second.txt");
        var blocking = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [first.Id], []), "copy", "right", null, session.Right.Revision);
        await WaitForJobAsync(service, "client-a", blocking.Job!.JobId, "needs-attention");
        var queued = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [second.Id], []), "copy", "right", null, session.Right.Revision);

        Assert.Equal("queued", service.GetJobs("client-a").Single(job => job.JobId == queued.Job!.JobId).State);
        Assert.True(service.ControlJob("client-a", queued.Job!.JobId, "cancel"));
        Assert.Equal("canceled", service.GetJobs("client-a").Single(job => job.JobId == queued.Job.JobId).State);
        Assert.True(service.ResolveConflict("client-a", blocking.Job.JobId, "skip", applyToAll: false));
        await WaitForJobAsync(service, "client-a", blocking.Job.JobId, "completed");
    }

    [Fact]
    public async Task NewestTerminalJobsRemainVisibleAndHistoryIsBounded()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "file.txt"), "content");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        var completedIds = new List<string>();

        for (var index = 0; index < 33; index++)
        {
            var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [source.Id], []), "delete", null, null, null);
            completedIds.Add(created.Job!.JobId);
            await WaitForJobAsync(service, "client-a", created.Job.JobId, "completed");
        }

        var retained = service.GetJobs("client-a");
        Assert.Equal(32, retained.Length);
        Assert.Contains(retained, job => job.JobId == completedIds[^1]);
        Assert.DoesNotContain(retained, job => job.JobId == completedIds[0]);
    }

    [Fact]
    public async Task ActiveQueueNeverExceedsTheInspectableJobWindow()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "file.txt"), "new");
        File.WriteAllText(Path.Combine(right, "file.txt"), "old");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        var selection = new FileManagerSelection(false, [source.Id], []);
        var blocking = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, selection, "copy", "right", null, session.Right.Revision);
        await WaitForJobAsync(service, "client-a", blocking.Job!.JobId, "needs-attention");

        for (var index = 1; index < 32; index++)
        {
            Assert.True(service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, selection, "copy", "right", null, session.Right.Revision).Succeeded);
        }
        var rejected = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, selection, "copy", "right", null, session.Right.Revision);

        Assert.False(rejected.Succeeded);
        Assert.Equal("queue-full", rejected.Code);
        Assert.Equal(32, service.GetJobs("client-a").Length);
    }

    [Fact]
    public async Task ReorderingCannotCrossAnotherDeviceAndRevocationRemovesOwnedQueuedWork()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "file.txt"), "new");
        File.WriteAllText(Path.Combine(right, "file.txt"), "old");
        await using var service = CreateService(left, right, out _);
        var sessionA = service.OpenSession("client-a");
        var sessionB = service.OpenSession("client-b");
        var sourceA = Assert.Single(sessionA.Left.Entries);
        var sourceB = Assert.Single(sessionB.Left.Entries);
        var selectionA = new FileManagerSelection(false, [sourceA.Id], []);
        var selectionB = new FileManagerSelection(false, [sourceB.Id], []);
        var blocking = service.CreateJob("client-a", sessionA.SessionId, "left", sessionA.Left.Revision, selectionA, "copy", "right", null, sessionA.Right.Revision);
        await WaitForJobAsync(service, "client-a", blocking.Job!.JobId, "needs-attention");
        var firstA = service.CreateJob("client-a", sessionA.SessionId, "left", sessionA.Left.Revision, selectionA, "copy", "right", null, sessionA.Right.Revision).Job!;
        var onlyB = service.CreateJob("client-b", sessionB.SessionId, "left", sessionB.Left.Revision, selectionB, "copy", "right", null, sessionB.Right.Revision).Job!;
        var secondA = service.CreateJob("client-a", sessionA.SessionId, "left", sessionA.Left.Revision, selectionA, "copy", "right", null, sessionA.Right.Revision).Job!;
        var thirdA = service.CreateJob("client-a", sessionA.SessionId, "left", sessionA.Left.Revision, selectionA, "copy", "right", null, sessionA.Right.Revision).Job!;

        Assert.False(service.ReorderJob("client-a", firstA.JobId, "down"));
        Assert.False(service.ReorderJob("client-a", secondA.JobId, "up"));
        Assert.True(service.ReorderJob("client-a", thirdA.JobId, "up"));

        service.RevokeClient("client-a", closeSession: true);
        await WaitForJobAsync(service, "client-a", blocking.Job.JobId, "canceled");
        Assert.DoesNotContain("client-a", service.SessionClientIds);
        Assert.All(service.GetJobs("client-a"), job => Assert.Equal("canceled", job.State));
        Assert.NotEqual("canceled", Assert.Single(service.GetJobs("client-b"), job => job.JobId == onlyB.JobId).State);
    }

    [Fact]
    public async Task ReplaceAbortsBeforeMutationWhenTheRecoveryJournalCannotBeSaved()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "same.txt"), "new");
        File.WriteAllText(Path.Combine(right, "same.txt"), "old");
        var journal = new MemoryJobJournal { SaveSucceeds = false };
        await using var service = new FileManagerService(new FakePlatform(), left, right, new MemoryLocationStore(), journal);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [source.Id], []), "copy", "right", null, session.Right.Revision);
        await WaitForJobAsync(service, "client-a", created.Job!.JobId, "needs-attention");

        Assert.True(service.ResolveConflict("client-a", created.Job.JobId, "replace", applyToAll: false));
        await WaitForJobAsync(service, "client-a", created.Job.JobId, "failed");

        Assert.Equal("old", File.ReadAllText(Path.Combine(right, "same.txt")));
        Assert.Equal("new", File.ReadAllText(Path.Combine(left, "same.txt")));
        Assert.Empty(Directory.EnumerateFileSystemEntries(right, "*.backup"));
    }

    [Fact]
    public async Task FailedRecoveryRemainsJournaledAndRetriesOnTheNextStart()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var destination = Directory.CreateDirectory(Path.Combine(right, "destination")).FullName;
        var backup = Directory.CreateDirectory(Path.Combine(right, "destination.voltura-air-backup")).FullName;
        var lockedPath = Path.Combine(backup, "locked.txt");
        File.WriteAllText(lockedPath, "original");
        var journal = new MemoryJobJournal
        {
            Entries = [new FileJobJournalEntry("job-a", "client-a", "copy", [], [new FileJobBackupEntry(destination, backup)])]
        };

        await using (var locked = new FileStream(lockedPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            await using var firstStart = new FileManagerService(new FakePlatform(), left, right, new MemoryLocationStore(), journal);
            Assert.Single(journal.Entries);
            Assert.True(Directory.Exists(backup));
        }

        await using var secondStart = new FileManagerService(new FakePlatform(), left, right, new MemoryLocationStore(), journal);
        Assert.Empty(journal.Entries);
        Assert.False(Directory.Exists(backup));
        Assert.True(Directory.Exists(destination));
    }

    [Fact]
    public async Task CopyDoesNotCreateAPartialFileWhenItsJournalCannotBeSaved()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "file.txt"), "content");
        var journal = new MemoryJobJournal { SaveSucceeds = false };
        await using var service = new FileManagerService(new FakePlatform(), left, right, new MemoryLocationStore(), journal);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [source.Id], []), "copy", "right", null, session.Right.Revision);

        await WaitForJobAsync(service, "client-a", created.Job!.JobId, "failed");

        Assert.Empty(Directory.EnumerateFileSystemEntries(right));
        Assert.Equal("content", File.ReadAllText(Path.Combine(left, "file.txt")));
    }

    [Fact]
    public async Task CaseOnlyRenameUsesARecoverableTemporarySibling()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "file.txt"), "content");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        var created = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [source.Id], []), "rename", null, "FILE.txt", null);

        await WaitForJobAsync(service, "client-a", created.Job!.JobId, "completed");

        Assert.Equal("FILE.txt", Path.GetFileName(Assert.Single(Directory.EnumerateFiles(left))));
        Assert.Equal("content", File.ReadAllText(Path.Combine(left, "FILE.txt")));
        Assert.Empty(Directory.EnumerateFileSystemEntries(left, "*.rename"));
    }

    [Fact]
    public async Task FailedCaseOnlyRenameRollbackKeepsRecoveryAfterHistoryDismissal()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var sourcePath = Path.Combine(left, "file.txt");
        File.WriteAllText(sourcePath, "content");
        var journal = new MemoryJobJournal();
        var moves = 0;
        void MoveWithFailedCommitAndRollback(string source, string destination, bool directory)
        {
            moves++;
            if (moves > 1) throw new IOException("Injected move failure.");
            if (directory) Directory.Move(source, destination); else File.Move(source, destination);
        }
        await using var service = new FileManagerService(
            new FakePlatform(), left, right, new MemoryLocationStore(), journal,
            movePath: MoveWithFailedCommitAndRollback);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        var created = service.CreateJob(
            "client-a", session.SessionId, "left", session.Left.Revision,
            new FileManagerSelection(false, [source.Id], []), "rename", null, "FILE.txt", null);

        await WaitForJobAsync(service, "client-a", created.Job!.JobId, "failed");

        var recovery = Assert.Single(journal.Entries);
        var backup = Assert.Single(recovery.Backups!);
        Assert.False(File.Exists(sourcePath));
        Assert.True(File.Exists(backup.BackupPath));
        Assert.True(service.ControlJob("client-a", created.Job.JobId, "dismiss"));
        Assert.DoesNotContain(service.GetJobs("client-a"), job => job.JobId == created.Job.JobId);
        Assert.Contains(journal.Entries, entry => entry.JobId == created.Job.JobId && entry.Backups!.Length == 1);
    }

    [Fact]
    public async Task FailedPartialCleanupRemainsJournaledForRestartRecovery()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "file.txt"), "content");
        var journal = new MemoryJobJournal();
        await using var service = new FileManagerService(
            new FakePlatform(), left, right, new MemoryLocationStore(), journal,
            movePath: (_, _, _) => throw new IOException("Injected commit failure."),
            deleteTemporary: _ => false);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        var created = service.CreateJob(
            "client-a", session.SessionId, "left", session.Left.Revision,
            new FileManagerSelection(false, [source.Id], []), "copy", "right", null, session.Right.Revision);

        await WaitForJobAsync(service, "client-a", created.Job!.JobId, "failed");

        var recovery = Assert.Single(journal.Entries);
        var partial = Assert.Single(recovery.TemporaryPaths);
        Assert.True(File.Exists(partial));
        Assert.False(File.Exists(Path.Combine(right, "file.txt")));
    }

    [Fact]
    public async Task UploadJournalsBeforeItsPartialAndCommitsFlushedBytes()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        await using var service = CreateService(left, right, out var journal);
        var session = service.OpenSession("client-a");
        var content = "uploaded content"u8.ToArray();

        var created = service.CreateUploadJob("client-a", session.SessionId, "right", session.Right.Revision, "upload.txt", content.Length, async (destination, committed, cancellationToken) =>
        {
            var recovery = Assert.Single(journal.Entries);
            Assert.Equal("upload", recovery.Operation);
            Assert.True(File.Exists(Assert.Single(recovery.TemporaryPaths)));
            await destination.WriteAsync(content, cancellationToken);
            await destination.FlushAsync(cancellationToken);
            committed(content.Length);
        });

        var completed = await created.Admission!.Completion;

        Assert.Equal("completed", completed.State);
        Assert.Equal("upload.txt", completed.CurrentName);
        Assert.Equal(content, File.ReadAllBytes(Path.Combine(right, "upload.txt")));
        Assert.Empty(Directory.EnumerateFileSystemEntries(right, "*.part"));
    }

    [Fact]
    public async Task UploadProgressDoesNotContinuouslyRewriteTheRecoveryJournal()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        await using var service = CreateService(left, right, out var journal);
        var session = service.OpenSession("client-a");
        const int steps = 8;
        var progress = 0;
        var savesDuringTransfer = -1;
        service.JobChanged += (_, clientId) =>
        {
            if (service.GetJobs(clientId).Any(job => job.BytesCompleted is > 0 and < steps))
                Interlocked.Increment(ref progress);
        };

        var created = service.CreateUploadJob("client-a", session.SessionId, "right", session.Right.Revision, "steps.bin", steps,
            async (destination, committed, cancellationToken) =>
            {
                var before = journal.SaveCount;
                for (int step = 1; step <= steps; step++)
                {
                    await destination.WriteAsync(new byte[] { (byte)step }, cancellationToken);
                    committed(step);
                    await Task.Delay(65, cancellationToken);
                }
                savesDuringTransfer = journal.SaveCount - before;
            });

        Assert.Equal("completed", (await created.Admission!.Completion).State);
        Assert.True(progress >= steps - 1);
        // A coalesced admission write may still be in flight when the stream opens.
        Assert.InRange(savesDuringTransfer, 0, 1);
        Assert.Equal(steps, new FileInfo(Path.Combine(right, "steps.bin")).Length);
        Assert.Empty(journal.Entries);
    }

    [Fact]
    public async Task UploadSurvivesDestinationPanelRefreshAndNavigation()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right/destination");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var receiverEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseReceiver = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var content = "uploaded content"u8.ToArray();
        var created = service.CreateUploadJob(
            "client-a", session.SessionId, "right", session.Right.Revision, "upload.txt", content.Length,
            async (output, committed, cancellationToken) =>
            {
                await output.WriteAsync(content, cancellationToken);
                committed(content.Length);
                receiverEntered.SetResult();
                await releaseReceiver.Task.WaitAsync(cancellationToken);
            });
        await receiverEntered.Task.WaitAsync(TimeSpan.FromSeconds(2));

        Assert.True(service.TryRefresh("client-a", session.SessionId, "right", out var refreshed, out _));
        Assert.Empty(refreshed!.Entries);
        Assert.True(service.TryNavigate("client-a", session.SessionId, "right", refreshed.Revision, "parent", out _, out _));
        releaseReceiver.SetResult();

        Assert.Equal("completed", (await created.Admission!.Completion).State);
        Assert.Equal(content, File.ReadAllBytes(Path.Combine(right, "upload.txt")));
    }

    [Fact]
    public async Task EmptyUploadCompletesAndCannotPauseOrResume()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var created = service.CreateUploadJob("client-a", session.SessionId, "right", session.Right.Revision, "empty.txt", 0, async (_, committed, cancellationToken) =>
        {
            entered.SetResult();
            await release.Task.WaitAsync(cancellationToken);
            committed(0);
        });
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(2));

        var running = Assert.Single(service.GetJobs("client-a"), job => job.JobId == created.Admission!.Snapshot.JobId);
        Assert.False(running.CanPause);
        Assert.False(running.CanResume);
        Assert.False(service.ControlJob("client-a", running.JobId, "pause"));
        Assert.False(service.ControlJob("client-a", running.JobId, "resume"));
        release.SetResult();

        Assert.Equal("completed", (await created.Admission!.Completion).State);
        Assert.Equal(0, new FileInfo(Path.Combine(right, "empty.txt")).Length);
    }

    [Fact]
    public async Task UploadKeepBothUsesAHostGeneratedContainedName()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(right, "same.txt"), "original");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var bytes = "incoming"u8.ToArray();
        var created = service.CreateUploadJob("client-a", session.SessionId, "right", session.Right.Revision, "same.txt", bytes.Length, async (destination, committed, cancellationToken) =>
        {
            await destination.WriteAsync(bytes, cancellationToken);
            committed(bytes.Length);
        });
        await WaitForJobAsync(service, "client-a", created.Admission!.Snapshot.JobId, "needs-attention");

        Assert.False(service.ResolveConflict("client-a", created.Admission.Snapshot.JobId, "keep-both", applyToAll: true));
        Assert.True(service.ResolveConflict("client-a", created.Admission.Snapshot.JobId, "keep-both", applyToAll: false));
        var completed = await created.Admission.Completion;
        Assert.Equal("completed", completed.State);
        Assert.Equal("same (2).txt", completed.CurrentName);

        Assert.Equal("original", File.ReadAllText(Path.Combine(right, "same.txt")));
        Assert.Equal("incoming", File.ReadAllText(Path.Combine(right, "same (2).txt")));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UploadAcceptsAMaximumLengthNameWithShortOwnedArtifacts(bool replace)
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var name = $"{new string('a', 251)}.txt";
        var destination = Path.Combine(right, name);
        if (replace) File.WriteAllText(destination, "original");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var bytes = "replacement"u8.ToArray();
        var created = service.CreateUploadJob(
            "client-a", session.SessionId, "right", session.Right.Revision, name, bytes.Length,
            async (output, committed, cancellationToken) =>
            {
                await output.WriteAsync(bytes, cancellationToken);
                committed(bytes.Length);
            });
        if (replace)
        {
            await WaitForJobAsync(service, "client-a", created.Admission!.Snapshot.JobId, "needs-attention");
            Assert.True(service.ResolveConflict("client-a", created.Admission.Snapshot.JobId, "replace", applyToAll: false));
        }

        Assert.Equal("completed", (await created.Admission!.Completion).State);
        Assert.Equal("replacement", File.ReadAllText(destination));
        Assert.Empty(Directory.EnumerateFileSystemEntries(right, ".voltura-air-*"));
    }

    [Fact]
    public async Task UploadQueuesBehindTheExistingMutationWorker()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "blocked.txt"), "new");
        File.WriteAllText(Path.Combine(right, "blocked.txt"), "old");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        var blocking = service.CreateJob("client-a", session.SessionId, "left", session.Left.Revision, new FileManagerSelection(false, [source.Id], []), "copy", "right", null, session.Right.Revision);
        await WaitForJobAsync(service, "client-a", blocking.Job!.JobId, "needs-attention");
        var receiverStarted = false;
        var upload = service.CreateUploadJob("client-a", session.SessionId, "right", session.Right.Revision, "queued.txt", 0, (_, committed, _) =>
        {
            receiverStarted = true;
            committed(0);
            return Task.CompletedTask;
        });

        Assert.Equal("queued", Assert.Single(service.GetJobs("client-a"), job => job.JobId == upload.Admission!.Snapshot.JobId).State);
        Assert.False(receiverStarted);
        Assert.True(service.ResolveConflict("client-a", blocking.Job.JobId, "cancel", applyToAll: false));
        Assert.Equal("completed", (await upload.Admission!.Completion).State);
        Assert.True(receiverStarted);
    }

    [Fact]
    public async Task ShutdownSettlesQueuedUploadsWithoutOpeningTheirDestination()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var first = service.CreateUploadJob("client-a", session.SessionId, "right", session.Right.Revision, "first.txt", 1,
            async (_, _, cancellation) =>
            {
                started.SetResult();
                await Task.Delay(Timeout.Infinite, cancellation);
            });
        await started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        bool received = false;
        var queued = service.CreateUploadJob("client-a", session.SessionId, "right", session.Right.Revision, "queued.txt", 0,
            (_, _, _) =>
            {
                received = true;
                return Task.CompletedTask;
            });
        Assert.True(queued.Succeeded);
        await service.DisposeAsync();

        Assert.Equal("canceled", (await first.Admission!.Completion).State);
        Assert.True(queued.Admission!.Completion.IsCompletedSuccessfully);
        Assert.Equal("canceled", (await queued.Admission.Completion).State);
        Assert.False(received);
        Assert.Empty(Directory.GetFileSystemEntries(right));
    }

    [Fact]
    public async Task UploadRejectsADeclaredSizeLargerThanCurrentVolumeSpace()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");

        var created = service.CreateUploadJob("client-a", session.SessionId, "right", session.Right.Revision, "huge.bin", FileTransferProtocol.MaximumSafeFileSize, (_, _, _) => Task.CompletedTask);

        Assert.False(created.Succeeded);
        Assert.Equal("insufficient-space", created.Code);
        Assert.Empty(service.GetJobs("client-a"));
    }

    [Fact]
    public async Task TransferAdmissionCannotCreateWorkAfterFilesShutdownStarts()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "source.txt"), "source");
        var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        await service.DisposeAsync();

        var download = service.OpenDownload("client-a", session.SessionId, "left", session.Left.Revision, source.Id);
        var upload = service.CreateUploadJob(
            "client-a", session.SessionId, "right", session.Right.Revision, "upload.txt", 0,
            (_, _, _) => Task.CompletedTask);

        Assert.False(download.Succeeded);
        Assert.Equal("host-stopped", download.Code);
        Assert.False(upload.Succeeded);
        Assert.Equal("host-stopped", upload.Code);
        Assert.Null(upload.Admission);
    }

    [Fact]
    public async Task UploadIoFailureRemovesItsPartialAndDoesNotCreateTheDestination()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        await using var service = CreateService(left, right, out var journal);
        var session = service.OpenSession("client-a");
        var created = service.CreateUploadJob("client-a", session.SessionId, "right", session.Right.Revision, "failed.txt", 4, async (destination, committed, cancellationToken) =>
        {
            await destination.WriteAsync("fail"u8.ToArray(), cancellationToken);
            committed(4);
            throw new IOException("Injected flush failure.");
        });

        Assert.Equal("failed", (await created.Admission!.Completion).State);
        Assert.False(File.Exists(Path.Combine(right, "failed.txt")));
        Assert.Empty(Directory.EnumerateFileSystemEntries(right));
        Assert.Empty(journal.Entries);
    }

    [Fact]
    public async Task RevokingAnActiveUploadCancelsAndRemovesItsPartial()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        await using var service = CreateService(left, right, out var journal);
        var session = service.OpenSession("client-a");
        var receiverEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var created = service.CreateUploadJob(
            "client-a", session.SessionId, "right", session.Right.Revision, "revoked.txt", 4,
            async (output, committed, cancellationToken) =>
            {
                await output.WriteAsync("part"u8.ToArray(), cancellationToken);
                committed(4);
                receiverEntered.SetResult();
                await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            });
        await receiverEntered.Task.WaitAsync(TimeSpan.FromSeconds(2));

        service.RevokeClient("client-a", closeSession: false);

        Assert.Equal("canceled", (await created.Admission!.Completion).State);
        Assert.Empty(Directory.EnumerateFileSystemEntries(right));
        Assert.Empty(journal.Entries);
    }

    [Fact]
    public async Task UploadDoesNotReplaceAFileCreatedAtTheCommitBoundary()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var destination = Path.Combine(right, "raced.txt");
        void RaceCommit(string source, string target, bool directory)
        {
            File.WriteAllText(target, "external");
            if (directory) Directory.Move(source, target); else File.Move(source, target);
        }
        await using var service = new FileManagerService(
            new FakePlatform(), left, right, new MemoryLocationStore(), new MemoryJobJournal(), movePath: RaceCommit);
        var session = service.OpenSession("client-a");
        var bytes = "uploaded"u8.ToArray();
        var created = service.CreateUploadJob(
            "client-a", session.SessionId, "right", session.Right.Revision, "raced.txt", bytes.Length,
            async (output, committed, cancellationToken) =>
            {
                await output.WriteAsync(bytes, cancellationToken);
                committed(bytes.Length);
            });

        Assert.Equal("failed", (await created.Admission!.Completion).State);
        Assert.Equal("external", File.ReadAllText(destination));
        Assert.Empty(Directory.EnumerateFileSystemEntries(right, "*.part"));
    }

    [Fact]
    public async Task UploadReplaceRestoresTheOriginalWhenCommitFails()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(right, "same.txt"), "original");
        var moves = 0;
        void FailCommit(string source, string destination, bool directory)
        {
            moves++;
            if (moves == 2) throw new IOException("Injected commit failure.");
            if (directory) Directory.Move(source, destination); else File.Move(source, destination);
        }
        var journal = new MemoryJobJournal();
        await using var service = new FileManagerService(new FakePlatform(), left, right, new MemoryLocationStore(), journal, movePath: FailCommit);
        var session = service.OpenSession("client-a");
        var bytes = "replacement"u8.ToArray();
        var created = service.CreateUploadJob("client-a", session.SessionId, "right", session.Right.Revision, "same.txt", bytes.Length, async (destination, committed, cancellationToken) =>
        {
            await destination.WriteAsync(bytes, cancellationToken);
            committed(bytes.Length);
        });
        await WaitForJobAsync(service, "client-a", created.Admission!.Snapshot.JobId, "needs-attention");
        Assert.True(service.ResolveConflict("client-a", created.Admission.Snapshot.JobId, "replace", applyToAll: false));

        Assert.Equal("failed", (await created.Admission.Completion).State);
        Assert.Equal("original", File.ReadAllText(Path.Combine(right, "same.txt")));
        Assert.Empty(Directory.EnumerateFileSystemEntries(right, "*.backup"));
        Assert.Empty(Directory.EnumerateFileSystemEntries(right, "*.part"));
        Assert.Empty(journal.Entries);
    }

    [Fact]
    public async Task UploadReplaceKeepsItsBackupJournaledWhenCommitAndRollbackFail()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var destination = Path.Combine(right, "same.txt");
        File.WriteAllText(destination, "original");
        var moves = 0;
        void FailCommitAndRollback(string source, string target, bool directory)
        {
            moves++;
            if (moves > 1) throw new IOException("Injected commit or rollback failure.");
            if (directory) Directory.Move(source, target); else File.Move(source, target);
        }
        var journal = new MemoryJobJournal();
        await using var service = new FileManagerService(
            new FakePlatform(), left, right, new MemoryLocationStore(), journal,
            hideProtectedItems: _ => false,
            movePath: FailCommitAndRollback);
        var session = service.OpenSession("client-a");
        var bytes = "replacement"u8.ToArray();
        var created = service.CreateUploadJob(
            "client-a", session.SessionId, "right", session.Right.Revision, "same.txt", bytes.Length,
            async (output, committed, cancellationToken) =>
            {
                await output.WriteAsync(bytes, cancellationToken);
                committed(bytes.Length);
            });
        await WaitForJobAsync(service, "client-a", created.Admission!.Snapshot.JobId, "needs-attention");
        Assert.True(service.ResolveConflict("client-a", created.Admission.Snapshot.JobId, "replace", applyToAll: false));

        Assert.Equal("failed", (await created.Admission.Completion).State);
        var recovery = Assert.Single(journal.Entries);
        var backup = Assert.Single(recovery.Backups!);
        Assert.False(File.Exists(destination));
        Assert.Equal("original", File.ReadAllText(backup.BackupPath));
        Assert.Empty(recovery.TemporaryPaths);
        var otherDevice = service.OpenSession("client-b");
        Assert.Empty(otherDevice.Right.Entries);
    }

    [Fact]
    public async Task UploadReplaceRecoveryRestoresOriginalWhenBackupDeleteAndRollbackFail()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var destination = Path.Combine(right, "same.txt");
        File.WriteAllText(destination, "original");
        var journal = new MemoryJobJournal();
        FileStream? lockedBackup = null;
        var moves = 0;
        void FailRollbackAfterLockingBackup(string source, string target, bool directory)
        {
            moves++;
            if (moves == 3) throw new IOException("Injected rollback failure.");
            if (directory) Directory.Move(source, target); else File.Move(source, target);
            if (moves == 1) lockedBackup = new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.None);
        }

        await using (var service = new FileManagerService(
            new FakePlatform(), left, right, new MemoryLocationStore(), journal,
            movePath: FailRollbackAfterLockingBackup))
        {
            var session = service.OpenSession("client-a");
            var bytes = "replacement"u8.ToArray();
            var created = service.CreateUploadJob(
                "client-a", session.SessionId, "right", session.Right.Revision, "same.txt", bytes.Length,
                async (output, committed, cancellationToken) =>
                {
                    await output.WriteAsync(bytes, cancellationToken);
                    committed(bytes.Length);
                });
            await WaitForJobAsync(service, "client-a", created.Admission!.Snapshot.JobId, "needs-attention");
            Assert.True(service.ResolveConflict("client-a", created.Admission.Snapshot.JobId, "replace", applyToAll: false));

            Assert.Equal("failed", (await created.Admission.Completion).State);
            Assert.Equal("replacement", File.ReadAllText(destination));
            Assert.Single(Assert.Single(journal.Entries).Backups!);
        }
        lockedBackup?.Dispose();

        await using var recovered = new FileManagerService(new FakePlatform(), left, right, new MemoryLocationStore(), journal);
        Assert.Equal("original", File.ReadAllText(destination));
        Assert.Contains(Directory.GetFiles(right), path => File.ReadAllText(path) == "replacement");
        Assert.Empty(journal.Entries);
        Assert.Empty(Directory.EnumerateFileSystemEntries(right, "*.backup"));
    }

    [Fact]
    public async Task UploadCleanupFailureKeepsItsPartialJournaledForRecovery()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        var journal = new MemoryJobJournal();
        await using var service = new FileManagerService(
            new FakePlatform(), left, right, new MemoryLocationStore(), journal,
            hideProtectedItems: _ => false,
            deleteTemporary: _ => false);
        var session = service.OpenSession("client-a");
        var created = service.CreateUploadJob(
            "client-a", session.SessionId, "right", session.Right.Revision, "failed.txt", 4,
            async (output, committed, cancellationToken) =>
            {
                await output.WriteAsync("fail"u8.ToArray(), cancellationToken);
                committed(4);
                throw new IOException("Injected receive failure.");
            });

        Assert.Equal("failed", (await created.Admission!.Completion).State);
        var recovery = Assert.Single(journal.Entries);
        var partial = Assert.Single(recovery.TemporaryPaths);
        Assert.True(File.Exists(partial));
        Assert.False(File.Exists(Path.Combine(right, "failed.txt")));
        var otherDevice = service.OpenSession("client-b");
        Assert.Empty(otherDevice.Right.Entries);
    }

    [Theory]
    [InlineData("CON")]
    [InlineData("LPT1.txt")]
    [InlineData("trailing.")]
    [InlineData("trailing ")]
    [InlineData("bad/name.txt")]
    public async Task UploadRejectsInvalidWindowsNamesBeforeQueueing(string fileName)
    {
        var left = CreateDirectory($"left-{Guid.NewGuid():N}");
        var right = CreateDirectory($"right-{Guid.NewGuid():N}");
        await using var service = CreateService(left, right, out _);
        var session = service.OpenSession("client-a");

        var created = service.CreateUploadJob("client-a", session.SessionId, "right", session.Right.Revision, fileName, 0, (_, _, _) => Task.CompletedTask);

        Assert.False(created.Succeeded);
        Assert.Equal("invalid-name", created.Code);
        Assert.Empty(service.GetJobs("client-a"));
    }

    [Fact]
    public async Task WindowsAccessDeniedIoFailureReportsPermissionClearly()
    {
        var left = CreateDirectory("left");
        var right = CreateDirectory("right");
        File.WriteAllText(Path.Combine(left, "file.txt"), "content");
        await using var service = new FileManagerService(
            new FakePlatform(), left, right, new MemoryLocationStore(), new MemoryJobJournal(),
            movePath: (_, _, _) => throw new IOException("Access denied.", unchecked((int)0x80070005)));
        var session = service.OpenSession("client-a");
        var source = Assert.Single(session.Left.Entries);
        var created = service.CreateJob(
            "client-a", session.SessionId, "left", session.Left.Revision,
            new FileManagerSelection(false, [source.Id], []), "copy", "right", null, session.Right.Revision);

        var failed = await WaitForJobAsync(service, "client-a", created.Job!.JobId, "failed");

        Assert.Equal(
            "Windows denied access. Your PC account does not have permission to change an item or destination.",
            failed.Message);
    }

    private static async Task<FileJobSnapshot> WaitForJobAsync(FileManagerService service, string clientId, string jobId, string state)
    {
        for (var attempt = 0; attempt < 100; attempt++)
        {
            var job = service.GetJobs(clientId).Single(candidate => candidate.JobId == jobId);
            if (job.State == state) return job;
            await Task.Delay(10);
        }
        throw new TimeoutException($"The file job did not enter {state}.");
    }

    private string CreateDirectory(string name) => Directory.CreateDirectory(Path.Combine(_root, name)).FullName;

    private static FileManagerService CreateService(
        string left,
        string right,
        out MemoryJobJournal journal,
        FakePlatform? platform = null,
        MemoryLocationStore? locations = null,
        Func<string, bool>? hideProtectedItems = null)
    {
        journal = new MemoryJobJournal();
        return new FileManagerService(platform ?? new FakePlatform(), left, right, locations ?? new MemoryLocationStore(), journal, hideProtectedItems);
    }

    private sealed class FakePlatform : IFileManagerPlatform
    {
        public string[] ClipboardPaths { get; private set; } = [];
        public List<string> RecycledPaths { get; } = [];
        public string? RejectedRecycleName { get; init; }

        public (bool Succeeded, string? Code, string Message) SetFileClipboard(IReadOnlyList<string> paths, bool move)
        {
            ClipboardPaths = [.. paths];
            return (true, null, "Ready.");
        }

        public (bool Succeeded, string[] Paths, bool Move, string? Code, string Message) GetFileClipboard() =>
            (ClipboardPaths.Length > 0, ClipboardPaths, false, ClipboardPaths.Length > 0 ? null : "clipboard-empty", "Clipboard.");

        public void ClearFileClipboardIfMatches(IReadOnlyList<string> paths)
        {
            if (ClipboardPaths.SequenceEqual(paths, StringComparer.OrdinalIgnoreCase)) ClipboardPaths = [];
        }

        public (bool Succeeded, string? Code, string Message) OpenWithShell(string path) => (true, null, "Opened.");
        public bool CanRecycle(string path) => !string.Equals(Path.GetFileName(path), RejectedRecycleName, StringComparison.OrdinalIgnoreCase);
        public void Recycle(string path) => RecycledPaths.Add(path);
    }

    private sealed class MemoryLocationStore : IFileManagerLocationStore
    {
        private readonly Dictionary<(string ClientId, string Panel), string> _values = [];
        public string? Load(string clientId, string panel) => _values.GetValueOrDefault((clientId, panel));
        public void Save(string clientId, string panel, string path) => _values[(clientId, panel)] = path;
    }

    private sealed class BlockingLocationStore : IFileManagerLocationStore, IDisposable
    {
        public ManualResetEventSlim LoadStarted { get; } = new();
        public ManualResetEventSlim ReleaseLoad { get; } = new();

        public string? Load(string clientId, string panel)
        {
            LoadStarted.Set();
            ReleaseLoad.Wait();
            return null;
        }

        public void Save(string clientId, string panel, string path)
        {
        }

        public void Dispose()
        {
            LoadStarted.Dispose();
            ReleaseLoad.Dispose();
        }
    }

    private sealed class MemoryJobJournal : IFileJobJournal
    {
        public FileJobJournalEntry[] Entries { get; set; } = [];
        public bool SaveSucceeds { get; set; } = true;
        private int _saveCount;
        public int SaveCount => Volatile.Read(ref _saveCount);
        public bool FailCleanupCommit { get; init; }
        public FileJobJournalEntry[] Load() => Entries;
        public bool Save(FileJobJournalEntry[] entries)
        {
            Interlocked.Increment(ref _saveCount);
            if (!SaveSucceeds || (FailCleanupCommit && entries.Any(entry =>
                entry.TemporaryPaths.Any(path => path.EndsWith(".backup", StringComparison.Ordinal))))) return false;
            Entries = entries;
            return true;
        }
    }
}
