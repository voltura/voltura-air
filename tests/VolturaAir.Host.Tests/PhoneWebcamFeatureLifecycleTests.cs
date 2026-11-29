using System.IO;
using System.IO.Pipes;
using VolturaAir.Host.Features.PhoneWebcam;

namespace VolturaAir.Host.Tests;

public sealed class PhoneWebcamFeatureLifecycleTests
{
    [Fact]
    public async Task InstallationIsOnlyAnnouncedAfterTheFramePipeOpens()
    {
        var pipeStarting = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var release = new ManualResetEventSlim();
        string pipeName = $"voltura-air-webcam-test-{Guid.NewGuid():N}";
        await using var feature = new PhoneWebcamFeature(
            new Setup(),
            () =>
            {
                pipeStarting.TrySetResult();
                Assert.True(release.Wait(TimeSpan.FromSeconds(5)));
                return new PhoneWebcamFramePipeServer(() => CreatePipe(pipeName));
            });

        Task<PhoneWebcamFeatureStatus> install = Task.Run(() => feature.EnableAsync());
        try
        {
            await pipeStarting.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.False(feature.Status.IsInstalled);
        }
        finally
        {
            release.Set();
        }

        Assert.True((await install).IsInstalled);
    }

    [Fact]
    public async Task PipeFailureDuringRemovalPreservesTheRemovingStateAndFinishesRetirementFirst()
    {
        string pipeName = $"voltura-air-webcam-test-{Guid.NewGuid():N}";
        int pipeCreations = 0;
        int stopCalls = 0;
        var stopping = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var retiring = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseStop = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseRetirement = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var setup = new Setup();
        await using var feature = new PhoneWebcamFeature(
            setup,
            () => new PhoneWebcamFramePipeServer(() => Interlocked.Increment(ref pipeCreations) == 1
                ? CreatePipe(pipeName)
                : throw new IOException("Injected replacement pipe failure.")));
        feature.SetSessionStopper(() =>
        {
            if (Interlocked.Increment(ref stopCalls) == 1)
            {
                stopping.TrySetResult();
                return releaseStop.Task;
            }
            retiring.TrySetResult();
            return releaseRetirement.Task;
        });
        Assert.True((await feature.EnableAsync()).IsInstalled);

        Task<PhoneWebcamFeatureStatus> removal = feature.RemoveAsync();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        try
        {
            await stopping.Task.WaitAsync(deadline.Token);
            await using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous))
            {
                await client.ConnectAsync(deadline.Token);
                await client.WriteAsync(new byte[8], deadline.Token);
            }
            await retiring.Task.WaitAsync(deadline.Token);
            Assert.Equal(PhoneWebcamFeatureState.Removing, feature.Status.State);
            releaseStop.TrySetResult();
            Assert.False(setup.Removed);
        }
        finally
        {
            releaseStop.TrySetResult();
            releaseRetirement.TrySetResult();
        }

        Assert.Equal(PhoneWebcamFeatureState.NotInstalled, (await removal.WaitAsync(TimeSpan.FromSeconds(5))).State);
        Assert.True(setup.Removed);
    }

    private static NamedPipeServerStream CreatePipe(string name) =>
        new(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);

    private sealed class Setup : IPhoneWebcamSetup
    {
        private static readonly PhoneWebcamFeatureStatus NotInstalled = new(PhoneWebcamFeatureState.NotInstalled, "Not installed.");
        public bool Removed { get; private set; }

        public Task<PhoneWebcamFeatureStatus> GetStatusAsync(CancellationToken cancellationToken) =>
            Task.FromResult(NotInstalled);

        public Task<PhoneWebcamFeatureStatus> InstallAsync(CancellationToken cancellationToken) =>
            Task.FromResult(new PhoneWebcamFeatureStatus(PhoneWebcamFeatureState.Installed, "Installed."));

        public Task<PhoneWebcamFeatureStatus> RemoveAsync(CancellationToken cancellationToken)
        {
            Removed = true;
            return Task.FromResult(NotInstalled);
        }
    }
}
