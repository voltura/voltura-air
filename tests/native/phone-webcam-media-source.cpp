#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mferror.h>
#include <ks.h>
#include <ksproxy.h>
#include <bit>
#include <cstdio>
#include <future>
#include <stdexcept>
#include <wrl/client.h>

using Microsoft::WRL::ComPtr;

static void Check(bool condition, const char* message)
{
    if (!condition) throw std::runtime_error(message);
}

int wmain(int argc, wchar_t** argv)
{
    try
    {
        Check(argc == 2, "Specify the built media-source DLL");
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
        ComPtr<IKsControl> ksControl;
        Check(SUCCEEDED(source.As(&ksControl)), "Camera property control is unavailable");
        ULONG bytes = 0;
        Check(ksControl->KsProperty(nullptr, sizeof(KSPROPERTY), nullptr, 0, &bytes) == E_POINTER,
            "Null camera property was accepted");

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
