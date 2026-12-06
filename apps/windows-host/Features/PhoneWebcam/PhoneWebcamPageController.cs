using System.Diagnostics.CodeAnalysis;
using System.Windows;
using System.Windows.Threading;

namespace VolturaAir.Host.Features.PhoneWebcam;

[SuppressMessage("Usage", "CA2213:Disposable fields should be disposed", Justification = "StopPreview atomically exchanges and disposes the dynamically replaceable preview session.")]
internal sealed class PhoneWebcamPageController : IDisposable
{
    private const string MicrophoneCheckFailed = "Voltura Air could not check VB-CABLE. Try again.";
    private const string AudioTestPlaying = "Playing CABLE Output through the default Windows speakers.";
    private readonly Window _owner;
    private readonly IPhoneWebcamFeature _phoneWebcam;
    private readonly Action _refresh;
    private readonly Func<Action<PhoneWebcamPreviewFrame>, Action<string>, IPhoneWebcamPreviewSession> _previewFactory;
    private readonly UrlOpenService _urlOpenService;
    private readonly Func<Action<string>, Task<IPhoneWebcamAudioMonitor>> _audioMonitorFactory;
    private readonly Lock _previewLock = new();
    private readonly Lock _audioWorkLock = new();
    private IPhoneWebcamPreviewSession? _preview;
    private IPhoneWebcamAudioMonitor? _audioMonitor;
    private QueuedPreviewFrame? _pendingFrame;
    private PhoneWebcamPageView? _currentView;
    private PhoneWebcamFeatureStatus? _renderedInstallationStatus;
    private string? _renderedActivityState;
    private int _renderQueued;
    private int _previewGeneration;
    private Task _previewRetirement = Task.CompletedTask;
    private bool _previewRequested;
    private int _audioMonitorGeneration;
    private readonly HashSet<Task> _audioOperations = [];
    private Task _audioRetirement = Task.CompletedTask;
    private bool _disposed;

    internal PhoneWebcamPageController(
        Window owner,
        IPhoneWebcamFeature phoneWebcam,
        Action refresh,
        Func<Action<PhoneWebcamPreviewFrame>, Action<string>, IPhoneWebcamPreviewSession>? previewFactory = null,
        IUrlShellLauncher? urlLauncher = null,
        Func<Action<string>, Task<IPhoneWebcamAudioMonitor>>? audioMonitorFactory = null)
    {
        _owner = owner;
        _phoneWebcam = phoneWebcam;
        _refresh = refresh;
        _previewFactory = previewFactory ?? ((publish, failure) => new PhoneWebcamPreviewSession(publish, failure));
        _urlOpenService = new UrlOpenService(urlLauncher);
        _audioMonitorFactory = audioMonitorFactory ?? (failure => PhoneWebcamAudioMonitor.CreateAsync(failure));
        _phoneWebcam.ActivityChanged += OnActivityChanged;
        _phoneWebcam.StatusChanged += OnStatusChanged;
    }

    internal PhoneWebcamPageView CreateView()
    {
        StopPreview();
        var view = new PhoneWebcamPageView();
        _currentView = view;
        PhoneWebcamFeatureStatus status = _phoneWebcam.Status;
        PhoneWebcamActivity activity = _phoneWebcam.Activity;
        _renderedInstallationStatus = status;
        _renderedActivityState = activity.State;
        view.InstallationStatusText.Text = DescribeInstallation(status);
        RenderSessionStatus(view, status, activity);
        RenderMicrophoneSetup(view);
        view.GetVbCableButton.Click += (_, _) =>
        {
            if (_currentView != view) return;
            UrlOpenExecutionResult result = _urlOpenService.Execute("https://vb-audio.com/Cable/");
            if (!result.Succeeded)
            {
                view.AudioTestStatusText.Text = result.Message;
                view.AudioTestStatusText.Visibility = Visibility.Visible;
            }
        };
        view.CheckMicrophoneAgainButton.Click += async (_, _) => await CheckMicrophoneAsync(view);
        view.AudioTestButton.Click += (_, _) =>
        {
            if (_currentView == view) TrackAudioOperation(ToggleAudioMonitorAsync(view));
        };
        view.RetryPreviewButton.Click += (_, _) => RetryPreview(view);
        if (status.IsInstalled)
        {
            switch (activity.State)
            {
                case "streaming":
                    view.ShowOpeningPreview();
                    _previewRequested = true;
                    TryStartPreview();
                    break;
                case "connecting":
                    view.ShowEmptyState(
                        "Connecting to your phone",
                        "The live preview will appear when the phone starts sending video.");
                    break;
                default:
                    view.ShowEmptyState(
                        "Start from your phone",
                        "Connect to Voltura Air, then open Settings → Tools → Phone webcam.");
                    break;
            }
        }
        else
        {
            view.ShowEmptyState(
                status.State == PhoneWebcamFeatureState.NeedsCleanup
                    ? "Finish setup"
                    : "Enable in Windows",
                status.State == PhoneWebcamFeatureState.NeedsCleanup
                    ? "Remove the incomplete installation before enabling it again."
                    : "Enable the camera before using it in Windows apps.");
        }

        return view;
    }

    private async Task CheckMicrophoneAsync(PhoneWebcamPageView view)
    {
        if (_currentView != view || !view.CheckMicrophoneAgainButton.IsEnabled) return;
        view.CheckMicrophoneAgainButton.IsEnabled = false;
        if (view.AudioTestStatusText.Text == MicrophoneCheckFailed)
        {
            view.AudioTestStatusText.Visibility = Visibility.Collapsed;
        }
        try
        {
            await _phoneWebcam.RefreshAudioTargetAsync();
            if (_currentView == view) RenderAudioCapability(view);
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            if (_currentView == view)
            {
                view.AudioTestStatusText.Text = MicrophoneCheckFailed;
                view.AudioTestStatusText.Visibility = Visibility.Visible;
            }
        }
        finally
        {
            if (_currentView == view) view.CheckMicrophoneAgainButton.IsEnabled = true;
        }
    }

    private void RenderAudioCapability(PhoneWebcamPageView view)
    {
        if (!CanTestAudio())
        {
            StopAudioMonitor();
            if (view.AudioTestButton.Visibility == Visibility.Visible ||
                view.AudioTestStatusText.Text == AudioTestPlaying)
            {
                view.AudioTestStatusText.Visibility = Visibility.Collapsed;
            }
        }
        RenderMicrophoneSetup(view);
    }

    private void RenderMicrophoneSetup(PhoneWebcamPageView view)
    {
        PhoneWebcamAudioTargetStatus status = _phoneWebcam.AudioTargetStatus;
        view.MicrophoneSetupText.Text = status.State switch
        {
            PhoneWebcamAudioTargetState.Ready =>
                "Optional phone microphone is ready. Select CABLE Output as the microphone in the receiving app.",
            PhoneWebcamAudioTargetState.InstalledButUnavailable =>
                "VB-CABLE is installed but unavailable. Enable its CABLE Input endpoint in Windows Sound settings or restart Windows.",
            PhoneWebcamAudioTargetState.NotInstalled =>
                "Optional phone microphone requires VB-CABLE, third-party donationware not included with Voltura Air. Obtain it directly from VB-Audio and follow the licence applicable to your use.",
            _ => "Voltura Air could not check optional phone microphone support. Check again or review troubleshooting guidance."
        };
        view.GetVbCableButton.Visibility = status.State == PhoneWebcamAudioTargetState.NotInstalled
            ? Visibility.Visible
            : Visibility.Collapsed;
        bool canTestAudio = CanTestAudio();
        bool audioOperationPending = HasPendingAudioOperation();
        view.AudioTestButton.Visibility = canTestAudio ? Visibility.Visible : Visibility.Collapsed;
        view.AudioTestHintText.Visibility = canTestAudio ? Visibility.Visible : Visibility.Collapsed;
        view.AudioTestButton.IsEnabled = !audioOperationPending;
        view.AudioTestButton.Content = _audioMonitor is not null
            ? "Stop audio test"
            : audioOperationPending
                ? "Opening audio…"
                : "Test audio";
    }

    internal void StopPreview()
    {
        StopAudioMonitor();
        BeginPreviewRetirement(DetachPreview());
    }

    private void BeginPreviewRetirement(IPhoneWebcamPreviewSession? preview)
    {
        if (preview is null)
        {
            return;
        }
        _previewRetirement = RetirePreviewAsync(preview);
        if (!_previewRetirement.IsCompleted)
        {
            _ = ResumePreviewAfterRetirementAsync(_previewRetirement);
        }
    }

    internal Task StopPreviewAsync()
    {
        StopPreview();
        return Task.WhenAll(_previewRetirement, AwaitAudioQuiescenceAsync());
    }

    private static async Task RetirePreviewAsync(IPhoneWebcamPreviewSession preview)
    {
        try
        {
            await preview.StopAsync().ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            await Console.Error.WriteLineAsync($"Voltura Air Phone webcam preview cleanup failed ({exception.GetType().Name}).")
                .ConfigureAwait(false);
        }
    }

    private async Task ResumePreviewAfterRetirementAsync(Task retirement)
    {
        await retirement.ConfigureAwait(false);
        if (!_owner.Dispatcher.HasShutdownStarted)
        {
            _ = _owner.Dispatcher.BeginInvoke(TryStartPreview);
        }
    }

    private async Task ToggleAudioMonitorAsync(PhoneWebcamPageView view)
    {
        view.AudioTestButton.IsEnabled = false;
        int generation = Volatile.Read(ref _audioMonitorGeneration);
        try
        {
            if (_audioMonitor is null && HasPendingAudioOperation())
            {
                RenderMicrophoneSetup(view);
                return;
            }

            if (_audioMonitor is not null)
            {
                StopAudioMonitor();
                if (_currentView == view)
                {
                    view.AudioTestButton.Content = "Test audio";
                    view.AudioTestStatusText.Visibility = Visibility.Collapsed;
                }
                return;
            }

            if (!CanTestAudio())
            {
                RenderMicrophoneSetup(view);
                view.AudioTestStatusText.Text = "Audio testing is available only while the active phone session is streaming microphone audio.";
                view.AudioTestStatusText.Visibility = Visibility.Visible;
                return;
            }

            generation = Interlocked.Increment(ref _audioMonitorGeneration);
            view.AudioTestButton.Content = "Opening audio…";
            view.AudioTestStatusText.Visibility = Visibility.Collapsed;
            Task priorRetirement = GetAudioRetirement();
            IPhoneWebcamAudioMonitor? monitor = await Task.Run(async () =>
            {
                await priorRetirement.ConfigureAwait(false);
                if (!IsCurrentAudioMonitorRequest(generation))
                {
                    return null;
                }

                IPhoneWebcamAudioMonitor created = await _audioMonitorFactory(
                    message => ReportAudioMonitorFailure(generation, message)).ConfigureAwait(false);
                try
                {
                    if (IsCurrentAudioMonitorRequest(generation))
                    {
                        created.Start();
                        return created;
                    }
                }
                catch
                {
                    await created.DisposeAsync().ConfigureAwait(false);
                    throw;
                }

                await created.DisposeAsync().ConfigureAwait(false);
                return null;
            });

            if (monitor is null) return;
            if (_currentView != view || !IsCurrentAudioMonitorRequest(generation))
            {
                RetireAudioMonitor(monitor);
                return;
            }

            _audioMonitor = monitor;
            view.AudioTestButton.Content = "Stop audio test";
            view.AudioTestStatusText.Text = AudioTestPlaying;
            view.AudioTestStatusText.Visibility = Visibility.Visible;
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            if (generation == Volatile.Read(ref _audioMonitorGeneration) && _currentView == view)
            {
                view.AudioTestStatusText.Text = exception.Message;
                view.AudioTestStatusText.Visibility = Visibility.Visible;
            }
        }
    }

    private bool CanTestAudio()
    {
        PhoneWebcamActivity activity = _phoneWebcam.Activity;
        return _phoneWebcam.Status.IsInstalled &&
            activity.State == "streaming" &&
            activity.HasMicrophone &&
            _phoneWebcam.AudioTargetStatus.IsReady;
    }

    private bool IsCurrentAudioMonitorRequest(int generation) =>
        generation == Volatile.Read(ref _audioMonitorGeneration) && CanTestAudio();

    private bool HasPendingAudioOperation()
    {
        lock (_audioWorkLock)
        {
            return _audioOperations.Count > 0;
        }
    }

    private Task GetAudioRetirement()
    {
        lock (_audioWorkLock)
        {
            return _audioRetirement;
        }
    }

    private void StopAudioMonitor()
    {
        Interlocked.Increment(ref _audioMonitorGeneration);
        IPhoneWebcamAudioMonitor? monitor = Interlocked.Exchange(ref _audioMonitor, null);
        if (monitor is not null)
        {
            RetireAudioMonitor(monitor);
        }
    }

    private void RetireAudioMonitor(IPhoneWebcamAudioMonitor monitor)
    {
        lock (_audioWorkLock)
        {
            _audioRetirement = RetireAudioMonitorAsync(_audioRetirement, monitor);
        }
    }

    private static async Task RetireAudioMonitorAsync(
        Task previous,
        IPhoneWebcamAudioMonitor monitor)
    {
        try
        {
            await previous.ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
        }

        await Task.Run(async () => await monitor.DisposeAsync()).ConfigureAwait(false);
    }

    private void TrackAudioOperation(Task operation)
    {
        lock (_audioWorkLock)
        {
            _audioOperations.Add(operation);
        }
        _ = ClearAudioOperationAsync(operation);
    }

    private async Task ClearAudioOperationAsync(Task operation)
    {
        try
        {
            await operation.ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
        }

        lock (_audioWorkLock)
        {
            _audioOperations.Remove(operation);
        }

        if (!_owner.Dispatcher.HasShutdownStarted)
        {
            _ = _owner.Dispatcher.BeginInvoke(() =>
            {
                if (_currentView is not null)
                {
                    RenderMicrophoneSetup(_currentView);
                }
            });
        }
    }

    private async Task AwaitAudioQuiescenceAsync()
    {
        while (true)
        {
            Task[] operations;
            Task retirement;
            lock (_audioWorkLock)
            {
                operations = [.. _audioOperations];
                retirement = _audioRetirement;
            }

            try
            {
                await Task.WhenAll([.. operations, retirement]).ConfigureAwait(false);
            }
            catch (Exception exception) when (exception is not OutOfMemoryException)
            {
            }
            lock (_audioWorkLock)
            {
                // The UI notification runs independently of shutdown. Completed
                // operations have already handed any monitor off for retirement.
                _audioOperations.RemoveWhere(static operation => operation.IsCompleted);
                if (_audioOperations.Count == 0 && _audioRetirement.IsCompleted)
                {
                    return;
                }
            }
        }
    }

    private void ReportAudioMonitorFailure(int generation, string message)
    {
        if (_owner.Dispatcher.HasShutdownStarted)
        {
            return;
        }

        _owner.Dispatcher.BeginInvoke(async () =>
        {
            if (generation != Volatile.Read(ref _audioMonitorGeneration))
            {
                return;
            }

            PhoneWebcamPageView? failedView = _currentView;
            StopAudioMonitor();
            await AwaitAudioQuiescenceAsync();
            if (failedView is not null &&
                ReferenceEquals(_currentView, failedView) &&
                generation + 1 == Volatile.Read(ref _audioMonitorGeneration))
            {
                failedView.AudioTestButton.Content = "Test audio";
                failedView.AudioTestStatusText.Text = message;
                failedView.AudioTestStatusText.Visibility = Visibility.Visible;
            }
        });
    }

    private IPhoneWebcamPreviewSession? DetachPreview()
    {
        Interlocked.Increment(ref _previewGeneration);
        _currentView?.ClearPreviewFrame();
        _currentView = null;
        _renderedInstallationStatus = null;
        _renderedActivityState = null;
        _previewRequested = false;
        IPhoneWebcamPreviewSession? preview = Interlocked.Exchange(ref _preview, null);
        lock (_previewLock)
        {
            ClearPendingPreviewFrame();
        }
        return preview;
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _phoneWebcam.ActivityChanged -= OnActivityChanged;
        _phoneWebcam.StatusChanged -= OnStatusChanged;
        StopPreview();
    }

    private void RetryPreview(PhoneWebcamPageView view)
    {
        if (_currentView != view || _preview is not null || _previewRequested ||
            !_phoneWebcam.Status.IsInstalled || _phoneWebcam.Activity.State != "streaming")
        {
            return;
        }

        view.ShowOpeningPreview();
        _previewRequested = true;
        TryStartPreview();
    }

    private void TryStartPreview()
    {
        if (_disposed || _currentView is null || !_previewRequested || !_previewRetirement.IsCompleted ||
            !_phoneWebcam.Status.IsInstalled || _phoneWebcam.Activity.State != "streaming")
        {
            return;
        }

        _previewRequested = false;
        int generation = Volatile.Read(ref _previewGeneration);
        try
        {
            _preview = _previewFactory(
                frame => QueueFrame(generation, frame),
                message => ReportPreviewFailure(generation, message));
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            ReportPreviewFailure(generation, "Voltura Air could not start its Windows camera preview.");
        }
    }

    private void QueueFrame(int generation, PhoneWebcamPreviewFrame frame)
    {
        if (generation != Volatile.Read(ref _previewGeneration))
        {
            frame.Dispose();
            return;
        }

        PhoneWebcamPreviewFrame? rejected = null;
        lock (_previewLock)
        {
            if (generation != Volatile.Read(ref _previewGeneration))
            {
                rejected = frame;
            }
            else
            {
                QueuedPreviewFrame? displaced = _pendingFrame;
                _pendingFrame = new QueuedPreviewFrame(generation, frame);
                displaced?.Dispose();
            }
        }
        rejected?.Dispose();
        if (rejected is not null)
        {
            return;
        }

        if (Interlocked.Exchange(ref _renderQueued, 1) == 0)
        {
            PostPreviewRender();
        }
    }

    private void RenderLatestFrame()
    {
        QueuedPreviewFrame? queued;
        lock (_previewLock)
        {
            queued = _pendingFrame;
            _pendingFrame = null;
        }

        try
        {
            if (queued is { } current &&
                current.Generation == Volatile.Read(ref _previewGeneration) &&
                _currentView is not null)
            {
                _currentView.SetPreviewFrame(current.Frame);
            }
        }
        finally
        {
            queued?.Dispose();
            Interlocked.Exchange(ref _renderQueued, 0);
        }

        bool hasAnotherFrame;
        lock (_previewLock)
        {
            hasAnotherFrame = _pendingFrame is not null && Interlocked.Exchange(ref _renderQueued, 1) == 0;
        }
        if (hasAnotherFrame) PostPreviewRender();
    }

    private void PostPreviewRender()
    {
        DispatcherOperation operation = _owner.Dispatcher.InvokeAsync(RenderLatestFrame, DispatcherPriority.Render);
        operation.Aborted += (_, _) => DiscardPendingPreviewFrame();
        if (operation.Status == DispatcherOperationStatus.Aborted) DiscardPendingPreviewFrame();
    }

    private void DiscardPendingPreviewFrame()
    {
        lock (_previewLock)
        {
            ClearPendingPreviewFrame();
            Interlocked.Exchange(ref _renderQueued, 0);
        }
    }

    private void ClearPendingPreviewFrame()
    {
        _pendingFrame?.Dispose();
        _pendingFrame = null;
    }

    private void ReportPreviewFailure(int generation, string message)
    {
        if (_owner.Dispatcher.HasShutdownStarted)
        {
            return;
        }
        _owner.Dispatcher.BeginInvoke(() =>
        {
            if (_currentView is null || generation != Volatile.Read(ref _previewGeneration))
            {
                return;
            }

            Interlocked.Increment(ref _previewGeneration);
            lock (_previewLock) ClearPendingPreviewFrame();
            BeginPreviewRetirement(Interlocked.Exchange(ref _preview, null));
            _currentView.ShowPreviewFailure(message);
        });
    }

    private void OnActivityChanged(object? sender, EventArgs args)
    {
        if (_owner.Dispatcher.HasShutdownStarted)
        {
            return;
        }

        bool wasStreaming = _phoneWebcam.Activity.State == "streaming";
        _owner.Dispatcher.BeginInvoke(() =>
        {
            if (_currentView is not { } view)
            {
                return;
            }

            PhoneWebcamFeatureStatus status = _phoneWebcam.Status;
            PhoneWebcamActivity activity = _phoneWebcam.Activity;
            if (wasStreaming && status.IsInstalled && activity.State == "streaming" &&
                _renderedActivityState == "streaming")
            {
                RenderSessionStatus(view, status, activity);
                RenderAudioCapability(view);
                return;
            }
            if (_renderedActivityState != activity.State || (!wasStreaming && activity.State == "streaming"))
            {
                _refresh();
            }
        });
    }

    private void OnStatusChanged(object? sender, EventArgs args)
    {
        if (_owner.Dispatcher.HasShutdownStarted)
        {
            return;
        }

        _owner.Dispatcher.BeginInvoke(() =>
        {
            if (_currentView is not { } view) return;

            if (_renderedInstallationStatus != _phoneWebcam.Status)
            {
                _refresh();
            }
            else
            {
                RenderAudioCapability(view);
            }
        });
    }

    private static string DescribeActivity(PhoneWebcamActivity activity)
    {
        return activity.State switch
        {
            "connecting" => "Connecting",
            "streaming" when activity.Width.HasValue && activity.Height.HasValue =>
                $"Streaming · {activity.Width}×{activity.Height}",
            "streaming" => "Streaming",
            _ => string.Empty
        };
    }

    private static void RenderSessionStatus(
        PhoneWebcamPageView view,
        PhoneWebcamFeatureStatus status,
        PhoneWebcamActivity activity)
    {
        string sessionStatus = status.IsInstalled ? DescribeActivity(activity) : status.Message;
        view.SessionStatusText.Text = sessionStatus;
        view.SessionStatusText.Visibility = string.IsNullOrWhiteSpace(sessionStatus)
            ? Visibility.Collapsed
            : Visibility.Visible;
    }

    private static string DescribeInstallation(PhoneWebcamFeatureStatus status) => status.State switch
    {
        PhoneWebcamFeatureState.Installed when status.HasError => "Needs attention",
        PhoneWebcamFeatureState.Installed => "Ready",
        PhoneWebcamFeatureState.NotInstalled => "Not enabled",
        PhoneWebcamFeatureState.NeedsCleanup => "Needs attention",
        PhoneWebcamFeatureState.UpdateRequired => "Update available",
        PhoneWebcamFeatureState.Removing => "Removing…",
        PhoneWebcamFeatureState.Failed => "Needs attention",
        _ => "Unavailable"
    };

    private readonly record struct QueuedPreviewFrame(int Generation, PhoneWebcamPreviewFrame Frame) : IDisposable
    {
        public void Dispose() => Frame.Dispose();
    }
}
