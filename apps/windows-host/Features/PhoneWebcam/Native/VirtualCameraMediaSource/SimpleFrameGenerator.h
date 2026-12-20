// Adapted from Microsoft's Windows Camera virtual-camera sample.
// Copyright (C) Microsoft Corporation. All rights reserved.

#pragma once

#include <memory>
#include "CameraFrameCadence.h"

class SimpleFrameGenerator
{
public:
    SimpleFrameGenerator();
    ~SimpleFrameGenerator();
    SimpleFrameGenerator(const SimpleFrameGenerator&) = delete;
    SimpleFrameGenerator& operator=(const SimpleFrameGenerator&) = delete;

    static HRESULT ValidateMediaType(_In_ IMFMediaType* mediaType);
    HRESULT Start();
    LONGLONG NextSampleInterval(bool restart);
    HRESULT WriteSample(_In_ IMF2DBuffer2& buffer);

private:
    void RunPipeReader();
    void ReadConnection(HANDLE pipe);
    bool ReadFrame(HANDLE pipe);
    bool VerifyServer(HANDLE pipe) const;
    bool ReadExact(HANDLE pipe, BYTE* destination, DWORD length, bool allowIdle = false) const;
    bool CompleteIo(HANDLE pipe, OVERLAPPED& operation, BOOL completed, DWORD& transferred, DWORD timeout) const;
    HRESULT CreateFrame(_Inout_updates_bytes_(length) BYTE* buffer, _In_ DWORD length, _In_ LONG pitch);
    void FillWaitingFrame(BYTE* buffer, LONG pitch) const;
    bool CopyLatestFrame(BYTE* buffer, LONG pitch);

    HANDLE m_stopEvent = nullptr;
    HANDLE m_ioEvent = nullptr;
    HRESULT m_eventError = S_OK;
    std::thread m_reader;
    std::atomic<bool> m_stop = false;
    std::mutex m_frameLock;
    std::unique_ptr<BYTE[]> m_latestFrame;
    std::unique_ptr<BYTE[]> m_readFrame;
    bool m_hasFrame = false;
    uint64_t m_latestSequence = 0;
    CameraFrameCadence m_cadence;
};
