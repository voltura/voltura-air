using Microsoft.AspNetCore.Http;

namespace VolturaAir.Host;

internal static class WebHostStaticFiles
{
    private const string WebBuildIdFileName = "web-build-id.txt";
    private const int MaximumBuildIdFileCharacters = 1024;

    public static async Task<bool> TryServeCompressedJavaScriptAsync(HttpContext context, string staticRoot)
    {
        if (!HttpMethods.IsGet(context.Request.Method) && !HttpMethods.IsHead(context.Request.Method))
        {
            return false;
        }

        var path = context.Request.Path.Value;
        if (path is null || !path.EndsWith(".js", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var filePath = ResolveStaticFilePath(staticRoot, path);
        if (filePath is null)
        {
            return false;
        }

        var brotliPath = $"{filePath}.br";
        var gzipPath = $"{filePath}.gz";
        var hasBrotli = File.Exists(brotliPath);
        var hasGzip = File.Exists(gzipPath);
        if (!hasBrotli && !hasGzip) return false;

        if (!context.Response.Headers.GetCommaSeparatedValues("Vary").Any(
                value => value.Equals("Accept-Encoding", StringComparison.OrdinalIgnoreCase) || value == "*"))
        {
            context.Response.Headers.AppendCommaSeparatedValues("Vary", "Accept-Encoding");
        }

        var encodings = context.Request.GetTypedHeaders().AcceptEncoding;
        var brotliQuality = hasBrotli ? GetEncodingQuality(encodings, "br") : 0;
        var gzipQuality = hasGzip ? GetEncodingQuality(encodings, "gzip") : 0;
        if (brotliQuality > 0 && brotliQuality >= gzipQuality)
        {
            await ServeCompressedJavaScriptAsync(context, brotliPath, "br", path);
            return true;
        }

        if (gzipQuality > 0)
        {
            await ServeCompressedJavaScriptAsync(context, gzipPath, "gzip", path);
            return true;
        }

        return false;
    }

    public static void SetStaticCacheHeaders(HttpResponse response, string? requestPath)
    {
        var fileName = Path.GetFileName(requestPath);
        if (string.Equals(fileName, "index.html", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(fileName, "sw.js", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(fileName, "manifest.webmanifest", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(fileName, WebBuildIdFileName, StringComparison.OrdinalIgnoreCase))
        {
            response.Headers.CacheControl = "no-store, no-cache, must-revalidate";
            response.Headers.Pragma = "no-cache";
            response.Headers.Expires = "0";
            return;
        }

        if (requestPath?.Contains("/assets/", StringComparison.OrdinalIgnoreCase) == true)
        {
            response.Headers.CacheControl = "public, max-age=31536000, immutable";
        }
    }

    public static string ResolveStaticRoot()
    {
        return ResolveStaticRoot(AppContext.BaseDirectory);
    }

    internal static string ResolveStaticRoot(string baseDirectory)
    {
        var cliDevRoot = Path.GetFullPath(
            Path.Combine(baseDirectory, "..", "..", "..", "..", "..", "mobile-web", "dist"));
        if (Directory.Exists(cliDevRoot))
        {
            return cliDevRoot;
        }

        var standardDevRoot = Path.GetFullPath(
            Path.Combine(baseDirectory, "..", "..", "..", "..", "mobile-web", "dist"));
        if (Directory.Exists(standardDevRoot))
        {
            return standardDevRoot;
        }

        return Path.Combine(baseDirectory, "wwwroot");
    }

    public static string? ReadWebClientBuildId(string staticRoot)
    {
        try
        {
            var buildIdPath = Path.Combine(staticRoot, WebBuildIdFileName);
            using var stream = new FileStream(buildIdPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var reader = new StreamReader(stream);
            Span<char> buffer = stackalloc char[MaximumBuildIdFileCharacters + 1];
            var length = reader.ReadBlock(buffer);
            if (length > MaximumBuildIdFileCharacters) return null;

            var buildId = buffer[..length].Trim();
            return buildId.IsEmpty ? null : buildId.ToString();
        }
        catch (IOException)
        {
            return null;
        }
        catch (UnauthorizedAccessException)
        {
            return null;
        }
    }

    internal static string? ResolveStaticFilePath(string staticRoot, string requestPath)
    {
        if (requestPath.Contains("..", StringComparison.Ordinal))
        {
            return null;
        }

        var rootPath = Path.GetFullPath(staticRoot);
        var rootPrefix = Path.EndsInDirectorySeparator(rootPath) ? rootPath : rootPath + Path.DirectorySeparatorChar;
        var relativePath = requestPath.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
        try
        {
            var fullPath = Path.GetFullPath(Path.Combine(rootPath, relativePath));
            return fullPath.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase) ? fullPath : null;
        }
        catch (ArgumentException)
        {
            return null;
        }
    }

    private static async Task ServeCompressedJavaScriptAsync(HttpContext context, string filePath, string encoding, string requestPath)
    {
        context.Response.ContentType = "application/javascript";
        context.Response.Headers.ContentEncoding = encoding;
        SetStaticCacheHeaders(context.Response, requestPath);
        context.Response.ContentLength = new FileInfo(filePath).Length;

        if (HttpMethods.IsHead(context.Request.Method))
        {
            return;
        }

        await context.Response.SendFileAsync(filePath);
    }

    private static double GetEncodingQuality(
        IList<Microsoft.Net.Http.Headers.StringWithQualityHeaderValue> encodings,
        string expectedEncoding)
    {
        double? explicitQuality = null;
        var wildcardQuality = 0d;
        foreach (var encoding in encodings)
        {
            var quality = encoding.Quality ?? 1;
            if (encoding.Value.Equals(expectedEncoding, StringComparison.OrdinalIgnoreCase))
            {
                explicitQuality = Math.Max(explicitQuality ?? 0, quality);
            }
            else if (encoding.Value.Equals("*", StringComparison.Ordinal))
            {
                wildcardQuality = Math.Max(wildcardQuality, quality);
            }
        }

        return explicitQuality ?? wildcardQuality;
    }
}
