# VRP StayIntent open discovery — conformance vectors

Apache-2.0 — see [`LICENSE-CODE`](../../../LICENSE-CODE).

These vectors define the StayIntent conformant surface for
[`spec/stayintent-discovery-v0.1.md`](../../../spec/stayintent-discovery-v0.1.md)
§8. The **specification and these vectors**, not any implementation, define what
a conformant StayIntent response is. A conformant surface is any deterministic
capability+geo filter that produces these results; a free-text, LLM-upstream
search is a non-normative convenience layer and is not the StayIntent contract
until its upstream is deterministic.

## Files

| File | What it is |
| --- | --- |
| [`positive.v0.1.json`](./positive.v0.1.json) | A query that matches: the response shape, and that a pointed node's offer verifies. |
| [`no-match.v0.1.json`](./no-match.v0.1.json) | A query that matches nothing → `match: "no"`, empty `nodes`. |
| [`pages.v0.1.json`](./pages.v0.1.json) | Pages (§4.4) and the endpoint in discovery (§10): one chain of three pages over five nodes in ascending domain order with `match_count`; two chains a client accepts in which a node begins or stops matching between pages, so the nodes read are more, and fewer, than `match_count`; chains a client must reject, each with the name of its case; `endpoints.stayintent` values accepted and rejected. Checked offline by [`scripts/verify-stayintent-pages.mjs`](../../../scripts/verify-stayintent-pages.mjs) in `npm test`. Example domains only. |

The reference verifier is
[`scripts/verify-stayintent.mjs`](../../../scripts/verify-stayintent.mjs). It
takes one file with the query and the response an index gave to it, and reads
these two vectors the same way:

```sh
node scripts/verify-stayintent.mjs examples/conformance/stayintent/no-match.v0.1.json
node scripts/verify-stayintent.mjs my-query-and-response.json   # { "query": …, "response": … }
```

It checks three layers: the two schemas, the rules of the profile's text that
the schemas do not say, and, for every node the response points at, the node's
own discovery document, JWKS and signed offer for the stay asked for.

| Verdict | Meaning | Exit code |
| --- | --- | --- |
| `PASS` | Every required check ran and held. | 0 |
| `FAIL` | The verifier holds a document that breaks a rule: the query, the response, or a document that a node served. | 1 |
| `INCOMPLETE` | No check failed, but a required check could not run, so there was no document to judge: no network, a node that did not answer or answered with an HTTP status other than 2xx, a redirect off the node (not followed, VRP v0.1 §2), no copy of the two domain lists of VRP v0.1 §2, a stay that has passed, or a limit of this verifier. Nothing is affirmed (VRP v0.1 §9: unreachable is not the same as negated). | 3 |

A check that did not run never counts as passed. The exit code is the verdict,
and the last line of the report repeats it. Text that comes from the response
or from a node is printed with control characters and line breaks replaced by
`?`, so that no input can write a line of its own.

`PASS` does not mean that a node is bookable: for each node every check of
which held, the verifier prints what the node's signed offer states (§5: found
is not bookable).

What the verifier does not check:

- whether a node meets the query's place and capabilities, or whether the
  index returned every node that matches. The profile gives a verifier nothing
  to check those against.
- the values in `trust_summary` against the node (§4.3), and the did:web
  document that §5 names as an alternative to the JWKS.
- every way to state a price or a rank. Prices and ranking (§4.1, §4.2) are
  found by member name, by a short list of words, and in text by an amount
  beside a currency or a rank word beside a number. A price or a rank written
  another way is not found, and a harmless name that holds one of the words is
  refused.

Limits of the verifier: it follows at most 3 redirects, reads at most 1 MB per
document, judges no document nested deeper than 64 levels or holding more than
20 000 values, and waits one second between requests by default. A node's
document beyond a limit gives `INCOMPLETE`, not `FAIL`. A query or a response
nested deeper than 64 levels is `FAIL`: no valid StayIntent document nests
that deep.

The stay in `positive.v0.1.json` has passed, and no node may sign an offer for
a stay that has passed (VRP v0.1 §5). The vector still shows the response
shape; run today, the verifier reports `INCOMPLETE` for it, not `PASS`.

The verifier's own tests are in
[`scripts/verify-stayintent-vectors.mjs`](../../../scripts/verify-stayintent-vectors.mjs)
and run with `npm test`: responses and queries that must be refused, and a
local test index and test node on the loopback interface with a fixed clock.
They test the verifier. They say nothing about any index or node in
production.
