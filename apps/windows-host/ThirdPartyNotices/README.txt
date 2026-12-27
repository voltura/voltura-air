VOLTURA AIR THIRD-PARTY SOFTWARE NOTICES
========================================

Voltura Air includes third-party software. We gratefully acknowledge its
authors and contributors. No listed project, author, contributor, or vendor
endorses or is affiliated with Voltura Air or Voltura AB.

Third-party software is provided under its own license and warranty disclaimer.
Voltura AB offers no warranty, support, indemnity, or liability obligation on
behalf of any third-party contributor.

NATIVE WEBRTC SOURCE AVAILABILITY
---------------------------------

The adjacent datachannel.dll was built by Voltura from libdatachannel v0.25.0.
Its SHA-256 is:

  2bb06a68f7e29d48d88a367b6df381b719c844a9ed833ac42ebeb1b76cd69e16

The corresponding MPL 2.0 source, including pinned submodules, is available at:

  https://github.com/paullouisageneau/libdatachannel/tree/v0.25.0

The upstream ICE URL parser is included in libdatachannel/configuration.cpp.txt.
See libdatachannel/SOURCE.txt for exact revisions and build details. The complete
MPL 2.0 license texts for libdatachannel and libjuice, plus the licenses for
libsrtp, OpenSSL, usrsctp, plog, and nlohmann JSON, are in the libdatachannel
subdirectory beside this file.

NATIVE SCREEN AUDIO
-------------------

The adjacent opus.dll is built from unmodified Xiph.Org libopus 1.6.1.
See libopus/libopus-LICENSE.txt for copyright and redistribution terms and
libdatachannel/SOURCE.txt for the source archive, build details and hash.

OTHER RUNTIME COMPONENTS
------------------------

The managed subdirectory contains the license and notice text for WebView2,
Markdig, QRCoder, Vortice, SharpGen, Concentus, and NAudio runtime components. A
self-contained release also
contains dotnet-LICENSE.txt and dotnet-ThirdPartyNotices.txt copied from the
exact .NET SDK used to produce that release.

The mobile PWA distributes third-party-notices.txt at its application root with
the complete notices for its bundled browser dependencies.

The maintained component inventory and source links are available at:

  https://github.com/voltura/voltura-air/blob/main/THIRD-PARTY-NOTICES.md

If you believe a notice is missing, please report it at:

  https://github.com/voltura/voltura-air/security/policy
