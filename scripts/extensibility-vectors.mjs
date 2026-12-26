// Builds the extensibility vectors of the 1.0 candidate (spec/v1.0.md §3, §5.5,
// §5.6; ADR 0013 D11–D13). Called by scripts/generate-conformance-vectors.mjs;
// the output is deterministic (Ed25519 signatures are).
//
//   examples/conformance/extensibility/vectors.v1.0.json
//
// No vector fetches anything. Every name is under example-host.invalid, except
// the one that is on another domain on purpose.

import { KID, baseOffer, publicJwk, signOffer } from "./conformance.mjs";

const CLOCK = "2026-06-02T12:05:00Z"; // inside baseOffer's lifetime

// A key of a type 1.0 does not use, in the form RFC 9964 §3 gives a post-quantum
// key. The value is a placeholder, not a key: a 1.0 verifier never reads it.
const OTHER_TYPE = (kid) => ({ kty: "AKP", kid, alg: "ML-DSA-65", use: "sig", pub: "cGxhY2Vob2xkZXItbm90LWEta2V5" });

const accept = (unrecognized) => ({ accepted: true, reason: null, schema_valid: true, unrecognized });
const refuse = (reason, schema_valid, unrecognized = []) => ({ accepted: false, reason, schema_valid, unrecognized });

function offerCase(name, note, { version = "1.0", change = () => {}, envelope = () => {}, expected }) {
  const offer = structuredClone({ ...baseOffer, protocol_version: version });
  change(offer);
  const input = {
    kind: "signed_verified_stay_offer",
    protocol_version: version,
    offer: structuredClone(offer),
    signature: { format: "jws_compact", alg: "EdDSA", kid: KID, jws: signOffer(offer) },
  };
  envelope(input);
  return { name, note, input, expected };
}

// Changes the signed payload and keeps the old signature.
function tamper(input) {
  const [h, , s] = input.signature.jws.split(".");
  input.offer.price.agent_total = 1;
  input.signature.jws = `${h}.${Buffer.from(JSON.stringify(input.offer)).toString("base64url")}.${s}`;
}

export function buildExtensibilityVectors(baseDiscovery) {
  const tax = (o) => { o.price.tax_total = 13221; };
  const offers = [
    offerCase("member_in_price", "The signed price carries a member 1.0 does not define. It is ignored and the offer stands.", {
      change: tax, expected: accept(["offer.price.tax_total"]),
    }),
    offerCase("member_in_price_declared_0_1", 'The same offer declaring "0.1": a 1.0 verifier reads both version strings in the same way.', {
      version: "0.1", change: tax, expected: accept(["offer.price.tax_total"]),
    }),
    offerCase("members_at_several_depths", "Members 1.0 does not define at the top of the payload, in booking, in a row of a list and in property.", {
      change: (o) => {
        o.access = { wheelchair: true };
        o.booking.checkin_time = "15:00";
        o.price.breakdown = [{ date: "2026-09-12", nightly_rate: 41133, weather: "sunny" }];
        o.property.bedrooms = 3;
      },
      expected: accept(["offer.property.bedrooms", "offer.price.breakdown[0].weather", "offer.booking.checkin_time", "offer.access"]),
    }),
    offerCase("member_in_the_envelope", "Members in the unsigned envelope and in its signature object.", {
      envelope: (e) => { e.trace = "abc"; e.signature.note = "x"; },
      expected: accept(["signature.note", "trace"]),
    }),
    offerCase("member_in_request", "`request` says which question the offer answers. A member the verifier does not know means another question: schema-invalid, unknown (§5.5, §9).", {
      change: (o) => { o.request.pets = 1; }, expected: refuse("schema_invalid", false),
    }),
    offerCase("unknown_value_of_a_known_member", "A value outside the ones the text lists is not a new member. A verifier refuses a value it does not know (§5.5).", {
      change: (o) => { o.availability.source = "partner_site"; }, expected: refuse("schema_invalid", false),
    }),
    offerCase("protocol_version_1_1", 'A MINOR version does not change protocol_version (§2, §5.5). "1.1" is not a known value.', {
      version: "1.1", expected: refuse("unsupported_version", false),
    }),
    offerCase("unrecognized_member_differs_in_the_copy", "The returned offer and the signed payload differ only in a member 1.0 does not define. The comparison in §7 covers every member.", {
      change: tax, envelope: (e) => { e.offer.price.tax_total = 0; },
      expected: refuse("payload_mismatch", true, ["offer.price.tax_total"]),
    }),
    offerCase("additional_signatures_ignored", "The reserved member is present. It is ignored; the Ed25519 signature decides (§5.6).", {
      envelope: (e) => { e.additional_signatures = [{ alg: "ML-DSA-65", kid: "later-key", value: "placeholder" }]; },
      expected: accept([]),
    }),
    offerCase("additional_signatures_never_rescue", "The signed payload was changed after signing, and additional_signatures repeats the genuine signature of the unchanged offer. Nothing in the reserved member is evidence for the offer (§5.6).", {
      envelope: (e) => {
        e.additional_signatures = [{ alg: "EdDSA", kid: KID, jws: e.signature.jws }];
        tamper(e);
      },
      expected: refuse("signature_mismatch", true),
    }),
  ];

  const signed = offerCase("", "", { expected: null }).input;
  const ours = publicJwk();
  const keySet = (name, note, keys, expected, extra = {}) => ({ name, note, jwks: { keys, ...extra }, expected });
  const key_sets = [
    keySet("one_ed25519_key", "What every known node publishes.", [ours], accept([])),
    keySet("key_of_another_type_beside", "A key for another algorithm, under a kid of its own. It is ignored and the set stands (§3).", [ours, OTHER_TYPE("later-key")], accept([])),
    keySet("key_of_another_type_first_with_the_same_kid", "RFC 7517 §4.5 lets keys of different types share a kid. The verifier looks for the kid among the VRP signing keys only.", [OTHER_TYPE(KID), ours], accept([])),
    keySet("encryption_key_beside", "An X25519 key: the same kty as a signing key, another crv.", [{ kty: "OKP", crv: "X25519", kid: "enc-1", use: "enc", x: "cGxhY2Vob2xkZXItbm90LWEta2V5" }, ours], accept([])),
    keySet("unknown_member_in_the_set", "RFC 7517 §5: a member of the set that is not understood is ignored.", [ours], accept([]), { next_update: "2026-07-01" }),
    keySet("only_a_key_of_another_type", "The kid is there, on a key 1.0 does not support. The offer is unverifiable.", [OTHER_TYPE(KID)], refuse("unsupported_key", true)),
    keySet("ed25519_key_without_alg", "An Ed25519 key that is not in the form §3 requires. Openness is for other keys, not for this one.", [(({ alg: _alg, ...rest }) => rest)(ours)], refuse("schema_invalid", false)),
  ];

  const document = (patch) => ({ ...structuredClone(baseDiscovery), protocol_version: "1.0", ...patch });
  const D = baseDiscovery.canonical_domain;
  const discoveryCase = (name, note, patch, expected) => ({ name, note, document: document(patch), expected });
  const discovery = [
    discoveryCase("usual_address", "The address v0.1 names. It stays valid.", {}, { keys_from: `https://${D}/.well-known/jwks.json`, schema_valid: true, reason: null }),
    discoveryCase("another_path", "Another path on the node's own domain. A verifier fetches the keys from the URL the document names (§3).", { jwks_url: `https://${D}/vrp/keys` }, { keys_from: `https://${D}/vrp/keys`, schema_valid: true, reason: null }),
    discoveryCase("www_name", "`www.` and the domain is a node URL (§2).", { jwks_url: `https://www.${D}/keys.json` }, { keys_from: `https://www.${D}/keys.json`, schema_valid: true, reason: null }),
    discoveryCase("unknown_member", "A member the text does not define, ignored as well-known-uri-v0.1 §3 already says.", { regions: ["SE-M"] }, { keys_from: `https://${D}/.well-known/jwks.json`, schema_valid: true, reason: null }),
    discoveryCase("another_domain", "The path is free, the domain is not: keys on another domain are not the node's (§2).", { jwks_url: "https://keys.example/vrp/keys" }, { keys_from: null, schema_valid: true, reason: "url_host_mismatch" }),
    discoveryCase("http", "Not https.", { jwks_url: `http://${D}/vrp/keys` }, { keys_from: null, schema_valid: false, reason: "url_not_https" }),
  ];
  const { jwks_url: _omitted, ...withoutKeys } = document({});
  discovery.push({ name: "jwks_url_absent", note: "No address: no path is assumed (§3).", document: withoutKeys, expected: { keys_from: null, schema_valid: false, reason: "url_invalid" } });

  return {
    kind: "vrp_extensibility_vectors",
    version: "1.0-candidate",
    spec: "spec/v1.0.md §2, §3, §5.5, §5.6, §7, §9 (ADR 0013 D11–D13)",
    note:
      "offers: a response of the offer endpoint, read with `jwks` at `clock`. key_sets: the envelope `signed_offer`, read with each key set. discovery: a discovery document and the URL a verifier fetches the keys from. `accepted` true: the signature verifies, the version is known, the documents are schema-valid and the returned offer is the signed payload; it does not say that the offer may be quoted (§7). `unrecognized`: the members a 1.0 verifier does not know, which it ignores and never presents as verified; `offer.` is the signed payload, other paths are in the envelope. The keys of other types carry placeholders, not key material.",
    clock: CLOCK,
    jwks: { keys: [ours] },
    offers,
    signed_offer: signed,
    key_sets,
    discovery,
  };
}
