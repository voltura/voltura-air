using System.Text.Json;
using Microsoft.Win32;

namespace VolturaAir.Host;

public enum TextDestinationMode { Focused, Clipboard, Managed }

public enum TextDestinationPreset { Notepad, NotepadPlusPlus, Word, VisualStudioCode, Excel, DefaultMail, Outlook, Custom, DefaultTextFile }

public sealed record TextDestinationSettings(TextDestinationMode Mode, TextDestinationPreset Preset, Dictionary<TextDestinationPreset, string>? ExecutableOverrides)
{
    public static TextDestinationSettings Default { get; } = new(TextDestinationMode.Focused, TextDestinationPreset.Notepad, null);
}

public static class AppTextDestinationSettings
{
    private static string SettingsKeyPath => HostSettingsRegistry.SettingsKeyPath;
    private const string ValueName = "TextDestination";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public static event EventHandler? Changed;

    public static TextDestinationSettings Load()
    {
        using var key = Registry.CurrentUser.OpenSubKey(SettingsKeyPath, writable: false);
        try
        {
            return Normalize(JsonSerializer.Deserialize<TextDestinationSettings>(key?.GetValue(ValueName) as string ?? string.Empty, JsonOptions));
        }
        catch (JsonException) { return TextDestinationSettings.Default; }
    }

    public static string? GetExecutableOverride(TextDestinationSettings settings, TextDestinationPreset preset)
    {
        return settings.ExecutableOverrides is not null && settings.ExecutableOverrides.TryGetValue(preset, out var path) ? path : null;
    }

    public static bool SupportsExecutableOverride(TextDestinationPreset preset) => preset is not (TextDestinationPreset.DefaultTextFile or TextDestinationPreset.DefaultMail or TextDestinationPreset.Outlook);

    public static bool TrySave(TextDestinationMode mode, TextDestinationPreset preset, Dictionary<TextDestinationPreset, string>? executableOverrides, out string error)
    {
        var candidate = new TextDestinationSettings(mode, preset, executableOverrides);
        if (!TryValidate(candidate, out error)) return false;
        using var key = Registry.CurrentUser.OpenSubKey(SettingsKeyPath, writable: true) ?? Registry.CurrentUser.CreateSubKey(SettingsKeyPath, writable: true);
        key.SetValue(ValueName, JsonSerializer.Serialize(candidate, JsonOptions), RegistryValueKind.String);
        Changed?.Invoke(null, EventArgs.Empty);
        return true;
    }

    public static bool TryValidate(TextDestinationSettings settings, out string error) =>
        TryValidate(settings, requireExistingExecutables: true, out error);

    private static bool TryValidate(TextDestinationSettings settings, bool requireExistingExecutables, out string error)
    {
        error = string.Empty;
        if (!Enum.IsDefined(settings.Mode) || !Enum.IsDefined(settings.Preset)) { error = "Choose a supported text destination."; return false; }
        foreach (var (preset, path) in settings.ExecutableOverrides ?? [])
        {
            if (!Enum.IsDefined(preset) || !SupportsExecutableOverride(preset) || string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path) || !string.Equals(Path.GetExtension(path), ".exe", StringComparison.OrdinalIgnoreCase) || (requireExistingExecutables && !File.Exists(path)))
            {
                error = "Each executable override must be an existing absolute .exe file.";
                return false;
            }
        }
        return true;
    }

    private static TextDestinationSettings Normalize(TextDestinationSettings? settings) =>
        settings is not null && TryValidate(settings, requireExistingExecutables: false, out _)
            ? settings
            : TextDestinationSettings.Default;
}
