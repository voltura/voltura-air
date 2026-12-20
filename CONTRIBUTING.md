# Contributing

Thanks for considering a contribution to Voltura Air.

Voltura Air is a small freeware project from Voltura AB. Contributions should keep the app simple, trustworthy, and useful as a local-network PC remote.

## Good first contributions

- [Bug reports](https://github.com/voltura/voltura-air/issues/new?template=bug_report.yml) with clear reproduction steps.
- [Feature requests](https://github.com/voltura/voltura-air/issues/new?template=feature_request.yml) describing a real task and what would make it easier.
- Custom remote layouts shared through the [community library](https://voltura.se/air/screens/).
- UI polish that keeps the app simple on phones, tablets, and Windows.
- Documentation fixes.
- Small accessibility improvements.
- Security hardening for pairing, device trust, and local-network behavior.

## Before opening a pull request

1. Open an issue first for larger feature changes.
2. Keep pull requests focused on one change.
3. Update documentation when behavior changes.
4. Run the smallest checks for the changed risk boundary; use the
   [validation matrix](docs/setup.md#validation-by-change).
5. Interaction and transport changes must preserve the bounded, non-blocking
   responsiveness contract in [architecture](docs/architecture.md).

Install exact dependencies with `npm ci`; use `npm install` only when changing
dependency manifests.

## Custom screens

Custom screens span the Windows editor, the mobile renderer, saved local data,
and the authenticated protocol. Before changing their layout, storage, or
messages, review [features](docs/features.md#custom-screens) and the
[protocol contract](docs/protocol.md#custom-screens), preserve compatibility
with saved screens and paired clients, and update the relevant authority and
focused tests with the change.

Experimental features use a named, feature-owned toggle under **Developer
tools** when a toggle is needed. Do not add a global alpha-feature switch.

## Release model

Voltura Air is distributed as freeware. Do not add licensing, payment, trial,
account, or cloud-relay behavior unless it has been explicitly accepted for the
project. Usage statistics are limited to the consent-gated closed catalog in
[the privacy policy](PRIVACY.md#optional-usage-statistics). Any new metric,
field, identity use, destination, retention change, or producer requires an
explicit product, privacy, security, protocol, and no-lag review; do not add a
generic telemetry event or property API.

## License of contributions

By contributing to this repository, you agree that your contribution is licensed under the MIT License used by the project.

No separate contributor license agreement is required.

## Code of conduct

All project activity must follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Security reports

Do not report vulnerabilities with exploit details in public issues. Follow [SECURITY.md](SECURITY.md) instead.
