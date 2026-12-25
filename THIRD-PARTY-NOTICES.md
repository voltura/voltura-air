# Third-party software notices

Voltura Air is open source under the [MIT License](LICENSE), but that license
does not replace the licenses of third-party components used by the product.
We are grateful to their authors and contributors.

The notices below identify production runtime components. Build, test, and
maintenance-only dependencies remain identified by their package manifests and
lock files and are not included in distributed application code.

No third-party author, contributor, project, or vendor listed here endorses or
is affiliated with Voltura Air or Voltura AB. Third-party software is provided
under its own license and warranty disclaimer. Voltura AB offers no warranty or
liability on behalf of a third-party contributor.

## Native WebRTC transport and screen audio

Screen audio uses `opus.dll` built from the unmodified
[libopus 1.6.1 source archive](https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz)
by [`scripts/build-libopus.ps1`](scripts/build-libopus.ps1). The DLL has SHA-256
`ba03dbb9dabeb5e944f56b260634e3bd9904c091da1243251b6d8cb8e70059da`.
The [redistribution terms](apps/windows-host/ThirdPartyNotices/libopus/libopus-LICENSE.txt)
ship with the Windows host.

The Windows host distributes a Voltura-built `datachannel.dll` for Screen
viewing. The current binary has SHA-256
`c339eba52026b37bd225a53cc7652d0e3706f40d0a801a2d023875a5bfeaf638`.
Embedded build paths identify libdatachannel v0.24.5 and its bundled libjuice,
libsrtp, usrsctp, and plog sources; the binary identifies OpenSSL 3.6.3. The
DLL includes the ICE URL parser change from
[upstream commit 8331679](https://github.com/paullouisageneau/libdatachannel/commit/8331679631c0c48a064805e397f7f68b611eebae)
to support longer TURN credentials. The complete modified source file ships as
`ThirdPartyNotices/libdatachannel/configuration.cpp.txt`. Its tracked rebuild recipe is
[`scripts/build-libdatachannel.ps1`](scripts/build-libdatachannel.ps1).

The corresponding upstream libdatachannel source is available from the
[v0.24.5 source tag](https://github.com/paullouisageneau/libdatachannel/tree/v0.24.5),
commit `443f6934d9007eb7076ab7825ba330f355fcbead`, including the exact submodule
commits recorded in the distributed `SOURCE.txt`. The full MPL 2.0 texts and
dependency license texts distributed with every Windows artifact are in
[`apps/windows-host/ThirdPartyNotices/libdatachannel`](apps/windows-host/ThirdPartyNotices/libdatachannel).

| Component | Use | License | Source |
| --- | --- | --- | --- |
| libopus 1.6.1 | Low-delay Screen audio encoding | BSD-style Opus licence | [Xiph.Org](https://opus-codec.org/downloads/) |
| libdatachannel 0.24.5 | Native WebRTC peer, RTP media, DTLS-SRTP, and data channel | MPL 2.0 | [paullouisageneau/libdatachannel](https://github.com/paullouisageneau/libdatachannel/tree/v0.24.5) |
| libjuice | ICE, STUN, and TURN inside `datachannel.dll` | MPL 2.0 | [paullouisageneau/libjuice](https://github.com/paullouisageneau/libjuice) |
| libsrtp | SRTP inside `datachannel.dll` | BSD 3-Clause | [cisco/libsrtp](https://github.com/cisco/libsrtp) |
| OpenSSL 3.6.3 | TLS and cryptography inside `datachannel.dll` | Apache 2.0 | [openssl/openssl](https://github.com/openssl/openssl/tree/openssl-3.6.3) |
| usrsctp | SCTP data channels inside `datachannel.dll` | BSD 3-Clause | [paullouisageneau/usrsctp](https://github.com/paullouisageneau/usrsctp) |
| plog | Native logging support inside `datachannel.dll` | MIT | [SergiusTheBest/plog](https://github.com/SergiusTheBest/plog) |
| nlohmann JSON | Bundled libdatachannel build dependency retained in its notice set | MIT | [nlohmann/json](https://github.com/nlohmann/json) |

## Windows host runtime

Every Windows artifact carries the applicable full license and notice text in
its `ThirdPartyNotices` directory. The full self-contained artifact also carries
the .NET runtime license and Microsoft third-party notices produced by the .NET
SDK used for that release.

| Component | Version | Use | License/source |
| --- | --- | --- | --- |
| Microsoft .NET, ASP.NET Core, and Windows Desktop runtime | 10.0 release family | Self-contained Windows runtime and local web host | Microsoft .NET redistribution terms and bundled third-party notices; source at [dotnet/runtime](https://github.com/dotnet/runtime) and [dotnet/aspnetcore](https://github.com/dotnet/aspnetcore) |
| System.Numerics.Tensors | 10.0.16 | Transitive .NET runtime support for Vortice | [MIT; dotnet/runtime](https://github.com/dotnet/runtime/tree/v10.0.16) |
| Microsoft WebView2 SDK | 1.0.4402.50 | Host WebView integration and loader | BSD 3-Clause; included Microsoft license and NOTICE |
| Markdig | 1.8.0 | Safe Markdown parsing for AI Assistant answers | [BSD 2-Clause; xoofx/markdig](https://github.com/xoofx/markdig/tree/cb5bff386939a02c506417748a911e92a929890f) |
| QRCoder | 1.10.0 | Pairing QR generation | [MIT; Shane32/QRCoder](https://github.com/Shane32/QRCoder/tree/5b9e5213b89adacf5354a7297b1c32ffb6507676) |
| Vortice.Windows | 3.9.0 | Direct3D, DXGI, D3DCompiler, and Media Foundation bindings | [MIT; amerkoleci/Vortice.Windows](https://github.com/amerkoleci/Vortice.Windows) |
| Vortice.Mathematics | 2.1.1 | Pinned Vortice runtime support | [MIT; amerkoleci/Vortice.Mathematics](https://github.com/amerkoleci/Vortice.Mathematics) |
| SharpGen.Runtime and SharpGen.Runtime.COM | 2.4.2-beta | Transitive native interop support | [MIT; SharpGenTools/SharpGenTools](https://github.com/SharpGenTools/SharpGenTools) |
| Concentus | 2.2.3 | Managed Phone webcam audio decoder and Screen audio encoder bindings and fallback | [BSD-style Opus licence; lostromb/concentus](https://github.com/lostromb/concentus/tree/9edc8dcd3ae9f3fa4793c03ff3caeaec1add42c5) |
| NAudio.Wasapi and NAudio.Core | 3.4.0 | Windows Core Audio endpoint discovery and PCM output | [MIT; naudio/NAudio v3.4.0](https://github.com/naudio/NAudio/tree/012a90bab78724d0ba0c02c65f7cec107218fdde) |

## Mobile web application

The PWA includes `third-party-notices.txt` at its application root. That file is
generated from the exact installed production packages and contains the full
license text and copyright notices.

| Component | Version | Use | License/source |
| --- | --- | --- | --- |
| noble-curves and noble-hashes | 2.5.1 | Pairing and relay-session cryptography fallback | [MIT; paulmillr/noble-curves](https://github.com/paulmillr/noble-curves) and [paulmillr/noble-hashes](https://github.com/paulmillr/noble-hashes) |
| jsQR | 1.4.0 | Pairing QR decoding | [Apache 2.0; cozmo/jsQR](https://github.com/cozmo/jsQR) |
| Lucide React | 1.94.0 | User-interface icons | [ISC and derived Feather icons under MIT; lucide-icons/lucide](https://github.com/lucide-icons/lucide) |
| React, React DOM, and Scheduler | 19.3.1 / 0.28.0 | Mobile user interface runtime | [MIT; facebook/react](https://github.com/facebook/react) |
| xterm.js and FitAddon | 6.0.0 / 0.11.0 | Mobile Terminal rendering and responsive sizing | [MIT; xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) |

## Public feature explorer

The standalone feature explorer includes a vendored SVG subset of
[Lucide icons](https://github.com/lucide-icons/lucide), including Feather-derived
icons. The ISC and MIT notices are shipped beside `icons.mjs` in
[`apps/public-site/feature-explorer/THIRD-PARTY-NOTICES.txt`](apps/public-site/feature-explorer/THIRD-PARTY-NOTICES.txt).

## Relay service

The Cloudflare relay implementation is Voltura Air source. Cloudflare is the
configured hosting and TURN provider, not the author of Voltura Air. The
standalone Relay image includes the npm packages below and their upstream license
files.

| Component | Version | Use | License/source |
| --- | --- | --- | --- |
| `ws` | 8.23.3 | WebSocket server | [MIT; websockets/ws](https://github.com/websockets/ws) |
| `tsx` | 4.23.16 | Runs the standalone TypeScript entry point | [MIT; privatenumber/tsx](https://github.com/privatenumber/tsx) |
| `esbuild` | 0.28.2 | Transforms TypeScript for `tsx` | [MIT; evanw/esbuild](https://github.com/evanw/esbuild) |

If a shipped component or required notice appears to be missing, please report
it through the [security policy](SECURITY.md) or the repository issue tracker.
