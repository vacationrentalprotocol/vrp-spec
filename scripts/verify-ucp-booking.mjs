// UCP lodging booking session against a VRP signed offer: a worked example.
// Informative. See docs/interop/ucp-lodging-booking.md.
//
// compareSession() answers one question: does this booking session still say
// what the host's domain signed? It says "matches", "differs" (and in what),
// or "no_comparison" (there is no usable signed offer or booking session to compare, and why).
// "differs" is a fact about two documents. It does not say who changed what:
// the host may have signed a newer offer in the meantime.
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
  if (failed > 0) {
    console.error(`\nUCP booking example failed: ${failed}`);
    process.exit(1);
  }
  console.log(`\nUCP booking example OK (${doc.cases.length} cases).`);
}
