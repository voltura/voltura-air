using System.IO.Compression;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using VolturaAir.Host;

namespace VolturaAir.Host.Tests;

public sealed class WebHostStaticFilesTests
{
    [Theory]
    [InlineData("/", "index.html", "text/html", "br")]
    [InlineData("/pair", "index.html", "text/html", "gzip")]
    [InlineData("/index.html", "index.html", "text/html", "gzip")]
    [InlineData("/assets/index-hash.css", "assets/index-hash.css", "text/css", "gzip")]
    [InlineData("/assets/index-hash.css", "assets/index-hash.css", "text/css", "br")]
    public async Task BuiltShellNegotiatesCompressionAndPreservesIdentityFallback(
        string path, string name, string contentType, string encoding)
    {
        using var scope = HostSettingsRegistry.BeginIsolatedScope();
        string root = Directory.CreateTempSubdirectory("air-static-").FullName;
        try
        {
            Directory.CreateDirectory(Path.Combine(root, "assets"));
            string file = Path.Combine(root, name);
            byte[] content = "body { color: red }"u8.ToArray();
            File.WriteAllBytes(file, content);
            string compressed = file + (encoding == "br" ? ".br" : ".gz");
            using (var output = File.Create(compressed))
            using (Stream encoder = encoding == "br"
                ? new BrotliStream(output, CompressionLevel.Fastest)
                : new GZipStream(output, CompressionLevel.Fastest))
                encoder.Write(content);

            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseTestServer();
            await using var app = builder.Build();
            WebHostService.MapStaticFiles(app, root);
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = app.GetTestClient();
            client.DefaultRequestHeaders.AcceptEncoding.ParseAdd(encoding);
            using var response = await client.GetAsync(path, TestContext.Current.CancellationToken);
            response.EnsureSuccessStatusCode();
            Assert.Equal(contentType, response.Content.Headers.ContentType?.MediaType);
            Assert.Equal(encoding, Assert.Single(response.Content.Headers.ContentEncoding));
            Assert.Contains("Accept-Encoding", response.Headers.Vary);
            var policy = response.Headers.CacheControl;
            Assert.NotNull(policy);
            if (contentType == "text/css")
            {
                Assert.True(policy.Public);
                Assert.Equal(TimeSpan.FromDays(365), policy.MaxAge);
                Assert.Contains(policy.Extensions, directive => directive.Name == "immutable");
            }
            else
            {
                Assert.True(policy.NoStore && policy.MustRevalidate && policy.NoCache);
            }
            Assert.Equal(File.ReadAllBytes(compressed), await response.Content.ReadAsByteArrayAsync(TestContext.Current.CancellationToken));

            File.Delete(compressed);
            using var fallback = await client.GetAsync(path, TestContext.Current.CancellationToken);
            Assert.Empty(fallback.Content.Headers.ContentEncoding);
            Assert.Equal(content, await fallback.Content.ReadAsByteArrayAsync(TestContext.Current.CancellationToken));
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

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
            Assert.Equal(expectedCompressed, await WebHostStaticFiles.TryServeCompressedAssetAsync(context, staticRoot));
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
            var compressed = await WebHostStaticFiles.TryServeCompressedAssetAsync(context, staticRoot);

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
