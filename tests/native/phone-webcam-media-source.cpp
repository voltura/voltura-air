#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mferror.h>
#include <ks.h>
#include <ksproxy.h>
#include <array>
#include <bit>
#include <chrono>
#include <cstdio>
#include <future>
#include <stdexcept>
#include <thread>
#include <wrl/client.h>

using Microsoft::WRL::ComPtr;

static void Check(bool condition, const char* message)
{
    if (!condition) throw std::runtime_error(message);
}

static ComPtr<IMFMediaEvent> TakeEvent(IMFMediaEventGenerator* sender, MediaEventType expected)
{
    ComPtr<IMFMediaEvent> event;
    Check(SUCCEEDED(sender->GetEvent(MF_EVENT_FLAG_NO_WAIT, &event)), "Missing media event");
    MediaEventType type{};
    Check(SUCCEEDED(event->GetType(&type)) && type == expected, "Unexpected media event");
    return event;
}

template<class T>
static ComPtr<T> TakeObject(IMFMediaEventGenerator* sender, MediaEventType type)
{
    PROPVARIANT value{};
    Check(SUCCEEDED(TakeEvent(sender, type)->GetValue(&value)), "Missing event payload");
    ComPtr<T> object;
    HRESULT result = value.vt == VT_UNKNOWN && value.punkVal
        ? value.punkVal->QueryInterface(IID_PPV_ARGS(&object)) : E_UNEXPECTED;
    PropVariantClear(&value);
    Check(SUCCEEDED(result), "Invalid media event payload");
    return object;
}

static void CheckSlowConsumer(IMFMediaStream2* stream, IMFVideoSampleAllocator* allocator)
{
    using namespace std::chrono_literals;
    std::array<ComPtr<IMFSample>, 10> held;
    for (auto& sample : held)
        Check(SUCCEEDED(allocator->AllocateSample(&sample)), "Cannot hold allocator sample");
    // Hold all ten images past the Windows allocator's first timeout.
    auto release = std::async(std::launch::async, [&held]
    {
        std::this_thread::sleep_for(1250ms);
        held.front().Reset();
    });
    const auto result = stream->RequestSample(stream);
    release.get();
    Check(SUCCEEDED(result), "A slow camera consumer permanently stopped sample delivery");
    auto resumed = TakeObject<IMFSample>(stream, MEMediaSample);
    ComPtr<IMFMediaStream2> token;
    Check(SUCCEEDED(resumed->GetUnknown(MFSampleExtension_Token, IID_PPV_ARGS(&token))) && token.Get() == stream,
        "Recovery lost the request token");

    // The returned sample and nine unreleased ones still occupy the pool.
    std::promise<void> requesting;
    auto pending = std::async(std::launch::async, [&]
    {
        requesting.set_value();
        return stream->RequestSample(nullptr);
    });
    requesting.get_future().wait();
    Check(pending.wait_for(60ms) == std::future_status::timeout, "Exhaustion did not wait for a sample");
    Check(SUCCEEDED(stream->SetStreamState(MF_STREAM_STATE_PAUSED)), "Pause during allocation failed");
    Check(SUCCEEDED(stream->SetStreamState(MF_STREAM_STATE_RUNNING)), "Resume during allocation failed");
    resumed.Reset();
    Check(pending.get() == MF_E_MEDIA_SOURCE_WRONGSTATE, "A retired request survived pause and resume");
    ComPtr<IMFMediaEvent> unexpected;
    Check(stream->GetEvent(MF_EVENT_FLAG_NO_WAIT, &unexpected) == MF_E_NO_EVENTS_AVAILABLE,
        "A retired request published a stale sample");

    Check(SUCCEEDED(allocator->AllocateSample(&held.front())), "Cannot refill the sample pool");
    Check(stream->RequestSample(nullptr) == MF_E_SAMPLEALLOCATOR_EMPTY,
        "Persistent exhaustion must fail the request after a bounded retry");
}

static void CheckSampleDelivery(IMFMediaSource* source, IMFPresentationDescriptor* presentation,
    IMFSampleAllocatorControl* control)
{
    ComPtr<IMFVideoSampleAllocatorEx> allocator;
    Check(SUCCEEDED(MFCreateVideoSampleAllocatorEx(IID_PPV_ARGS(&allocator))), "Cannot create sample allocator");
    Check(SUCCEEDED(control->SetDefaultAllocator(0, allocator.Get())), "Cannot set sample allocator");
    for (int pass = 0; pass < 2; ++pass)
    {
        PROPVARIANT start{};
        Check(SUCCEEDED(source->Start(presentation, nullptr, &start)), "Camera start failed");
        auto stream = TakeObject<IMFMediaStream2>(source, MENewStream);
        TakeEvent(source, MESourceStarted);
        TakeEvent(stream.Get(), MEStreamStarted);
        if (pass == 0) CheckSlowConsumer(stream.Get(), allocator.Get());
        LONGLONG previous = 0;
        for (int i = 0; i < 12; ++i)
        {
            if (i == 6)
            {
                Check(SUCCEEDED(stream->SetStreamState(MF_STREAM_STATE_PAUSED)), "Pause failed");
                Check(stream->RequestSample(nullptr) == MF_E_MEDIA_SOURCE_WRONGSTATE, "Pause emitted a sample");
                Check(SUCCEEDED(stream->SetStreamState(MF_STREAM_STATE_RUNNING)), "Resume failed");
            }
            Check(SUCCEEDED(stream->RequestSample(nullptr)), "Sample request failed");
            auto sample = TakeObject<IMFSample>(stream.Get(), MEMediaSample);
            LONGLONG timestamp = 0, duration = 0;
            Check(SUCCEEDED(sample->GetSampleTime(&timestamp)) && timestamp > previous, "Non-advancing sample");
            Check(SUCCEEDED(sample->GetSampleDuration(&duration)) && duration == 333333, "Wrong 30 fps duration");
            previous = timestamp;
        }
        Check(SUCCEEDED(source->Stop()), "Camera stop failed");
        TakeEvent(stream.Get(), MEStreamStopped);
        TakeEvent(source, MESourceStopped);
        Check(stream->RequestSample(nullptr) == MF_E_MEDIA_SOURCE_WRONGSTATE, "Retired stream emitted a sample");
    }
}

int wmain(int argc, wchar_t** argv)
{
    try
    {
        Check(argc == 3 && wcscmp(argv[2], L"--isolated-test-mode") == 0, "Specify an isolated media-source DLL");
        struct MediaFoundationScope
        {
            MediaFoundationScope() { Check(SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_LITE)), "MFStartup failed"); }
            ~MediaFoundationScope() { MFShutdown(); }
        } mediaFoundation;
        struct LibraryScope
        {
            HMODULE module;
            ~LibraryScope() { if (module) FreeLibrary(module); }
        } library{ LoadLibraryW(argv[1]) };
        Check(library.module != nullptr, "Could not load the unregistered webcam DLL");
        const auto getFactory = std::bit_cast<HRESULT(WINAPI*)(REFCLSID, REFIID, void**)>(
            GetProcAddress(library.module, "DllGetClassObject"));
        const auto canUnload = std::bit_cast<HRESULT(WINAPI*)()>(
            GetProcAddress(library.module, "DllCanUnloadNow"));
        Check(getFactory && canUnload, "Webcam DLL is missing COM exports");

        constexpr GUID classId{ 0x50aab70e, 0x38ba, 0x403e, {0xa5,0x5b,0x58,0xf2,0xbc,0xab,0xe4,0xfb} };
        ComPtr<IClassFactory> factory;
        Check(getFactory(classId, IID_IClassFactory, nullptr) == E_POINTER, "Missing factory output was accepted");
        Check(SUCCEEDED(getFactory(classId, IID_PPV_ARGS(&factory))), "Could not get camera factory");
        Check(SUCCEEDED(factory->LockServer(TRUE)), "Could not lock factory module");
        factory.Reset();
        Check(canUnload() == S_FALSE, "DLL can unload while explicitly locked");
        Check(SUCCEEDED(getFactory(classId, IID_PPV_ARGS(&factory))), "Could not reacquire camera factory");
        Check(SUCCEEDED(factory->LockServer(FALSE)), "Could not unlock factory module");

        ComPtr<IMFActivate> activate;
        Check(factory->CreateInstance(factory.Get(), IID_PPV_ARGS(&activate)) == CLASS_E_NOAGGREGATION,
            "Factory silently ignored aggregation");
        Check(SUCCEEDED(factory->CreateInstance(nullptr, IID_PPV_ARGS(&activate))), "Could not create camera activation");
        ComPtr<IMFMediaSource> source, sameSource;
        Check(activate->ActivateObject(IID_IClassFactory, reinterpret_cast<void**>(source.GetAddressOf())) == E_NOINTERFACE,
            "Unsupported activation interface was accepted");
        auto otherActivation = std::async(std::launch::async, [&activate]
        {
            ComPtr<IMFMediaSource> candidate;
            Check(SUCCEEDED(activate->ActivateObject(IID_PPV_ARGS(&candidate))), "Concurrent camera activation failed");
            return candidate;
        });
        Check(SUCCEEDED(activate->ActivateObject(IID_PPV_ARGS(&source))), "Camera activation failed");
        Check(otherActivation.get().Get() == source.Get(), "Concurrent activation created a second camera source");
        Check(SUCCEEDED(activate->ActivateObject(IID_PPV_ARGS(&sameSource))) && sameSource.Get() == source.Get(),
            "Repeated activation created a second camera source");

        ComPtr<IMFPresentationDescriptor> presentation;
        Check(SUCCEEDED(source->CreatePresentationDescriptor(&presentation)), "Could not get camera presentation");
        BOOL selected = FALSE;
        ComPtr<IMFStreamDescriptor> stream;
        Check(SUCCEEDED(presentation->GetStreamDescriptorByIndex(0, &selected, &stream)) && selected,
            "The only camera stream was not selected");
        PROPVARIANT start{};
        Check(SUCCEEDED(presentation->DeselectStream(0)), "Could not deselect the camera stream");
        Check(source->Start(presentation.Get(), nullptr, &start) == MF_E_INVALIDREQUEST,
            "An empty stream selection reported a successful start");
        Check(SUCCEEDED(presentation->SelectStream(0)), "Could not reselect the camera stream");
        // No Frame Server allocator is installed. Startup must fail before opening the pipe.
        Check(source->Start(presentation.Get(), nullptr, &start) == E_POINTER, "Missing allocator did not fail startup");
        ComPtr<IMFMediaEvent> event;
        Check(source->GetEvent(MF_EVENT_FLAG_NO_WAIT, &event) == MF_E_NO_EVENTS_AVAILABLE,
            "A failed camera start queued a source event");
        ComPtr<IMFSampleAllocatorControl> allocatorControl;
        Check(SUCCEEDED(source.As(&allocatorControl)), "Camera allocator control is unavailable");
        Check(allocatorControl->SetDefaultAllocator(0, nullptr) == E_POINTER, "Null allocator was accepted");
        CheckSampleDelivery(source.Get(), presentation.Get(), allocatorControl.Get());
        ComPtr<IKsControl> ksControl;
        Check(SUCCEEDED(source.As(&ksControl)), "Camera property control is unavailable");
        ULONG bytes = 0;
        Check(ksControl->KsProperty(nullptr, sizeof(KSPROPERTY), nullptr, 0, &bytes) == E_POINTER,
            "Null camera property was accepted");

        KSPROPERTY color{};
        color.Set = { 0x0ce2ef73, 0x4800, 0x4f53, { 0x9b,0x8e,0x8c,0x06,0x79,0x0f,0xc0,0xc7 } };
        color.Flags = KSPROPERTY_TYPE_GET;
        ULONG value = 0;
        auto property = [&](void* data, ULONG size) {
            return ksControl->KsProperty(&color, sizeof(color), data, size, &bytes);
        };
        Check(property(nullptr, 0) == HRESULT_FROM_WIN32(ERROR_MORE_DATA) && bytes == sizeof(value),
            "Camera property size query failed");
        Check(property(&value, 1) == HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER) && bytes == sizeof(value),
            "Camera property accepted a short buffer");
        Check(SUCCEEDED(property(&value, sizeof(value))) && value == 0xff && bytes == sizeof(value),
            "Unexpected initial camera property");
        color.Flags = KSPROPERTY_TYPE_SET;
        value = 0xff00;
        Check(SUCCEEDED(property(&value, sizeof(value))) && bytes == 0, "Camera property write failed");
        color.Flags = KSPROPERTY_TYPE_GET;
        value = 0;
        Check(SUCCEEDED(property(&value, sizeof(value))) && value == 0xff00, "Camera property read failed");
        color.Flags = 0;
        Check(property(&value, sizeof(value)) == E_INVALIDARG, "Invalid property flags accepted");
        color.Id = 1;
        Check(property(nullptr, 0) == HRESULT_FROM_WIN32(ERROR_SET_NOT_FOUND), "Unknown property accepted");

        Check(SUCCEEDED(activate->ShutdownObject()), "Camera activation shutdown failed");
        DWORD characteristics = 0;
        Check(source->GetCharacteristics(&characteristics) == MF_E_SHUTDOWN && source->Pause() == MF_E_SHUTDOWN,
            "Activation shutdown left the old camera source active");
        ComPtr<IMFMediaSource> detached, replacement;
        Check(SUCCEEDED(activate->ActivateObject(IID_PPV_ARGS(&detached))) && detached.Get() != source.Get(),
            "Reactivation reused a shut down camera source");
        Check(SUCCEEDED(activate->DetachObject()) && SUCCEEDED(detached->GetCharacteristics(&characteristics)),
            "Detach shut down the source it transferred to the caller");
        Check(SUCCEEDED(activate->ActivateObject(IID_PPV_ARGS(&replacement))) && replacement.Get() != detached.Get(),
            "Reactivation reused a detached source");
        Check(SUCCEEDED(detached->Shutdown()) && SUCCEEDED(activate->ShutdownObject()), "Camera sources did not shut down");
        replacement.Reset();
        detached.Reset();
        ksControl.Reset();
        allocatorControl.Reset();
        sameSource.Reset();
        source.Reset();
        activate.Reset();
        factory.Reset();
        Check(canUnload() == S_OK, "Camera activation left a native reference cycle");
        std::puts("Native webcam activation, failed start, detach and shutdown passed.");
        return 0;
    }
    catch (const std::exception& error)
    {
        std::fprintf(stderr, "%s\n", error.what());
        return 1;
    }
}
