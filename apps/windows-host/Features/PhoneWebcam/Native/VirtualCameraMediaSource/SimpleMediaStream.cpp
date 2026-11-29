//
// Copyright (C) Microsoft Corporation. All rights reserved.
//

#include "pch.h"

#define NUM_IMAGE_ROWS 1080
#define NUM_IMAGE_COLS 1920
#define FRAME_DURATION_100NS 333333

namespace winrt::WindowsSample::implementation
{
    HRESULT SimpleMediaStream::Initialize(
            _In_ SimpleMediaSource* pSource,
            _In_ DWORD dwStreamId,
            _In_ MFSampleAllocatorUsage allocatorUsage
        )
    {
        winrt::slim_lock_guard lock(m_Lock);

        wil::com_ptr_nothrow<IMFMediaTypeHandler> spTypeHandler;

        RETURN_HR_IF_NULL(E_INVALIDARG, pSource);

        m_dwStreamId = dwStreamId;
        m_allocatorUsage = allocatorUsage;

        // Initialize media type and set the video output media type.
        wil::com_ptr_nothrow<IMFMediaType> spMediaType;
        RETURN_IF_FAILED(MFCreateMediaType(&spMediaType));
        RETURN_IF_FAILED(spMediaType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video));
        RETURN_IF_FAILED(spMediaType->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12));
        RETURN_IF_FAILED(spMediaType->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive));
        RETURN_IF_FAILED(spMediaType->SetUINT32(MF_MT_ALL_SAMPLES_INDEPENDENT, TRUE));
        RETURN_IF_FAILED(MFSetAttributeSize(spMediaType.get(), MF_MT_FRAME_SIZE, NUM_IMAGE_COLS, NUM_IMAGE_ROWS));
        RETURN_IF_FAILED(MFSetAttributeRatio(spMediaType.get(), MF_MT_FRAME_RATE, 30, 1));
        constexpr UINT32 bitrate = NUM_IMAGE_COLS * NUM_IMAGE_ROWS * 12 * 30;
        RETURN_IF_FAILED(spMediaType->SetUINT32(MF_MT_AVG_BITRATE, bitrate));
        RETURN_IF_FAILED(MFSetAttributeRatio(spMediaType.get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1));

        RETURN_IF_FAILED(MFCreateAttributes(&m_spAttributes, 10));
        RETURN_IF_FAILED(_SetStreamAttributes(m_spAttributes.get()));

        RETURN_IF_FAILED(MFCreateEventQueue(&m_spEventQueue));

        // Initialize stream descriptors
        IMFMediaType* mediaTypes[] = { spMediaType.get() };
        RETURN_IF_FAILED(MFCreateStreamDescriptor(m_dwStreamId, ARRAYSIZE(mediaTypes), mediaTypes, &m_spStreamDesc));

        RETURN_IF_FAILED(m_spStreamDesc->GetMediaTypeHandler(&spTypeHandler));
        RETURN_IF_FAILED(spTypeHandler->SetCurrentMediaType(spMediaType.get()));
        RETURN_IF_FAILED(_SetStreamAttributes(m_spStreamDesc.get()));

        m_spMediaType = std::move(spMediaType);
        m_parent = pSource;
        return S_OK;
    }

    // IMFMediaEventGenerator
    IFACEMETHODIMP SimpleMediaStream::BeginGetEvent(
            _In_ IMFAsyncCallback* pCallback,
            _In_ IUnknown* punkState
        )
    {
        winrt::slim_lock_guard lock(m_Lock);

        RETURN_IF_FAILED(_CheckShutdownRequiresLock());
        RETURN_IF_FAILED(m_spEventQueue->BeginGetEvent(pCallback, punkState));

        return S_OK;
    }

    IFACEMETHODIMP SimpleMediaStream::EndGetEvent(
            _In_ IMFAsyncResult* pResult,
            _COM_Outptr_ IMFMediaEvent** ppEvent
        )
    {
        winrt::slim_lock_guard lock(m_Lock);

        RETURN_IF_FAILED(_CheckShutdownRequiresLock());
        RETURN_IF_FAILED(m_spEventQueue->EndGetEvent(pResult, ppEvent));

        return S_OK;
    }

    IFACEMETHODIMP SimpleMediaStream::GetEvent(
            _In_ DWORD dwFlags,
            _COM_Outptr_ IMFMediaEvent** ppEvent
        )
    {
        // NOTE:
        // GetEvent can block indefinitely, so we don't hold the lock.
        // This requires some juggling with the event queue pointer.

        wil::com_ptr_nothrow<IMFMediaEventQueue> spQueue;

        {
            winrt::slim_lock_guard lock(m_Lock);

            RETURN_IF_FAILED(_CheckShutdownRequiresLock());
            spQueue = m_spEventQueue;
        }

        // Now get the event.
        RETURN_IF_FAILED(spQueue->GetEvent(dwFlags, ppEvent));

        return S_OK;
    }

    IFACEMETHODIMP SimpleMediaStream::QueueEvent(
            _In_ MediaEventType eventType,
            _In_ REFGUID guidExtendedType,
            _In_ HRESULT hrStatus,
            _In_opt_ PROPVARIANT const* pvValue
        )
    {
        winrt::slim_lock_guard lock(m_Lock);

        RETURN_IF_FAILED(_CheckShutdownRequiresLock());
        RETURN_IF_FAILED(m_spEventQueue->QueueEventParamVar(eventType, guidExtendedType, hrStatus, pvValue));

        return S_OK;
    }

    // IMFMediaStream
    IFACEMETHODIMP SimpleMediaStream::GetMediaSource(
            _COM_Outptr_ IMFMediaSource** ppMediaSource
        )
    {
        winrt::slim_lock_guard lock(m_Lock);

        RETURN_HR_IF_NULL(E_POINTER, ppMediaSource);
        *ppMediaSource = nullptr;

        RETURN_IF_FAILED(_CheckShutdownRequiresLock());
        RETURN_IF_FAILED(m_parent.copy_to(ppMediaSource));

        return S_OK;
    }

    IFACEMETHODIMP SimpleMediaStream::GetStreamDescriptor(
            _COM_Outptr_ IMFStreamDescriptor** ppStreamDescriptor
        )
    {
        winrt::slim_lock_guard lock(m_Lock);

        RETURN_HR_IF_NULL(E_POINTER, ppStreamDescriptor);
        *ppStreamDescriptor = nullptr;

        RETURN_IF_FAILED(_CheckShutdownRequiresLock());

        if (m_spStreamDesc != nullptr)
        {
            RETURN_IF_FAILED(m_spStreamDesc.copy_to(ppStreamDescriptor));
        }
        else
        {
            return E_UNEXPECTED;
        }

        return S_OK;
    }

    IFACEMETHODIMP SimpleMediaStream::RequestSample(
            _In_ IUnknown* pToken
        )
    {
        uint64_t generation;
        {
            winrt::slim_lock_guard lock(m_Lock);
            RETURN_IF_FAILED(_CheckShutdownRequiresLock());
            RETURN_HR_IF(MF_E_MEDIA_SOURCE_WRONGSTATE, m_streamState != MF_STREAM_STATE_RUNNING);
            generation = m_streamGeneration;
        }

        winrt::slim_lock_guard requestLock(m_sampleRequestLock);
        std::unique_lock lock(m_Lock);
        RETURN_IF_FAILED(_CheckShutdownRequiresLock());
        RETURN_HR_IF(MF_E_MEDIA_SOURCE_WRONGSTATE, generation != m_streamGeneration);

        LONGLONG now = MFGetSystemTime();
        while (m_nextSampleTime > now)
        {
            using MediaClockDuration = std::chrono::duration<LONGLONG, std::ratio<1, 10'000'000>>;
            m_sampleStateChanged.wait_for(lock, MediaClockDuration(m_nextSampleTime - now), [this, generation]()
            {
                return m_streamGeneration != generation;
            });
            RETURN_IF_FAILED(_CheckShutdownRequiresLock());
            RETURN_HR_IF(MF_E_MEDIA_SOURCE_WRONGSTATE, generation != m_streamGeneration);
            now = MFGetSystemTime();
        }
        const LONGLONG sampleTime = m_nextSampleTime == 0 || m_nextSampleTime < now - FRAME_DURATION_100NS
            ? now : m_nextSampleTime;

        wil::com_ptr_nothrow<IMFSample> sample;
        wil::com_ptr_nothrow<IMFMediaBuffer> outputBuffer;
        wil::com_ptr_nothrow<IMF2DBuffer2> buffer2D;

        RETURN_IF_FAILED(m_spSampleAllocator->AllocateSample(&sample));
        RETURN_IF_FAILED(sample->GetBufferByIndex(0, &outputBuffer));
        RETURN_IF_FAILED(outputBuffer->QueryInterface(IID_PPV_ARGS(&buffer2D)));
        RETURN_IF_FAILED(m_spFrameGenerator->WriteSample(*buffer2D.get()));

        RETURN_IF_FAILED(sample->SetSampleTime(sampleTime));
        RETURN_IF_FAILED(sample->SetSampleDuration(FRAME_DURATION_100NS));
        if (pToken != nullptr)
        {
            RETURN_IF_FAILED(sample->SetUnknown(MFSampleExtension_Token, pToken));
        }
        else
        {
            RETURN_IF_FAILED(sample->DeleteItem(MFSampleExtension_Token));
        }
        RETURN_IF_FAILED(m_spEventQueue->QueueEventParamUnk(MEMediaSample,
            GUID_NULL,
            S_OK,
            sample.get()));
        m_nextSampleTime = sampleTime + FRAME_DURATION_100NS;
        return S_OK;
    }

    //////////////////////////////////////////////////////////////////////////////////////////
    // IMFMediaStream2
    IFACEMETHODIMP SimpleMediaStream::SetStreamState(MF_STREAM_STATE state)
    {
        winrt::slim_lock_guard lock(m_Lock);
        RETURN_IF_FAILED(_CheckShutdownRequiresLock());

        if (m_streamState == state)
        {
            return state == MF_STREAM_STATE_STOPPED ? ReleaseSamplePool() : S_OK;
        }

        switch (state)
        {
        case MF_STREAM_STATE_PAUSED:
            if (m_streamState != MF_STREAM_STATE_RUNNING)
            {
                return MF_E_INVALID_STATE_TRANSITION;
            }
            m_streamState = MF_STREAM_STATE_PAUSED;
            ++m_streamGeneration;
            m_sampleStateChanged.notify_all();
            break;

        case MF_STREAM_STATE_RUNNING:
            RETURN_IF_FAILED(StartInternal(m_spMediaType.get()));
            break;

        case MF_STREAM_STATE_STOPPED:
            RETURN_IF_FAILED(StopInternal(false));

            break;

        default:
            return MF_E_INVALID_STATE_TRANSITION;
            break;
        }

        return S_OK;
    }

    IFACEMETHODIMP SimpleMediaStream::GetStreamState(
            _Out_ MF_STREAM_STATE* pState
        )
    {
        winrt::slim_lock_guard lock(m_Lock);

        RETURN_IF_FAILED(_CheckShutdownRequiresLock());

        RETURN_HR_IF_NULL(E_INVALIDARG, pState);
        *pState = m_streamState;

        return S_OK;
    }

    //////////////////////////////////////////////////////////////////////////////////////////
    // Public methods
    HRESULT SimpleMediaStream::Start(_In_ IMFMediaType* mediaType, IMFMediaEventQueue& sourceEvents,
        MediaEventType streamEvent, const PROPVARIANT& startTime)
    {
        winrt::slim_lock_guard lock(m_Lock);

        RETURN_IF_FAILED(_CheckShutdownRequiresLock());
        const MF_STREAM_STATE previousState = m_streamState;
        RETURN_IF_FAILED(StartInternal(mediaType));

        // Announce a prepared stream before accepting requests for its first sample.
        HRESULT announced = sourceEvents.QueueEventParamUnk(streamEvent, GUID_NULL, S_OK,
            static_cast<IMFMediaStream2*>(this));
        if (SUCCEEDED(announced))
            announced = m_spEventQueue->QueueEventParamVar(MEStreamStarted, GUID_NULL, S_OK, nullptr);
        if (SUCCEEDED(announced))
            announced = sourceEvents.QueueEventParamVar(MESourceStarted, GUID_NULL, S_OK, &startTime);
        if (FAILED(announced))
        {
            if (previousState == MF_STREAM_STATE_STOPPED) (void)StopInternal(false);
            else m_streamState = previousState;
        }
        return announced;
    }

    HRESULT SimpleMediaStream::Stop(_In_ bool bSendEvent)
    {
        winrt::slim_lock_guard lock(m_Lock);

        RETURN_IF_FAILED(_CheckShutdownRequiresLock());

        return StopInternal(bSendEvent);
    }

    HRESULT SimpleMediaStream::Shutdown()
    {
        winrt::slim_lock_guard lock(m_Lock);

        m_bIsShutdown = true;
        m_parent.reset();

        if (m_spEventQueue != nullptr)
        {
            m_spEventQueue->Shutdown();
            m_spEventQueue.reset();
        }

        m_spAttributes.reset();
        m_spStreamDesc.reset();

        const HRESULT stopped = StopInternal(false);
        m_spSampleAllocator.reset();
        m_spMediaType.reset();

        return stopped;
    }

    HRESULT SimpleMediaStream::SetSampleAllocator(IMFVideoSampleAllocator* pAllocator)
    {
        winrt::slim_lock_guard lock(m_Lock);
        RETURN_IF_FAILED(_CheckShutdownRequiresLock());

        if (m_streamState != MF_STREAM_STATE_STOPPED)
        {
            RETURN_HR_MSG(MF_E_INVALIDREQUEST, "Cannot update allocator when the stream is streaming");
        }
        RETURN_IF_FAILED(ReleaseSamplePool());
        m_spSampleAllocator = pAllocator;

        return S_OK;
    }


    //////////////////////////////////////////////////////////////////////////////////////////
    // Private methods

    HRESULT SimpleMediaStream::_CheckShutdownRequiresLock()
    {
        if (m_bIsShutdown)
        {
            return MF_E_SHUTDOWN;
        }

        if (m_spEventQueue == nullptr)
        {
            return E_UNEXPECTED;

        }
        return S_OK;
    }

    HRESULT SimpleMediaStream::_SetStreamAttributes(
            _In_ IMFAttributes* pAttributeStore
        )
    {
        RETURN_HR_IF_NULL(E_INVALIDARG, pAttributeStore);

        RETURN_IF_FAILED(pAttributeStore->SetGUID(MF_DEVICESTREAM_STREAM_CATEGORY, PINNAME_VIDEO_CAPTURE));
        RETURN_IF_FAILED(pAttributeStore->SetUINT32(MF_DEVICESTREAM_STREAM_ID, m_dwStreamId));
        RETURN_IF_FAILED(pAttributeStore->SetUINT32(MF_DEVICESTREAM_FRAMESERVER_SHARED, 1));
        RETURN_IF_FAILED(pAttributeStore->SetUINT32(MF_DEVICESTREAM_ATTRIBUTE_FRAMESOURCE_TYPES, MFFrameSourceTypes::MFFrameSourceTypes_Color));

        return S_OK;
    }

    _Requires_lock_held_(m_Lock)
    HRESULT SimpleMediaStream::StartInternal(IMFMediaType* mediaType)
    {
        RETURN_IF_FAILED(SimpleFrameGenerator::ValidateMediaType(mediaType));
        if (m_streamState == MF_STREAM_STATE_RUNNING) return S_OK;

        if (m_streamState == MF_STREAM_STATE_STOPPED)
        {
            RETURN_IF_FAILED(ReleaseSamplePool());
            if (m_allocatorUsage == MFSampleAllocatorUsage_UsesProvidedAllocator)
            {
                RETURN_HR_IF_NULL_MSG(E_POINTER, m_spSampleAllocator, "Sample allocator is not set");
            }
            else
            {
                RETURN_IF_FAILED(MFCreateVideoSampleAllocatorEx(IID_PPV_ARGS(&m_spSampleAllocator)));
            }

            auto generator = wil::make_unique_nothrow<SimpleFrameGenerator>();
            RETURN_IF_NULL_ALLOC_MSG(generator, "Fail to create SimpleFrameGenerator");
            RETURN_IF_FAILED(m_spSampleAllocator->InitializeSampleAllocator(10, mediaType));
            m_allocatorPoolActive = true;
            const HRESULT started = generator->Start();
            if (FAILED(started))
            {
                (void)ReleaseSamplePool();
                return started;
            }
            m_spFrameGenerator = std::move(generator);
            m_spMediaType = mediaType;
        }

        m_streamState = MF_STREAM_STATE_RUNNING;
        m_nextSampleTime = 0;
        ++m_streamGeneration;
        m_sampleStateChanged.notify_all();

        return S_OK;
    }

    _Requires_lock_held_(m_Lock)
    HRESULT SimpleMediaStream::StopInternal(bool bSendEvent)
    {
        // Set stream state
        m_streamState = MF_STREAM_STATE_STOPPED;
        m_nextSampleTime = 0;

        ++m_streamGeneration;
        m_sampleStateChanged.notify_all();
        m_spFrameGenerator.reset();
        const HRESULT released = ReleaseSamplePool();
        if (bSendEvent)
        {
            // Post MEStreamStopped event to signal stream has stopped
            RETURN_IF_FAILED(m_spEventQueue->QueueEventParamVar(MEStreamStopped, GUID_NULL, released, nullptr));
        }

        return released;
    }

    _Requires_lock_held_(m_Lock)
    HRESULT SimpleMediaStream::ReleaseSamplePool()
    {
        if (!m_allocatorPoolActive) return S_OK;
        // Keep ownership after a failed release so the next operation can retry it.
        RETURN_IF_FAILED(m_spSampleAllocator->UninitializeSampleAllocator());
        m_allocatorPoolActive = false;
        return S_OK;
    }
}
