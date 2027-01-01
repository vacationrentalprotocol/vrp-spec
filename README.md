<h1><img src="https://raw.githubusercontent.com/vacationrentalprotocol/.github/main/profile/vrp-header.svg" alt="Vacation Rental Protocol (VRP)" width="100%"></h1>

[![Three screenshots from the recorded Villa Åkerlyckan demo: a guest asks for a stay, the agent verifies the host’s signed offer, and the result links to the host’s booking site.](https://raw.githubusercontent.com/HemmaBo-se/hemmabo-mcp-server/7364ff2530b01778334f251c4432e0da35fee3bf/assets/readme/verified-stay-flow.jpg)](https://www.hemmabo.com/hemmabo-in-chatgpt.mp4)

Independent vacation rental hosts need agents to verify the stay offers they publish on their own domains, so guests can book directly with them.

- An open protocol for stay offers signed with Ed25519 on the host’s own domain.
- Agents can verify the signature against the domain’s public keys and check offer freshness.
- A verified offer carries dates, guest count, total price and the host’s booking URL, and the booking terms the host chooses to sign.
- Guests book on the host’s own website. In the HemmaBo example, they pay the host through the host’s Stripe account.
- See a live implementation at [villaakerlyckan.se](https://villaakerlyckan.se/).

The demo above was recorded on a node that runs HemmaBo, the reference implementation. VRP itself needs no HemmaBo account: anyone can verify an offer, run the tests below and implement the specification.

## Try it in one minute

You need Git, Node.js 18 or later and npm. No network access to a node, account or API key is needed after the clone.

```sh
git clone --depth 1 https://github.com/vacationrentalprotocol/vrp-spec.git
cd vrp-spec
npm run verify-vectors
```

Expected output:

```text
  ok   committed JWKS matches deterministic test key
  ok   committed signed offer signature verifies
  ok   decoded JWS payload matches envelope offer
  ok   tampered payload is rejected
  ok   unknown kid is rejected
  ok   signature against wrong key is rejected
  ok   expired valid_until is not fresh (must not quote)

VRP JWS conformance vectors passed (7 checks, kid=example-host.invalid-test-vector-2026).
```

Next steps: verify an offer in the browser at [vacationrentalprotocol.com/verify](https://vacationrentalprotocol.com/verify), use the [Node.js verifier](https://github.com/vacationrentalprotocol/vrp-verify#try-it-in-one-minute), or test your own implementation against the [conformance vectors](./examples/conformance). Known implementations, including independent ones, are listed in [IMPLEMENTATIONS.md](./IMPLEMENTATIONS.md).

## About VRP

**The Vacation Rental Protocol (VRP) is an open protocol for host-domain-signed vacation-rental offers: an AI agent discovers a property on the open web, fetches a cryptographically signed (Ed25519, did:web) stay offer from the host's own domain, verifies it against the domain's JWKS — no central marketplace, registry, or gatekeeper.**

Created by Rouiada Abbas, author and specification editor. Maintained by [three maintainers](./MAINTAINERS.md), with Rouiada Abbas as lead maintainer. Anyone may implement it; HemmaBo is the reference implementation. Current public draft: v0.1.

The `vacation-rental.json` well-known URI suffix is registered in the [IANA Well-Known URIs registry](https://www.iana.org/assignments/well-known-uris/) (provisional, 2026-08-19).

[VRP offer verification](https://datatracker.ietf.org/doc/draft-abbas-vrp-offer-verification/) was submitted to the IETF as an individual Internet-Draft (work in progress) by Rouiada Abbas.

VRP lets AI agents verify that a stay offer came from the host-owned domain, includes fresh availability, exact pricing, and a direct booking URL before quoting.

Core VRP verifies the offer’s origin and integrity. Portable attestations prove selected trust history without making HemmaBo, or any other operator, the authority over truth.

## Spec

Public overview: [vacationrentalprotocol.com](https://vacationrentalprotocol.com)

Implement onramp: [implement in 5 minutes](https://vacationrentalprotocol.com/implement)

Live proof: [reference-implementation](https://vacationrentalprotocol.com/reference-implementation)

Evidence memo: [docs/first-mover-evidence-memo.md](./docs/first-mover-evidence-memo.md)

Spec draft: [spec/v0.1.md](./spec/v0.1.md)

Portable attestations draft: [spec/attestations-v0.1.md](./spec/attestations-v0.1.md)

Receipt envelope v1: [spec/receipt-v1.md](./spec/receipt-v1.md)

Booking Proof Chain v0.1: [spec/proof-chain-v0.1.md](./spec/proof-chain-v0.1.md)

Node Seal v0.1: [spec/node-seal-v0.1.md](./spec/node-seal-v0.1.md)

Node Tool Binding v0.1 (proposal for discussion): [spec/node-tool-binding-v0.1.md](./spec/node-tool-binding-v0.1.md)

Peers v0.1 (experimental, proposed in ADR 0018): [spec/peers-v0.1.md](./spec/peers-v0.1.md)

VRP JSON-LD context draft: [contexts/v1.jsonld](./contexts/v1.jsonld)

Architecture decision: [ADR 0001 - Portable Attestations v0.1](./docs/adr/0001-portable-attestations-v0.1.md)

Trust and interop decision: [ADR 0002 - No-Gatekeeper Trust and Interop Positioning](./docs/adr/0002-no-gatekeeper-trust-and-interop.md)

Interop and trust positioning: [docs/interop-and-trust-positioning.md](./docs/interop-and-trust-positioning.md)

Attestation implementation guide: [docs/implement-attestations.md](./docs/implement-attestations.md)

Core schemas: [schemas/discovery-v0.1.schema.json](./schemas/discovery-v0.1.schema.json), [schemas/jwks-v0.1.schema.json](./schemas/jwks-v0.1.schema.json), [schemas/verified-stay-offer-v0.1.schema.json](./schemas/verified-stay-offer-v0.1.schema.json)

Attestation schema: [schemas/attestations-v0.1.schema.json](./schemas/attestations-v0.1.schema.json)

Conformance vectors: [examples/conformance](./examples/conformance)

## What VRP Is

- An open protocol for vacation rental offer verification
- A versioned protocol (`protocol_version: "0.1"`)
- A host-owned domain model for source identity
- Signed verified stay offers for machine validation
- Ed25519 JWKS for key discovery and signature checks
- Freshness control via `valid_until`
- Exact price fields for quote fidelity
- Safe-to-quote guardrails for agent behavior
- A no-gatekeeper trust model where verifiers choose their own trust policy

## What VRP Is Not

- Not a marketplace
- Not an OTA
- Not a booking portal
- Not a ranking engine
- Not a payment processor
- Not a central issuer, trusted issuer registry, or accreditation program
- Not a replacement for host websites

## Interop Position

VRP is deliberately narrower than a full booking or commerce stack. It can
compose with UCP for checkout and order lifecycle, including lodging flows as
the UCP lodging profile matures, AP2 for payment mandates, MCP, A2A and WebMCP
for exposing a node's signed offer as a tool (one name and one argument shape,
proposed in [Node Tool Binding v0.1](./spec/node-tool-binding-v0.1.md)), and A2A
for future agent-to-agent bindings. VRP v0.1 does not define those runtime
flows.

Self-issued host-domain attestations are appropriate for domain-control, node,
payment-path, and policy facts. Claims that need independent evidence, such as
guest identity or right-to-let, belong in future optional third-party credential
profiles where each verifier chooses which issuers to trust.

## Reference Implementation

[HemmaBo](https://www.hemmabo.com/) is a reference implementation, provider, and federation using VRP-compatible host-owned domains.

**Live nodes:** every known implementation, with its evidence, is in
[IMPLEMENTATIONS.md](./IMPLEMENTATIONS.md) (rendered at
<https://vacationrentalprotocol.com/implementations>). The reference
implementer's proof node is [villaakerlyckan.se](https://villaakerlyckan.se);
the first independent signing node is listed there too.

## For Coding Agents (Claude Code, Cursor, Codex)

- Publish three documents on the host's own domain: `/.well-known/jwks.json`, `/.well-known/vacation-rental.json`, and the offer endpoint it names, e.g. `/api/verified-stay-offer`.
- Do not invent a schema — use [`spec/v0.1.md`](./spec/v0.1.md) and [`schemas/`](./schemas/) verbatim.
- Do not proxy booking through a marketplace — `direct_booking_url` stays on the host's domain.
- Prove interop with the [conformance vectors](./examples/conformance/) (`npm test`).
- Questions: hello@vacationrentalprotocol.com

## Developer Links

- Live HemmaBo MCP endpoint: `https://www.hemmabo.com/mcp`
- MCP server repo: [HemmaBo-se/hemmabo-mcp-server](https://github.com/HemmaBo-se/hemmabo-mcp-server)
- Proof node discovery: `https://villaakerlyckan.se/.well-known/vacation-rental.json`
- Proof node JWKS: `https://villaakerlyckan.se/.well-known/jwks.json`
- Contact: [open an issue](https://github.com/vacationrentalprotocol/vrp-spec/issues) — for security reports, see [SECURITY.md](SECURITY.md)

The HemmaBo MCP server is an implementation-specific integration, not a VRP
runtime tool defined by the v0.1 specification.

## Security

Report a vulnerability and read the scope in [`SECURITY.md`](./SECURITY.md). Deeper
notes live in [`docs/security/`](./docs/security/):

- [Threat model](./docs/security/THREAT_MODEL.md) — STRIDE-oriented, focused on Ed25519 signing, JWKS, host-domain-as-source-of-truth, and a compromised host key.
- [Key rotation](./docs/security/KEY_ROTATION.md) — additive rotation per spec §3.1, and the current verified live-node key posture.
- [Incident response](./docs/security/INCIDENT_RESPONSE.md) — handling a compromised host key or JWKS.

## Citing the Vacation Rental Protocol

```text
Rouiada Abbas, Vacation Rental Protocol, CC0, https://vacationrentalprotocol.com
```

GitHub offers the citation in APA and BibTeX form under "Cite this repository", from [`CITATION.cff`](./CITATION.cff). Every change to the protocol text is listed, with its date, in the [changelog](./CHANGELOG.md); corrections are marked as corrections.

## Name

"VRP" and "Vacation Rental Protocol" name this standard. Any implementation that passes the conformance vectors may call itself VRP — free, by self-declaration, with no approval step. See [GOVERNANCE.md §6.1](./GOVERNANCE.md#61-use-of-the-name); a node names the protocol on its own pages as set out in [spec/v0.1.md §2.1](./spec/v0.1.md#21-node-page-identification).

## Sponsor

[Sponsor VRP development](https://github.com/sponsors/HemmaBo-se). Sponsorship goes to Rouiada Abbas, author and lead maintainer. It is voluntary, and it gives no say over the specification and no approval of any implementation ([ADR 0004](./docs/adr/0004-public-interest-funding.md), §4).

## License

VRP uses a dual-license boundary ([ADR 0007](./docs/adr/0007-receipt-envelope-v1.md) D7), so the standard is free to implement while the reference code carries an explicit patent grant:

| Path | License | What |
| --- | --- | --- |
| `spec/`, `schemas/`, `contexts/`, this `README` and the site pages | [CC0 1.0](./LICENSE) (public domain) | The **specification text** and machine-readable spec artifacts — copy and implement the standard freely. |
| `scripts/`, `examples/` (incl. `examples/conformance/` vectors) | [Apache-2.0](./LICENSE-CODE) | The **reference verification code** and **conformance test vectors** — Apache-2.0, which includes the royalty-free patent grant (§3). |
| `docs/` (guides, decision records, security documents, the generated source pack) | [CC0 1.0](./LICENSE) (public domain) | The **documentation about the standard** — same terms as the specification text. |
| `lib/` | [Apache-2.0](./LICENSE-CODE) | The **reference verifier modules** (`vrp-jws.mjs`, `vrp-receipt.mjs`, `vrp-tlog.mjs`); each file carries its own Apache-2.0 header. |

See also the spec-text patent non-assertion commitment in [`PATENTS.md`](./PATENTS.md).
