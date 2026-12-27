using System.Globalization;
using System.Text;
using System.Xml;

namespace VolturaAir.Host;

internal static class OfficeText
{
    // SpreadsheetML uses ST_Xstring. Protect literal escape markers before encoding
    // XML controls so Excel decodes the original text exactly once.
    public static string Cell(string value) => Encode(value, spreadsheet: true);

    public static string WordRun(string value) => Encode(value, spreadsheet: false);

    private static string Encode(string value, bool spreadsheet)
    {
        var result = new StringBuilder(value.Length);
        for (int index = 0; index < value.Length; index++)
        {
            char current = value[index];
            if (char.IsSurrogatePair(value, index))
            {
                result.Append(current).Append(value[++index]);
            }
            else if (spreadsheet && current == '_' && IsEscape(value.AsSpan(index)))
            {
                result.Append("_x005F_");
            }
            else if (!XmlConvert.IsXmlChar(current) || (current == '\r' && spreadsheet))
            {
                if (spreadsheet)
                {
                    result.Append(CultureInfo.InvariantCulture, $"_x{(int)current:X4}_");
                }
                else
                {
                    result.Append(current switch
                    {
                        '\v' => "</w:t><w:br/><w:t xml:space=\"preserve\">",
                        '\f' => "</w:t><w:br w:type=\"page\"/><w:t xml:space=\"preserve\">",
                        _ => "\uFFFD"
                    });
                }
            }
            else
            {
                switch (current)
                {
                    case '&': result.Append("&amp;"); break;
                    case '<': result.Append("&lt;"); break;
                    case '>': result.Append("&gt;"); break;
                    case '"': result.Append("&quot;"); break;
                    case '\'': result.Append("&apos;"); break;
                    default: result.Append(current); break;
                }
            }
        }
        return result.ToString();
    }

    private static bool IsEscape(ReadOnlySpan<char> value) =>
        value.Length >= 7 && value[1] == 'x' && value[6] == '_' &&
        char.IsAsciiHexDigit(value[2]) && char.IsAsciiHexDigit(value[3]) &&
        char.IsAsciiHexDigit(value[4]) && char.IsAsciiHexDigit(value[5]);
}
