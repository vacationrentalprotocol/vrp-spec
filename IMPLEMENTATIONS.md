# Implementations

VRP is an open, CC0-licensed specification. Anyone may implement it — there is
no registration, no approval step, and no gatekeeper. This page lists known
implementations and explains how to add yours.

## Known implementations

| Implementation | Type | License | Notes |
| --- | --- | --- | --- |
| [hemmabo-mcp-server](https://github.com/HemmaBo-se/hemmabo-mcp-server) | Reference implementation (MCP server, verifier) | Apache-2.0 | Maintained by HemmaBo, the commercial reference implementer (disclosed in [MAINTAINERS.md](MAINTAINERS.md)) |
| [villaakerlyckan.se](https://villaakerlyckan.se/.well-known/vacation-rental.json) | Live production node | — | Serves signed offers and a JWKS on its own domain |
| [vrp-independent-verifier](https://github.com/Swarnabha753/vrp-independent-verifier) | Independent verifier | MIT | Standalone implementation with no dependency on the JavaScript implementation in this repository |
| [apartmamatevz.si](https://apartmamatevz.si/.well-known/vacation-rental.json) | Independent signing node (CM PRO, migrated from CM Free 2026-10-29) | [AGPL-3.0](https://github.com/viljemd-hub/channel-manager/blob/main/public/api/vrp_offer.php) | Self-hosted. key_custody: self. Discovery, JWKS and signed offers verified 2026-10-20. |
| [BizPlug](https://www.bizplug.ai/how-to/plug-in/direct-offers) | Operator verifier (MCP tool `check_direct_offer` in BizPlug plug-ins for vacation rentals) | Proprietary (closed source) | Fetches discovery, JWKS and offers only from the host's own domain and fails closed: `quoteable`, `unavailable` or `unknown`. Passes the offer, offer-rules and host-domain conformance vectors; offer results in the pull request that added this row. |
| [xAgentConnect VRP demo](https://github.com/alanlapid/xagentconnect/tree/main/examples/vrp-demo) | Separate verifier (demonstration, not for production) | Apache-2.0 | VRP v0.1. No copied code found in a comparison with the reference implementation. Passes the offer, host-domain, offer-rules and three-state conformance vectors. The other vector sets, including receipts, the log and attestations, are not covered. [Result per vector](https://github.com/alanlapid/xagentconnect/blob/main/examples/vrp-demo/RESULTS.md). |

An independent implementation — a verifier or a node not operated by the
reference implementer — is exactly what this page exists to welcome.

What each node and verifier does, rule by rule, measured live:
[docs/implementation-report-1.0.md](docs/implementation-report-1.0.md).

## Implement a verifier

A minimal conforming verifier needs only Ed25519 signature verification and
JSON parsing, both available in the standard library of most modern runtimes.

1. Read the wire format and verification rules in [spec/v0.1.md](spec/v0.1.md)
   (§5 Signed Offer, §6 Freshness, §7 Safe-to-Quote, §8 Fail-Closed).
2. Run your implementation against the self-describing conformance vectors:
   - [examples/conformance/offer/](examples/conformance/offer/) — signed-offer
     verification and freshness, `{ name, description, clock, jwks, input, expected }`
   - [examples/conformance/receipt/](examples/conformance/receipt/) — receipt
     envelopes, same self-describing shape
   Each vector embeds its own key set, evaluation clock, and expected outcome —
   no network access and no reading of this repository's JavaScript required.
3. Every vector must produce the vector's `expected` outcome.

## Implement a node

A node publishes a discovery document, a JWKS, and a signed-offer endpoint on
its own domain. Start with [docs/implement-vrp.md](docs/implement-vrp.md).

## Get listed

Your implementation lives in your own repository, under your own name and
license — this repository takes only the row that points to it. Open a pull
request adding a row to the table above, or open an issue with a link to your
implementation. The only requirement for a verifier is that it
passes the committed conformance vectors; for a node, that its discovery
document, JWKS, and signed offers verify. Decision process per
[GOVERNANCE.md](GOVERNANCE.md).
