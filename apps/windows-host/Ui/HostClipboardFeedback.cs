using System.Runtime.InteropServices;

namespace VolturaAir.Host.Ui;

internal sealed class HostClipboardFeedback(IClipboardTextWriter clipboard, HostToastPresenter toasts)
{
    public void Copy(string value, string confirmation)
    {
        try
        {
            clipboard.WriteText(value);
        }
        catch (ExternalException)
        {
            toasts.Show("Could not copy to the clipboard. Try again.", "Clipboard", HostToastTone.Failure);
            return;
        }
        toasts.Show(confirmation, "Clipboard");
    }
}
