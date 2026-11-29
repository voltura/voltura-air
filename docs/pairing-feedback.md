# Pairing and connection feedback

Pairing/connection UX. Wire reasons: [protocol](protocol.md). Adapter, port,
saved-PC, manual-host behavior:
[network selection](network-and-host-selection.md).

## States

| State           | User-visible meaning                                                  |
| --------------- | --------------------------------------------------------------------- |
| `needs-pairing` | No active paired PC; scan, choose a saved PC, or enter a host.        |
| `connecting`    | Opening the connection and authenticating.                            |
| `paired`        | Authenticated and ready for commands.                                 |
| `rejected`      | The host rejected pairing or reconnect.                               |
| `unavailable`   | The active PC cannot be reached or recent input/health checks failed. |
| `disconnected`  | The user intentionally disconnected.                                  |

A valid Direct pairing link imports its token and removes `t` from the visible address.
An official Relay or Secure Direct link keeps the token only in the URL
fragment, removes the fragment after import, and stores the opaque route
profile. All three flows ask for device-name confirmation, including when the
app loaded through its fresh-load URL with the original token. Pairing,
rejection, unavailable, and intentional-disconnect panels block inactive
controls while keeping recovery actions usable.

Refreshing a Direct pairing page after token removal returns to the saved
active PC or the pairing screen. The remaining address hint does not save or
activate an unconfirmed PC. If the first connection attempt fails, the app
keeps the appropriate recovery panel open and offers another scan or manual
host entry.

The browser gives an initial Direct connection 3 seconds to open and authenticate.
Relay connections get 10 seconds because VPNs, managed networks, DNS, TLS, and
WebSocket inspection can add material startup latency. The longer Relay window
does not change pairing, identity verification, encryption, retry behavior, or
Direct-mode responsiveness.

On HTTPS with browser camera access, **Scan QR code** opens one temporary
rear-camera-preferred preview after explicit user activation. A capacity-one
worker decodes bounded centered frames without blocking the command/UI loop.
The scanner uses presented-frame progress where the browser exposes it and
checks playback readiness and track mute state. It falls back to a photo when
the preview stops progressing. The camera, frame callback, timer, listeners,
and worker stop on a valid pairing code, cancellation, photo fallback, hiding,
track loss, replacement, or unmount. Declined,
cancelled, unavailable, or interrupted camera access changes the current page
session to **Take photo of QR code**; HTTP and unsupported browsers use that
photo action immediately. Camera frames and unrelated decoded QR contents are
not retained, logged, transmitted, or opened as URLs.

Live and photo results use the same pairing-link parser and device-name
confirmation. Photo decoding remains one bounded attempt at a time. While the
selected photo is being decoded, the action reads **Reading QR code...**, shows
pending feedback, and is visibly and natively disabled; competing attempts are
disabled too. Success, failure, or a newer live/photo attempt clears that state.
Direct QR uses `t`, `v`, and optional `h`;
Relay `/a` and Secure Direct `/s` QR use the opaque route, `v`, and fragment token. PC identity is
authenticated after opening rather than increasing QR density.

## Failure map

| Reason or condition                                  | Meaning and recovery                                                                                                                                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `qr-unreadable`                                      | No readable QR code; retake with the code clear and current.                                                                                                                                                 |
| `qr-not-pairing-link`                                | Not a Voltura Air link; scan the PC Connect code.                                                                                                                                                            |
| `expired-token`                                      | Code expired; click **New code** and scan again.                                                                                                                                                             |
| `stale-token`                                        | No active code state; scan the code currently on the PC.                                                                                                                                                     |
| `invalid-token`                                      | Code does not match; scan the current PC code.                                                                                                                                                               |
| `device-revoked`                                     | Pairing was removed; pair again with a fresh code.                                                                                                                                                           |
| `invalid-proof`                                      | Saved reconnect proof failed; pair again to replace it.                                                                                                                                                      |
| `host-identity-missing` or identity mismatch         | The saved PC has no valid pinned identity; scan that PC's fresh short QR and verify it again.                                                                                                                |
| `rate-limited`                                       | Too many failures; wait, create a new code, and retry.                                                                                                                                                       |
| `invalid-message` or `pair-first`                    | Refresh the mobile app from the PC and pair again.                                                                                                                                                           |
| Unknown rejection                                    | Show a `VAIR-PAIR-*` code and offer copied diagnostics.                                                                                                                                                      |
| `host-unreachable` in Standard Local mode            | The browser cannot reach the PC; reconnect, rescan, enter the current host, and check LAN/firewall.                                                                                                          |
| `host-unreachable` in Relay mode                     | The browser cannot reach the PC through the configured relay; keep the unavailable panel stable while retrying, and check the running host, PC internet access, and permitted VPN/work-network restrictions. |
| Secure Direct signaling or capacity failure          | Keep the chosen `/s` transport, retry normally, and offer explicit Standard Local or Cloud Relay recovery without activating either automatically.                                                           |
| Secure Direct ICE/LAN validation failure             | The browser did not establish the required private path on the selected adapter; check same-LAN reachability or explicitly choose Standard Local or Cloud Relay.                                             |
| Secure Direct signaling loss after answer            | Do not mark the controller unavailable while the DataChannel remains healthy; DataChannel loss uses the normal socket-closed lifecycle.                                                                      |
| `relay-encryption-failed` or Relay identity mismatch | The encrypted session did not authenticate; reconnect, then scan a fresh QR if repeated.                                                                                                                     |
| `turn-unavailable`                                   | Screen relay credentials are unavailable or quota-blocked; commands remain connected and Screen can be retried later.                                                                                        |
| `socket-closed`                                      | Host/network closed an authenticated connection; show available close details and reconnect without replaying input.                                                                                         |
| `input-ack-timeout`                                  | Input delivery is unconfirmed; enter unavailable/retrying and reconnect.                                                                                                                                     |
| `input-dispatch-failed`                              | Windows rejected one action; show it and keep the authenticated connection for later actions.                                                                                                                |

The browser cannot identify the underlying cause of `host-unreachable`. Direct
mode therefore names LAN, firewall, stale address, and port as possibilities;
Relay mode names PC internet access, VPN or managed-network restrictions, and
relay availability as possibilities. Recoverable `input.error` is not a
connection failure.

## Recovery

Expose only relevant actions near the error:

- **Scan QR code** on supported HTTPS pages, or **Take photo of QR code** after
  camera fallback and on HTTP, for first pairing and QR/token failures.
- **Try reconnect** for unreachable hosts.
- **Enter host manually** for address/port recovery.
- **Open troubleshooting help** for transport-specific LAN/firewall or
  internet/VPN/work-network guidance.
- **Copy diagnostics** for repeated failures.

The disconnected panel for a saved PC offers reconnect, QR pairing, and manual
address entry.

Reconnect keeps the panel visible, prevents duplicate attempts, shows progress,
and never replays disconnected input. Automatic retries retain the most recent
failure until a new outcome arrives. Re-pair from `unavailable` keeps the saved
PC while opening device-name confirmation. A replaced connection attempt cannot
save a profile or change the new attempt's state. Keeping the current connection
in the Presentation confirmation discards the unapproved pairing link.

## Layout

Feedback scrolls within small/short viewports so actions remain reachable.
Portrait stacks status and recovery. Wide-enough landscape uses equal status
and action regions and stacks before either becomes unusable.

Manual-host and troubleshooting actions open shared dialogs. Dialog title and
actions stay visible; only the body scrolls. Keyboard show/hide and rotation
must keep input, validation, and actions reachable.

## Diagnostics

Copied diagnostics may include state, failure reason, `VAIR-PAIR-*` code,
credential-redacted page URL, browser user agent, display mode, and timestamp.
The current page retains up to 20 connection failures in memory, including the
failure trigger, socket state, queued byte count, visibility, and age of the last
healthy reply. Reconnection does not erase this history; reloading the page does.
They never include full pairing tokens, token IDs, private reconnect keys,
host-identity private keys, challenges, or proofs.

When **Write application log** is enabled, host-observed pairing-handshake and
authenticated-inactivity timeouts are written through the normal Application Log
pipeline with the transport (`direct` or `relay`) and configured timeout. A
browser-side startup timeout that occurs before any connection reaches the PC
cannot be written to the PC Application Log.
