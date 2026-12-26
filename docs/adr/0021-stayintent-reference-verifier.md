# ADR 0021: The StayIntent Reference Verifier Applies the Checks the Profile Names

**Status:** Proposed
**Date:** 2026-12-18 (proposed)

## Context

`spec/stayintent-discovery-v0.1.md` §8 names a reference verifier:

> **Reference verifier** (`scripts/verify-stayintent.mjs`): independently checks a
> response shape + that a pointed node's offer verifies — anyone can run it.

Measured on 2026-12-17 (03:41 to 03:57 UTC) against the script as it stood at
`51ac98d`, unchanged at `00768e0`:

- The response `{"nodes": []}` was reported as `StayIntent conformance OK.`
  with exit 0. The response schema refuses it: `protocol`, `protocol_version`
  and `match` are missing. The script read neither StayIntent schema.
- Of 25 malformed responses, 14 were reported OK while the response schema
  refuses them, and one made the script stop with an uncaught error.
- A monetary value was found only under a key whose name contained one of six
  words, and only when the value was a number or a string with a digit. A
  ranking signal was found only under a key whose name contained one of four
  words.
- Any error in the network step was printed as "live skipped" and counted as
  passed. A node that did not exist, or that answered 500, gave exit 0.
- The offer's content was not read: an offer for other dates and guests, an
  offer that expired in 2020 and an offer signed for another domain were each
  reported OK. A key id absent from the JWKS fell back to the first key.
- The script was run by nothing: no npm script, no workflow.

A green run therefore did not show what §8 says the verifier checks. No offer
signature could be forged through this, and VRP Core's own verifiers
(`conformance.mjs`, `verify-host-domain.mjs`, `verify-offer-rules.mjs`,
`vrp-verify`) are not affected.

An independent review of the first correction found two more faults, both
corrected before this record was proposed: started through a symbolic link,
the script ran nothing and exited 0; and a node whose host-owned check could
not run was still listed, with its offer said to be quotable, while the
verdict was INCOMPLETE.

## Decision

**D1. Shape.** The verifier applies
`schemas/stayintent-query-v0.1.schema.json` to the query and
`schemas/stayintent-response-v0.1.schema.json` to the response, with the same
validator the repository's own check uses. That validator now refuses a schema
that uses a keyword it does not apply, so a rule in a schema cannot be skipped
unnoticed.

**D2. Three verdicts.**

- PASS (exit 0): every required check ran and held.
- FAIL (exit 1): the verifier holds a document that breaks a rule: the query,
  the response, or a document that a node served.
- INCOMPLETE (exit 3): no check failed, but a required check could not run, so
  there was no document to judge: no network, a node that did not answer or
  answered with an HTTP status other than 2xx, a redirect off the node (not
  followed, VRP v0.1 §2), no copy of the two domain lists, a stay that has
  passed or may have passed at the property, or a limit of the verifier on a
  node's document (3 redirects, 1 MB, 64 levels, 20 000 values).

A check that did not run never counts as passed (VRP v0.1 §9: "Unreachable is
not the same as negated"). The process exits 0 only after a PASS, whether it is
started by its own path or through a link to it. The clock is read when each
node's offer arrives. A node is listed with what its signed offer states only
when every check of that node ran and held. Text taken from the response or
from a node is printed with control characters and line breaks replaced, so
that input cannot write a line that reads like a verdict.

**D3. The node is the authority.** For each pointed node the verifier fetches
the node's own discovery document, its JWKS and its signed offer for the dates
and guests asked for, and applies VRP v0.1 §2, §5, §5.1, §6 and §7 with the
functions the repository already has. No new cryptographic code.

**D4. Readings where the text is silent.** These are the part of this record
the maintainers decide:

1. A pointer in the response (`jwks_url`, `verified_stay_offer_endpoint`) must
   equal the value the node's own discovery document declares, and a
   `discovery` pointer must be the one place VRP v0.1 §2 names, with no query
   and no fragment. A response that points elsewhere on the same node is
   refused.
2. `match: "yes"` with an empty `nodes` list is refused. The schema allows it.
3. A list inside `trust_summary` holds strings only (§4.3: "boolean facts or
   references"). The schema does not constrain the items.
4. FAIL needs a document that breaks a rule. Anything else that keeps a check
   from running gives INCOMPLETE, including an HTTP status other than 2xx
   (VRP v0.1 §9 names "HTTP failure" and "blocked fetch" as unknown) and a
   redirect that §2 forbids a verifier to follow.
5. Monetary values and ranking signals are searched for by key name, by two
   fixed word lists, and in text by an amount beside a currency or a rank word
   beside a number. This is a heuristic, not a definition: it does not find
   every way to state a price or a rank, and it refuses a harmless name that
   holds one of the words, for example `price_exact: true` in `trust_summary`.
6. The dates in a query are checked as real calendar dates, check-out after
   check-in, also when nothing matches. The query schema checks only their
   pattern.
7. A query or a response nested deeper than 64 levels, or holding more than
   20 000 values, is FAIL: the verifier holds the document, and no valid
   StayIntent document is that large. The same limit on a node's document gives
   INCOMPLETE (D2).

**D5. The tests run.** `scripts/verify-stayintent-vectors.mjs` joins
`npm test`: a local test index and a local test node, a clock the test
controls, and no request that leaves the machine.

**D6. No normative text changes.** The gaps this work found in the profile are
listed below for a later record.

## Consequences

- **Version class.** A correction under the "Before 1.0" paragraph of
  GOVERNANCE.md §5: it changes what the reference verifier accepts and leaves
  `protocol_version` at `0.1`. No schema and no specification text changes.
- **What stops being accepted.** A response that the response schema refuses;
  `match` and `nodes` that disagree; a monetary value or ranking signal under a
  name the old lists did not have; a pointer that is not a node URL of the node
  it names, or not the node's own; a node on an IP address, a single label or a
  platform's name; an offer for another stay, another domain, an unknown key
  id or a lifetime that has ended; and any run in which a required check did
  not happen.
- **Known nodes, measured.** The reference node, measured on 2026-12-17 at
  21:11 UTC with the corrected verifier, live copies of the two domain lists
  and a stay in February 2027: PASS, 17 checks. The other signing node listed
  in `IMPLEMENTATIONS.md` was not measured in this round. No index known to
  the maintainers answers in the StayIntent response format, so no index is
  known to be affected.
- **The committed positive vector.** Its stay (November 2026) has passed. The
  verifier reports INCOMPLETE for it, by design: a past stay cannot be asked
  for. The vector is unchanged.
- **Migration path.** An index adopts the response schema as published and
  points at the URLs each node declares. A node has nothing to change if it
  already passes VRP Core's own checks.
- **Substantive** under GOVERNANCE.md §4 and §5: this record, a review period
  of at least seven days, and consensus of the maintainers.
- **Handled privately** under SECURITY.md until the correction is merged.
- **Open pull request 191** changes the same three files (`validate-artifacts.mjs`,
  the StayIntent README, `package.json`) and both StayIntent schemas. Whichever
  is merged second resolves the overlap.

## Gaps in the profile, for a later record (nothing changed here)

1. The response schema allows `match: "yes"` with no nodes.
2. The schema does not constrain the items of a list in `trust_summary`.
3. §5 does not name the node's discovery document, which VRP v0.1 §7 requires.
4. Nothing a node publishes lets a verifier check place or capabilities.
5. The profile defines no transport or endpoint for the query.
6. §4.3 lists `federation_member`, which an agent cannot reproduce by fetching
   the node, and which belongs to one implementation.
7. The query schema makes dates and guests optional; §5 needs them.
8. §7 refers to an alias table that the repository does not contain.
9. §4.3 requires that every field of `trust_summary` be reproducible by
   fetching the node, and does not say how. The verifier therefore does not
   check the values.
10. §3 names `{lat, lng, radius_km}`; the query schema accepts `lat` and `lng`
    without `radius_km`. The verifier follows the schema.
