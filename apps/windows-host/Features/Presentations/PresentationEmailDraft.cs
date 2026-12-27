using System.Globalization;
using System.Text;

namespace VolturaAir.Host.Features.Presentations;

internal static class PresentationEmailDraft
{
    internal static void Write(
        string path,
        string subject,
        string htmlBody,
        IReadOnlyList<string> attachments)
    {
        var boundary = $"VolturaAir-{Guid.NewGuid():N}";
        using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.Read);
        using var writer = new StreamWriter(stream, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false))
        {
            NewLine = "\r\n"
        };
        writer.WriteLine("X-Unsent: 1");
        WriteSubject(writer, subject);
        writer.WriteLine("MIME-Version: 1.0");
        writer.WriteLine($"Content-Type: multipart/mixed; boundary=\"{boundary}\"");
        writer.WriteLine();
        writer.WriteLine($"--{boundary}");
        writer.WriteLine("Content-Type: text/html; charset=utf-8");
        writer.WriteLine("Content-Transfer-Encoding: base64");
        writer.WriteLine();
        WriteBase64(writer, Encoding.UTF8.GetBytes(htmlBody));

        foreach (var attachmentPath in attachments)
        {
            var fileName = Path.GetFileName(attachmentPath);
            var safeFileName = string.Concat(fileName.Select(character =>
                character is >= ' ' and <= '~' && character is not '"' and not '\\' ? character : '_'));
            writer.WriteLine($"--{boundary}");
            writer.WriteLine($"Content-Type: {AttachmentContentType(attachmentPath)}; name=\"{safeFileName}\"");
            writer.WriteLine("Content-Transfer-Encoding: base64");
            WriteAttachmentName(writer, fileName, safeFileName);
            writer.WriteLine();
            writer.Flush();
            using var attachment = new FileStream(attachmentPath, FileMode.Open, FileAccess.Read, FileShare.Read);
            var buffer = new byte[57];
            int bytesRead;
            while ((bytesRead = attachment.ReadAtLeast(buffer, buffer.Length, throwOnEndOfStream: false)) > 0)
            {
                writer.WriteLine(Convert.ToBase64String(buffer, 0, bytesRead));
            }
        }

        writer.WriteLine($"--{boundary}--");
    }

    private static void WriteBase64(TextWriter writer, byte[] bytes)
    {
        var encoded = Convert.ToBase64String(bytes);
        for (var index = 0; index < encoded.Length; index += 76)
        {
            writer.WriteLine(encoded.AsSpan(index, Math.Min(76, encoded.Length - index)));
        }
    }

    private static string AttachmentContentType(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".html" => "text/html",
        ".csv" => "text/csv",
        ".txt" => "text/plain",
        ".pdf" => "application/pdf",
        ".xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".ppt" => "application/vnd.ms-powerpoint",
        ".pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/octet-stream"
    };

    private static void WriteSubject(TextWriter writer, string subject)
    {
        // RFC 2047 requires each encoded word to fit and decode independently.
        Span<byte> bytes = stackalloc byte[39];
        int used = 0;
        writer.Write("Subject: ");
        foreach (Rune rune in subject.EnumerateRunes())
        {
            if (rune.Utf8SequenceLength > bytes.Length - used)
            {
                writer.WriteLine($"=?utf-8?B?{Convert.ToBase64String(bytes[..used])}?=");
                writer.Write(' ');
                used = 0;
            }
            used += rune.EncodeToUtf8(bytes[used..]);
        }
        writer.WriteLine($"=?utf-8?B?{Convert.ToBase64String(bytes[..used])}?=");
    }

    private static void WriteAttachmentName(TextWriter writer, string name, string fallback)
    {
        writer.WriteLine($"Content-Disposition: attachment; filename=\"{fallback}\";");
        var encoded = Uri.EscapeDataString(name);
        if (encoded.Length <= 54)
        {
            writer.WriteLine($" filename*=UTF-8''{encoded}");
            return;
        }

        // RFC 2231 continuations must not split an encoded character.
        int part = 0;
        var segment = new StringBuilder("UTF-8''");
        foreach (Rune rune in name.EnumerateRunes())
        {
            var escaped = Uri.EscapeDataString(rune.ToString());
            if (segment.Length + escaped.Length > 54)
            {
                writer.WriteLine($" filename*{part.ToString(CultureInfo.InvariantCulture)}*={segment};");
                segment.Clear();
                part++;
            }
            segment.Append(escaped);
        }
        writer.WriteLine($" filename*{part.ToString(CultureInfo.InvariantCulture)}*={segment}");
    }
}
