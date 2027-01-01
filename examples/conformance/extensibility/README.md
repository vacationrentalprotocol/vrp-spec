# VRP extensibility vectors

Apache-2.0 — see [`LICENSE-CODE`](../../../LICENSE-CODE).

These vectors exercise [spec/v1.0.md](../../../spec/v1.0.md) §3, §5.5 and §5.6
([ADR 0013](../../../docs/adr/0013-vrp-1-0.md) D11–D13), rules of the 1.0
candidate: what a verifier does with what it does not know. `spec/v0.1.md` has
none of them, and the v0.1 schemas refuse what these vectors add.

`vectors.v1.0.json` is the manifest, with three lists for the fictitious node
`example-host.invalid` and one clock.

`offers`: a response of the offer endpoint, and whether a 1.0 verifier accepts
it.

| The offer carries | Accepted | Why |
| --- | --- | --- |
| a member 1.0 does not define, in the envelope or the signed payload | yes | the verifier ignores it, and never presents it as verified (§5.5) |
| such a member in `request` | no, unknown | the offer answers a question the verifier did not ask (§5.5, §9) |
| a new value of a member 1.0 defines, or the version `"1.1"` | no, unknown | values are closed; a MINOR version adds none (§2, §5.5) |
| `additional_signatures` | as without it | reserved: ignored, never evidence (§5.6) |

`key_sets`: the same signed offer, read with seven key sets. A key of another
type is ignored, also when it has the signing key's `kid` and stands first (§3).

`discovery`: seven discovery documents, and the URL a verifier fetches the keys
from: the one the document names in `jwks_url`, on the node's own domain (§2, §3).

`accepted` says that the signature verifies, the version is known, the documents
are schema-valid and the returned offer is the signed payload. It does not say
that the offer may be quoted; §7 asks for more. `unrecognized` lists the members
a 1.0 verifier does not know. The keys of other types carry placeholders and no
key material.

Run them with `npm run verify-extensibility`. The verifiers this repository
publishes are held to the same rules where they run: `/verify` and `/demo` in
`npm run verify-web-pages`, the StayIntent verifier in
`npm run verify-stayintent-vectors`.
