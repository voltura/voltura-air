using System.Security.Principal;

namespace VolturaAir.Host;

internal sealed class SingleInstanceCoordinator : IDisposable
{
    private const string NamePrefix = @"Local\VolturaAir.Host";
    private readonly EventWaitHandle _activationEvent;
    private readonly Mutex _instanceMutex;
    private readonly RegisteredWaitHandle _activationRegistration;
    private bool _disposed;

    private SingleInstanceCoordinator(Mutex instanceMutex, EventWaitHandle activationEvent, Action activationRequested)
    {
        _instanceMutex = instanceMutex;
        _activationEvent = activationEvent;
        _activationRegistration = ThreadPool.RegisterWaitForSingleObject(
            activationEvent,
            (_, timedOut) =>
            {
                if (!timedOut)
                {
                    activationRequested();
                }
            },
            null,
            Timeout.Infinite,
            executeOnlyOnce: false);
    }

    public static SingleInstanceCoordinator? TryAcquire(Action activationRequested)
    {
        using var identity = WindowsIdentity.GetCurrent();
        var userId = identity.User?.Value ?? Environment.UserName;
        return TryAcquire(
            $@"{NamePrefix}.Instance.{userId}",
            $@"{NamePrefix}.Activate.{userId}",
            activationRequested);
    }

    internal static SingleInstanceCoordinator? TryAcquire(string mutexName, string activationEventName, Action activationRequested)
    {
        Mutex? instanceMutex = new(initiallyOwned: false, mutexName);
        var ownsMutex = false;
        try
        {
            ownsMutex = TryAcquireOrActivateExisting(instanceMutex, activationEventName);
            if (!ownsMutex)
            {
                return null;
            }

            EventWaitHandle? activationEvent = new(false, EventResetMode.AutoReset, activationEventName);
            try
            {
                var coordinator = new SingleInstanceCoordinator(instanceMutex, activationEvent, activationRequested);
                instanceMutex = null;
                activationEvent = null;
                return coordinator;
            }
            finally
            {
                activationEvent?.Dispose();
            }
        }
        finally
        {
            if (ownsMutex) instanceMutex?.ReleaseMutex();
            instanceMutex?.Dispose();
        }
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _activationRegistration.Unregister(null);
        _activationEvent.Dispose();
        _instanceMutex.ReleaseMutex();
        _instanceMutex.Dispose();
    }

    private static bool TryAcquireOrActivateExisting(Mutex instanceMutex, string activationEventName)
    {
        for (var attempt = 0; attempt < 20; attempt += 1)
        {
            try
            {
                if (instanceMutex.WaitOne(0)) return true;
            }
            catch (AbandonedMutexException)
            {
                return true;
            }

            try
            {
                using var activationEvent = EventWaitHandle.OpenExisting(activationEventName);
                activationEvent.Set();
                return false;
            }
            catch (WaitHandleCannotBeOpenedException)
            {
                if (attempt < 19) Thread.Sleep(50);
            }
        }

        return false;
    }
}
