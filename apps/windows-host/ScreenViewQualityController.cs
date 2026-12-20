namespace VolturaAir.Host;

internal readonly record struct ScreenViewQualityProfile(
    int Width,
    int Height,
    int FramesPerSecond,
    int RequiredBitrate,
    int TargetBitrate)
{
    public ScreenViewCaptureProfile CaptureProfile => new(Width, Height, FramesPerSecond);
}

internal readonly record struct ScreenViewReceiverQuality(
    int Width,
    int Height,
    double FramesPerSecond,
    int FramesDecoded,
    int FramesDropped,
    int FreezeCount,
    int PacketsLost);

internal sealed class ScreenViewQualityController
{
    private const int DirectMaximumBitrate = 100_000_000;
    private const int DataSaverMaximumBitrate = 4_000_000;
    private const int DataSaverMaximumWidth = 1920;
    private const int DataSaverMaximumHeight = 1080;
    private static readonly double[] ResolutionScales = [1d, 0.875d, 0.75d, 2d / 3d, 0.625d, 0.5d, 0.375d, 1d / 3d, 0.25d];
    private static readonly int[] FrameRates = [60, 30, 20, 15, 10, 7, 5];
    private static readonly TimeSpan BackpressureWindow = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan BackpressureChangeSpacing = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan HealthyUpgradeDelay = TimeSpan.FromSeconds(6);
    private static readonly TimeSpan EstimateWindow = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan UpgradeTrial = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan FailedUpgradeCooldown = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan UnsupportedProfileRetryCooldown = TimeSpan.FromSeconds(60);
    private readonly Lock _gate = new();
    private ScreenViewDelivery _delivery = new();
    private readonly DirectScreenQualityMode _mode;
    private readonly int _maximumBitrate;
    private readonly bool _isBitrateConstrained;
    private readonly int _reservedBitrate;
    private List<ScreenViewQualityProfile> _profiles;
    private DateTimeOffset[] _unsupportedUntil;
    private int _index;
    private int _consecutiveUnhealthy;
    private int _backpressureCount;
    private DateTimeOffset _backpressureWindowStarted;
    private DateTimeOffset _lastBackpressureChange = DateTimeOffset.MinValue;
    private DateTimeOffset? _healthySince;
    private DateTimeOffset? _lowRateSince;
    private (int Rate, DateTimeOffset At) _lastEstimate;
    private (int Rate, bool Delivered) _trialEstimate;
    private int? _upgradeTrialPreviousIndex;
    private DateTimeOffset _upgradeTrialUntil;

    public ScreenViewQualityController(
        ScreenViewSource source,
        DirectScreenQualityMode mode,
        int? maximumBitrate = null,
        int reservedBitrate = 0)
    {
        _mode = mode;
        _isBitrateConstrained = maximumBitrate is not null;
        _reservedBitrate = Math.Max(0, reservedBitrate);
        _maximumBitrate = Math.Max(500_000, Math.Min(
            maximumBitrate ?? DirectMaximumBitrate,
            mode == DirectScreenQualityMode.DataSaver ? DataSaverMaximumBitrate : DirectMaximumBitrate) - _reservedBitrate);
        _profiles = CreateProfiles(source, mode, _maximumBitrate, _reservedBitrate);
        _unsupportedUntil = new DateTimeOffset[_profiles.Count];
        _index = _isBitrateConstrained ? FindHighestAffordableProfile(_maximumBitrate) : FindInitialDirectProfile();
    }

    public ScreenViewQualityProfile Current
    {
        get { lock (_gate) return _profiles[_index]; }
    }

    public bool SetSource(ScreenViewSource source)
    {
        lock (_gate)
        {
            ScreenViewQualityProfile previous = _profiles[_index];
            _profiles = CreateProfiles(source, _mode, _maximumBitrate, _reservedBitrate);
            _unsupportedUntil = new DateTimeOffset[_profiles.Count];
            _index = _isBitrateConstrained ? FindHighestAffordableProfile(_maximumBitrate) : FindInitialDirectProfile();
            _delivery = new();
            ResetObservations();
            return _profiles[_index] != previous;
        }
    }

    public void ReportFrameSent(int encodedBytes, DateTimeOffset now)
    {
        lock (_gate) _delivery.Sent(encodedBytes, now);
    }

    public void ReportVideoIdle(DateTimeOffset now)
    {
        lock (_gate)
        {
            if (_delivery.Idle(now)) _lowRateSince = null;
        }
    }

    public bool ReportBackpressure(DateTimeOffset now)
    {
        lock (_gate)
        {
            if (_backpressureCount == 0 || now - _backpressureWindowStarted > BackpressureWindow)
            {
                _backpressureWindowStarted = now;
                _backpressureCount = 1;
                return false;
            }
            _backpressureCount++;
            if (_backpressureCount < 3) return false;
            _backpressureCount = 0;
            if (now - _lastBackpressureChange < BackpressureChangeSpacing) return false;
            ExpireUpgradeTrial(now);
            if (!RollBackUpgradeTrial(now) && !MoveWorse()) return false;
            _lastBackpressureChange = now;
            return true;
        }
    }

    // A sharp capacity drop can build seconds of backlog before two decoder
    // reports arrive. Require fresh, sustained evidence before skipping profiles.
    public bool ReportReceiverBitrate(int bitrate, DateTimeOffset now)
    {
        lock (_gate)
        {
            _lastEstimate = (bitrate, now);
            if (bitrate <= 0 || bitrate >= _profiles[_index].TargetBitrate / 2 ||
                _delivery.IsEstimateLagging(bitrate, now) ||
                (_upgradeTrialPreviousIndex is not null && now <= _upgradeTrialUntil &&
                    _consecutiveUnhealthy == 0 && _trialEstimate.Rate > 0 && bitrate >= _trialEstimate.Rate))
            {
                _lowRateSince = null;
                return false;
            }
            if (_lowRateSince is not { } since || now - since > EstimateWindow)
            {
                _lowRateSince = now;
                return false;
            }
            if (now - since < TimeSpan.FromMilliseconds(150)) return false;
            _lowRateSince = null;
            // If the previous rate was actually delivered, a modest dip during
            // an upgrade should undo that trial before abandoning more profiles.
            if (_trialEstimate.Delivered && now <= _upgradeTrialUntil &&
                bitrate >= _trialEstimate.Rate / 2 && RollBackUpgradeTrial(now)) return true;
            return ReduceToBudget(bitrate - _reservedBitrate, now);
        }
    }

    private bool ReduceToBudget(int budget, DateTimeOffset now)
    {
        int next = FindHighestAffordableProfile(budget);
        while (next < _profiles.Count && now < _unsupportedUntil[next]) next++;
        if (next <= _index || next == _profiles.Count) return false;

        ExpireUpgradeTrial(now);
        RollBackUpgradeTrial(now);
        _index = Math.Max(_index, next);
        ResetObservations();
        return true;
    }

    public bool ReportReceiverQuality(ScreenViewReceiverQuality quality, DateTimeOffset now)
    {
        lock (_gate)
        {
            ExpireUpgradeTrial(now);
            int estimate = now - _lastEstimate.At <= EstimateWindow ? _lastEstimate.Rate : 0;
            ScreenViewDeliveryState state = _delivery.Observe(quality, _profiles[_index].FramesPerSecond, estimate, now);
            if (state == ScreenViewDeliveryState.SlowStart)
            {
                int budget = quality.FramesDecoded > 0
                    ? RelayTurnConfiguration.HighBitrate
                    : RelayTurnConfiguration.DataSaverBitrate;
                return ReduceToBudget(budget - _reservedBitrate, now);
            }

            _consecutiveUnhealthy = state == ScreenViewDeliveryState.Unhealthy ? _consecutiveUnhealthy + 1 : 0;
            if (_consecutiveUnhealthy >= 2)
            {
                if (!RollBackUpgradeTrial(now)) return MoveWorse();
                // Reverting to the old rate alone can leave seconds of pictures
                // in flight. Give them room to drain only if capacity also fell
                // materially below the estimate that sustained the old rate.
                if (estimate > 0 && _trialEstimate.Delivered && estimate < _trialEstimate.Rate * 0.85 &&
                    estimate < _profiles[_index].TargetBitrate)
                    MoveWorse();
                return true;
            }

            if (state != ScreenViewDeliveryState.Healthy)
            {
                _healthySince = null;
                return false;
            }

            // Playback during a successful trial counts toward the next step.
            _healthySince ??= now;
            if (_upgradeTrialPreviousIndex is not null || now - _healthySince < HealthyUpgradeDelay) return false;
            int better = FindNextAvailableBetter(now);
            // Wait longer before doubling the bitrate for the same picture.
            // Smaller steps can use the normal trial even when REMB lags.
            if (better >= 0 && estimate > 0 && _profiles[better].CaptureProfile == _profiles[_index].CaptureProfile &&
                _profiles[better].RequiredBitrate >= 2 * _profiles[_index].TargetBitrate &&
                estimate < _profiles[better].RequiredBitrate * 0.9 && now - _healthySince < HealthyUpgradeDelay * 3)
                return false;
            // Count the first interval on the new profile when the receiver
            // confirmed delivery. A shortfall during the trial resets it.
            _healthySince = _delivery.ConfirmedEstimate ? now : null;
            if (better < 0) return false;
            int previousIndex = _index;
            _lowRateSince = null;
            _backpressureCount = 0;
            _index = better;
            _upgradeTrialPreviousIndex = previousIndex;
            // Estimates can lag a successful profile change. An unchanged, healthy
            // estimate from the previous profile is not evidence of a sudden drop.
            _trialEstimate = estimate >= _profiles[previousIndex].TargetBitrate / 2 || _delivery.ConfirmedEstimate
                ? (estimate, _delivery.ConfirmedEstimate) : default;
            _upgradeTrialUntil = now + UpgradeTrial;
            return true;
        }
    }

    public bool ReportProfileUnsupported(DateTimeOffset now)
    {
        lock (_gate)
        {
            _unsupportedUntil[_index] = now + UnsupportedProfileRetryCooldown;
            _upgradeTrialPreviousIndex = null;
            return MoveWorse();
        }
    }

    internal static List<ScreenViewQualityProfile> CreateProfiles(
        ScreenViewSource source,
        DirectScreenQualityMode mode,
        int maximumBitrate,
        int reservedBitrate = 0)
    {
        (int sourceWidth, int sourceHeight) =
            FitWithinFrameLimit(source.Width, source.Height, ScreenViewH264Limits.Level52.MaximumMacroblocksPerFrame);
        (int floorWidth, int floorHeight) = ReadabilityFloor(source, sourceWidth, sourceHeight);

        if (mode == DirectScreenQualityMode.DataSaver)
        {
            bool portrait = sourceHeight > sourceWidth;
            double saverScale = Math.Min(1d, Math.Min(
                (double)(portrait ? DataSaverMaximumHeight : DataSaverMaximumWidth) / sourceWidth,
                (double)(portrait ? DataSaverMaximumWidth : DataSaverMaximumHeight) / sourceHeight));
            sourceWidth = Even(sourceWidth * saverScale);
            sourceHeight = Even(sourceHeight * saverScale);
            double minimumScale = Math.Min(1d, Math.Max((portrait ? 180d : 320d) / sourceWidth, (portrait ? 320d : 180d) / sourceHeight));
            floorWidth = Even(sourceWidth * minimumScale);
            floorHeight = Even(sourceHeight * minimumScale);
            maximumBitrate = Math.Min(maximumBitrate, DataSaverMaximumBitrate);
        }

        var dimensions = new List<(int Width, int Height)> { (sourceWidth, sourceHeight) };
        if (mode != DirectScreenQualityMode.Quality)
        {
            dimensions.AddRange(ResolutionScales
                .Select(scale => (Width: Even(sourceWidth * scale), Height: Even(sourceHeight * scale)))
                .Where(size => size.Width >= floorWidth && size.Height >= floorHeight));
            dimensions.Add((floorWidth, floorHeight));
        }

        int initialRequiredBitrate = TargetBitrate(sourceWidth, sourceHeight, 30);
        List<ScreenViewQualityProfile> candidates = [.. dimensions
            .Distinct()
            .SelectMany(size => FrameRates.Select(fps => (size.Width, size.Height, Fps: fps)))
            .Where(item => MacroblocksPerFrame(item.Width, item.Height) * item.Fps <= ScreenViewH264Limits.Level52.MaximumMacroblocksPerSecond)
            .Select(item =>
            {
                int required = TargetBitrate(item.Width, item.Height, item.Fps);
                // A preset-sized estimate (e.g. 1080p30 at 8 Mbps) can absorb the small
                // audio allowance through compression without losing a resolution step.
                int target = Math.Min(maximumBitrate, required);
                if (mode == DirectScreenQualityMode.Quality && item.Fps == 30)
                    target = Math.Min(maximumBitrate, required + required / 4);
                if (required > target && required - target <= Math.Min(reservedBitrate, ScreenViewSystemAudioCapture.TransportAllowance))
                    required = target;
                return new ScreenViewQualityProfile(item.Width, item.Height, item.Fps, required, target);
            })
            .Where(profile =>
                profile.RequiredBitrate <= initialRequiredBitrate ||
                (profile.Width == sourceWidth && profile.Height == sourceHeight))
            .OrderByDescending(profile => profile.RequiredBitrate)
            .ThenByDescending(profile => (long)profile.Width * profile.Height)
            .ThenByDescending(profile => profile.FramesPerSecond)
            .Distinct()];

        var profiles = new List<ScreenViewQualityProfile>(candidates.Count);
        foreach (ScreenViewQualityProfile candidate in candidates)
        {
            if (profiles.Count == 0 || candidate.RequiredBitrate < profiles[^1].RequiredBitrate)
                profiles.Add(candidate);
        }
        if (profiles.Count == 0)
            throw new InvalidOperationException("The selected display does not permit a supported H.264 screen profile.");
        // Even at five fps a 4K desktop can require more than a slow link can
        // carry. Keep the final readable dimensions and adapt compression alone.
        if (profiles[^1].RequiredBitrate > profiles[^1].TargetBitrate)
            profiles[^1] = profiles[^1] with { RequiredBitrate = profiles[^1].TargetBitrate };
        AddBudget(RelayTurnConfiguration.StandardBitrate);
        AddBudget(RelayTurnConfiguration.DataSaverBitrate);
        return profiles;

        void AddBudget(int ceiling)
        {
            int budget = Math.Max(500_000, ceiling - reservedBitrate);
            if (budget < profiles[^1].TargetBitrate)
                profiles.Add(profiles[^1] with { RequiredBitrate = budget, TargetBitrate = budget });
        }
    }

    internal static (int Width, int Height) ReadabilityFloor(ScreenViewSource source)
    {
        (int width, int height) =
            FitWithinFrameLimit(source.Width, source.Height, ScreenViewH264Limits.Level52.MaximumMacroblocksPerFrame);
        return ReadabilityFloor(source, width, height);
    }

    private static (int Width, int Height) ReadabilityFloor(ScreenViewSource source, int maximumWidth, int maximumHeight)
    {
        double scale = Math.Min(1d, Math.Max(96d / Math.Max(96, source.EffectiveDpiX), 96d / Math.Max(96, source.EffectiveDpiY)));
        return (
            Math.Min(maximumWidth, Even(source.Width * scale)),
            Math.Min(maximumHeight, Even(source.Height * scale)));
    }

    private int FindInitialDirectProfile()
    {
        // The ladder is sorted by descending bitrate, then pixel count.
        int exact = _profiles.FindIndex(profile => profile.FramesPerSecond == 30);
        return exact >= 0 ? exact : FindHighestAffordableProfile(_maximumBitrate);
    }

    private int FindHighestAffordableProfile(int budget)
    {
        int found = _profiles.FindIndex(profile => profile.RequiredBitrate <= budget);
        return found < 0 ? _profiles.Count - 1 : found;
    }

    private int FindNextAvailableBetter(DateTimeOffset now)
    {
        int candidate = _index - 1;
        return candidate >= 0 &&
            now >= _unsupportedUntil[candidate] &&
            (!_isBitrateConstrained || _profiles[candidate].RequiredBitrate <= _maximumBitrate)
            ? candidate
            : -1;
    }

    private bool MoveWorse()
    {
        _lowRateSince = null;
        _consecutiveUnhealthy = 0;
        _healthySince = null;
        _upgradeTrialPreviousIndex = null;
        if (_index >= _profiles.Count - 1) return false;
        _backpressureCount = 0;
        _index++;
        return true;
    }

    private void ExpireUpgradeTrial(DateTimeOffset now)
    {
        if (_upgradeTrialPreviousIndex is not null && now > _upgradeTrialUntil)
            _upgradeTrialPreviousIndex = null;
    }

    private bool RollBackUpgradeTrial(DateTimeOffset now)
    {
        if (_upgradeTrialPreviousIndex is not int previous) return false;
        _unsupportedUntil[_index] = now + FailedUpgradeCooldown;
        _index = previous;
        _lowRateSince = null;
        _backpressureCount = 0;
        _upgradeTrialPreviousIndex = null;
        _consecutiveUnhealthy = 0;
        _healthySince = null;
        return true;
    }

    private void ResetObservations()
    {
        _lowRateSince = null;
        _consecutiveUnhealthy = 0;
        _backpressureCount = 0;
        _lastEstimate = default;
        _lastBackpressureChange = DateTimeOffset.MinValue;
        _healthySince = null;
        _upgradeTrialPreviousIndex = null;
    }

    private static int TargetBitrate(int width, int height, int framesPerSecond) =>
        (int)Math.Clamp((long)Math.Round(width * (double)height * framesPerSecond * (8_000_000d / (1920d * 1080d * 30d))), 500_000L, DirectMaximumBitrate);

    private static (int Width, int Height) FitWithinFrameLimit(int width, int height, int maximumMacroblocksPerFrame)
    {
        if (MacroblocksPerFrame(width, height) <= maximumMacroblocksPerFrame) return (Even(width), Even(height));
        double lower = 0;
        double upper = 1;
        for (int iteration = 0; iteration < 48; iteration++)
        {
            double scale = (lower + upper) / 2;
            if (MacroblocksPerFrame(Even(width * scale), Even(height * scale)) <= maximumMacroblocksPerFrame) lower = scale;
            else upper = scale;
        }
        return (Even(width * lower), Even(height * lower));
    }

    private static long MacroblocksPerFrame(int width, int height) =>
        (long)((width + 15) / 16) * ((height + 15) / 16);

    private static int Even(double value) => Math.Max(2, (int)Math.Floor(value) & ~1);
}
