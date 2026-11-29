using Microsoft.AspNetCore.Http;
using VolturaAir.Host;

namespace VolturaAir.Host.Tests;

public sealed class WebHostStaticFilesTests
{
    [Theory]
    [InlineData("br;q=0", false)]
    [InlineData("br; q=0.5", true)]
    [InlineData("gzip;q=0", false)]
    [InlineData("*", true)]
    [InlineData("*;q=0", false)]
    [InlineData("*; q=0.5", true)]
    [InlineData("br;q=0, gzip;q=0, *", false)]
    public async Task CompressedJavaScriptHonorsEncodingQuality(string acceptEncoding, bool expectedCompressed)
    {
        var staticRoot = Path.Combine(Path.GetTempPath(), $"voltura-air-static-{Guid.NewGuid():N}");
        Directory.CreateDirectory(staticRoot);
        File.WriteAllText(Path.Combine(staticRoot, "app.js.br"), "compressed");
        File.WriteAllText(Path.Combine(staticRoot, "app.js.gz"), "compressed");
        var context = new DefaultHttpContext();
        context.Request.Method = HttpMethods.Get;
        context.Request.Path = "/app.js";
        context.Request.Headers.AcceptEncoding = acceptEncoding;

        try
        {
            Assert.Equal(expectedCompressed, await WebHostStaticFiles.TryServeCompressedJavaScriptAsync(context, staticRoot));
            if (expectedCompressed)
            {
                Assert.Equal("br", context.Response.Headers.ContentEncoding.ToString());
            }
        }
        finally
        {
            Directory.Delete(staticRoot, recursive: true);
        }
    }

    [Theory]
    [InlineData("br;q=0.2, gzip;q=0.9", "gzip")]
    [InlineData("br;q=0.9, gzip;q=0.2", "br")]
    [InlineData("br;q=0, gzip;q=0", "")]
    public async Task JavaScriptVariantsHonorPreferenceAndPreserveExistingVary(string acceptEncoding, string expectedEncoding)
    {
        var staticRoot = Path.Combine(Path.GetTempPath(), $"voltura-air-static-{Guid.NewGuid():N}");
        Directory.CreateDirectory(staticRoot);
        File.WriteAllText(Path.Combine(staticRoot, "app.js.br"), "Brotli");
        File.WriteAllText(Path.Combine(staticRoot, "app.js.gz"), "Gzip");
        var context = new DefaultHttpContext();
        context.Request.Method = HttpMethods.Head;
        context.Request.Path = "/app.js";
        context.Request.Headers.AcceptEncoding = acceptEncoding;
        context.Response.Headers.Vary = "Origin";

        try
        {
            var compressed = await WebHostStaticFiles.TryServeCompressedJavaScriptAsync(context, staticRoot);

            Assert.Equal(expectedEncoding.Length != 0, compressed);
            Assert.Equal(expectedEncoding, context.Response.Headers.ContentEncoding.ToString());
            Assert.Equal(["Origin", "Accept-Encoding"], context.Response.Headers.GetCommaSeparatedValues("Vary"));
        }
        finally
        {
            Directory.Delete(staticRoot, recursive: true);
        }
    }

    [Fact]
    public void ResolveStaticRootSupportsStandardAndCliBuildLayouts()
    {
        var repositoryRoot = Path.Combine(Path.GetTempPath(), $"voltura-air-static-root-{Guid.NewGuid():N}");
        var staticRoot = Path.Combine(repositoryRoot, "apps", "mobile-web", "dist");
        var standardBase = Path.Combine(repositoryRoot, "apps", "windows-host", "bin", "Debug", "net10.0-windows");
        var cliBase = Path.Combine(repositoryRoot, "apps", "windows-host", "bin", "cli", "Debug", "net10.0-windows");
        Directory.CreateDirectory(staticRoot);

        try
        {
            Assert.Equal(staticRoot, WebHostStaticFiles.ResolveStaticRoot(standardBase));
            Assert.Equal(staticRoot, WebHostStaticFiles.ResolveStaticRoot(cliBase));
        }
        finally
        {
            Directory.Delete(repositoryRoot, recursive: true);
        }
    }

    [Fact]
    public void ResolveStaticFilePathKeepsRequestsInsideStaticRoot()
    {
        var staticRoot = Path.Combine(Path.GetTempPath(), $"voltura-air-static-{Guid.NewGuid():N}");
        Directory.CreateDirectory(staticRoot);

        try
        {
            var expected = Path.GetFullPath(Path.Combine(staticRoot, "assets", "app.js"));

            Assert.Equal(expected, WebHostStaticFiles.ResolveStaticFilePath(staticRoot, "/assets/app.js"));
            Assert.Equal(expected, WebHostStaticFiles.ResolveStaticFilePath(staticRoot + Path.DirectorySeparatorChar, "/assets/app.js"));
            Assert.Null(WebHostStaticFiles.ResolveStaticFilePath(staticRoot, "/../secret.txt"));
        }
        finally
        {
            Directory.Delete(staticRoot, recursive: true);
        }
    }

    [Fact]
    public void StaticCacheHeadersKeepEntryPointsFreshAndFingerprintAssetsImmutable()
    {
        var indexContext = new DefaultHttpContext();
        var buildIdContext = new DefaultHttpContext();
        var assetContext = new DefaultHttpContext();

        WebHostStaticFiles.SetStaticCacheHeaders(indexContext.Response, "index.html");
        WebHostStaticFiles.SetStaticCacheHeaders(buildIdContext.Response, "web-build-id.txt");
        WebHostStaticFiles.SetStaticCacheHeaders(assetContext.Response, "/assets/app.js");

        Assert.Equal("no-store, no-cache, must-revalidate", indexContext.Response.Headers.CacheControl.ToString());
        Assert.Equal("no-cache", indexContext.Response.Headers.Pragma.ToString());
        Assert.Equal("0", indexContext.Response.Headers.Expires.ToString());
        Assert.Equal("no-store, no-cache, must-revalidate", buildIdContext.Response.Headers.CacheControl.ToString());
        Assert.Equal("public, max-age=31536000, immutable", assetContext.Response.Headers.CacheControl.ToString());
    }

    [Fact]
    public void ReadsTrimmedWebClientBuildId()
    {
        var staticRoot = Path.Combine(Path.GetTempPath(), $"voltura-air-static-{Guid.NewGuid():N}");
        Directory.CreateDirectory(staticRoot);

        try
        {
            File.WriteAllText(Path.Combine(staticRoot, "web-build-id.txt"), " build-a\n");

            Assert.Equal("build-a", WebHostStaticFiles.ReadWebClientBuildId(staticRoot));
            File.WriteAllText(Path.Combine(staticRoot, "web-build-id.txt"), new string('x', 1500));
            Assert.Null(WebHostStaticFiles.ReadWebClientBuildId(staticRoot));
        }
        finally
        {
            Directory.Delete(staticRoot, recursive: true);
        }
    }
}
