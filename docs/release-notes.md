# Release notes

Before starting a release, add a new `## v<version>` section at the top with
concise, observable user-facing changes. `npm run release:full` and
`npm run release:draft` validate the exact target-version section and do not
create one. Keep the shared notices in
`## General notices` unchanged; the release command includes them automatically.

## v1.8.4

- Phone Webcam keeps a working camera connected when the browser reports
  frozen video counters. It checks for moving frames before switching cameras
  and stops retrying if Windows never receives video.
- Phone Webcam shows when the browser pauses your microphone and does less
  work while video is flowing smoothly, especially in expanded view.
- View PC screen resumes paused video when you return to Air. If the browser
  blocks playback, tap **Show video** to continue on the same connection.
  Switching connections is faster once the new picture arrives.

## v1.8.3

- Live mirror keeps showing your desktop when Windows hides a window or
  overlay from screen capture. Protected content stays hidden.

## v1.8.2

- Switch tools without losing unsent text in Keyboard, Dictation or Send
  text to PC. A late clipboard reply can no longer overwrite a newer edit.
- Pair more reliably from saved QR images and recover from camera permission
  changes in Phone Webcam. The microphone stays off after access is revoked
  and restored.
- Reach Remote controls on smaller screens and use Custom screens, Apps and
  Terminal without carrying gestures or pending actions into a new session.
- Resume a presentation after a break and retry a report save without losing
  newer timing. Windows reports show more accurate slide ranges, and exports
  handle long names, Swedish text and spreadsheet data more reliably.
- Read tables, links and formatting in Windows AI Assistant answers. On the
  phone, accepting a character with an input method no longer sends the
  question early.

## v1.8.1

- On Voltura Cloud Relay, compatible devices now try direct connections
  automatically for View PC screen, Phone Webcam, Apps previews, files,
  screenshots and Terminal. Air checks TURN at the same time when permitted.
  Encrypted commands stay on Cloud Relay.
- This is the default on new installations and upgrades. Air keeps explicit
  choices from 1.8.0. Direct attempts can reveal network addresses to the
  paired device. To prevent them, select **Preferences → Developer tools →
  Force TURN relay for media** on the PC before starting a new connection.
- **How connections work** shows both possible paths in automatic mode and
  only the TURN media route when you force it.

## v1.8.0

- Try **Direct media in Cloud Relay** under Developer tools in the Windows
  app. Screen viewing, Phone Webcam, Apps previews, files, screenshots and
  Terminal can connect directly while commands stay on Cloud Relay. TURN
  remains available when permitted. The setting is off by default because
  direct connections can reveal network addresses to the paired device.
- **How connections work** shows where commands and media travel. Local
  diagnostics distinguish direct and relayed traffic.
- Preview your camera privately, use a framing grid and choose Auto or a
  720p limit. Air checks a replacement camera before sending it and shows
  what Windows received alongside capture and encoding details.
- Hosted phone apps can check for updates automatically and wait for active
  sessions, transfers and unsaved work to finish before refreshing.

## v1.7.9

- Setup now explains what to do if it cannot complete an installation.

## v1.7.8

- The feature explorer and documentation now explain that Relay usage limits
  are set by the service; the Connection page shows the current allowance.

## v1.7.7

- **Appearance** in the web app and **Preferences** on Windows now offer 11
  themes with color previews. Keep the original Air look or choose a new
  palette. Each app remembers its own theme and System, Light, or Dark mode.

## v1.7.6

- **Apps** can now preview minimized windows without restoring them. Windows may
  show the last image from before the app was minimized.

## v1.7.5

- **Windows Preferences** now shows the running version under **Application**.
  Search for **version** or **about** and use the copy icon to copy the number.

## v1.7.4

- **Phone webcam** restores the Windows preview when you stop and restart
  the camera on your phone, with or without the microphone enabled.
- **Phone webcam** can start faster over Cloud Relay by using the first
  available Relay route while the phone continues checking other routes.

## v1.7.3

- **Phone Webcam** recovers from more camera interruptions during calls,
  smooths frame delivery to Windows apps, and keeps more speech intact when
  audio packets arrive in bursts. Air can recover when a browser resends a
  frozen picture even if camera statistics stop working. Relay can renew its
  connection without reopening a healthy camera and microphone.
- **View PC screen** sharpens fine text when scaling down a large display.
  Scrolling stays smoother after a pause, and video stays closer to the
  sound when you resume. Air reacts sooner on slow connections. Full
  resolution gives detail more bandwidth at 30 fps on Direct connections.
- The **web app** loads less code on first use, and **Dictation** keeps
  the first words after a pause.
- **File Manager** keeps paused copies resumable, honors the first response
  to a file conflict, and refreshes affected folders after interrupted moves
  and replacements.
- The **Windows app** takes less disk space. If you use Phone Webcam,
  Windows may ask for administrator approval to update its camera component.
  After installing the update, reopen Air on your phone. You can keep your
  existing pairing.

## v1.7.2

- **View PC screen** recovers from interrupted video sends without showing
  frames that depend on a missing picture. Screen sharing also uses less CPU
  for video processing and stops sending queued sound sooner when you disconnect.
- **Phone Webcam** reduces shimmer and jagged edges in fine detail when fitting
  portrait or high-resolution video into the Windows camera frame.
- **Phone Webcam** keeps short bursts of microphone audio in order and can
  recover missing speech from the next packet when the phone includes repair
  data. Install the Windows update and reconnect with your existing pairing.

## v1.7.1

- Fixed **View PC screen** failing to start over Cloud Relay with the message
  “The WebRTC screen transport is unavailable on this PC.” Install the Windows
  update and reconnect your phone. You can keep your existing pairing.

## v1.7.0

- Find tools by name or task in Menu. Star favorites to keep them at the top.
  A solid white star marks each favorite in both themes.
- Retry browser downloads of files, screenshots and recordings before discarding
  the temporary copy. Air can recover space after an interrupted session.
- Files, Phone webcam and Gyro mouse explain when a secure connection is needed.
  Gyro offers Retry only for denied access or missing sensor data.
- The introduction shows how to find tools. Clear a search with one tap.
- File sizes wrap on narrow screens and the Files badge resets on PC changes.
- Diagnostics, notices and QR scanning have recovery actions if they fail to open.
- Terminal handles sustained output with fewer redundant wakeups.

## v1.6.6

- View PC screen adds fullscreen Enter, Copy, and Paste buttons at the bottom in
  portrait and landscape. Copy and Paste use the Windows clipboard. The buttons
  follow Hide controls.
- Phone Webcam clears the audio test's playing status when the microphone becomes
  unavailable.

## v1.6.4

- Apps can show the first window preview over Cloud Relay as soon as the phone
  finds a usable connection to the PC. This removes a wait of up to ten seconds
  when the phone is still checking other routes. Update both the Windows host
  and the web app to use the faster startup.

## v1.6.3

- Apps opens the carousel sooner and loads the selected window's preview first,
  including after a quick swipe. Refresh updates each visible card with an image
  from the same window.
- Windows capture now tries the app's content area first and recognizes sparse
  text on dark backgrounds. This improves previews for Chrome, Codex, and other
  apps that can return a blank image or just a title bar.

## v1.6.2

- The mobile controller loads a smaller startup bundle. The installed app can
  open from its cached shell during a temporary server failure.
- Pairing and reconnect recover more reliably from interrupted camera scans and
  lost connections. The controller clears old input when the active PC changes.
- Screen View handles display changes, audio interruptions, and Relay handovers
  more reliably. Recording timers keep advancing between video chunks.
- Phone Webcam reports capture quality more accurately and handles camera and
  microphone changes more reliably.
- Apps previews and custom screens keep their state tied to the selected window
  or screen. Custom actions that need confirmation still ask during touch input.
- Windows text delivery checks the destination before sending input and rejects
  overlapping clipboard-backed sends. Custom cursor preparation is faster and
  preserves the same images.
- Keyboard navigation, reduced motion, and screen-reader interactions have
  been improved across the controller, Windows host, and Custom Screens site.

## v1.6.1

- Phone webcam handles camera permission changes, disconnected cameras, and
  rejoining the same PC more reliably. The expanded view keeps microphone mute
  within reach, and camera controls stay reachable on short screens.
- The Windows host releases failed webcam connections sooner, preserves the
  first video frame when a connection starts, and recovers more reliably from
  lost video packets or damaged microphone audio. Video uses fewer copies and
  fits the virtual camera frame more accurately.
- The Windows preview releases the phone image when closed, keeps the audio
  test running when you retry the camera, and reports when the camera stops
  returning frames. Updating the optional virtual camera may prompt for Windows
  permission.

## v1.6.0

- View PC Screen can start connecting over Relay as soon as the phone finds a
  usable route. It can still use routes that arrive later. The PC prepares
  video shaders during connection setup to reduce work before the first frame.
- Apps retries with the app's content area when Windows returns a blank
  whole-window preview. The app stays in the background.
- Gyro Mouse keeps its icon clear of the Touch/Gyro selector in iPhone landscape.

## v1.5.9

- Live mirror keeps PC sound on a steady playback clock, reducing robotic sound
  and stutter when watching videos, including over Cloud Relay. It also
  advertises its stereo capability to the browser.

## v1.5.8

- Pairing shows recovery actions when the PC is unreachable and offers manual
  entry on the pairing and reconnect screens. Reconnecting to a saved address
  checks its identity, and canceling a device change keeps the current
  connection. Forget uses the connection for the selected PC.
- PC Screen keeps the current display and fullscreen controls during recovery.
  Video can start while Windows audio is still initializing. Stopping the mirror
  also stops its input and prevents it from restarting itself.
- Phone Webcam reports failed starts, keeps microphone mute available during
  camera interruptions, and can recover video after an audio failure. If the
  chosen camera disappears, the next camera starts only when you press Start.
- Files keeps actions tied to the visible folder and lets you retry when an
  upload or download fails to start. Terminal can reconnect without replaying
  text already displayed on the phone.
- The installed mobile app caches its startup files so it can open offline.
  It avoids repeated update reloads, and a stalled storage protection check
  leaves the manual action available.
- Gyro stays off when you leave Trackpad while browser permission is pending.
  Dictation resumes after interrupted recognition results, and rejected control
  requests show feedback without leaving the action pending.
- Windows updates recover from stalled downloads and invalid metadata. The
  selected installer stays available until Windows launches it. Keep awake
  handles long timed sessions, and diagnostics apply filters before limiting the
  displayed results.
- Cloud Relay recovers from stale connections sooner. The Custom Screens library
  improves search, international text entry, and submission feedback. Catalog
  cleanup leaves uploads and imports alone while they finish saving.

## v1.5.7

- Phone webcam stays fullscreen through recoverable interruptions and retries the
  selected camera over Enhanced Direct or Relay. Fullscreen shows recovery status
  and keeps Stop available.
- A frozen phone preview can recover while the webcam keeps streaming. Windows
  requests a fresh keyframe when video stalls and reports why a session ended.
- Webcam recovery preserves microphone mute. If the microphone or its Windows
  audio output fails, video can resume on its own.

## v1.5.6

- View PC Screen recovers more reliably when Windows changes display modes,
  video capture is interrupted, or Cloud Relay reconnects. Rotated displays keep
  the picture, cursor, and phone touch input aligned.
- Screenshots keep the live mirror running and recover from stalled requests.
  Interrupted recordings release capture resources and keep finished recordings
  available for Save or Share while Screen View remains open.
- Phone Webcam switches cameras more reliably, recovers from stalled video and
  microphone capture, and improves the stability of the Windows preview and
  virtual camera output.
- Keyboard and pointer input stay responsive under media load. Clipboard,
  Custom Screens, Apps, Files, and Terminal recover more reliably when the phone
  changes connections or a request fails.

## v1.5.5

- Pairing and reconnect keep the controls unavailable until the connection is
  authenticated. Secure Direct releases its signaling connection when the
  controller channel is ready, and QR scanning recovers when the camera or
  image decoder stalls.
- Long live-keyboard pastes stay within the host limit without splitting emoji.
  Send text to PC keeps oversized drafts available for editing, and Windows
  confirms successful opens for long web addresses.
- App refresh and offline caches stay within the current app channel. Opening
  a refreshed hosted page keeps the selected PC and connection method.
- Files reports transfer failures sooner, Apps previews recover from missing
  responses and unreadable images, and dialog focus returns without scrolling
  the page.
- Updated web and Windows dependencies.

## v1.5.4

- Security and dependency maintenance for the Windows packages, web client, and
  Relay service.

## v1.5.3

- Screen View keeps browser zoom gestures local, sends mouse actions in order,
  and restores remote typing when you click the mirrored display after using
  the toolbar.
- Keyboard and Dictation preserve drafts that exceed the send limit and explain
  how emoji count. Send text to PC gives you a way back if its editor fails to load.
- Large pointer and scroll movements stay within the connection limits, and the
  app detects missing input acknowledgements sooner.
- Custom Screens previews show collapsible trackpads correctly. The catalog
  accepts supported laser buttons and Unicode names, and Windows rejects packages
  with missing button actions cleanly.
- Refresh app resets the service worker for the current Voltura Air app.

## v1.5.2

- Fixed setup mistaking a redirected Voltura Air Webcam for a locally installed camera.

## v1.5.1

- Improved Screen View capture and restart controls as the session changes.

## v1.5.0

- Improved Markdown link parsing in AI Assistant answers.

## v1.4.9

- New devices receive a guided introduction through the real mobile menu, with pulsing highlights, automatic playback, pause/resume and a layout that keeps each tool visible above the guide.
- Replay the introduction from Menu → Settings → App. Existing clients keep their current experience without an automatic welcome prompt.
- Windows shows a passive first-use welcome on Connect, with guidance for paired devices, Custom screens and library installation, presentation reports, connection, appearance and app launch preferences. Replay it from Preferences → Application.

## v1.4.8

- Security maintenance release.

## v1.4.7

- Improved Screen View and Phone webcam efficiency by removing repeated video-frame copies and reusing video and audio buffers, while preserving the existing video and sound quality settings.
- Reduced memory allocation during TURN relay media streaming, helping keep Screen View and Phone webcam streaming steady.
- Reduced encrypted-command overhead during Relay control, including while using Screen View.
- Screen View cursor updates now share one browser layout pass per paint, reducing work during rapid pointer movement.
- Phone webcam users may see a Windows permission prompt while its updated camera component is installed.

## v1.4.6

- Windows now checks for updates at startup after connected devices disconnect, with clearer checking and download status. Installing a staged update remains an explicit action.
- Improved connection, QR pairing, and reconnect reliability, including cancellation and cleanup when switching PCs or forgetting a pairing. Failed Forget PC requests now preserve saved settings.
- Fixed delayed or repeated keyboard, trackpad, Remote, and Custom screen actions after gestures are canceled, controls change, or the app leaves the foreground.
- Improved Screen View display switching, Sound, full-screen transitions, and recording cleanup. Older playback or recording work no longer overrides newer choices.
- Fixed interrupted file transfers, duplicate completion handling, and stale clipboard, text, and AI Assistant results affecting a newer interaction.
- Improved Apps previews, Phone webcam camera and microphone changes, Terminal gestures, and Presentation controls and timing.
- Fixed nested dialog dismissal, focus restoration, compact mode-menu keyboard navigation, and diagnostics copying.

## v1.4.5

- Both Windows installers now carry a timestamped Voltura AB publisher signature. Windows may still show SmartScreen or unknown-publisher warnings because the certificate is self-signed.

## v1.4.4

- Refreshed the README language-count badge to clear its cached invalid result.

## v1.4.3

- Fixed Screen View restarting after you press **Stop**. It now stays stopped through reconnections and display-list refreshes until you press **Start**.

## v1.4.2

- Corrected text for 3rd party audio driver in installer

## v1.4.1

- Type on your PC while staying in Screen View: tap **ABC** for your device’s keyboard or **123** for its number keyboard, where supported.
- Your typing goes straight to the PC, without a separate text box or Send button.
- Hide the new keyboard buttons along with the other on-screen controls for a clearer view.

## v1.4.0

- Screen View now reconnects automatically when your phone switches between Wi-Fi and mobile data while using Cloud Relay.
- A reconnected Screen View keeps your selected display, sound choice, full-screen view, and zoom whenever possible.
- Interrupted screen recordings now finish safely and remain available instead of being lost during reconnection.
- Fixed an older Cloud Relay connection sometimes stopping Screen View after the new connection was ready.
- Improved Screen View messages when a view is already active, reconnecting, or cannot be restored.

## v1.3.9

- When opened through voltura.se, the web app now moves to the latest version after an update and reminds you to update the PC app too.

## v1.3.8

- Adjust your PC’s volume while viewing its screen with sound on, and hide or show the on-screen controls for a clearer view.

## v1.3.7

- Improved administrator-app warnings in the web app, including with settings open, and stopped repeated PC warnings after dismissal.
- Fixed Show desktop leaving some applications visible.
- Fixed switching away from administrator apps leaving PC input paused.
- Improved the phone web app with an optional keep-screen-on setting, better protection for saved PCs and settings, and clearer Home Screen setup help.

## v1.3.6

- Fixed Screen View briefly reporting a playback failure before showing live video.
- Screen View now offers a playback retry when video cannot start.
- Fixed a connection setup race that could send a status update before pairing was confirmed.

## v1.3.5

- Screen View now recovers from temporary display changes, such as starting or stopping full-screen video.
- Fixed connection setup races that could prevent Screen View from starting on the first attempt.
- Fixed a Relay error that could close the host connection when sending to a web client failed.

## v1.3.4

- Added more frequent connection checks while the web app is open and idle over Cloud Relay.
- Fixed automatic Relay reconnection and the Windows app showing a connected relay after its connection stopped.
- Connection diagnostics now retain recent failures after reconnecting.

## v1.3.3

- Improved Cloud Relay connection stability and automatic reconnection.
- Fixed the Windows app showing a connected relay after its connection stopped.
- Connection diagnostics now retain recent failures after reconnecting.

## v1.3.2

- Updated the tools used to build and test Voltura Air.

## v1.3.1

- Fixed **Phone Webcam** failing to start in Safari.
- Fixed speech input getting stuck while starting in **Dictation** and
  **AI Assistant**. You can now tap the microphone to retry.
- Fixed **AI Assistant** staying busy after a failed request, with clearer
  messages when usage runs out or an answer cannot complete.

## v1.3.0

- Improved overall reliability and compatibility for a smoother Voltura Air
  experience.

## v1.2.9

- Improved the overall reliability of Voltura Air and kept it compatible with
  current systems.

## v1.2.8

- Correction of host app size that could be wrong after monitor turned off and on.

## v1.2.7

- Added a **Feature explorer** to the website, making it easier to find what
  works with your device, connection, and access settings.
- Improved speech input in **Dictation** and **AI Assistant** when switching
  screens or returning to the app.
- Added **Pause** for speech input, keeping the microphone active so you can
  resume without restarting it. The app explains when the microphone stays on.
- Added helpful restart guidance if spoken input stops producing text, tailored
  to the installed app or web browser.

## v1.2.6

- Improved **View PC screen** with more natural colors and fewer brief
  interruptions when picture quality adjusts to your connection.

## v1.2.5

- Improved **Relay connection** stability.

## v1.2.4

- Shared screens site and database sequrity hardening.

## v1.2.3

- Added local recording to **View PC screen**. Record up to five minutes of the
  clean PC picture, include PC sound when Sound is on at the start, then save or
  share the browser-selected MP4 or WebM recording from your device.

## v1.2.2

- Added **High**, **Standard**, and **Low** sound quality choices to **View PC screen**, with a PC default and optional per-device settings for clearer sound or lower bandwidth use.
- Added **Take photo** to **Files on PC**, letting you take a picture on your
  phone and save it directly to the open PC folder.
- Improved **File operations** with clearer history controls, easier-to-read
  status labels, and better-arranged conflict actions on smaller screens.

## v1.2.1

- Added PC sound to **View PC screen**. Playback starts muted on every connection,
  and you can turn it on or off from the live view.
- You can now scroll with two fingers while using **Gyro** in Trackpad,
  Presentation, and Gyro-enabled Custom Screens.
- Made Trackpad quicker to reach from **Apps** with the quick mode selector and
  a direct shortcut beside Refresh.
- Improved **Apps** loading and refreshing, with steadier app cards and more
  reliable previews for inactive windows.

## v1.2.0

- Increased connection timeout for **Relay connection** and **View PC screen**.
- Updated supporting components to keep Voltura Air reliable and compatible.

## v1.1.9

- Restored a distinct **Audio track** icon in Kodi Remote so the control is
  clearly distinguishable from the volume buttons.

## v1.1.8

- Expanded **Kodi Remote** with one-screen access to Up one level, Menu/OSD,
  playback information, subtitles, audio tracks, and fullscreen.
- Added Kodi playback tools for rewind and forward, subtitle tracks,
  previous/next items or chapters, player details, and aspect ratio.
- Improved the Kodi Remote layout across portrait and landscape screens, and
  fixed the first Remote control command sometimes being delayed while Kodi
  opens.

## v1.1.7

- Added **Apps** to the mobile Menu for quickly switching between open PC
  applications. Flick through a card deck that coasts naturally,
  restore or focus the centered window, close it normally, and start
  applications defined on the PC from the final card. Static previews follow
  the device's **View PC screen** permission.
- Fixed **View PC screen** so its live view remains visible when a phone rotates
  from portrait to landscape without first maximizing the view.

## v1.1.6

- Added **AI Assistant** for Windows host when Codex is installed
  on the PC. Ask how Voltura Air works, get troubleshooting help,
  or ask read-only questions about information available to your Windows account.
  Answers with clear progress updates while the Assistant is
  still investigating.

## v1.1.5

- Improved Remote controls so Standard, YouTube, and Kodi can be selected
  directly from the quick mode menu, with the configured choice clearly
  highlighted.
- Added custom accent colors for buttons and highlights in the web app. Set a
  default under Appearance in the Windows app, and optionally choose a
  different color from Appearance settings on each paired device.

## v1.1.4

- Added **AI Assistant** for permitted personal devices when Codex is installed
  on the PC. Ask how Voltura Air works, get troubleshooting help,
  or ask read-only questions about information available to your Windows account.
  Questions can be typed or dictated. Answers stream back through Direct or
  Cloud relay connections, with clear progress updates while the Assistant is
  still investigating.
- Fixed the Voltura Air window sometimes opening partly outside the visible
  desktop. Opening it from the taskbar or tray now moves it fully on-screen
  without changing its size.

## v1.1.3

- Added an interactive **Terminal** for running Windows PowerShell from a
  permitted paired device over Direct or Cloud relay connections. It includes
  mobile keyboard shortcuts, selectable and copyable output, two-axis scrolling,
  and reconnection after brief network interruptions.

## v1.1.2

- Fixed the Voltura Air window frame and tray menu sometimes becoming unusually
  small after a monitor was turned off and back on or its display scaling
  changed. The window is also moved back into the visible desktop when displays
  change.
- Restored the Voltura Air logo in pairing codes. If a code is difficult to
  scan, choosing **New code** now shows the next code without the logo as a
  simpler fallback; the logo returns with the following automatic refresh.
- Added a camera button to **View PC screen** so you can take a screenshot of
  your PC display and save or share it from your phone, tablet, or other device.
- Updated the third-party components used by Voltura Air and refreshed its
  internal quality checks.
- Improved cleanup reliability when Files, View PC screen, or Phone Webcam
  audio is stopping or cannot finish starting.

## v1.1.1

- Added a simple visual guide explaining how Direct local network and Cloud relay connections work, and simplified the connection-setting descriptions.
- Added a read-only mobile **Diagnostics** view with on-demand host, connection,
  browser, and PC information, including enhanced HTTPS capability status and the
  primary display mode. A separate **View diagnostics** device permission controls
  access; the view does not poll in the background and copies only the visible
  privacy-filtered rows.

## v1.1.0

- Added one-file transfers to **Files**. Save one selected PC file to the current device with retryable Save to Files/Share, or choose one device file to upload into the active PC folder, which refreshes and selects the copied file. Transfers have separate device access, progress and cancellation, available-space checks, safe conflict handling, and no folder browsing, batches, sync, or resume.
- Added simpler device access profiles. Choose **My device** or **Remote controls** for new pairings, then customize any paired device from Devices. Existing devices keep their previous effective access as Custom, while application control and protected-file filtering remain separate. Remote controls devices cannot operate the Voltura Air application or change access settings through its UI.
- The first authenticated connection now shows the device's access profile and opens that device's access controls when clicked. Later single-device connection notifications also include the current profile.

## v1.0.9

- Fixed installed Voltura Air hosts so **Check for updates** appears in the tray menu before **Open product page**. If you use v1.0.8, install v1.0.9 manually once because v1.0.8 could not activate its updater.

## v1.0.8

- Added support for secure automatic updates. This version must be installed manually; future releases can be downloaded securely from GitHub Releases and installed when you choose.

## v1.0.7

- Added direct device dictation on supported devices. Tap the microphone in Dictation and start speaking—no need to open the on-screen keyboard. Speech recognition happens on your device, and Voltura Air sends only the recognized text to your PC.

## v1.0.6

- Increased max zoom for **View PC screen** to 10x.
- Increased speed of host startup and initial connection for clients.
- Sends unsent telemetry on host close.

## v1.0.5

- Added optional, privacy-preserving **Usage statistics**. New and upgrading users are asked to allow or decline. Portable versions default to off.
- When enabled, the Windows host sends a random installation ID, app version, connection methods, and basic feature-use counts. It never sends personal content, text, files, URLs, credentials, screen, camera, or audio data.
- Change your choice anytime under **Diagnostics → Usage statistics**. Turning it off stops collection immediately and deletes unsent data and the local identifier. No account is required.

## v1.0.4

- Improved **View PC screen** quality. It now keeps Windows text clearer on
  high-resolution displays and adapts as the connection changes. Relay users
  can choose High, Standard, or Data saver quality.

## v1.0.3

- Added clipboard actions for text transfer. You can paste text from your device into Send text to PC. In Get text from PC, you can either show the PC clipboard text on your device or copy it directly to your device’s clipboard. Each press retrieves the latest text from the PC.

## v1.0.2

- Added optional microphone audio to **Phone Webcam**. Microphone use is off by
  default, requires permission on the phone, and includes a Mute control while
  streaming.
- Phone audio uses a separately installed copy of VB-CABLE. Voltura Air detects
  whether it is available, links to the official VB-Audio website only when
  needed, and can test active phone audio from the Windows Phone webcam page.
  VB-CABLE remains third-party donationware and is not included with Voltura Air.
- Added installer maintenance support for turning **Phone Webcam** on or off
  after Voltura Air is installed. Administrator approval is requested only when
  the Windows webcam component is being added, updated, repaired, or removed.
- Fixed microphone-enabled Phone Webcam sessions ending immediately on iPhone
  and Safari, and improved recovery when audio devices, permissions, or media
  negotiation fail.

## v1.0.1

- Fixed Voltura Air failing to start when the optional **Phone Webcam** feature
  was not installed or had been removed. Voltura Air now starts normally and
  keeps Phone Webcam disabled until it is added through installer maintenance.
- Pairing through Voltura Air's secure web app can now scan the PC pairing QR
  code directly with the phone camera, without taking a photo first. If camera
  access is declined, cancelled, or unavailable, pairing automatically falls
  back to the existing photo option.

## v1.0.0

- Fixed uninstall and upgrade failing when Windows camera services were using
  Phone Webcam. Setup now asks for administrator approval only when needed and
  no longer opens a terminal window for Phone Webcam maintenance.

## v0.9.9

- Fixed Remote, Kodi, Keyboard, and Custom Screen controls sending the same
  command twice from a single tap.

## v0.9.8

- Reworked Windows setup and uninstall recovery. Setup verifies the complete new
  app before replacement, failed upgrades preserve a recoverable installation,
  and interrupted uninstalls can be retried safely. Setup now also reliably
  closes a running 64-bit Voltura Air host before updating it.
- Moved **Phone Webcam** installation, repair, and removal into an optional
  installer component with an explicit administrator prompt. The Windows Phone
  webcam page now reports component status without showing a disabled
  maintenance button when the camera is ready.
- Improved Phone webcam reliability when camera permission is still opening, the
  PC does not answer a start request, or a selected replacement camera fails.
- Improved **View PC screen** startup, failure recovery, display validation, and
  mouse-wheel scrolling. A delayed stop from an earlier viewing session can no
  longer close a newer active session.
- Improved **Files on PC** so delayed pages and properties cannot replace newer
  results, and Delete or Rename always applies to the items shown when its
  confirmation dialog opened.
- Fixed held Keyboard, Remote, and Custom Screen navigation controls so repeating
  actions stop when the app loses focus without swallowing the next tap. Keyboard
  Backspace and Delete now remove complete emoji and combined characters.
- Added confirmation before forgetting a saved PC, and improved mobile behavior
  when browser storage is unavailable or full so current preferences remain usable
  for the open session.
- Strengthened the Presentation archive so saves, renames, links, and deletions
  recover safely after interruption. Corrupt, replaced, or unrelated files are
  never silently imported or deleted.
- Improved Application Log maintenance so oversized damaged records are skipped,
  partial deletion is reported accurately, and failed automatic cleanup can retry.
- Community Custom Screen accounts now require email verification with expiring
  links and resend support. Login, registration, and resend limits provide more
  consistent abuse protection without revealing whether an account exists.
- Improved Community Custom Screen upload, download, deletion, and official-library
  updates so completed downloads are counted accurately, retained ratings stay
  attached to official screens, and uncertain cleanup never guesses which file to
  delete.
- **Compatibility:** Windows permissions return to their secure defaults, network
  selection returns to automatic Direct, and Keep awake returns to Off because
  v0.9.8 uses one new atomic settings format. Review these settings after updating.
  Earlier Presentation report files are not imported into the new archive.
- **Catalog compatibility:** deploying the v0.9.8 Community Custom Screen catalog
  requires a fresh database. Existing catalog accounts, submissions, ratings, and
  reports are not migrated, so catalog users must register again after deployment.

## v0.9.7

- Improved Phone webcam camera switching so changing between available phone
  cameras keeps the active webcam session connected.
- Fixed cases where the Windows webcam video could freeze while the camera view
  continued moving on the phone, including after rotating the phone. Voltura Air
  now refreshes the active camera automatically without replacing the connection.

## v0.9.6

- Fixed an issue that could send Relay and Enhanced Direct pairing links to the
  Voltura website instead of opening Voltura Air.
- Added Phone webcam to the website feature comparison.

## v0.9.5

- Added the opt-in, video-only **Phone webcam** tool. Choose a camera on a
  paired phone and use it as `Voltura Air Webcam` in Windows applications over
  Enhanced Direct or Relay, with live camera switching and foreground recovery.
- Added a normal Windows **Phone webcam** page for enabling, removing, and
  previewing the virtual camera, plus global and per-device permissions and a
  tray action that stops the active phone immediately.
- Phone webcam over Enhanced Direct is free and unlimited. Voltura-operated
  Relay is initially free and uses the existing aggregate Data Saver and
  service cutoff limits without a webcam-specific account or quality tier.

## v0.9.4

- Custom Screen trackpads can now include a Gyro option, so you can switch
  between touch and motion control directly from your custom layout.
- Custom Screen button panels can now use up to six rows, with scrolling on
  smaller screens so every button remains easy to reach.
- Gyro mouse now supports double-clicking. Double-tap the Gyro area in Trackpad
  or Presentation to double-click. Tapping is also more reliable, with small
  hand movements less likely to move the pointer by accident.
- Improved Gyro recovery guidance when motion access is denied, including when
  the app must be fully reopened before trying again.
- Custom Screens that the loaded web app cannot display now show a clear prompt
  to refresh the app instead of remaining stuck loading.
- Fixed an issue where the Custom pointer setting could show the wrong state
  after the pointer had been turned off.
- Improved updating and uninstalling Voltura Air when the app is already running.

## v0.9.3

- Added **Gyro mouse** for supported phones and tablets using **Enhanced
  capabilities**. Point the top of the device and hold the Trackpad surface to
  move the PC cursor, or tap it for a one-handed left click. Existing Left and
  Right buttons remain available for clicking and dragging, with handedness,
  large-button, and adjustable Gyro sensitivity settings preserved.
- Open Gyro mouse directly from **Tools**, switch between Touch and Gyro in the
  main Trackpad, or use it from Presentation's embedded Trackpad. Motion data
  is processed on the device and Gyro turns off automatically when its surface
  is left, hidden, or disconnected.
- Added optional **Enhanced capabilities** for Direct connections. The primary
  QR opens Voltura Air's secure HTTPS app, while authenticated controller
  traffic travels directly over the selected private LAN. This provides the
  secure browser foundation needed by more advanced device capabilities
  without routing established controls through the cloud.
- Presentation mode can no longer be blocked by an unfinished session from
  another phone. Any authorized phone can manage breaks or save and discard the
  session; starting the same deck takes control, while starting another deck
  automatically saves the previous presentation.
- Updated the Windows **Connect** and **Connection** pages for the new secure
  Direct path. The existing local HTTP connection remains available through an
  explicit **Copy Standard Local link** action, Relay includes enhanced browser
  capabilities automatically, and pairing QR codes remain unobstructed for
  reliable scanning.
- Improved connection and pairing reliability. Opening or refreshing an
  unsuccessful hosted pairing link no longer replaces a working saved PC,
  foreground events no longer restart an in-progress secure connection, and
  input acknowledgement and health checks now follow their correct deadlines.
- Improved connection issue feedback with a complete dismissible message and
  diagnostic code while controls remain available, plus dedicated Secure
  Direct recovery guidance when its required private-LAN path cannot be made.
- Fixed saved-device removal so the app confirms that the PC durably revoked
  the pairing before deleting local credentials, including over Secure Direct.

## v0.9.2

- Added direct mouse and physical keyboard control inside **View PC screen**
  when using a browser with a mouse or trackpad. Move, click, right-click, drag,
  scroll, and type—including printable non-ASCII characters—anywhere on the
  mirrored display while keeping the existing touch, zoom, and pan controls.
  The mode respects **Pointer and keyboard** permission and safely releases
  held buttons when viewing, permission, or display state changes.
- Added the host-only **Simulate activity every 59 seconds** option under
  **Keep awake** in the Windows tray and Preferences. It remembers the user's
  choice and sends only an F15 key release without moving or clicking the
  pointer; applications may handle F15 differently, so presence results are
  not guaranteed.
- Improved **View PC screen** reliability. Direct control now covers the full
  mirrored image, a failed display switch stays on the working display, expiring
  Relay view credentials renew promptly, and switching to another mobile mode
  cleanly closes the mirror.
- Fixed Direct and Relay connection edge cases. Direct pairing links with a
  trailing slash now work, Windows-hosted web assets honor browser compression
  settings, and Relay-connected apps remain on the hosted web version instead
  of trying to refresh from the PC. Self-hosted Relay now rejects invalid port
  settings at startup.
- Improved saved-device and Custom Screen library maintenance. Duplicate saved
  pairing records no longer displace other retained devices, failed
  Custom Screen catalog import requests clean up temporary files, and
  community-library sign-out is protected against cross-site requests.

## v0.9.1

- Fixed navigation from **View PC screen** so selecting a Custom Screen,
  YouTube or Kodi remote, or gesture diagnostics now closes the live mirror and
  opens the selected tool.
- Improved the compact **View PC screen** layout by keeping the live status
  beside the controls instead of over the mirrored screen.
- Improved **Files on PC** when opening slow folders or network locations. File
  loading no longer delays other controls, survives a brief reconnect, and
  stops safely if file access is removed.

## v0.9.0

- Added **Find a setting** to Windows Preferences. Search by any part of a
  setting name, then select a result to open its section and jump directly to
  the control.
- Added a dedicated **Laser pointer** component to Custom Screens. Choose the
  default Presentation color, red, green, or blue in the Windows editor, then
  use the button from mobile to turn the pointer on, change color, or turn it
  off.

## v0.8.10

- Added a generated official Custom Screen library with 14 Windows 11 remotes
  for media, streaming, meetings, Windows controls, displays, photos, and
  Blender, plus a deterministic one-command catalog bundle and direct browsing
  of the community library from the Windows Custom Screens page.
- Added portable HTTP(S) website, known-application, and permissioned
  host/system actions to the Custom Screen editor. Restart and shutdown retain
  hold-to-confirm; sleep, hibernate, and display-off require confirmation.
- Added numpad and media shortcut keys, more reusable Windows controls, and one
  strict, exact Custom Screen JSON format. Portable packages exclude host-local
  executable actions, arbitrary commands, and device assignments. Invalid local
  Custom Screen data now opens a themed keep-or-delete recovery dialog, and
  app-dependent screens disable all controls when their target is unavailable.
- Corrected the official VLC, Plex, Zoom, Netflix, Prime Video, Disney+, and
  Twitch control maps, made Windows Photos require a usable Microsoft Photos
  handler without a folder fallback, and verified all 14 screens in portrait
  and landscape with no clipped button labels or page overflow.
- Added advisory Custom Screen validation for unsaved drafts, including real
  compact-phone portrait and landscape rendering, clipped labels, shortcuts,
  web addresses, application availability, and current permissions. Reports
  suggest resolutions and select affected controls without modifying the draft
  or preventing Save for warnings. Validation runs without administrator rights.
- Added an administrator-only atomic official-library import that updates by
  stable official ID and preserves ratings and download counters after the
  Windows 11 smoke-test matrix is confirmed. Imports are serialized and retain
  package files whenever MariaDB commit outcome is uncertain.

## v0.8.9

- Added **Files on PC**, a touch-first host file manager with one panel in
  narrow views and two independent panels whenever the screen is wide enough,
  including phones in landscape. Browse local and mapped
  drives, use Windows locations, sort and select files or folders, inspect
  properties, and open items with their Windows apps without transferring file
  content to the mobile device.
- Added direct two-panel Copy and Move, Windows clipboard Cut/Copy/Paste, safe
  Recycle Bin deletion, rename, background progress, pause/resume/cancel,
  conflict handling, reconnect recovery, and removable operation history.
- Added separate host and per-device permissions for browsing/opening and
  changing files. Protected operating-system items are hidden by default, with
  a global setting and per-device override.
- Added **View** in Files to open a document on the PC and continue into the
  independently authorized encrypted PC screen mirror. PC screen viewing now
  starts in Zoom mode for two-finger gestures.
- Improved **Third-party notices** on mobile with a readable in-app view,
  component summaries, source links, and clear loading or failure feedback.
- Gave Cloud relay connections more startup time before reporting the PC as
  unavailable, improving reliability on VPNs and managed networks that add
  connection delay. Direct local connections remain fast as before.

## v0.8.8

- Fixed live PC screen viewing in phone and tablet landscape mode, including the
  missing mirror, overlapping status and controls, and unintended page zooming.
- Added **Disallow device** under the active **Stop screen viewing** tray action,
  so the PC owner can stop the mirror and block that device from immediately
  starting it again.
- Improved host-initiated screen stopping with a menu that closes completely,
  a clear message on the viewing device, and immediate removal of stale video
  and screen input.
- Full-screen PC viewing now remains full screen when the phone or tablet is
  rotated.

## v0.8.7

- Improved relay paring connection issue feedback and error handling

## v0.8.6

- Added **Cloud relay through Voltura** as an optional connection method for
  company and guest networks that block devices from connecting directly to a
  PC. Direct local network remains the default and continues to work as before.
- Added a short `voltura.se` pairing QR for Cloud relay. It opens the hosted
  Voltura Air app, needs no Voltura account, and keeps the same trusted-device,
  reconnect, permission, and removal controls as Direct mode.
- Added end-to-end encrypted remote commands and live PC screen viewing through
  the relay. The PC and phone both connect outward, so Relay mode does not need
  an incoming Windows Firewall exception.
- Added **Standard** and **Data saver** relay screen quality choices, a monthly
  usage estimate with a used-versus-remaining allowance bar, and automatic
  safeguards that reduce or pause screen traffic before the configured relay
  allowance is exceeded. Commands remain available when screen relay is paused.
- Added an advanced custom-relay option and a portable self-hosting deployment
  for people who want to operate their own relay later.
- Improved relay screen viewing in installed iPhone and iPad web apps, including
  reliable connection when iOS has usable relay routes but keeps reporting that
  network discovery is still in progress. Also fixed Screen Start/Stop and the
  Keyboard and Trackpad shortcuts while the live mirror is open.

## v0.8.5

- Removed the Developer tools checkbox for PC screen mirroring. **View PC
  screen** now depends only on the denied-by-default global or per-device Screen
  viewing permission and a current identity-pinning pairing.
- Simplified `release:full` to package the portable ZIP and both installers once
  from the final local release commit, validate them before pushing, and recover
  automatically from an old zero-byte Git index lock.

## v0.8.4

- Added **View PC screen**, an optional encrypted live mirror for viewing and
  controlling one Windows display from a paired phone or tablet.
- Added smooth WebRTC video up to 1080p/30 fps, automatic bandwidth adjustment,
  display switching, and a separate cursor for responsive desktop interaction.
- Added pinch-to-zoom up to 5x with two-finger panning, plus compact mouse,
  keyboard, and Stop controls that make text and desktop apps practical on a
  small screen. Viewing can expand edge-to-edge in either orientation and
  restores automatically when device orientation changes.
- Added explicit **Scroll** and **Zoom** two-finger modes to the live mirror and
  regular Trackpad, eliminating accidental zoom while scrolling. Switching the
  live mirror mode preserves its current view, and the Trackpad switch appears
  when **Pinch zoom** is enabled.
- Added clear privacy controls: Screen viewing requires device permission,
  allows only one viewer, shows a
  persistent Windows viewing indicator, and stops immediately when access or
  the session ends.

## v0.8.3

- Graduated Custom screens from alpha. The Windows editor, mobile screens,
  preview, and commands are now always available subject to their existing
  action permissions.
- Removed the global alpha-features switch. Future experimental features use
  explicit, feature-owned toggles under Developer tools.
- Improved the Custom screens community library with tag-pill editing and
  display, a clearable search field, and a custom sort picker.
- Added report delivery to Voltura Air by email, with a confirmation toast that
  keeps visitors on the reported screen.
- Added email notifications for new submissions and moderation decisions,
  including the reviewer feedback sent to screen authors.
- Added a **Remove rejected** action to submission history, so authors can hide
  rejected submissions without permanently deleting their stored records.
- Administrators can now permanently delete an approved custom screen from its
  detail page as well as from the library list.

## v0.8.2

- Added versioned `.volturascreen` export and reviewed import so Custom screens
  can be backed up, shared, and added with fresh local IDs and no device
  assignments.
- Added the Custom screens community library with search, mobile-accurate
  previews, downloads, ratings, reports, moderated submissions, administrator
  deletion, reviewer feedback, and approval or rejection email.
- Added direct **Install in Voltura Air** links with a file-download fallback;
  every catalog package still opens a local review and is validated by the
  Windows host before it is saved.
- Added responsive navigation-ring and D-pad panels with repeatable directions
  and a central mini-trackpad.
- Added a tray-menu shortcut to the Custom screens community library.

## v0.8.1

- Renamed Fn button to Functions in remote screens. Also adjusted font to match Power button, both Functions and Main button.

## v0.8.0

- Graduated Presentation from alpha. PowerPoint, Google Slides, and PDF/browser
  control, session tracking, breaks, laser settings, saved-file launch, and
  reports now remain available when alpha features are disabled.
- Added Custom screens (alpha), a Windows editor for building reusable,
  responsive control surfaces and assigning them to paired phones and tablets.
- Added panels, collapsible panels, buttons, trackpads, collapsible trackpads,
  and standalone volume sliders with responsive widths, fill/content height,
  button rows and placement, optional click controls, and full-screen trackpad
  expansion.
- Added separate portrait and landscape arrangements, per-orientation
  visibility, drag-and-drop placement and reordering, adjustable editor columns,
  undo/redo, configurable delete/hide confirmations, and themed quick actions.
- Added button actions for literal text, single keys, keyboard shortcuts,
  approved applications, and curated media, navigation, browser, and Windows
  controls. Custom text and shortcut buttons use clear text labels while
  host permissions continue to govern every action.
- Added a Custom screens workspace to the mobile Menu with responsive wrapping,
  collapsible content, unavailable-action feedback, and press-and-hold repeat
  for supported controls.
- Added a read-only Custom screens Preview with fixed themed Windows controls
  for device, orientation, and rotation above a clean embedded mobile surface.
  Its device choices include the maintained phone/tablet validation sizes, and
  leaving Custom screens closes its preview windows. Previewed controls never
  invoke screen actions.
- Added privacy-safe Custom screens activity to the Application Log without
  recording typed text, shortcut payloads, executable details, or pointer
  coordinates.

## v0.7.9

- Improved the standard Windows installer so it verifies downloaded .NET 10
  runtime installers are valid Microsoft-signed files before requesting
  administrator approval.
- Added explicit restart-required handling for .NET runtime installation,
  including a restart-later default and no immediate Voltura Air launch when a
  restart is pending.
- Improved prerequisite failure handling and cleanup so setup finishes runtime
  checks before replacing an existing Voltura Air installation.
- Added early rejection of unsupported Windows architectures, NSIS-capacity
  checks for prerequisite commands, and warning-free installer compilation.
- Improved the Windows host on low-resolution displays so its title bar remains
  reachable and the full interface can be accessed with fallback scrollbars.

## v0.7.8

- Added an optional 3D effect for buttons, checkboxes, sliders, selected
  controls, and expandable sections across the Windows host and mobile app.
- Added separate appearance preferences for the Windows host and mobile
  controls. Mobile controls default to the 3D effect, and each paired device can
  inherit the global preference or override it from the Windows Devices page.
- Improved pressed, selected, disabled, and expanded control states across light
  and dark themes, while Windows High Contrast keeps the flat system treatment.
- Fixed the mobile Remote layout so it uses the available space when mode
  buttons are hidden.

## v0.7.7

- Rebuilt PowerPoint Presentation mode around direct PowerPoint automation for
  open presentations, including start from beginning/current slide, next,
  previous, first, last, numbered slide navigation, end slideshow, black screen,
  white screen, and pause/resume.
- Added open PowerPoint discovery, refresh, single-presentation auto-selection,
  multi-presentation selection, and a Focus PPT action so the selected
  presentation can be brought back to the foreground from mobile.
- Replaced the native PowerPoint laser with Voltura Air's custom laser pointer
  while keeping PowerPoint's pointer visible when possible and cleaning up the
  cursor after disconnects, slideshow closure, permission changes, or shutdown.
- Made PowerPoint timing host-authoritative, with recoverable session drafts,
  Continue presentation after interrupted slideshows, manual break ownership,
  and saved reports that keep the selected presentation name and local file link
  on the PC.
- Added break blackout and whiteout overlays that show break status, can be
  dismissed safely by local input, and resume the selected presentation from the
  current slide.
- Improved the mobile Presentation layout for portrait and landscape phones,
  including the compact trackpad states, responsive command panels, Go to slide
  dialog, consistent controls, and non-selectable app chrome.
- Improved PowerPoint error handling and logging so unavailable, busy, stale,
  invalid-slide, pointer, and automation failures are reported without falling
  back to blind keyboard input.
- Improved the Windows Presentations archive so PowerPoint reports use the
  actual presentation title when available and summary cards fit ordinary window
  sizes without clipping.
- Kodi open / activate now stable

## v0.7.6

- Automatically minimizes the Windows host to the tray after a device connects
  from the Connection screen.
- Cursor overrides now return to the Windows cursor scheme when Voltura Air
  exits unexpectedly.
- Added a reminder to email drafts that they may contain sensitive information.
- Improved foreground activation for the Windows host after startup and for the
  installer when it opens from SmartScreen.

## v0.7.5

- Added Presentation as the default fourth mobile mode for PowerPoint, Google
  Slides, and PDF/browser presentations.
- Added an integrated presentation trackpad, volume and blackout controls, and
  a native red, green, or blue laser pointer with adjustable size.
- Added live timing for presentation sessions, breaks, slides, and per-slide
  activity, with a save prompt when a presentation ends.
- Added a Windows Presentations archive with search, filters, aggregate
  statistics, detailed timelines, and session/break breakdowns.
- Added report rename, presentation file and URL links, HTML, Excel, PDF, CSV,
  and text export, plus email drafts with optional presentation attachments.
- Improved responsive mobile Presentation layouts and the consistency of
  Windows filters, dialogs, tooltips, keyboard focus, and report actions.
- Improved recovery of the normal Windows cursor after an unexpected host exit.
- Presentation remains optional and can be turned off under Developer tools.

## v0.7.4

- Redesigned the Windows Connection screen to make network setup and recovery easier to understand.
- Made it simpler to choose the Wi-Fi or LAN adapter your device can reach when pairing fails.
- Moved custom port controls into its own section and clearly shows when connection changes need a restart.
- Made Windows settings checkboxes compact and responsive so more preferences can share a row without wrapping their labels.
- Added consistent themed information buttons, tooltips, and dialogs for optional setting guidance while keeping important privacy and recovery guidance visible.
- Made the complete checkbox card clickable and ensured an information dialog accepts its first button click after regaining activation.

## v0.7.3

- Improved Windows host stability around busy and long-running operations.
- Made pairing and status updates more resilient while the host UI is under load.
- Fixed a hang that could occur when deleting application logs.
- Improved Awake reliability around queued work, timeouts, and late native completion.
- Made diagnostics refreshes safer and recoverable after a log read failure.

## v0.7.1

- Fixed an issue where deleting application logs from Diagnostics could make the Windows app stop responding and close unexpectedly.

## v0.7.0

- Added Test buttons for enabled preset and custom applications in Windows Preferences.
- Made mobile mode switching easier to discover when bottom mode buttons are hidden.
- Simplified mobile mode names to Trackpad, Keyboard, and Remote.
- Improved Application Log, startup recovery, pairing feedback, and settings-failure layouts.
- Added a clear disable-and-restart recovery when cursor protection cannot start.

## v0.6.7

- Added quicker mode switching from the Menu, including the selected fourth mode.
- Added global and per-device control over mode-button visibility.
- Improved Split mode navigation and paired-device appearance settings.
- Added confirmation before opening YouTube or Kodi on the PC.
- Made the installer window come forward more reliably.

## v0.6.6

- Improved device management, trackpad-speed controls, and per-device permissions.
- Clarified that removing paired devices requires pairing them again.
- Improved pairing and network-setup feedback.
- Added a notification explaining that Voltura Air keeps running after its window closes.
- Strengthened reconnect security so private pairing keys are not sent to the PC.
- Required devices to pair again after updating to this release.

## v0.6.5

- Added the complete local Windows control experience across trackpad, keyboard, remote, clipboard, applications, media, and power actions.
- Added landscape tablet Split mode, saved reconnects, per-device permissions, and High Contrast support.
- Added standard, offline-ready full, and portable Windows distributions.

## v0.6.4

- Published Windows release assets for Voltura Air v0.6.4.

## v0.6.3

- Published Windows release assets for Voltura Air v0.6.3.

## v0.6.2

- Published Windows release assets for Voltura Air v0.6.2.

## v0.6.1

- Published Windows release assets for Voltura Air v0.6.1.

## v0.6.0

- Published Windows release assets for Voltura Air v0.6.0.

## v0.5.0

- Published Windows release assets for Voltura Air v0.5.0.

## v0.4.0

- Published Windows release assets for Voltura Air v0.4.0.

## v0.3.0

- Published Windows release assets for Voltura Air v0.3.0.

## v0.2.0

- Published Windows release assets for Voltura Air v0.2.0.

## v0.1.0

- Published the first Windows release assets for Voltura Air.

## General notices

Voltura Air is free software from Voltura AB. If it helps you, optional support is available through [Ko-fi](https://ko-fi.com/voltura) or [PayPal](https://www.paypal.me/voltura).

Installers carry a timestamped Voltura AB signature using a self-signed certificate. This does not establish public publisher trust or SmartScreen reputation; Windows may still show an unknown-publisher or Microsoft Defender SmartScreen warning. Download release files only from the official Voltura Air website or GitHub release page.
