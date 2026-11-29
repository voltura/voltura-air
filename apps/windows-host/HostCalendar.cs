using System.Globalization;

namespace VolturaAir.Host;

internal static class HostCalendar
{
    public static DateTime FirstOfMonth(DateTime date) => new(date.Year, date.Month, 1);

    public static CultureInfo DateDisplayCulture(CultureInfo culture)
    {
        if (culture.DateTimeFormat.Calendar is GregorianCalendar) return culture;

        // Both pickers calculate and label their grid using Gregorian dates.
        var gregorian = culture.OptionalCalendars.OfType<GregorianCalendar>().FirstOrDefault();
        if (gregorian is null) return CultureInfo.InvariantCulture;

        var displayCulture = (CultureInfo)culture.Clone();
        displayCulture.DateTimeFormat.Calendar = gregorian;
        return displayCulture;
    }
}
