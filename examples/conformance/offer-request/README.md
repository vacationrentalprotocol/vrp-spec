# VRP offer-request vectors

Apache-2.0 — see [`LICENSE-CODE`](../../../LICENSE-CODE).

These vectors exercise [spec/v1.0.md §4 *The request*](../../../spec/v1.0.md)
([ADR 0013](../../../docs/adr/0013-vrp-1-0.md) D10), a rule of the 1.0
candidate: a verifier asks for an offer with HTTP `GET`, with `check_in`,
`check_out` and `guests` in the query component and no request body, and a node
MUST answer that request. `spec/v0.1.md` names no method.

`vectors.v1.0.json` is the manifest, with two lists for the fictitious node
`example-host.invalid`.

`requests`: the endpoint a discovery document declares and a stay, and the one
request a verifier sends.

`nodes`: what a node answered that request with, for a stay it can offer, and
whether it meets §4.

| Answer to `GET` | Meets §4 | Why |
| --- | --- | --- |
| 200 with a signed offer envelope | yes | the endpoint returns the envelope §4 names |
| 405 or 501 | no | the two statuses that refuse the method itself (RFC 9110 §15.5.6, §15.6.2) |
| 200 without a signed offer envelope | no | a success status, and no offer |
| 400, 404, 503 | unknown | the method may not be the cause; unknown is not false (§9) |

Run them with `npm run verify-offer-request`. The verifiers this repository
publishes are held to the same request where they run: `/verify` and `/demo` in
`npm run verify-web-pages`, the StayIntent verifier in
`npm run verify-stayintent-vectors`.
