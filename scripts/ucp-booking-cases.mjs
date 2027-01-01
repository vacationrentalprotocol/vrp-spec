// Builds examples/ucp-lodging/cases.json (docs/interop/ucp-lodging-booking.md).
// Called by scripts/generate-conformance-vectors.mjs; the output is deterministic.
//
// Everything is made up: a reserved domain, the public test key of
// scripts/conformance.mjs, no guest data. Each case starts from one session that
// matches its offer and changes one thing.

import { baseOffer, CANONICAL_DOMAIN, jwks, signOffer } from "./conformance.mjs";

/** The example extension's name and the field it adds to a booking response. */
export const EXTENSION = "com.vacationrentalprotocol.example.offer_in_booking";
export const FIELD = "vrp_offer";

const NOW = "2026-06-02T12:05:00Z";
const ASKED = { check_in: "2026-09-12", check_out: "2026-09-15", guests: 2 };
const OFFER_ID = "offer-example-1";
// UCP lodging is not in a dated UCP release yet, and the format needs a date: this
// is the date of the UCP commit the example was checked against.
const UCP_VERSION = "2026-12-22";

function offer(change = () => {}) {
  const o = structuredClone(baseOffer);
  o.price.public_total = 48000;
  o.price.agent_total = 48000;
  o.booking = {
    direct_booking_url: `https://${CANONICAL_DOMAIN}/book?checkIn=${ASKED.check_in}&checkOut=${ASKED.check_out}&guests=${ASKED.guests}&offer_id=${OFFER_ID}`,
    offer_id: OFFER_ID,
  };
  change(o);
  return o;
}

const totals = (amount) => [
  { type: "subtotal", amount },
  { type: "total", amount },
];

// The host's UCP answer: the price for the stay, and "the guest finishes on the
// host's own site" (status requires_escalation with a continue_url).
function session(change = () => {}) {
  const s = {
    ucp: {
      version: UCP_VERSION,
      status: "success",
      capabilities: { "dev.ucp.lodging.booking": [{ version: UCP_VERSION }] },
      payment_handlers: {},
    },
    id: "booking-example-1",
    status: "requires_escalation",
    property: {
      id: baseOffer.property.property_id,
      name: baseOffer.property.name,
      address: { address_locality: "Exampletown", address_country: "SE" },
    },
    stays: [
      {
        id: OFFER_ID,
        accommodation_type: { id: "entire-home", title: "Entire home", capacity: { total: 4 } },
        rate_plan: { id: "direct", title: "Direct booking" },
        occupancy: { adults: 2, total: 2 },
        stay_dates: { start_date: ASKED.check_in, end_date: ASKED.check_out },
        totals: totals(48000),
      },
    ],
    currency: "EUR",
    totals: totals(48000),
    messages: [
      {
        type: "error",
        code: "continue_on_host_site",
        severity: "requires_buyer_input",
        content: "Guest details and payment are entered on the host's own website.",
      },
    ],
    links: [{ type: "terms_of_service", url: `https://${CANONICAL_DOMAIN}/terms` }],
    expires_at: baseOffer.valid_until,
    continue_url: offer().booking.direct_booking_url,
  };
  change(s);
  return s;
}

const setTotal = (amount) => (s) => {
  s.totals = totals(amount);
  s.stays[0].totals = totals(amount);
};

// Another price written into a signed offer, with the old signature left in place.
function altered(jws, change) {
  const [header, payload, signature] = jws.split(".");
  const o = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  change(o);
  return [header, Buffer.from(JSON.stringify(o)).toString("base64url"), signature].join(".");
}

export function buildUcpBookingCases() {
  const signed = signOffer(offer());
  const matches = { result: "matches" };
  const differs = (field, signedValue, inSession) => ({
    result: "differs",
    differences: [{ field, signed: signedValue, session: inSession }],
  });
  const none = (...reasons) => ({ result: "no_comparison", reasons });
  const one = (name, note, sessionDoc, expected, more = {}) => ({
    name, note, offer_jws: signed, ...more, session: sessionDoc, expected,
  });

  return {
    description:
      "A made-up vacation rental answers a UCP lodging booking session. Each case compares the session with the offer the host's domain signed before it. Informative; see docs/interop/ucp-lodging-booking.md.",
    now: NOW,
    asked: ASKED,
    fetched_domain: CANONICAL_DOMAIN,
    discovery: {
      protocol: "vacation-rental-protocol",
      protocol_version: "0.1",
      canonical_domain: CANONICAL_DOMAIN,
    },
    jwks: jwks(),
    cases: [
      one("unchanged", "The host signed 480.00 EUR and the session says 480.00 EUR.", session(), matches),
      one(
        "price_changed",
        "The host signed 400.00 EUR and the session says 480.00 EUR. The comparison shows the difference, not the reason for it.",
        session(),
        differs("total", 40000, 48000),
        { offer_jws: signOffer(offer((o) => { o.price.public_total = 40000; o.price.agent_total = 40000; })) },
      ),
      one(
        "whole_currency_units",
        "The offer states 480 with minor_unit false. UCP counts in cents, so it is 48000 there: the same price.",
        session(),
        matches,
        { offer_jws: signOffer(offer((o) => { o.price.public_total = 480; o.price.agent_total = 480; o.price.minor_unit = false; })) },
      ),
      one("currency_changed", "The same number in another currency.", session((s) => { s.currency = "USD"; }), differs("currency", "EUR", "USD")),
      one("check_in_changed", "The session is for an earlier arrival.", session((s) => { s.stays[0].stay_dates.start_date = "2026-09-11"; }), differs("check_in", "2026-09-12", "2026-09-11")),
      one("guests_changed", "The session is for another number of guests.", session((s) => { s.stays[0].occupancy = { adults: 3, total: 3 }; }), differs("guests", 2, 3)),
      one("property_changed", "The session is for another home.", session((s) => { s.property.id = "another-property"; }), differs("property", "example-property", "another-property")),
      one(
        "whole_forint",
        "120000 HUF with minor_unit false. ISO 4217 gives the forint two decimals, so it is 12000000 in UCP.",
        session((s) => { setTotal(12000000)(s); s.currency = "HUF"; }),
        matches,
        { offer_jws: signOffer(offer((o) => { o.price = { ...o.price, currency: "HUF", public_total: 120000, agent_total: 120000, minor_unit: false }; })) },
      ),
      one(
        "another_address_on_the_host_domain",
        "The session has its own address on the host's domain. The guest stays with the host, but it is not the address the host signed.",
        session((s) => { s.continue_url = `https://${CANONICAL_DOMAIN}/booking-sessions/booking-example-1`; }),
        differs("handoff_address", offer().booking.direct_booking_url, `https://${CANONICAL_DOMAIN}/booking-sessions/booking-example-1`),
      ),
      one(
        "sent_to_another_site",
        "The session sends the guest somewhere the host did not sign.",
        session((s) => { s.continue_url = "https://another-site.invalid/book"; }),
        differs("handoff_site", offer().booking.direct_booking_url, "https://another-site.invalid/book"),
      ),
      one(
        "offer_altered",
        "Someone wrote 520.00 EUR into both the offer and the session. The signature no longer fits, so the offer proves nothing.",
        session(setTotal(52000)),
        none("signature_mismatch"),
        { offer_jws: altered(signed, (o) => { o.price.public_total = 52000; o.price.agent_total = 52000; }) },
      ),
      one("offer_expired", "The offer has passed its valid_until. Ask the host's domain for a new one.", session(), none("expired"), { now: "2026-06-02T12:10:00Z" }),
      one(
        "offer_from_another_domain",
        "The agent is dealing with one domain and the offer names another.",
        session(),
        none("offer_domain_mismatch"),
        { fetched_domain: "other-host.invalid", discovery: { protocol: "vacation-rental-protocol", protocol_version: "0.1", canonical_domain: "other-host.invalid" } },
      ),
      one("session_canceled", "The session is no longer valid. It says nothing about the stay.", session((s) => { s.status = "canceled"; delete s.continue_url; }), none("session_canceled")),
      one("no_offer", "Nobody kept a signed offer. That is not a sign that anything is wrong.", session(), none("no_signed_offer"), { offer_jws: undefined }),
      one(
        "offer_carried_in_the_session",
        "The session itself carries the signed offer, so whoever receives it can make the same comparison.",
        session((s) => {
          s.ucp.capabilities[EXTENSION] = [{ version: UCP_VERSION }];
          s[FIELD] = { format: "jws_compact", jws: signed };
        }),
        matches,
        { offer_jws: undefined },
      ),
    ].map((c) => JSON.parse(JSON.stringify(c))),
  };
}
