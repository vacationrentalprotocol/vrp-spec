# VRP v0.1 Conformance Vectors

These are **real, verifiable** Ed25519 / compact-JWS and three-state behavior
vectors for VRP v0.1 signed verified stay offers. Unlike the placeholder
examples elsewhere in `examples/`, the signature here is genuine: an independent
implementation can load the JWKS, verify the compact JWS, and reproduce the same
result.

## Files

- [`jwks.v0.1.json`](./jwks.v0.1.json) — host-domain JWKS with the public
  verification key.
- [`verified-stay-offer.signed.v0.1.json`](./verified-stay-offer.signed.v0.1.json)
  — a signed offer envelope whose `signature.jws` verifies against that JWKS.
  This is also the canonical *safe-to-quote* signed offer when evaluated before
  `valid_until` (available, exact price, direct booking URL, quoting permitted).
- [`three-state-verification.v0.1.json`](./three-state-verification.v0.1.json)
  — machine-readable fixtures for Affirmed, Negated, and Unknown verifier
  behavior.

## Self-describing offer vectors

The signed-offer cases exist as **self-describing vector files** in
[`offer/`](./offer/), format `{ name, description, clock, jwks, input, expected }`:
each file embeds its own key set, evaluation clock, and expected outcome, so an
independent implementation can consume them as pure data without reading any
JavaScript in this repository. `01`–`05` are the v0.1 corpus (valid+fresh,
valid+expired, tampered signature, unknown `kid`, wrong key) and are never
changed. `06`–`15` belong to the 1.0 candidate ([ADR 0013](../../docs/adr/0013-vrp-1-0.md),
[ADR 0017](../../docs/adr/0017-signature-algorithm-names.md)): the algorithm
name (`Ed25519` or `EdDSA` in the header and on the key; `ES256`, `none` and a
wrong-case name refused) and the offer's `protocol_version` (`"1.0"` accepted,
`"0.2"` and an absent version refused). `expected.verified` is true when the JWS
verifies against the embedded key set and the signed payload declares a known
version. CI checks that the reference verifier agrees with every committed
file (`npm test`, `verify-offer-vectors`), and that an accepting vector exists
for each of the four combinations of version string and algorithm name. The
site's verify page carries its own copy of the rules and is run against the
same files (`verify-web-verifier`).

The discovery document's `protocol_version` is a separate declaration and has
its own vectors in [`discovery-version/`](./discovery-version/): fifteen
discovery documents and eight pairs of a discovery document and a signed
offer (`npm test`, `verify-version-vectors`). See
[`IMPLEMENTATIONS.md`](../../IMPLEMENTATIONS.md) for how to test your own
verifier against them.

## Receipt v1 vectors

Two-attestation receipt envelope conformance (offer + transport) lives in
[`receipt/`](./receipt/). See [`spec/receipt-v1.md`](../../spec/receipt-v1.md) and
`npm test` (`verify-receipt-vectors`).

## Transparency-log vectors

Signed tree head, inclusion (anchoring) and consistency vectors for
[`spec/transparency-log-v0.1.md`](../../spec/transparency-log-v0.1.md) live in
[`log/`](./log/) with their own [README](./log/README.md). See `npm test`
(`verify-tlog-vectors`).

## Host-domain vectors

[`host-domain/vectors.v0.1.json`](./host-domain/vectors.v0.1.json) covers the
host-domain rules of [`spec/v0.1.md`](../../spec/v0.1.md), all offline:

| Group | Rule | Cases |
| --- | --- | --- |
| `host_owned` | §2: `canonical_domain` is its own registrable domain under the ICANN section of the Public Suffix List, rules compared in A-label form | 16: plain, two-label suffix, default rule, A-label, Unicode rule in A-label form, wildcard, exception; a name under the host's domain, a name a platform hands out (the PRIVATE-section rule does not count), public suffixes, uppercase, trailing dot, U-label |
| `real_world` | §2, with real names as the Public Suffix List and ICANN's gTLD list record them | 10: `example.se`; `villa.myshopify.com`, `villa.wixsite.com`, `villa.airbnb.com`, `villa.hemmabo.com`, `annanvilla.exempelplattform.com` (not host-owned); `villa.booking`, `villa.hotels` (closed top-level domains named in §2), `villa.amazon`, `villa.google` (Specification 13) |
| `offer_binding` | §7: the signed offer names the domain it was fetched from | 3: matching; a valid signature over an offer naming another domain (`offer_domain_mismatch`); a discovery document naming another domain |
| `node_url` | §2, §5.1: `jwks_url`, `verified_stay_offer_endpoint` and `direct_booking_url` are `https` on `canonical_domain` or `www.` + it, no userinfo, default port | 19: both allowed names, case, explicit `:443`; another name under the node's domain, double `www.`, another node, prefix and userinfo tricks, userinfo on the node's own host, `:8443`, `http`, not a URL; a JWKS and an offer endpoint on and off the node |
| `redirects` | §2: a verifier follows a redirect only to a node URL | 5: none, to `www.`, to another host, via `www.` to another host, to `http` |

The file carries only the list entries its cases depend on; a real verifier uses
the full ICANN section of the Public Suffix List and ICANN's gTLD list, and
`verify.html` fetches both live. No vector fetches anything. Apart from
`real_world`, most domains are reserved names (RFC 2606, RFC 6761), and the
others only exercise suffix rules. The vectors are generated by
`scripts/generate-conformance-vectors.mjs` (`scripts/host-domain-vectors.mjs`)
and checked by `npm test` (`verify-host-domain`).

## Offer-rules vectors

[`offer-rules/vectors.v0.1.json`](./offer-rules/vectors.v0.1.json) covers the
rules of [`spec/v0.1.md`](../../spec/v0.1.md) §5, §6 and §7 that a verifier
applies to the signed payload's `request`, `generated_at` and `valid_until`
(ADR 0012). Each vector gives those members, the stay the agent asked for and
the reasons the offer is not quotable at the file's `now`; an empty list means
the rules are met. All 39 start from one offer that meets the rules and change
one thing:

| Rule | Cases |
| --- | --- |
| §5, §6: lifetime and clock | 15: 900 and 901 seconds, ten years, zero, backwards; `generated_at` 60 and 61 seconds ahead, a year ahead; expired, `valid_until` equal to `now`; an offset instead of `Z`, a string a JavaScript `Date` still parses, 30 February, `generated_at` missing, hour 24 |
| §5, §7: dates | 10: month 13, 30 February, 29 February in a leap and in a common year; `check_out` equal to and before `check_in`; `check_in` on the UTC date, the day before (allowed), two days before, last year |
| §5: `request.language` | 7: `sv`, `sv-SE`, `zh-Hant-TW`, `es-419`; free text, an empty string, words joined by hyphens |
| §7: the stay asked for | 6: another `check_in`, another `check_out`, other dates, another guest count, the stay asked for unknown, no `request` |

The signature is not part of these vectors; the offer and host-domain vectors
cover it. The vectors are generated by `scripts/generate-conformance-vectors.mjs`
(`scripts/offer-rules-vectors.mjs`) and checked by `npm test`
(`verify-offer-rules`).

## Offer-request vectors (1.0 candidate)

[`offer-request/`](./offer-request/) covers the request for an offer in
[`spec/v1.0.md`](../../spec/v1.0.md) §4: HTTP `GET`, the stay in the query
component, no request body. Two requests and seven answers of a node, each
meeting the rule, not meeting it, or unknown (`npm test`,
`verify-offer-request`). `spec/v0.1.md` names no method.

## Extensibility vectors (1.0 candidate)

[`extensibility/`](./extensibility) exercises
[`../../spec/v1.0.md`](../../spec/v1.0.md) §3, §5.5 and §5.6
([ADR 0013](../../docs/adr/0013-vrp-1-0.md) D11–D13): what a verifier does with
members, keys and a key address it does not know. See its README. Run with
`npm run verify-extensibility`.

## ⚠️ The key is a throwaway test key — DO NOT USE

The signing key is **not** a real host key. It is deterministically derived from
a fixed, public label and only ever signs offers for the reserved
`example-host.invalid` domain. It MUST NOT be used by any production VRP node.

```text
seed  = SHA-256("VRP v0.1 conformance test vector key - DO NOT USE")
key   = Ed25519 private key with that 32-byte seed
kid   = example-host.invalid-test-vector-2026
```

Because the key is derived, the vectors are fully reproducible. Regenerate them
with:

```bash
npm run generate-vectors
```

A clean checkout produces an empty `git diff`; a non-empty diff means an input
(the base offer or the key label) changed.

## What the verifier checks

`npm test` (or `npm run verify-vectors`) runs
[`scripts/verify-conformance-vectors.mjs`](../../scripts/verify-conformance-vectors.mjs),
which performs a real Ed25519 verification and asserts both the positive case
and the failure modes required by `spec/v0.1.md` §6–§8:

| Case | Expectation |
| --- | --- |
| Committed signature against the JWKS | verifies |
| Decoded JWS payload vs. envelope `offer` | identical (`payload_matches_offer`) |
| Tampered payload | rejected (`signature_mismatch`) |
| `kid` absent from JWKS | rejected (`kid_not_in_jwks`) |
| Different key for the same `kid` | rejected (`signature_mismatch`) |
| Expired `valid_until` | valid signature, but **not fresh** → must not quote |

`npm test` also runs
[`scripts/verify-three-state-fixtures.mjs`](../../scripts/verify-three-state-fixtures.mjs),
which checks the behavioral rules in `spec/v0.1.md` §8–§9:

| Case | Expected state |
| --- | --- |
| Discovery timeout | quoteable facts are `unknown` |
| Invalid signature | signature is `negated`; quoteable facts are `unknown` |
| Expired `valid_until` | freshness is `negated`; current quoteable facts are `unknown` |
| Fresh available offer | availability, price, booking URL, and quote permission are `affirmed` |
| Fresh explicit unavailable offer | availability is `negated`; verified unavailable may be cited |

These vectors are an interoperability aid for implementers. They do not create a
central validator, issuer, registry, certification service, or trust authority.

## Node page vectors

How a node names the protocol on the page people and models read — a
`<link rel="protocol">` in the head and a visible `<a rel="protocol">` on the
standard's origin with `VRP` in its text — is checked against
[`node-page/`](./node-page/) (`vectors.json` + one HTML page per case). See
[`spec/v0.1.md`](../../spec/v0.1.md) §2.1 and `npm test` (`verify-node-page`).

## Browser-readable vectors

Whether a verifier running in a web page can read a node's discovery document,
JWKS and offer — each response sent with `Access-Control-Allow-Origin: *`,
error responses included — is checked against
[`browser-readable/`](./browser-readable/) (`vectors.json`, 10 cases). See
[`spec/v0.1.md`](../../spec/v0.1.md) §4 and `npm test`
(`verify-browser-readable`). `node scripts/verify-browser-readable.mjs --live
<domain>` runs the same check against a live node.
