## Voltura Air

<p align="center">
  <img src="apps/windows-host/Assets/VolturaAir-256.png" alt="Voltura Air application icon" width="128">
</p>

**Watch your PC screen with sound, send photos straight to a Windows folder, or
use your phone as a webcam and PowerPoint remote.** Voltura Air is free and open
source. Install it on Windows 11, scan the pairing code and use your phone’s
browser. No mobile app or Voltura account required.

**[Download for Windows 11](https://github.com/voltura/voltura-air/releases/latest)** ·
[Choose a setup](https://voltura.se/air/feature-explorer/) ·
[Watch the 16-second demo](https://youtube.com/shorts/QNrMHU-eO4Y)

[![Watch five ways to use your phone with Windows 11 in one minute](apps/public-site/assets/voltura-air-card.jpg)](https://youtu.be/J4OQqpruCrg)

### Try one thing first

- **[Save a phone photo straight to a PC folder](https://voltura.se/air/feature-explorer/?mode=local&feature=photo).**
  In **Files on PC**, choose a folder, then **Transfer → Take photo**. The image goes straight there.
- **[Leave the room without pausing](https://voltura.se/air/feature-explorer/?mode=enhanced&feature=screen).**
  Open **View PC screen**, choose a display and turn on **Sound**. Protected video may block capture.
- **[Use your phone as a webcam](https://voltura.se/air/feature-explorer/?mode=enhanced&feature=webcam).**
  Select the optional **Phone Webcam** installer component and use Enhanced Direct or Cloud relay.
- **[Run your slides](https://voltura.se/air/feature-explorer/?mode=enhanced&feature=presentation).**
  Aim the laser pointer, mark breaks and review your PowerPoint report on Windows.
- **[Build a custom remote](https://voltura.se/air/screens/).**
  Start with a shared layout or arrange your own controls in the visual editor.

Direct LAN is the default. Enhanced Direct adds HTTPS features while established
traffic stays local. Optional [Cloud relay](https://voltura.se/air/feature-explorer/?mode=relay&feature=screen)
works across networks. Keep the PC awake and signed in.
See the [YouTube guides](https://www.youtube.com/@voltura-air) for setup.

<p align="center">
  <a href="https://sourceforge.net/projects/voltura-air/"><img src="https://sourceforge.net/cdn/syndication/badge_img/4136157/oss-users-love-us-black" alt="SourceForge Users Love Us" width="95"></a>
  <a href="https://sourceforge.net/projects/voltura-air/"><img src="https://sourceforge.net/cdn/syndication/badge_img/4136157/oss-rising-star-black?achievement=oss-rising-star" alt="SourceForge Rising Star" width="95"></a>
</p>

## What you can do

- Use a phone or tablet as a wireless touch trackpad and keyboard—or point the
  device itself to steer the mouse with Gyro. Enhanced device features over HTTPS
  unlock Gyro on supported phones and tablets.
- View one selected Windows display and its system sound live on a paired phone, tablet, or browser
  over Direct LAN or the optional Cloud relay, with encrypted media, muted-by-default sound, responsive
  cursor movement, scrolling, and up to 10× local zoom. Direct viewing adapts up
  to the display, hardware, receiving device, and network capabilities; Relay
  offers High, Standard, and Data saver quality choices under the existing usage
  protections. PC sound has High, Standard, and Low choices, with a PC default
  and an optional setting for each paired device. A camera action captures the watched display as a native,
  cursor-free PNG and opens the device's existing Save/Share flow. On supported
  devices, a Record action captures up to five minutes of the clean PC picture
  locally, includes PC sound when Sound is on at the start, and then offers the
  same Save/Share flow in the browser-selected MP4 or WebM format.
- Use a selected paired-phone camera as `Voltura Air Webcam` in Windows apps.
  Tap **Preview** to check your framing privately, with an optional grid visible
  only on the phone. Tap **Start** to send video. Choose **Auto** up to 1080p
  or a **720p cap**. Auto can step down after sustained delivery problems and
  try higher quality again once delivery recovers. Air checks for moving frames
  before switching cameras. The microphone starts off and retains your mute
  choice during a switch. **Capture** and **Encoded** show phone measurements.
  On compatible PCs, **Received** shows what Windows decoded. Check your meeting
  app separately to confirm it selected the webcam.
- From another computer, use **View PC screen** with a mouse or trackpad and
  physical keyboard to move, left- or right-click, drag, scroll, and type on
  the selected Windows display. In fullscreen, tap Enter, Copy, or Paste at the
  bottom to send the shortcut to the PC.
- Switch between open PC windows with **Apps**. Flick through a circular card
  deck, restore or focus the centered window, close it normally, or open an
  application defined on the PC. Static previews are available when permitted.
- Browse and manage files on the PC or its mapped drives. **Files** adapts from
  one touch panel in narrow views to two panels whenever the screen is wide
  enough, including phones in landscape, with direct copy/move, Windows
  clipboard operations, properties, background progress, and an option to open
  a file and continue into the PC screen mirror. Its compact Transfer menu can
  save one selected PC file to the device, upload one chosen device file, or
  take one photo and save it into the active PC folder.
- Ask the **AI Assistant** for help with Air or find likely document filenames.
  This optional tool uses a separate Codex installation and sign-in on the PC.
  It can search filenames, paths and metadata without reading document contents
  or running commands. On paired devices it requires **My device**.
- Open an interactive Windows PowerShell session with **Terminal** over Direct
  LAN or Cloud relay, with touch shortcuts, selectable output, copy, scrolling,
  and authenticated reconnect. PowerShell runs with the signed-in Windows
  user's normal access.
- Control PowerPoint, use the laser pointer, reopen a deck linked to a saved
  report, and review presenting time, slide ranges and breaks on the PC.
  Google Slides and PDF/browser presentations use shortcut controls.
- Dictation sends completed phrases to the focused app as you speak. Pause
  stops delivery while browser recognition may continue. Use **Send text to PC**
  to review text or reuse snippets before sending. You can also request
  clipboard text explicitly with **Get text from PC**. Buffered Keyboard,
  Dictation and Send text keep your draft when you switch tools on the same
  PC. Switching PCs or closing the page clears it.
- Control media, volume, browser tabs, windows, and applications selected on
  the PC.
- Design reusable Custom screens on the PC with responsive buttons, shortcuts,
  approved app actions, collapsible panels, and regular or collapsible
  trackpads, navigation rings, and D-pads; preview and assign them, export or
  import `.volturascreen` packages, or browse the
  [community library](https://voltura.se/air/screens/).
- Toggle Keep awake from your phone or set a timer in Windows Preferences.
  Lock the PC, blank its displays, restart it or shut it down when permitted.
- Optionally simulate activity without moving or clicking the pointer.
- Combine a keyboard and trackpad on a landscape tablet.

See the [complete implemented feature list](docs/features.md).

## Screenshots

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/public-site/assets/voltura-air-host-dark.png">
    <img src="apps/public-site/assets/voltura-air-host.png" alt="Voltura Air Windows host pairing screen" width="900">
  </picture>
  <br>
  <sub>Windows host pairing screen</sub>
</p>

<p align="center">
  <img src="apps/public-site/assets/voltura-air-screen-view.png" alt="Fictional Windows 11 productivity desktop mirrored by Voltura Air View PC screen on a landscape iPhone" width="900">
  <br>
  <sub>View PC screen on iPhone</sub>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/public-site/assets/voltura-air-host-custom-screens-dark.png">
    <img src="apps/public-site/assets/voltura-air-host-custom-screens.png" alt="Voltura Air Custom screens editor" width="900">
  </picture>
  <br>
  <sub>Responsive Custom screens editor</sub>
</p>

<table>
  <tr>
    <td align="center" width="34%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="apps/public-site/assets/voltura-air-iphone-dark.png">
        <img src="apps/public-site/assets/voltura-air-iphone.png" alt="Voltura Air trackpad on a phone" width="320">
      </picture>
      <br>
      <sub>Phone trackpad</sub>
    </td>
    <td align="center" width="66%">
      <img src="apps/public-site/assets/voltura-air-split.png" alt="Voltura Air split keyboard and trackpad on a landscape tablet">
      <br>
      <sub>Landscape split keyboard and trackpad</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="apps/public-site/assets/voltura-air-iphone-kodi-dark.png" alt="Voltura Air Kodi remote on a phone" width="320">
  <br>
  <sub>Phone Kodi remote</sub>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/public-site/assets/voltura-air-files-dark.png">
    <img src="apps/public-site/assets/voltura-air-files.png" alt="Voltura Air Files on PC two-panel file manager on a tablet" width="900">
  </picture>
  <br>
  <sub>Two-panel Files on PC</sub>
</p>

## Download and install

Voltura Air requires Windows 11. Choose one package from the
[latest GitHub release](https://github.com/voltura/voltura-air/releases/latest):

- **Standard installer:** `VolturaAir-Setup-<version>-win-x64.exe` downloads
  missing .NET 10 Windows Desktop/ASP.NET Core runtimes and may need internet or
  administrator approval.
- **Full installer:** `VolturaAir-Setup-<version>-win-x64-full.exe` includes
  those runtimes.
- **Portable:** `VolturaAir-<version>-win-x64.zip`.

Installers are per-user under `%LOCALAPPDATA%\Programs\Voltura Air`, create
Start Menu shortcuts, and retain pairing/settings under `%APPDATA%\Voltura Air`
on uninstall. Start-at-sign-in is an in-app setting.
The optional **Phone Webcam** installer component installs the protected Windows
virtual camera only after explicit selection and UAC approval. The in-app page
reports component state. Windows **Installed apps → Voltura Air → Modify** reopens
the same installer component page so Phone Webcam can be added, repaired, or removed;
uninstall removes the component before deleting the per-user app.
Optional microphone output requires user-installed [VB-CABLE](https://vb-audio.com/Cable/).
VB-CABLE is third-party donationware, is not included or distributed with Voltura Air,
and is obtained directly from VB-Audio under the licence applicable to the user's use.
During an active microphone-enabled Phone Webcam session, the Windows page can
explicitly monitor `CABLE Output` through the default speakers for end-to-end testing.
Use headphones or keep the phone away from the speakers while testing to avoid
acoustic echo or feedback.

Installed stable builds automatically check GitHub Releases on startup once no controller is connected, then every 24 hours while running, and stage a newer release by default. Startup checks do not wait for the previous check's timestamp. Installation is always explicit from the **Update** button or tray menu; startup never installs or requests UAC. The first updater-capable version must be installed manually.

## Connect

1. Install or extract Voltura Air and start it on the PC.
2. Open **Connect**.
3. Scan the QR code from a phone or tablet on the same Wi-Fi or LAN.

For Gyro mouse and other browser features that require HTTPS, open
**Connection**, select **Enable enhanced device features**, then save and restart. The
primary QR opens Voltura Air's secure hosted controller, while established
control traffic travels directly between the device and PC over the selected
private LAN. A Standard Local link remains available on the Connect page.

For restricted company networks, open **Connection**, select **Cloud relay
through Voltura**, then save and restart. Both devices connect outward, so the
PC does not need an incoming firewall exception. The short QR opens the hosted
Voltura Air app at `voltura.se`; pairing, reconnect, permissions, and device
removal work the same way as Direct LAN. Initial Direct connections use a
3-second startup window; Relay connections allow 10 seconds so VPN and managed
network inspection can add latency without causing an early failure.

On the PC, **Connection → How connections work → Play flow** illustrates
the possible routes. To check a live Cloud Relay video session, look in
**View PC screen** or **Phone Webcam**. **Direct video** and **TURN video**
identify the video path when available. **Checking video route** means Air
has not yet confirmed it. The encrypted control connection stays on Cloud Relay.

With **Auto refresh** enabled, the hosted controller checks for updates while
paired and idle. It waits during streaming, recording, transfers, Terminal
sessions and unsaved edits. You can also choose **Refresh app**.

Paired devices are remembered until removed or their browser data is cleared.
New pairings receive the **My device** or **Remote controls** access profile selected
in Preferences. Existing devices retain their effective access as **Custom**, and
each device can be changed or customized from Devices. Access profiles do not
change pairing links, QR data, tokens, authentication, or protocol messages. The
disabled-by-default permission to control the Voltura Air window or tray and the
protected-file filter remain separate from profiles.
On paired devices, **AI Assistant** is available only to the **My device**
profile. Its Windows host entry is always visible. Codex must be installed and
signed in on the PC. The Assistant is read-only but can inspect information with
the same Windows-user access as local Codex, so use it only from a personal
trusted device.
The optional **View PC screen** tool requires the **View PC screen** permission
on the PC before a paired phone, tablet, or browser can use it. Direct physical
mouse and keyboard control from another computer also requires Pointer and
keyboard permission. Set its default sound quality under **Preferences → Screen
viewing**, or override it for one pairing from **Devices** or the paired device's
**Menu → Settings → Screen viewing**. **Files** separately requires Browse and open files
permission; file-changing actions also require Change files permission, and
one-file transfers require Transfer files permission. **Apps** requires Control
open applications; static previews additionally require View PC screen, while
applications defined on the PC retain the separate Application launch permission.
**Terminal** requires Terminal permission and a current PC identity pairing.
**Phone webcam** requires Enhanced Direct or Relay, an enabled virtual camera, and
the effective Phone webcam permission for the paired device.

## Trust, privacy, and distribution

Direct LAN is intended for trusted local networks. Standard Local needs no cloud
service. Enhanced Direct uses `voltura.se` to load the secure controller and
exchange connection setup; established control traffic stays on the private
LAN. With Cloud Relay, end-to-end encrypted commands travel through the relay.
On Voltura's official Cloud Relay, compatible devices automatically try a
direct path for **View PC screen**, **Phone Webcam**, **Apps** previews,
file and screenshot transfers, and **Terminal**. They also prepare a relay
called TURN in parallel when permitted. Only traffic carried by TURN uses
the shared monthly allowance shown on the PC's **Connection** page.

Trying a direct connection can reveal network addresses to the paired device.
To prevent direct attempts, select **Preferences → Developer tools → Force TURN
relay for media** on the PC before starting a new session. If TURN is
unavailable, affected tools cannot connect while this is checked. Commands
remain connected. Existing permissions still apply. Older clients and
custom relay endpoints keep their existing routes.

Voltura Air does not sync files or wake a sleeping or shut-down PC.

Voltura Air is freeware from Voltura AB and is open source under the
[MIT License](LICENSE). It can be used without payment, registration, trial
limits, or feature locks.

Optional **Usage statistics** are off until explicitly allowed. When allowed,
only the Windows host sends a random installation identifier, its version, and
coarse host-start, successful-connection, and feature-using-session counts to
Voltura-operated infrastructure. The mobile web app does not send telemetry,
and normal local or remote control does not require statistics or an account.
The choice can be changed under **Diagnostics → Usage statistics**.

Installers carry a timestamped Voltura AB signature using a self-signed certificate.
This embeds the publisher identity but does not establish public certificate trust
or SmartScreen reputation. Windows may still show an unknown-publisher or
Microsoft Defender SmartScreen warning. Download only from
the [official product page](https://voltura.se/air/) or the
[official GitHub releases](https://github.com/voltura/voltura-air/releases/latest).

[Privacy policy](PRIVACY.md) &middot; [Security policy](SECURITY.md) &middot;
[Third-party software notices](THIRD-PARTY-NOTICES.md)

Do not publish vulnerability details or pairing credentials in a public issue.

## Support

If Air helps you, a GitHub star makes it easier to find again.
[Request a feature](https://github.com/voltura/voltura-air/issues/new?template=feature_request.yml),
[report a bug](https://github.com/voltura/voltura-air/issues/new?template=bug_report.yml)
or [send a pull request](CONTRIBUTING.md). Include the device, browser and
task you tried. Keep pairing codes and private details out of public reports.

Optional donations help support development.

- [Ko-fi](https://ko-fi.com/voltura)
- [PayPal](https://www.paypal.me/voltura)

## Develop from source

Requirements: Node.js 26.15.1 LTS, npm 12.2.3, the .NET 10.0.405 SDK,
PowerShell 7.6.9 LTS, PHP 8.5.13 or newer on the 8.5 line, NSIS 3.13 or newer, and Visual Studio 2026 18.9 or newer with
the **Desktop development with C++** workload. `npm run tools:check` verifies
the installed toolchain before a broad build.

On Windows 11 x64, install and verify the development prerequisites from a normal
terminal after cloning:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1
```

Setup requires Git and Microsoft App Installer (WinGet). It requests installation
elevation separately, restores locked dependencies, initializes the local site
database, and runs the build, tests, and packaging checks. Add `-CheckOnly` to
inspect prerequisites without installing or configuring anything. See
[machine setup](docs/setup.md#windows-machine-setup) for credentials and recovery.
Voltura production operators start the same script in the sibling private
`voltura-air-service` repository to include release access and signing verification.

```powershell
git clone https://github.com/voltura/voltura-air.git
cd voltura-air
npm ci
npm run dev
```

- [Contributing](CONTRIBUTING.md)
- [Development workflows and validation](docs/setup.md#development-workflows)
- [Cloud relay and advanced self-hosting](docs/relay-deployment.md)
- [Documentation map](docs/README.md)
- [Explore the interactive architecture diagram](https://gitdiagram.com/voltura/voltura-air)
  — an automatically generated visual overview of the repository. For maintained
  technical details, see the [architecture documentation](docs/architecture.md).

## Statistics

[![Visitors](https://hits.sh/github.com/voltura/voltura-air.svg?style=flat&label=visitors&labelColor=555&color=5690f2&extraCount=19)](https://hits.sh/github.com/voltura/voltura-air/)
[![Code size](https://img.shields.io/github/languages/code-size/voltura/voltura-air)](https://github.com/voltura/voltura-air)
[![Stars](https://img.shields.io/github/stars/voltura/voltura-air)](https://github.com/voltura/voltura-air/stargazers)
[![Forks](https://img.shields.io/github/forks/voltura/voltura-air)](https://github.com/voltura/voltura-air/forks)
[![Last commit](https://img.shields.io/github/last-commit/voltura/voltura-air?color=red)](https://github.com/voltura/voltura-air/commits)
[![Languages](https://img.shields.io/github/languages/count/voltura/voltura-air?cacheSeconds=3600)](https://github.com/voltura/voltura-air)
[![Top language](https://img.shields.io/github/languages/top/voltura/voltura-air)](https://github.com/voltura/voltura-air)
