using System.Runtime.InteropServices;

namespace VolturaAir.Host;

public sealed class SendInputInjector : IInputInjector, IActivityPulseSender
{
    private const uint InputMouse = 0;
    private const uint InputKeyboard = 1;
    private const uint MouseEventFMove = 0x0001;
    private const uint MouseEventFLeftDown = 0x0002;
    private const uint MouseEventFLeftUp = 0x0004;
    private const uint MouseEventFRightDown = 0x0008;
    private const uint MouseEventFRightUp = 0x0010;
    private const uint MouseEventFWheel = 0x0800;
    private const uint MouseEventFHWheel = 0x01000;
    private const uint MouseEventFVirtualDesk = 0x4000;
    private const uint MouseEventFAbsolute = 0x8000;
    private const uint KeyEventFKeyUp = 0x0002;
    private const uint KeyEventFUnicode = 0x0004;
    private const ushort ControlKey = 0x11;
    private const ushort ActivityPulseKey = 0x7E;
    private const int WheelScale = 9;
    private const int ZoomWheelDelta = 120;
    private const int TextCodeUnitsPerBatch = 64;
    private static readonly int InputSize = Marshal.SizeOf<Input>();
    private readonly Lock _sendGate = new();
    private readonly ISendInputNative _native;
    private readonly Input[] _singleInput = new Input[1];
    private readonly Input[] _twoInputs = new Input[2];
    private readonly Input[] _activityPulseInput;

    public SendInputInjector()
        : this(new User32SendInputNative())
    {
    }

    internal SendInputInjector(ISendInputNative native)
    {
        _native = native;
        _activityPulseInput = [KeyboardInput(ActivityPulseKey, 0, KeyEventFKeyUp)];
    }

    public void MoveMouse(int dx, int dy)
    {
        SendMouse(dx, dy, 0, MouseEventFMove);
    }

    public void MoveMouseAbsolute(int absoluteX, int absoluteY)
    {
        SendSingleInput("screen.pointer.move", AbsoluteMouseInput(absoluteX, absoluteY, 0, 0));
    }

    public void MouseButton(string button, string action)
    {
        var (downFlag, upFlag) = button.Equals("right", StringComparison.OrdinalIgnoreCase)
            ? (MouseEventFRightDown, MouseEventFRightUp)
            : (MouseEventFLeftDown, MouseEventFLeftUp);

        if (action.Equals("down", StringComparison.OrdinalIgnoreCase))
        {
            SendMouse(0, 0, 0, downFlag);
        }
        else if (action.Equals("up", StringComparison.OrdinalIgnoreCase))
        {
            SendMouse(0, 0, 0, upFlag);
        }
        else
        {
            var release = MouseInput(0, 0, 0, upFlag);
            lock (_sendGate)
            {
                try
                {
                    SendTwoInputsCore("mouse.button", MouseInput(0, 0, 0, downFlag), release);
                }
                catch (InputDispatchException ex) when (ex.AcceptedCount == 1)
                {
                    throw ex.WithCleanup(cleanupAttempted: true, TryReleaseInput("mouse.button.cleanup", release));
                }
            }
        }
    }

    public void MouseButtonAt(int absoluteX, int absoluteY, string button, string action)
    {
        var flag = (button.Equals("right", StringComparison.OrdinalIgnoreCase), action.Equals("up", StringComparison.OrdinalIgnoreCase)) switch
        {
            (true, true) => MouseEventFRightUp,
            (true, false) => MouseEventFRightDown,
            (false, true) => MouseEventFLeftUp,
            _ => MouseEventFLeftDown
        };
        SendSingleInput("screen.pointer.button", AbsoluteMouseInput(absoluteX, absoluteY, 0, flag));
    }

    public void Scroll(int dx, int dy)
    {
        ScrollCore(0, 0, dx, dy, absolute: false);
    }

    public void ScrollAt(int absoluteX, int absoluteY, int dx, int dy)
    {
        ScrollCore(absoluteX, absoluteY, dx, dy, absolute: true);
    }

    private void ScrollCore(int x, int y, int dx, int dy, bool absolute)
    {
        var operation = absolute ? "screen.pointer.wheel" : "mouse";
        if (dx != 0 && dy != 0)
        {
            var vertical = CreateWheelInput(x, y, dy, MouseEventFWheel, absolute);
            var horizontal = CreateWheelInput(x, y, dx, MouseEventFHWheel, absolute);
            lock (_sendGate)
            {
                SendTwoInputsCore(operation, vertical, horizontal);
            }
        }
        else if (dy != 0)
        {
            SendSingleInput(operation, CreateWheelInput(x, y, dy, MouseEventFWheel, absolute));
        }
        else if (dx != 0)
        {
            SendSingleInput(operation, CreateWheelInput(x, y, dx, MouseEventFHWheel, absolute));
        }
    }

    private static Input CreateWheelInput(int x, int y, int delta, uint flags, bool absolute)
    {
        var mouseData = (int)Math.Clamp((long)delta * WheelScale, -1200, 1200);
        return absolute ? AbsoluteMouseInput(x, y, mouseData, flags) : MouseInput(0, 0, mouseData, flags);
    }

    public void ReleaseMouseButtons()
    {
        lock (_sendGate)
        {
            try
            {
                SendTwoInputsCore("screen.pointer.cleanup", MouseInput(0, 0, 0, MouseEventFLeftUp), MouseInput(0, 0, 0, MouseEventFRightUp));
            }
            catch (InputDispatchException ex)
            {
                throw ex.WithCleanup(cleanupAttempted: true, TrySendCleanup("screen.pointer.cleanup.retry", _twoInputs));
            }
        }
    }

    public void Zoom(string direction)
    {
        var wheelDelta = direction.Equals("in", StringComparison.OrdinalIgnoreCase) ? ZoomWheelDelta
            : direction.Equals("out", StringComparison.OrdinalIgnoreCase) ? -ZoomWheelDelta : 0;

        if (wheelDelta == 0)
        {
            return;
        }

        var release = KeyboardInput(ControlKey, 0, KeyEventFKeyUp);
        lock (_sendGate)
        {
            try
            {
                SendInputsCore("pointer.zoom", [KeyboardInput(ControlKey, 0, 0), MouseInput(0, 0, wheelDelta, MouseEventFWheel), release]);
            }
            catch (InputDispatchException ex) when (ex.AcceptedCount > 0)
            {
                throw ex.WithCleanup(cleanupAttempted: true, TryReleaseInput("pointer.zoom.cleanup", release));
            }
        }
    }

    public void TypeText(string text)
    {
        for (var start = 0; start < text.Length;)
        {
            var length = GetTextBatchLength(text, start);
            var inputs = new Input[length * 2];
            for (var offset = 0; offset < length; offset++)
            {
                var codeUnit = text[start + offset];
                var inputOffset = offset * 2;
                inputs[inputOffset] = KeyboardInput(0, codeUnit, KeyEventFUnicode);
                inputs[inputOffset + 1] = KeyboardInput(0, codeUnit, KeyEventFUnicode | KeyEventFKeyUp);
            }

            lock (_sendGate)
            {
                try
                {
                    SendInputsCore("keyboard.text", inputs);
                }
                catch (InputDispatchException ex) when (ex.AcceptedCount > 0 && ex.AcceptedCount % 2 != 0)
                {
                    throw ex.WithCleanup(cleanupAttempted: true, TryReleaseInput("keyboard.text.cleanup", inputs[ex.AcceptedCount]));
                }
            }

            start += length;
        }
    }

    private static int GetTextBatchLength(string text, int start)
    {
        var length = Math.Min(TextCodeUnitsPerBatch, text.Length - start);
        var nextIndex = start + length;
        return nextIndex < text.Length &&
            char.IsHighSurrogate(text[nextIndex - 1]) &&
            char.IsLowSurrogate(text[nextIndex])
                ? length - 1
                : length;
    }

    public void SpecialKey(string key, IReadOnlyList<string> modifiers)
    {
        if (!VirtualKeys.TryGetValue(key, out var virtualKey) &&
            key.Length == 1 && char.IsAsciiLetterOrDigit(key[0]))
        {
            virtualKey = char.ToUpperInvariant(key[0]);
        }

        if (virtualKey == 0)
        {
            throw new ArgumentException("The special key is unsupported.", nameof(key));
        }

        var modifierKeys = modifiers.Select(GetModifierVirtualKey).Where(value => value != 0 && value != virtualKey).Distinct().ToArray();
        var inputs = new Input[(modifierKeys.Length + 1) * 2];
        for (var index = 0; index < modifierKeys.Length; index++)
        {
            inputs[index] = KeyboardInput((ushort)modifierKeys[index], 0, 0);
            inputs[^(index + 1)] = KeyboardInput((ushort)modifierKeys[index], 0, KeyEventFKeyUp);
        }
        inputs[modifierKeys.Length] = KeyboardInput((ushort)virtualKey, 0, 0);
        inputs[modifierKeys.Length + 1] = KeyboardInput((ushort)virtualKey, 0, KeyEventFKeyUp);

        lock (_sendGate)
        {
            try
            {
                SendInputsCore("keyboard.special", inputs);
            }
            catch (InputDispatchException ex) when (ex.AcceptedCount > 0)
            {
                // The release half mirrors the press half. Only keys still down need cleanup.
                var stillPressed = Math.Min(ex.AcceptedCount, inputs.Length - ex.AcceptedCount);
                throw ex.WithCleanup(cleanupAttempted: true, TrySendCleanup("keyboard.cleanup", inputs[^stillPressed..]));
            }
        }
    }

    public void Dispose()
    {
    }

    private static int GetModifierVirtualKey(string modifier)
    {
        return modifier.ToLowerInvariant() switch
        {
            "control" or "ctrl" => 0x11,
            "shift" => 0x10,
            "alt" => 0x12,
            "altgr" or "alt gr" => 0xA5,
            "meta" or "win" or "windows" => 0x5B,
            _ => 0
        };
    }

    private void SendMouse(int dx, int dy, int mouseData, uint flags)
    {
        SendSingleInput("mouse", MouseInput(dx, dy, mouseData, flags));
    }

    private void SendSingleInput(string operation, Input input)
    {
        lock (_sendGate)
        {
            _singleInput[0] = input;
            SendInputsCore(operation, _singleInput);
        }
    }

    private void SendTwoInputsCore(string operation, Input first, Input second)
    {
        _twoInputs[0] = first;
        _twoInputs[1] = second;
        SendInputsCore(operation, _twoInputs);
    }

    private void SendInputsCore(string operation, Input[] inputs)
    {
        var sent = _native.Send(inputs, InputSize, out var win32Error);
        if (sent != inputs.Length)
        {
            throw new InputDispatchException(
                "Windows did not accept all input events.",
                operation,
                inputs.Length,
                (int)sent,
                win32Error);
        }
    }

    private bool TryReleaseInput(string operation, Input release)
    {
        _singleInput[0] = release;
        return TrySendCleanup(operation, _singleInput);
    }

    private bool TrySendCleanup(string operation, Input[] releases)
    {
        try
        {
            SendInputsCore(operation, releases);
            return true;
        }
        catch (InputDispatchException)
        {
            return false;
        }
    }

    private static Input MouseInput(int dx, int dy, int mouseData, uint flags)
    {
        return new Input
        {
            Type = InputMouse,
            Data = new InputUnion
            {
                Mouse = new MouseInputData
                {
                    Dx = dx,
                    Dy = dy,
                    MouseData = mouseData,
                    Flags = flags
                }
            }
        };
    }

    ActivityPulseDispatchResult IActivityPulseSender.TrySendActivityPulse()
    {
        if (!_sendGate.TryEnter())
        {
            return ActivityPulseDispatchResult.Busy;
        }

        try
        {
            // This is only a non-blocking busy probe. Never hold the remote-input
            // gate across the independent activity pulse's native call.
        }
        finally
        {
            _sendGate.Exit();
        }

        SendInputsCore("activity.simulation", _activityPulseInput);
        return ActivityPulseDispatchResult.Sent;
    }

    private static Input AbsoluteMouseInput(int absoluteX, int absoluteY, int mouseData, uint flags) =>
        MouseInput(
            Math.Clamp(absoluteX, 0, ushort.MaxValue),
            Math.Clamp(absoluteY, 0, ushort.MaxValue),
            mouseData,
            flags | MouseEventFMove | MouseEventFVirtualDesk | MouseEventFAbsolute);

    private static Input KeyboardInput(ushort virtualKey, ushort scanCode, uint flags)
    {
        return new Input
        {
            Type = InputKeyboard,
            Data = new InputUnion
            {
                Keyboard = new KeyboardInputData
                {
                    VirtualKey = virtualKey,
                    ScanCode = scanCode,
                    Flags = flags
                }
            }
        };
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct Input
    {
        public uint Type;
        public InputUnion Data;
    }

    [StructLayout(LayoutKind.Explicit)]
    internal struct InputUnion
    {
        [FieldOffset(0)]
        public MouseInputData Mouse;

        [FieldOffset(0)]
        public KeyboardInputData Keyboard;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct MouseInputData
    {
        public int Dx;
        public int Dy;
        public int MouseData;
        public uint Flags;
        public uint Time;
        public nint ExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct KeyboardInputData
    {
        public ushort VirtualKey;
        public ushort ScanCode;
        public uint Flags;
        public uint Time;
        public nint ExtraInfo;
    }

    private static readonly Dictionary<string, int> VirtualKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        ["Backspace"] = 0x08,
        ["Tab"] = 0x09,
        ["Enter"] = 0x0D,
        ["Escape"] = 0x1B,
        ["ArrowLeft"] = 0x25,
        ["ArrowUp"] = 0x26,
        ["ArrowRight"] = 0x27,
        ["ArrowDown"] = 0x28,
        ["Insert"] = 0x2D,
        ["Delete"] = 0x2E,
        ["Home"] = 0x24,
        ["End"] = 0x23,
        ["PageUp"] = 0x21,
        ["PageDown"] = 0x22,
        ["Space"] = 0x20,
        ["Win"] = 0x5B,
        ["Windows"] = 0x5B,
        ["ContextMenu"] = 0x5D,
        ["BrowserBack"] = 0xA6,
        ["BrowserForward"] = 0xA7,
        [";"] = 0xBA,
        ["+"] = 0xBB,
        ["="] = 0xBB,
        [","] = 0xBC,
        ["-"] = 0xBD,
        ["."] = 0xBE,
        ["/"] = 0xBF,
        ["`"] = 0xC0,
        ["["] = 0xDB,
        ["\\"] = 0xDC,
        ["]"] = 0xDD,
        ["'"] = 0xDE,
        ["MediaNextTrack"] = 0xB0,
        ["MediaPreviousTrack"] = 0xB1,
        ["MediaStop"] = 0xB2,
        ["MediaPlayPause"] = 0xB3,
        ["VolumeMute"] = 0xAD,
        ["VolumeDown"] = 0xAE,
        ["VolumeUp"] = 0xAF,
        ["Numpad0"] = 0x60,
        ["Numpad1"] = 0x61,
        ["Numpad2"] = 0x62,
        ["Numpad3"] = 0x63,
        ["Numpad4"] = 0x64,
        ["Numpad5"] = 0x65,
        ["Numpad6"] = 0x66,
        ["Numpad7"] = 0x67,
        ["Numpad8"] = 0x68,
        ["Numpad9"] = 0x69,
        ["NumpadMultiply"] = 0x6A,
        ["NumpadAdd"] = 0x6B,
        ["NumpadSubtract"] = 0x6D,
        ["NumpadDecimal"] = 0x6E,
        ["NumpadDivide"] = 0x6F,
        ["F1"] = 0x70,
        ["F2"] = 0x71,
        ["F3"] = 0x72,
        ["F4"] = 0x73,
        ["F5"] = 0x74,
        ["F6"] = 0x75,
        ["F7"] = 0x76,
        ["F8"] = 0x77,
        ["F9"] = 0x78,
        ["F10"] = 0x79,
        ["F11"] = 0x7A,
        ["F12"] = 0x7B
    };
}

public sealed class InputDispatchException(
    string message,
    string operation,
    int requestedCount,
    int acceptedCount,
    int win32Error,
    bool cleanupAttempted = false,
    bool cleanupSucceeded = false) : InvalidOperationException(message)
{
    public string Operation { get; } = operation;

    public int RequestedCount { get; } = requestedCount;

    public int AcceptedCount { get; } = acceptedCount;

    public int Win32Error { get; } = win32Error;

    public bool CleanupAttempted { get; } = cleanupAttempted;

    public bool CleanupSucceeded { get; } = cleanupSucceeded;

    public InputDispatchException WithCleanup(bool cleanupAttempted, bool cleanupSucceeded)
    {
        return new InputDispatchException(Message, Operation, RequestedCount, AcceptedCount, Win32Error, cleanupAttempted, cleanupSucceeded);
    }
}

internal interface ISendInputNative
{
    uint Send(SendInputInjector.Input[] inputs, int size, out int win32Error);
}

internal sealed partial class User32SendInputNative : ISendInputNative
{
    public uint Send(SendInputInjector.Input[] inputs, int size, out int win32Error)
    {
        var sent = SendInput((uint)inputs.Length, inputs, size);
        win32Error = Marshal.GetLastWin32Error();
        return sent;
    }

    [LibraryImport("user32.dll", SetLastError = true)]
    private static partial uint SendInput(uint inputCount, SendInputInjector.Input[] inputs, int size);
}
