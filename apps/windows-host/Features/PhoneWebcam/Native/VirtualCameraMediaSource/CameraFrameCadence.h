#pragma once

#include <algorithm>
#include <cstdint>

// All times use Media Foundation's 100 ns units.
class CameraFrameCadence
{
public:
    static constexpr int64_t Duration = 10'000'000 / 30;

    void Arrive(int64_t now)
    {
        const auto span = now - m_arrival;
        if (!m_arrival || span <= 0 || span > 120 * Millisecond) m_interval = 0;
        else if (!m_interval) m_interval = span;
        else m_interval += (span - m_interval) / 16;
        m_arrival = now;
    }

    int64_t NextInterval(int64_t now, bool restart)
    {
        if (restart) m_offset = 0;
        const auto age = now - m_arrival;
        if (m_interval < 30 * Millisecond || m_interval > 36 * Millisecond ||
            age < 0 || age > 45 * Millisecond) return Duration;

        // A 30 Hz consumer polling just as the picture arrives alternates
        // repeats and skips. Steer toward the quiet middle of the frame,
        // keeping a 3 ms dead band for jitter and taking the shorter way.
        constexpr int64_t target = Duration / 2 - 2 * Millisecond;
        const auto error = target - age;
        const auto phase = error < -Duration / 2 ? error + Duration : error;
        if (phase >= -3 * Millisecond && phase <= 3 * Millisecond) return Duration;

        // Bound both the individual step and the total departure from 30 Hz.
        const auto step = phase > 0 ? Millisecond / 2 : -Millisecond / 2;
        const auto next = std::clamp(m_offset + step, -Duration / 2, Duration / 2);
        const auto delta = next - m_offset;
        m_offset = next;
        return Duration + delta;
    }

private:
    static constexpr int64_t Millisecond = 10'000;
    int64_t m_arrival = 0;
    int64_t m_interval = 0;
    int64_t m_offset = 0;
};
