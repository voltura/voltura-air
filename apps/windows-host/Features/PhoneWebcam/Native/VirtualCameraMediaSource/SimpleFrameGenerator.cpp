// Adapted from Microsoft's Windows Camera virtual-camera sample.
// Copyright (C) Microsoft Corporation. All rights reserved.

#include "pch.h"
#include <new>

namespace
{
#ifdef VOLTURA_AIR_ISOLATED_CAMERA_TEST
    // An unregistered test source must never attach to a running user's pipe.
    constexpr wchar_t PipePath[] = L"";
#else
    constexpr wchar_t PipePath[] = L"\\\\.\\pipe\\VolturaAirWebcam-v1";
#endif
    constexpr wchar_t OwnerKey[] = L"SOFTWARE\\Classes\\CLSID\\{50AAB70E-38BA-403E-A55B-58F2BCABE4FB}";
    constexpr DWORD ProtocolVersion = 1;
    constexpr DWORD Nv12Format = 1;
    constexpr DWORD HeaderBytes = 40;
    constexpr DWORD FrameWidth = 1920;
    constexpr DWORD FrameHeight = 1080;
    constexpr DWORD FrameBytes = FrameWidth * FrameHeight * 3 / 2;
    constexpr DWORD ReconnectDelayMilliseconds = 250;
    constexpr DWORD RecordTransferTimeoutMilliseconds = 3000;

    DWORD ReadUInt32(const BYTE* value)
    {
        return static_cast<DWORD>(value[0]) |
            (static_cast<DWORD>(value[1]) << 8) |
            (static_cast<DWORD>(value[2]) << 16) |
            (static_cast<DWORD>(value[3]) << 24);
    }

    uint64_t ReadUInt64(const BYTE* value)
    {
        return static_cast<uint64_t>(ReadUInt32(value)) |
            (static_cast<uint64_t>(ReadUInt32(value + 4)) << 32);
    }

    struct SampleBufferLock
    {
        IMF2DBuffer2* buffer;
        ~SampleBufferLock() { if (buffer != nullptr) buffer->Unlock2D(); }

        HRESULT Unlock()
        {
            IMF2DBuffer2* locked = buffer;
            buffer = nullptr;
            return locked->Unlock2D();
        }
    };
}

SimpleFrameGenerator::SimpleFrameGenerator()
{
    m_stopEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (m_stopEvent == nullptr)
    {
        m_eventError = HRESULT_FROM_WIN32(GetLastError());
        return;
    }
    m_ioEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (m_ioEvent == nullptr) m_eventError = HRESULT_FROM_WIN32(GetLastError());
}

SimpleFrameGenerator::~SimpleFrameGenerator()
{
    m_stop = true;
    if (m_stopEvent != nullptr) SetEvent(m_stopEvent);
    if (m_reader.joinable()) m_reader.join();
    if (m_ioEvent != nullptr) CloseHandle(m_ioEvent);
    if (m_stopEvent != nullptr) CloseHandle(m_stopEvent);
}

HRESULT SimpleFrameGenerator::ValidateMediaType(_In_ IMFMediaType* mediaType)
{
    RETURN_HR_IF_NULL(E_INVALIDARG, mediaType);
    GUID majorType, subtype;
    RETURN_IF_FAILED(mediaType->GetGUID(MF_MT_MAJOR_TYPE, &majorType));
    RETURN_HR_IF(MF_E_INVALIDMEDIATYPE, majorType != MFMediaType_Video);
    RETURN_IF_FAILED(mediaType->GetGUID(MF_MT_SUBTYPE, &subtype));
    RETURN_HR_IF(MF_E_UNSUPPORTED_FORMAT, subtype != MFVideoFormat_NV12);
    UINT32 width, height;
    RETURN_IF_FAILED(MFGetAttributeSize(mediaType, MF_MT_FRAME_SIZE, &width, &height));
    RETURN_HR_IF(MF_E_INVALIDMEDIATYPE, width != FrameWidth || height != FrameHeight);
    UINT32 rateNumerator, rateDenominator;
    RETURN_IF_FAILED(MFGetAttributeRatio(mediaType, MF_MT_FRAME_RATE, &rateNumerator, &rateDenominator));
    RETURN_HR_IF(MF_E_INVALIDMEDIATYPE, rateDenominator == 0 ||
        rateNumerator != 30ull * rateDenominator);
    return S_OK;
}

HRESULT SimpleFrameGenerator::Start()
{
    RETURN_IF_FAILED(m_eventError);
    if (!m_reader.joinable())
    {
        try
        {
            m_reader = std::thread([this]() { RunPipeReader(); });
        }
        catch (const std::system_error&)
        {
            return HRESULT_FROM_WIN32(ERROR_NO_SYSTEM_RESOURCES);
        }
        catch (const std::bad_alloc&)
        {
            return E_OUTOFMEMORY;
        }
    }
    return S_OK;
}

HRESULT SimpleFrameGenerator::CreateFrame(
    _Inout_updates_bytes_(length) BYTE* buffer,
    _In_ DWORD length,
    _In_ LONG pitch)
{
    RETURN_HR_IF_NULL(E_INVALIDARG, buffer);
    RETURN_HR_IF(E_INVALIDARG, pitch < static_cast<LONG>(FrameWidth));
    const uint64_t required = static_cast<uint64_t>(pitch) * (FrameHeight * 3 / 2 - 1) + FrameWidth;
    RETURN_HR_IF(MF_E_BUFFERTOOSMALL, length < required);
    if (!CopyLatestFrame(buffer, pitch)) FillWaitingFrame(buffer, pitch);
    return S_OK;
}

HRESULT SimpleFrameGenerator::WriteSample(_In_ IMF2DBuffer2& buffer)
{
    BYTE* scanlineZero = nullptr;
    BYTE* bufferStart = nullptr;
    LONG pitch = 0;
    DWORD bufferLength = 0;
    RETURN_IF_FAILED(buffer.Lock2DSize(MF2DBuffer_LockFlags_Write,
        &scanlineZero, &pitch, &bufferStart, &bufferLength));
    SampleBufferLock lock{ &buffer };

    const auto scanline = reinterpret_cast<uintptr_t>(scanlineZero);
    const auto start = reinterpret_cast<uintptr_t>(bufferStart);
    RETURN_HR_IF(E_INVALIDARG, bufferStart == nullptr || scanline < start || scanline - start > bufferLength);
    const DWORD visibleBufferLength = bufferLength - static_cast<DWORD>(scanline - start);
    RETURN_IF_FAILED(CreateFrame(scanlineZero, visibleBufferLength, pitch));
    return lock.Unlock();
}

void SimpleFrameGenerator::RunPipeReader()
{
    while (!m_stop)
    {
        // The host checks the Frame Server identity and does not need its privileges.
        HANDLE pipe = CreateFileW(PipePath, GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING,
            FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr);
        if (pipe != INVALID_HANDLE_VALUE)
        {
            if (!m_stop && VerifyServer(pipe)) ReadConnection(pipe);
            CloseHandle(pipe);
        }
        WaitForSingleObject(m_stopEvent, ReconnectDelayMilliseconds);
    }
}

void SimpleFrameGenerator::ReadConnection(HANDLE pipe)
{
    const BYTE handshake[8] = { 'V', 'A', 'W', 'H', 1, 0, 0, 0 };
    OVERLAPPED operation{};
    operation.hEvent = m_ioEvent;
    DWORD written = 0;
    const BOOL completed = WriteFile(pipe, handshake, sizeof(handshake), nullptr, &operation);
    if (CompleteIo(pipe, operation, completed, written, RecordTransferTimeoutMilliseconds) &&
        written == sizeof(handshake))
    {
        while (!m_stop && ReadFrame(pipe)) { }
    }

    std::lock_guard guard(m_frameLock);
    m_hasFrame = false;
    m_latestSequence = 0;
}

bool SimpleFrameGenerator::ReadFrame(HANDLE pipe)
{
    BYTE header[HeaderBytes]{};
    if (!ReadExact(pipe, header, HeaderBytes, true)) return false;
    if (ReadUInt32(header + 4) != ProtocolVersion) return false;
    if (memcmp(header, "VAWC", 4) == 0)
    {
        std::lock_guard guard(m_frameLock);
        m_hasFrame = false;
        return true;
    }
    if (memcmp(header, "VAWF", 4) != 0 ||
        ReadUInt32(header + 24) != FrameWidth || ReadUInt32(header + 28) != FrameHeight ||
        ReadUInt32(header + 32) != Nv12Format || ReadUInt32(header + 36) != FrameBytes)
    {
        return false;
    }
    const uint64_t sequence = ReadUInt64(header + 8);
    if (sequence == 0 || sequence <= m_latestSequence) return false;
    if (!m_readFrame) m_readFrame.reset(new (std::nothrow) BYTE[FrameBytes]);
    if (!m_readFrame || !ReadExact(pipe, m_readFrame.get(), FrameBytes)) return false;
    {
        std::lock_guard guard(m_frameLock);
        m_latestFrame.swap(m_readFrame);
        if (!m_hasFrame) m_cadence = {};
        m_cadence.Arrive(MFGetSystemTime());
        m_hasFrame = true;
        m_latestSequence = sequence;
    }
    return true;
}

bool SimpleFrameGenerator::VerifyServer(HANDLE pipe) const
{
    DWORD serverProcessId = 0;
    if (!GetNamedPipeServerProcessId(pipe, &serverProcessId)) return false;
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, serverProcessId);
    if (process == nullptr) return false;
    HANDLE token = nullptr;
    if (!OpenProcessToken(process, TOKEN_QUERY, &token))
    {
        CloseHandle(process);
        return false;
    }
    alignas(TOKEN_USER) BYTE tokenBuffer[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
    DWORD tokenBytes = 0;
    const bool readToken = GetTokenInformation(token, TokenUser, tokenBuffer, sizeof(tokenBuffer), &tokenBytes);
    CloseHandle(token);
    CloseHandle(process);
    if (!readToken) return false;

    wchar_t ownerSid[184]{};
    DWORD ownerBytes = sizeof(ownerSid);
    if (RegGetValueW(HKEY_LOCAL_MACHINE, OwnerKey, L"OwnerSid", RRF_RT_REG_SZ, nullptr,
        ownerSid, &ownerBytes) != ERROR_SUCCESS) return false;
    PSID expectedSid = nullptr;
    if (!ConvertStringSidToSidW(ownerSid, &expectedSid)) return false;
    const bool matches = EqualSid(reinterpret_cast<TOKEN_USER*>(tokenBuffer)->User.Sid, expectedSid) != FALSE;
    LocalFree(expectedSid);
    return matches;
}

bool SimpleFrameGenerator::ReadExact(HANDLE pipe, BYTE* destination, DWORD length, bool allowIdle) const
{
    ULONGLONG deadline = GetTickCount64() + RecordTransferTimeoutMilliseconds;
    DWORD offset = 0;
    while (offset < length && !m_stop)
    {
        const ULONGLONG now = GetTickCount64();
        if (!allowIdle && now >= deadline) return false;
        const DWORD timeout = allowIdle ? INFINITE : static_cast<DWORD>(deadline - now);
        OVERLAPPED operation{};
        operation.hEvent = m_ioEvent;
        DWORD read = 0;
        const BOOL completed = ReadFile(pipe, destination + offset, length - offset, nullptr, &operation);
        if (!CompleteIo(pipe, operation, completed, read, timeout) || read == 0) return false;
        if (allowIdle)
        {
            // The server can sit idle without an active phone. Only incomplete
            // records and their payloads need a transfer deadline.
            allowIdle = false;
            deadline = GetTickCount64() + RecordTransferTimeoutMilliseconds;
        }
        offset += read;
    }
    return !m_stop && offset == length;
}

bool SimpleFrameGenerator::CompleteIo(HANDLE pipe, OVERLAPPED& operation, BOOL completed, DWORD& transferred, DWORD timeout) const
{
    if (!completed)
    {
        if (GetLastError() != ERROR_IO_PENDING) return false;
        const HANDLE events[] = { m_stopEvent, operation.hEvent };
        if (WaitForMultipleObjects(2, events, FALSE, timeout) != WAIT_OBJECT_0 + 1)
        {
            CancelIoEx(pipe, &operation);
            // Cancellation must finish before the request and its buffer leave scope.
            GetOverlappedResult(pipe, &operation, &transferred, TRUE);
            return false;
        }
    }
    return GetOverlappedResult(pipe, &operation, &transferred, FALSE) != FALSE;
}

LONGLONG SimpleFrameGenerator::NextSampleInterval(bool restart)
{
    std::lock_guard guard(m_frameLock);
    return m_hasFrame ? m_cadence.NextInterval(MFGetSystemTime(), restart) : CameraFrameCadence::Duration;
}

bool SimpleFrameGenerator::CopyLatestFrame(BYTE* buffer, LONG pitch)
{
    std::lock_guard guard(m_frameLock);
    if (!m_hasFrame) return false;
    if (pitch == static_cast<LONG>(FrameWidth))
    {
        memcpy(buffer, m_latestFrame.get(), FrameBytes);
        return true;
    }
    for (DWORD row = 0; row < FrameHeight; ++row)
        memcpy(buffer + row * pitch, m_latestFrame.get() + row * FrameWidth, FrameWidth);
    BYTE* destinationUv = buffer + static_cast<size_t>(pitch) * FrameHeight;
    const BYTE* sourceUv = m_latestFrame.get() + FrameWidth * FrameHeight;
    for (DWORD row = 0; row < FrameHeight / 2; ++row)
        memcpy(destinationUv + row * pitch, sourceUv + row * FrameWidth, FrameWidth);
    return true;
}

void SimpleFrameGenerator::FillWaitingFrame(BYTE* buffer, LONG pitch) const
{
    for (DWORD row = 0; row < FrameHeight; ++row)
    {
        BYTE* y = buffer + row * pitch;
        memset(y, 32, FrameWidth);
        if (row >= 500 && row < 580) memset(y + 560, 180, 800);
    }
    BYTE* uv = buffer + static_cast<size_t>(pitch) * FrameHeight;
    for (DWORD row = 0; row < FrameHeight / 2; ++row) memset(uv + row * pitch, 128, FrameWidth);
}
