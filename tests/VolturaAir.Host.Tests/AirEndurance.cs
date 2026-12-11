using System.Diagnostics;
using System.Globalization;

namespace VolturaAir.Host.Tests;

internal static class AirEndurance
{
    internal static async Task RunAsync(string scenario, Func<Task> exercise, int normal = 1, int extended = 100)
    {
        bool measure = Environment.GetEnvironmentVariable("VOLTURA_AIR_ENDURANCE") == "1";
        if (!measure)
        {
            for (int i = 0; i < normal; i++) await exercise();
            return;
        }

        var times = new double[extended];
        using var process = Process.GetCurrentProcess();
        for (int i = 0; i < times.Length; i++)
        {
            TestContext.Current.CancellationToken.ThrowIfCancellationRequested();
            long start = Stopwatch.GetTimestamp();
            await exercise();
            times[i] = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            if (i == 0 || (i + 1) % Math.Max(1, extended / 4) == 0)
            {
                process.Refresh();
                TestContext.Current.TestOutputHelper?.WriteLine(string.Create(CultureInfo.InvariantCulture,
                    $"{scenario} cycle={i + 1} handles={process.HandleCount} threads={process.Threads.Count} privateMiB={process.PrivateMemorySize64 / 1048576d:F1}"));
            }
        }
        Array.Sort(times);
        TestContext.Current.TestOutputHelper?.WriteLine(string.Create(CultureInfo.InvariantCulture,
            $"{scenario} count={extended} medianMs={times[(extended - 1) / 2]:F3} p95Ms={times[(int)Math.Ceiling(extended * 0.95) - 1]:F3} maxMs={times[^1]:F3}"));
    }
}
