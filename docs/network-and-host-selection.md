# Network and host selection

Authority for adapter/port selection, saved PCs, host hints, and manual recovery.
Wire shape: [protocol](protocol.md). Failure UX:
[pairing feedback](pairing-feedback.md).

## Connection method

- **Direct local network** is the default and retains adapter, port, listener,
  host-served PWA, and direct pairing behavior.
- **Cloud Relay through Voltura** binds the local listener to loopback and opens
  an authenticated outbound relay connection. It hides adapter/port controls
  and never opens Direct automatically after failure.
- Changing either method uses the existing save/restart/rollback flow.
- Relay retains its persistent opaque route and paired devices when disabled.
  An optional custom endpoint is HTTPS-only and bounded to 512 characters.
- Existing settings without a connection method normalize to Direct.
- **Enhanced device features** is a default-off Direct preference. With Direct, it
  makes `/s` the primary QR while retaining the local listener, `/ws`, and a
  Standard Local link using the same active token. Internet is required to load
  the hosted app and finish signaling; established controller traffic stays on
  the selected private IPv4 LAN. Relay always includes enhanced capabilities
  because `/a` already loads the secure hosted app; the saved Direct preference
  is retained independently. The selected command connection never switches
  automatically between Relay and Direct LAN.

## Media paths in Cloud Relay

On the official service, compatible devices automatically try direct and
permitted TURN routes in parallel for **View PC screen**, **Phone Webcam**,
**Apps** previews, file and screenshot transfers, and **Terminal** input
and output. The same pairing and feature permissions apply on every path.
Encrypted commands always stay on Relay.

A direct attempt can reveal network addresses to the other paired device
even if TURN carries the traffic. To prevent these attempts, check
**Preferences → Developer tools → Force TURN relay for media** on the PC.
New streams, transfers and renewals then require TURN. If it is unavailable,
the affected tool cannot connect. Uncheck the box to restore automatic
routing. Neither change requires pairing again.

Automatic routing is the default on new installations and upgrades. Air
preserves a previous explicit choice to use only TURN. Older peers and
custom endpoints retain their existing policy. This setting leaves the
saved adapter, port, QR link, Standard Local and Enhanced Direct unchanged.

**Connection → How connections work → Play flow** illustrates possibilities
for the pending endpoint. For live video, **View PC screen** and **Phone
Webcam** show **Direct video** or **TURN video** when confirmed. **Checking
video route** means the path is unknown. A connection can change paths as
network conditions change. **Connection** shows the last reported shared
TURN usage and limits. A quota cutoff stops new TURN grants. A negotiated,
explicitly authorized direct path may still work. If neither path is
available, control remains connected and the affected tool can be retried.

## Adapter

- Default: rank active private IPv4 LAN adapters above VPN/tunnel/virtual
  adapters.
- **Choose another adapter** saves adapter identity and the selected IP. The
  host keeps that address while available and selects another address on the
  same adapter if DHCP changes it.
- Missing saved adapter: use the recommended adapter and warn.
- Multiple adapters: neutral summary; chooser explains same-LAN requirement.
- VPN/virtual selection: reachability warning.
- Returning to automatic adapter selection does not change the port setting.

## Port

- Automatic mode reuses its available last-successful port; otherwise tries
  `51395`, then following ports.
- A non-preferred automatic port is shown with a warning; scan a new QR code
  after any port change.
- Manual mode requires a valid free port and never falls back.
- The collapsed header distinguishes active, unsaved, and
  saved-pending-restart ports without predicting automatic selection.
- Saving adapter/port persists all pending connection settings and restarts the
  host. Pending values never appear active.

## Manual mobile host

Accepted:

- `192.168.1.50:51395`
- `http://192.168.1.50:51395`
- full Voltura Air pairing link
- port resolved against the current page host

Host entries require HTTP/HTTPS, explicit valid port, and no credentials, path,
query, or fragment. Pairing links follow [protocol](protocol.md). Invalid input
stays editable and changes no active/saved profile.

A valid host is saved only after acceptance. A pairing link opens device-name
confirmation and keeps its token semantics. Manually entering an existing PC
address reconnects using its saved identity and key. **Forget** removes a saved
profile after the host confirms removal. It reuses the authenticated connection
for that profile when available. Otherwise it reconnects to the saved PC
independently and checks any saved Direct identity before requesting removal.
Missing input acknowledgements or health failure enters unavailable/retrying.
While the mobile app is visible, quiet Relay sessions send a health check every
20 seconds to keep the separate phone-to-cloud socket active. Direct sessions
retain their 60-second idle interval. Interactive checks remain at 10 seconds;
background suspension stops health checks for every transport.

The host identity is not a routing value and never appears in the pairing URL
or saved-host address. A fresh short QR supplies one bootstrap token; the opened
authenticated pairing exchange pins the PC public identity alongside the saved
profile. A missing or mismatched pin requires a fresh scan of that PC rather
than adding identity data to future QR codes.

Relay profiles save service ID, opaque route, endpoint type, and pinned host
identity. The official endpoint comes from `relay-service.json`. Custom
endpoints use the same control protocol and never opt into Voltura's direct
media discovery. Moving service infrastructure behind the same
hostname needs no profile change. A hostname change requires a new QR/profile
update, not different host or mobile code.

Official `/a` and `/s` profiles for the same route share the hosted profile ID,
client ID, reconnect key, host pin, permissions, and display name; the opened
path selects the transport. Local HTTP profiles and browser storage are not
copied, linked, migrated, invalidated, or deleted when enhanced capabilities
changes.

`npm run dev` and `npm run dev:quick` use `/d` for Enhanced Direct pairing.
This loads independently built `/air/dev-app/` assets while normalizing the
connection to the same Secure Direct profile identity. Packaged hosts continue
to use `/s`; `/a` remains Relay.

Changed selection, fallback, validation, persistence, and recovery use the
[network/boundary validation route](setup.md#validation-by-change).
