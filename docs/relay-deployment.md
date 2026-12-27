# Relay deployment

Cloud Relay is optional. Direct LAN remains the default. Deployment never
publishes the website or creates a Windows release unless those separate
commands are run explicitly.

## Voltura-operated service

The public repository owns the portable Relay core, adapters, protocol, official
client endpoint, and self-hosting path. Production Worker configuration, restricted
credentials, quota thresholds, deployment, health/usage operations, and release
orchestration are owned by the private `voltura-air-service` repository. Public
`npm run relay:check` builds and tests the implementation without production access.

The development Worker configuration explicitly disables Cloudflare Observability,
logs, traces, Issues, persistence, and Logpush to avoid log/trace ingestion and
storage charges. The private service configuration maintains the same policy for
the Voltura-operated Relay; health checks and TURN usage analytics remain available.

This repository split changes no public endpoint, protocol, credential lifetime, or
quota behavior. Released clients continue to use the configured official service.

Cloudflare TURN credential generation and renewal follow the
[official credential API](https://developers.cloudflare.com/realtime/turn/generate-credentials/).
The Relay and private usage checks read the
[official TURN analytics API](https://developers.cloudflare.com/realtime/turn/analytics/).
The Relay treats an empty usage result as zero. Each analytics read and issuance
has a separate four-second deadline through response consumption. The Worker
checks the requesting host still owns its route before proceeding. Missing
analytics, invalid limits and malformed credentials block issuance. Ordinary
command relay remains available.

The warning threshold caps new video grants at Data saver. The cutoff blocks
new TURN grants. A valid usage snapshot and an explicit direct-only decision
from the official service can still authorize a direct attempt at the cutoff
or during a credential-provider outage. A grant with no permitted TURN route
cannot fall back to TURN. Missing authorization never enables discovery.
Estimated screenshot and Apps preview traffic can exclude TURN before the
cutoff. Reported usage is service-wide and subject to analytics lag.

Pairing and encrypted control use outbound HTTPS/WebSocket. Screen viewing,
Phone Webcam, Apps previews, files and screenshots, and Terminal automatically
try direct and permitted TURN routes in parallel on the official service.
The bounded Windows loopback bridge carries libjuice TURN traffic to
Cloudflare's `turns` endpoint over certificate-validated TLS on TCP 443. This
path works without external UDP on the PC. Verify it from a network that
blocks outbound UDP and confirm a TURN selection while inspecting delivery.

**Preferences → Developer tools → Force TURN relay for media** restricts
new media connections to TURN. It is unchecked by default. In automatic
mode, direct discovery uses Cloudflare STUN on UDP 3478
and can reveal network addresses to the paired endpoint. A delayed TURN
allocation can join the offer through an authenticated update. Check that
both paths preserve encrypted control, feature permissions and quality
limits. A confirmed direct stream can outlive an unused TURN grant. Returning
to TURN after expiry requires fresh authorization. Use the video path label
and local diagnostics for verification, without recording addresses,
credentials or session descriptions. See [network selection](network-and-host-selection.md#media-paths-in-cloud-relay).

The same Worker owns `/v1/secure/host/<route>` and
`/v1/secure/device/<route>` plus its separate `SECURE_DIRECT_ROOMS` Durable
Object binding. These endpoints carry only bounded offer/answer signaling; they
do not relay controller commands or provide TURN. Verify exact hosted Origin
rejection, host authentication, negotiation timeout/cleanup, and continued
DataChannel operation after signaling/WAN removal before enabling the setting.

## Advanced WSL self-hosting

This path is for a future custom provider. It uses the same route, host
authentication, pairing, encryption, WebSocket, and TURN response contracts as
Cloudflare. The supplied composition contains the standalone relay, coturn,
TLS/SNI edge, DuckDNS updater, health check, and bounded UDP allocation range.
Custom endpoints retain their existing policy and use their own infrastructure.
Automatic routing on the official service leaves custom endpoints independent
of Cloudflare discovery and Voltura's TURN and analytics services.
The standalone relay sends a WebSocket ping every 30 seconds to keep idle
connections open through the edge. It retires sockets that miss the next probe.

### 1. Confirm inbound hosting is possible

In the router, note the WAN IPv4 address. On the Windows PC, open
`https://icanhazip.com` and compare it. Stop if the addresses differ or the
router shows an address in `100.64.0.0/10`; that normally indicates CGNAT and
ordinary port forwarding will not work. A publicly routed IPv6 setup is an
alternative only when the router and ISP both support inbound IPv6 firewall
rules.

### 2. Install and prepare WSL

Run PowerShell as Administrator:

```powershell
wsl --install -d Ubuntu
```

Restart Windows when asked. In Ubuntu, create `/etc/wsl.conf`:

```ini
[boot]
systemd=true
```

In Windows, create `%USERPROFILE%\.wslconfig`:

```ini
[wsl2]
networkingMode=mirrored
```

Run `wsl --shutdown`, reopen Ubuntu, then install Docker Engine and the Docker
Compose plugin from Docker's Ubuntu instructions. Confirm with
`docker compose version`.

The checked-in composition uses Node 26.15.1 LTS, nginx 1.30.9, and coturn 4.19.2.
The Relay image installs only the standalone workspace's locked runtime
dependencies, including `tsx` for its TypeScript entry point.
Treat those image versions and resolved deployment digests as part of the
reviewed self-hosted service snapshot.

### 3. Create names, address reservation, and certificates

Create separate free DuckDNS names, one for Relay and one for TURN. In the
router, reserve the Windows PC's current LAN address so it does not change.

Obtain one publicly trusted certificate containing both names. Store the full
chain and private key under `/etc/voltura-air/certs`, readable only by root.
Use an ACME client with DuckDNS DNS validation and install a renewal hook that
runs `docker compose restart edge coturn`. DNS validation is required because
the composition intentionally does not expose TCP port 80.

### 4. Configure and start

From Ubuntu:

```bash
cd /mnt/c/Users/<windows-name>/source/repos/voltura-air/services/relay/self-host
cp .env.example .env
chmod 600 .env
nano .env
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

Set both hostnames, `TURN_PUBLIC_IP` to the router's WAN IPv4 address, the
DuckDNS token, the certificate paths, and a new random TURN shared secret of at
least 32 characters. Startup rejects private, reserved, or malformed TURN
addresses. If the WAN address changes, update it and restart `relay` and
`coturn`. Never reuse a Cloudflare or website password.

The standalone Relay uses [coturn's shared-secret TURN REST format](https://github.com/coturn/coturn/wiki/turnserver).
It signs a public expiry and route ID with HMAC-SHA1 for coturn compatibility.
Credentials last 15 minutes for screen viewing and one hour for file transfers
and Terminal. The shared secret stays on the server. Keep coturn's default
restriction on loopback peers.

### 5. Forward only the required ports

Forward these router ports to the reserved Windows PC address:

- TCP 443 → TCP 443 for HTTPS/WebSocket and TURN TLS selected by hostname.
- UDP 443 → UDP 443 for TURN over UDP.
- UDP 49160–49200 → the same UDP range for bounded TURN allocations.

Create matching Windows Defender Firewall and Hyper-V rules only for those
ports. Do not expose the relay's internal port 8787, coturn's internal TLS port
5349, WSL management, SSH, or the Voltura Air LAN listener.

### 6. Start automatically and maintain

Create a Windows Task Scheduler task triggered **At log on** that runs:

```text
wsl.exe -d Ubuntu --cd /mnt/c/Users/<windows-name>/source/repos/voltura-air/services/relay/self-host docker compose up -d
```

Enable **Run whether user is logged on or not** and **Restart the task if it
fails**. Keep Ubuntu packages, Docker images, and the repository updated; run
`docker compose pull`, `docker compose up -d --build`, and verify certificate
renewal regularly.

### 7. Connect Voltura Air

In Windows **Connection**, select **Cloud relay through Voltura**, expand
**Custom relay endpoint**, enter `https://<relay-name>`, then save and restart.
The custom QR carries the validated endpoint to the hosted PWA. Test pairing,
reconnect, commands, and Screen over phone cellular data, then check:

```bash
curl https://<relay-name>/v1/health
docker compose logs --tail=100 relay edge coturn
```

The health response must report protocol `1` and status `ok`. Logs must never
contain pairing tokens, proofs, commands, text, coordinates, SDP, or screen
content.
