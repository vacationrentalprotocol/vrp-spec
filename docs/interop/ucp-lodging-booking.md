# A signed stay offer in a UCP lodging booking: a worked example

**Status:** Informative example. It changes nothing in VRP: no requirement, no
field, no verification rule. It is not part of the Universal Commerce Protocol
(UCP) and has not been reviewed or adopted by it. Where this note and UCP's text
differ, UCP's text decides what UCP means.
**Author:** Rouiada Abbas, Vacation Rental Protocol
**Date:** 2026-12-27
**Uses:** the UCP lodging booking capability, `dev.ucp.lodging.booking`, a draft,
read at [UCP commit `7358f35`](https://github.com/Universal-Commerce-Protocol/ucp/tree/7358f35d075dcd28e4a4898d528c2897965160bf)
(2026-12-22), and [Core VRP v0.1](../../spec/v0.1.md).

## 1. The question

A guest is shown a price for a stay. A booking session opens. Is it still the same
stay at the same price, and does the guest end up on the host's own site?

UCP makes the booking session authoritative: the Business checks availability and
sets the binding total when the session is created. What was shown before that is
provisional. The session does not have to say whether it differs from it.

VRP covers the moment before the session. The host's own domain signs the stay, the
total and the booking address, for at most 15 minutes. An agent that keeps the
signed offer can compare it with the session.

## 2. How the two fit

1. The agent asks the host's domain for a signed offer and verifies it (Core §7).
2. The agent opens a UCP booking session for the same stay.
3. The host answers with its price and `status: requires_escalation`, which in UCP
   hands the guest to the Business's own interface at `continue_url`. In this example
   that is the host's own site.
4. The agent compares the session with the signed offer before it sends the guest on.

The host is the seller and the guest books and pays on the host's domain. No booking
is made and no payment moves in this example.

| Signed offer (VRP) | Booking session (UCP) | Note |
| --- | --- | --- |
| `property.property_id` | `property.id` | The node uses one identifier in both. |
| `request.check_in`, `request.check_out` | `stays[0].stay_dates` | |
| `request.guests` | `stays[0].occupancy.total` | VRP has one guest count. UCP can also give adults and children. |
| `price.currency` | `currency` | |
| `price.agent_total` | the `total` entry in `totals` | UCP counts in the currency's minor unit. VRP states its unit in `price.minor_unit`: 480 with `false` is 48000 in UCP. |
| `booking.direct_booking_url` | `continue_url` | The signed address is the only one a VRP agent sends the guest to (Core §7), so the host returns exactly that address. |
| `booking.offer_id` | `stays[0].id` | Not compared. A choice made in this example. UCP says the platform gets the stay's id from an earlier search and leaves the search open. |
| `valid_until` | `expires_at` | Not compared. The session here ends when the offer does. |
| `rules.refund_schedule` | `policies` | Not compared. UCP can say whether a stay is refundable, but gives deadlines and fees in text. |

The agent can do this with the offer it already holds. **It needs no change in UCP.**
It does need the host to use the same identifier and the signed address in both
places. UCP does not ask for that: its own examples give each session an address of
its own, which this comparison reports as `handoff_address`.

If the offer should follow the session to someone else, the session can carry it. UCP
lets anyone define an extension under a domain name they control.
[`offer-in-booking.schema.json`](../../examples/ucp-lodging/offer-in-booking.schema.json)
is an example of one, with a single field, `vrp_offer`. Its name contains `example`
on purpose: it is not published as a capability. In UCP an extension is active only
when both sides support it.

## 3. Three answers

| Result | Meaning |
| --- | --- |
| `matches` | The compared fields agree. This result alone does not identify a room. |
| `differs` | The session says something else, and the result names the field and both values. |
| `no_comparison` | There is nothing usable to compare. No signed offer was kept, it has expired, its signature does not verify, or it comes from another domain; or the session is an error or canceled. |

`differs` does not say who changed what. The host may have signed a newer offer in
the meantime, and VRP v0.1 has no link from one offer to the next. The agent asks the
host's domain for a new offer and shows the guest what changed.

`no_comparison` is not a warning about the host. It means that nothing was shown
either way.

## 4. Run it

[`cases.json`](../../examples/ucp-lodging/cases.json) has 16 cases: an unchanged
session; another price, currency, date, guest count, home, address and website; an
altered, an expired and a missing offer; an offer from another domain; two offers in
whole currency units; a canceled session; and an offer carried in the session. Everything is made up: the domain is
reserved, the key is this repository's public test key, and there is no guest data.

From a clone of this repository, with Node.js and nothing to install:

```bash
node scripts/verify-ucp-booking.mjs
```

The script [`scripts/verify-ucp-booking.mjs`](../../scripts/verify-ucp-booking.mjs)
runs the 16 cases with `compareSession`. It also checks the guest's choice as
described below.

Every session in the file, the changed ones included, is valid under UCP's booking
schema at the commit named above. That is as expected: a schema checks the shape of a
session, not what was shown before it.
[`check_ucp_format.py`](../../examples/ucp-lodging/check_ucp_format.py) repeats that
check against a copy of UCP that you download yourself.

### When the guest chose a type of accommodation

A guest chose the entire home. The session now says double room at the same
property, for the same dates and total. The fields compared by `compareSession`
can all agree. The signed offer in this example has no accommodation type.

An agent that knows the choice can keep it with the verified offer **before**
opening the session. The following values come from the example. The agent
takes the identifiers from the original selection, independently of the response.

```js
const choice = {
  offerJws: savedOfferJws,
  propertyId: "example-property",
  accommodationTypeId: "entire-home"
}

// After the booking response arrives, use the same input as compareSession.
const result = compareSelectedAccommodation(input, choice)
```

The additional check requires the same offer, a shared property ID and one stay.
It compares the saved type with `stays[0].accommodation_type.id` exactly. A
switch to `double-room` gives `differs`. A missing choice or type, or a choice
tied to another offer, gives `no_comparison`. In either case the agent should
ask the guest to check the choice before continuing.

A match includes the guest's saved type. It does not show which physical room
the guest will get. Two double rooms can share a type.

## 5. What this does not show

- That any AI service makes this comparison today.
- What the guest was actually shown, or that the guest accepted it.
- That the host's offer was a firm commitment, or that the home is still free.
- What was signed, once the domain no longer publishes the key and nobody kept it
  (Core §3.1).
- Which cancellation terms apply. They are not compared here.
- How a stay is found. Nothing here ranks or compares homes.

## References

- [Core VRP v0.1](../../spec/v0.1.md): §3.1, §5, §5.1, §6 and §7
- [Interop and trust positioning](../interop-and-trust-positioning.md)
- UCP at commit `7358f35`:
  [booking capability](https://github.com/Universal-Commerce-Protocol/ucp/blob/7358f35d075dcd28e4a4898d528c2897965160bf/docs/specification/lodging/booking/index.md),
  [extensions](https://github.com/Universal-Commerce-Protocol/ucp/blob/7358f35d075dcd28e4a4898d528c2897965160bf/docs/specification/overview/index.md)
- [UCP discussion 812](https://github.com/Universal-Commerce-Protocol/ucp/discussions/812),
  where the question of what should follow a price into the session is discussed

## License

This document is specification text: [CC0 1.0](../../LICENSE) (public domain). The
code and the cases are [Apache-2.0](../../LICENSE-CODE).
