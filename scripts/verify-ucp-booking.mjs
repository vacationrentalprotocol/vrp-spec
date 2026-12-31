// UCP lodging booking session against a VRP signed offer: a worked example.
// Informative. See docs/interop/ucp-lodging-booking.md.
//
// compareSession() compares only the fields listed in the worked example.
// A match covers the shared property id, dates, guests, currency, total and
// handoff address for one stay. It says nothing about the accommodation type.
// To check the type the guest chose, use compareSelectedAccommodation().
// Neither comparison establishes which physical room will be assigned.
//
// No network and no dependency. The caller fetches the discovery document and
// the JWKS from the host's domain and passes them in.
//
// Run directly or via `npm test`:  node scripts/verify-ucp-booking.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateWithSchema } from "./lib/json-schema.mjs";
import { buildUcpBookingCases, FIELD } from "./ucp-booking-cases.mjs";
import { checkNodeUrl, checkOfferBinding } from "./verify-host-domain.mjs";
import { checkOfferRules } from "./verify-offer-rules.mjs";

// Digits after the decimal separator in ISO 4217, for the currencies this example
// converts. A list, not Intl: Intl follows CLDR for some currencies (HUF 0, IDR 0;
// ISO 4217 says 2) and answers 2 for a code it does not know. A currency that is
// not listed is not converted.
const MINOR_DIGITS = Object.fromEntries([
  ..."EUR USD GBP SEK NOK DKK CHF PLN CZK HUF RON TRY CAD AUD NZD THB IDR".split(" ").map((c) => [c, 2]),
  ..."ISK JPY KRW VND".split(" ").map((c) => [c, 0]),
  ..."BHD JOD KWD OMR TND".split(" ").map((c) => [c, 3]),
]);

/**
 * An amount from the signed `price` object in the currency's minor unit, which
 * is what UCP uses. VRP states the unit in `price.minor_unit` (spec/v0.1.md §5).
 * null when it cannot be stated as an exact integer.
 */
export function toMinorUnits(amount, price) {
  if (typeof amount !== "number" || typeof price?.minor_unit !== "boolean") return null;
  if (price.minor_unit) return Number.isSafeInteger(amount) ? amount : null;
  if (!Object.hasOwn(MINOR_DIGITS, price.currency)) return null;
  const minor = Number((amount * 10 ** MINOR_DIGITS[price.currency]).toFixed(3));
  return Number.isSafeInteger(minor) ? minor : null;
}

const sameUrl = (a, b) => {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
};

/**
 * @param session      the UCP booking response
 * @param offerJws     the compact JWS the agent kept, or undefined to use the
 *                     one the session carries in the example extension
 * @param fetchedDomain, discovery, jwks  what the agent fetched from the host's domain
 * @param now          the instant of the comparison
 * @param asked        { check_in, check_out, guests } the guest asked for
 */
export function compareSession({ session, offerJws, fetchedDomain, discovery, jwks, now, asked }) {
  const none = (...reasons) => ({ result: "no_comparison", reasons });

  // 0. There is a booking to compare. An error answer or a canceled session says
  // nothing about the stay.
  if (!session || typeof session !== "object" || Array.isArray(session)) return none("no_session");
  if (session.ucp?.status === "error") return none("session_error");
  if (session.status === "canceled") return none("session_canceled");
  const totalEntries = Array.isArray(session.totals) ? session.totals.filter((t) => t?.type === "total") : [];
  if (totalEntries.length !== 1) return none("session_total_unclear");
  // Without a readable clock nothing is fresh.
  if (!Number.isFinite(typeof now === "number" ? now : Date.parse(now))) return none("clock_unreadable");

  const jws = offerJws ?? session[FIELD]?.jws;
  if (!jws) return none("no_signed_offer");

  // 1. The offer is the host's: signature, and the domain it was fetched from.
  if (discovery?.protocol !== "vacation-rental-protocol" || discovery?.protocol_version !== "0.1") {
    return none("discovery_not_vrp_v0.1");
  }
  if (!Array.isArray(jwks?.keys)) return none("no_keys");
  const envelope = { signature: { jws } };
  const binding = checkOfferBinding({ fetchedDomain, discovery, jwks, envelope });
  if (binding.reason) return none(binding.reason);
  const offer = JSON.parse(Buffer.from(jws.split(".")[1], "base64url").toString("utf8"));

  // 2. The offer may be quoted now, for this stay (spec/v0.1.md §5 to §7).
  const reasons = checkOfferRules(offer, { now, asked });
  if (offer.availability?.available !== true) reasons.push("not_available");
  if (offer.price?.exact !== true) reasons.push("price_not_exact");
  if (offer.agent_permission?.may_quote_as_official_direct_offer !== true) reasons.push("quoting_not_permitted");
  if (checkNodeUrl(offer.booking?.direct_booking_url, offer.canonical_domain)) reasons.push("booking_url_off_node");
  const promised = toMinorUnits(offer.price?.agent_total, offer.price);
  if (promised === null) reasons.push("amount_not_convertible");
  if (reasons.length > 0) return none(...reasons);

  // 3. The session says the same.
  const differences = [];
  const differ = (field, signed, inSession) => {
    if (signed !== inSession) differences.push({ field, signed, session: inSession ?? null });
  };
  const stay = session.stays?.[0];

  differ("number_of_stays", 1, session.stays?.length);
  differ("property", offer.property?.property_id, session.property?.id);
  differ("check_in", offer.request.check_in, stay?.stay_dates?.start_date);
  differ("check_out", offer.request.check_out, stay?.stay_dates?.end_date);
  differ("guests", offer.request.guests, stay?.occupancy?.total);
  differ("currency", offer.price.currency, session.currency);
  differ("total", promised, totalEntries[0].amount);
  // §7: the signed direct booking URL is the only place an agent sends the guest.
  // Another address on the host's domain and another site are different findings.
  const signedUrl = offer.booking.direct_booking_url;
  if (!sameUrl(signedUrl, session.continue_url)) {
    const onHostDomain = checkNodeUrl(session.continue_url, offer.canonical_domain) === null;
    differ(onHostDomain ? "handoff_address" : "handoff_site", signedUrl, session.continue_url);
  }
  return differences.length > 0 ? { result: "differs", differences } : { result: "matches" };
}

/**
 * A separate local check for a guest who selected an accommodation type.
 * The agent kept { offerJws, propertyId, accommodationTypeId } together when
 * the guest chose. Supply this record independently of the booking response.
 * The type is the guest's selection. The VRP offer does not sign it.
 * This example still assumes the same property id on both sides.
 */
export function compareSelectedAccommodation(input, selection) {
  const none = (reason) => ({ result: "no_comparison", reasons: [reason] });
  const valid = (id) => typeof id === "string" && id.trim().length > 0;
  if (![selection?.offerJws, selection?.propertyId, selection?.accommodationTypeId].every(valid)) {
    return none("selection_unknown");
  }
  if (!input || typeof input !== "object") return none("no_session");
  const { session, offerJws } = input;
  const carried = session?.[FIELD]?.jws;
  if ((offerJws ?? carried) !== selection.offerJws || (carried !== undefined && carried !== selection.offerJws)) {
    return none("selection_offer_mismatch");
  }
  const checked = compareSession(input);
  if (checked.result !== "matches") return checked;
  if (session.property?.id !== selection.propertyId) return none("selection_property_mismatch");
  if (!Array.isArray(session.stays) || session.stays.length !== 1) return none("stay_unclear");
  const id = session.stays[0]?.accommodation_type?.id;
  if (!valid(id)) return none("accommodation_type_unknown");
  if (id !== selection.accommodationTypeId) {
    return { result: "differs", differences: [{ field: "accommodation_type", selected: selection.accommodationTypeId, session: id }] };
  }
  return { result: "matches", scope: "example_fields_and_selected_accommodation_type" };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const doc = JSON.parse(readFileSync(join(repoRoot, "examples/ucp-lodging/cases.json"), "utf8"));
  let failed = 0;
  const check = (name, ok, detail) => {
    console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : ` (${detail})`}`);
    if (!ok) failed += 1;
  };

  check("cases.json is what the generator writes", JSON.stringify(doc) === JSON.stringify(buildUcpBookingCases()));
  const offerSchema = JSON.parse(readFileSync(join(repoRoot, "schemas/verified-stay-offer-v0.1.schema.json"), "utf8"));
  for (const c of doc.cases) {
    const jws = c.offer_jws ?? c.session[FIELD]?.jws;
    if (jws) {
      const errors = validateWithSchema({ $ref: "#/$defs/offerPayload", $defs: offerSchema.$defs }, JSON.parse(Buffer.from(jws.split(".")[1], "base64url").toString("utf8")));
      check(`${c.name}: the offer has the VRP v0.1 shape`, errors.length === 0, errors.join("; "));
    }
    const got = compareSession({
      session: c.session,
      offerJws: c.offer_jws,
      fetchedDomain: c.fetched_domain ?? doc.fetched_domain,
      discovery: c.discovery ?? doc.discovery,
      jwks: doc.jwks,
      now: c.now ?? doc.now,
      asked: doc.asked,
    });
    check(`${c.name}: ${got.result}`, JSON.stringify(got) === JSON.stringify(c.expected), `got ${JSON.stringify(got)}`);
  }
  // What JSON cannot say in a case file: a missing or impossible clock.
  for (const now of [undefined, "2026-13-99T00:00:00Z"]) {
    const c = doc.cases[0];
    const got = compareSession({ session: c.session, offerJws: c.offer_jws, fetchedDomain: doc.fetched_domain, discovery: doc.discovery, jwks: doc.jwks, now, asked: doc.asked });
    check(`clock ${now}: no comparison`, got.reasons?.[0] === "clock_unreadable");
  }
  // Additional local checks. The published sixteen cases remain unchanged.
  const first = doc.cases.find((c) => c.name === "unchanged");
  const input = { session: first.session, offerJws: first.offer_jws, fetchedDomain: doc.fetched_domain,
    discovery: doc.discovery, jwks: doc.jwks, now: doc.now, asked: doc.asked };
  const choice = { offerJws: first.offer_jws, propertyId: "example-property", accommodationTypeId: "entire-home" };
  const compare = compareSelectedAccommodation;
  check("selected entire home", compare(input, choice).result === "matches");
  const changed = structuredClone(input);
  changed.session.stays[0].accommodation_type = { id: "double-room", title: "Double room" };
  const got = compare(changed, choice);
  check("entire home to double room", got.result === "differs" &&
    got.differences[0].selected === "entire-home" && got.differences[0].session === "double-room");
  check("base result is limited to the shared fields", compareSession(changed).result === "matches");
  changed.session.stays[0].accommodation_type = { id: "Entire-home", title: "Entire home" };
  check("IDs are compared as written", compare(changed, choice).result === "differs");
  delete changed.session.stays[0].accommodation_type.id;
  check("title alone cannot identify the type", compare(changed, choice).result === "no_comparison");
  check("missing choice", compare(input).result === "no_comparison");
  check("another property", compare(input, { ...choice, propertyId: "other" }).result === "no_comparison");
  const other = doc.cases.find((c) => c.name === "whole_currency_units");
  check("same total on another offer", compare({ ...input, offerJws: other.offer_jws }, choice).result === "no_comparison");
  const carried = doc.cases.find((c) => c.name === "offer_carried_in_the_session");
  const forwarded = { ...input, session: carried.session, offerJws: undefined };
  check("carried offer with independent selection", compare(forwarded, choice).result === "matches");
  check("carried offer alone cannot prove selection", compare(forwarded).result === "no_comparison");
  const inconsistent = structuredClone(forwarded);
  inconsistent.session[FIELD].jws = other.offer_jws;
  check("conflicting carried offer", compare({ ...inconsistent, offerJws: choice.offerJws }, choice).result === "no_comparison");
  check("missing response", compare(undefined, choice).result === "no_comparison");
  if (failed > 0) {
    console.error(`\nUCP booking example failed: ${failed}`);
    process.exit(1);
  }
  console.log(`\nUCP booking example OK (${doc.cases.length} cases plus selection checks).`);
}
