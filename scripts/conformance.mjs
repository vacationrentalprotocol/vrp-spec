// Shared helpers and constants for the VRP JWS conformance vectors (Core v0.1
// and the 1.0 candidate, spec/v1.0.md).
//
// SECURITY: The key material here is a throwaway test vector derived from a
// public, documented label. It is NOT a real host key, MUST NOT be used by any
// production VRP node, and signs only offers for the reserved `example-host.invalid`
// domain. See examples/conformance/README.md.

import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

// Deterministic test seed: sha256 of a fixed, documented label.
// Reproduce with: node -e "console.log(require('crypto').createHash('sha256').update('VRP v0.1 conformance test vector key - DO NOT USE').digest('hex'))"
export const SEED_LABEL = "VRP v0.1 conformance test vector key - DO NOT USE";
export const KID = "example-host.invalid-test-vector-2026";
export const CANONICAL_DOMAIN = "example-host.invalid";

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

function deriveKeyPair() {
  const seed = createHash("sha256").update(SEED_LABEL).digest();
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, seed]);
  const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const publicKey = createPublicKey(privateKey);
  return { privateKey, publicKey };
}

export const { privateKey, publicKey } = deriveKeyPair();

export function publicJwk() {
  const jwk = publicKey.export({ format: "jwk" }); // { kty, crv, x }
  return {
    kty: jwk.kty,
    crv: jwk.crv,
    kid: KID,
    use: "sig",
    alg: "EdDSA",
    key_ops: ["verify"],
    x: jwk.x,
  };
}

export function jwks() {
  return { keys: [publicJwk()] };
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

// Sign an offer payload object into a compact JWS (header.payload.signature).
// `alg` is the name written in the protected header; the operation is always
// Ed25519. `unsigned` leaves the signature part empty (the `alg: none` vector).
export function signOffer(offer, { kid = KID, alg = "EdDSA", unsigned = false } = {}) {
  const header = { alg, typ: "JWT", kid };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(offer))}`;
  if (unsigned) return `${signingInput}.`;
  const signature = sign(null, Buffer.from(signingInput), privateKey);
  return `${signingInput}.${b64url(signature)}`;
}

// spec/v1.0.md §3, §5 (ADR 0017): the two names of the one signing operation.
// The names are case-sensitive (RFC 7515 §4.1.1); anything else is unverifiable.
export const SIGNATURE_ALGS = ["Ed25519", "EdDSA"];

// spec/v1.0.md §2, §5, §7 (ADR 0013): the two names of the one wire format.
export const VRP_PROTOCOL = "vacation-rental-protocol";
export const KNOWN_PROTOCOL_VERSIONS = ["1.0", "0.1"];

// A declared `protocol_version` is compared as written: a string equal to one
// of the known values. Absent is `missing_protocol_version`; any other value,
// of any type, is `unsupported_version`. Nothing is filled in for the node
// (§8, fail closed).
export function checkDeclaredVersion(value) {
  if (value === undefined) return "missing_protocol_version";
  if (typeof value !== "string" || !KNOWN_PROTOCOL_VERSIONS.includes(value)) return "unsupported_version";
  return null;
}

// §2 and §7: the discovery document declares the protocol and a known version.
// This is a rule about the discovery document only; the signed offer declares
// its own version (checkOfferVersion), and the two are checked separately.
export function checkDiscoveryVersion(discovery) {
  if (!discovery || typeof discovery !== "object" || Array.isArray(discovery)) return { reason: "malformed_discovery" };
  if (discovery.protocol !== VRP_PROTOCOL) return { reason: "unexpected_protocol" };
  return { reason: checkDeclaredVersion(discovery.protocol_version) };
}

// §5 and §9: the signed payload declares a known version. Read from the signed
// payload only, never from the unsigned envelope beside it.
export function checkOfferVersion(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { reason: "malformed_payload" };
  return { reason: checkDeclaredVersion(payload.protocol_version) };
}

// RFC 7515 §4.1.11: `crit` lists extension Header Parameters the recipient
// MUST understand and support; if any listed extension is not understood and
// supported, the JWS is invalid. This verifier understands no extension, so
// the list below is empty and any listed extension is refused. A malformed
// `crit` (not a non-empty array of unique strings, a name defined by RFC 7515
// or RFC 7518 for JWS, or a name absent from the header) is refused as well,
// as §4.1.11 allows a recipient to do. A header without `crit` is unaffected,
// and an extension that is present but not listed in `crit` is ignored, as
// before.
export const UNDERSTOOD_CRIT_EXTENSIONS = Object.freeze([]);
const JWS_DEFINED_HEADER_NAMES = Object.freeze([
  "alg", "jku", "jwk", "kid", "x5u", "x5c", "x5t", "x5t#S256", "typ", "cty", "crit",
]);

/** Returns null when `crit` is absent or acceptable, otherwise why not. */
export function critProblem(header) {
  if (header === null || typeof header !== "object" || !Object.prototype.hasOwnProperty.call(header, "crit")) return null;
  const crit = header.crit;
  if (!Array.isArray(crit) || crit.length === 0) return "crit is not a non-empty array";
  const seen = new Set();
  for (const name of crit) {
    if (typeof name !== "string") return "crit lists a non-string";
    if (seen.has(name)) return `crit lists ${name} twice`;
    seen.add(name);
    if (JWS_DEFINED_HEADER_NAMES.includes(name)) return `crit lists ${name}, a name RFC 7515 defines`;
    if (!Object.prototype.hasOwnProperty.call(header, name)) return `crit lists ${name}, absent from the header`;
    if (!UNDERSTOOD_CRIT_EXTENSIONS.includes(name)) return `crit lists ${name}, an extension this verifier does not understand`;
  }
  return null;
}

// Verify a compact JWS against a JWKS, resolving the key by the header `kid`.
// Returns { valid, reason, header, payload }.
export function verifyCompactJws(compactJws, jwksDoc) {
  const parts = String(compactJws).split(".");
  if (parts.length !== 3) return { valid: false, reason: "malformed_jws" };
  const [b64h, b64p, b64s] = parts;

  let header;
  try {
    header = JSON.parse(Buffer.from(b64h, "base64url").toString("utf8"));
  } catch {
    return { valid: false, reason: "malformed_header" };
  }
  // §3, §5 (ADR 0017, 1.0): `Ed25519` (RFC 9864) and `EdDSA` (RFC 8037) name the
  // same operation; either is accepted, anything else is unverifiable.
  if (!SIGNATURE_ALGS.includes(header.alg)) return { valid: false, reason: "unexpected_alg" };
  // RFC 7515 §4.1.11 (see critProblem above): checked before any key is used.
  if (critProblem(header) !== null) return { valid: false, reason: "unsupported_crit", header };

  // §3: a key of another type in the set is ignored, not a reason to refuse the
  // set (RFC 7517 §5), and it may carry the same `kid` (RFC 7517 §4.5).
  const named = (Array.isArray(jwksDoc.keys) ? jwksDoc.keys : []).filter((k) => k && k.kid === header.kid);
  if (named.length === 0) return { valid: false, reason: "kid_not_in_jwks" };
  const jwk = named.find((k) => k.kty === "OKP" && k.crv === "Ed25519");
  if (!jwk) return { valid: false, reason: "unsupported_key" };

  let key;
  try {
    key = createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, format: "jwk" });
  } catch {
    return { valid: false, reason: "unsupported_key", header };
  }
  const ok = verify(null, Buffer.from(`${b64h}.${b64p}`), key, Buffer.from(b64s, "base64url"));
  if (!ok) return { valid: false, reason: "signature_mismatch", header };

  let payload;
  try {
    payload = JSON.parse(Buffer.from(b64p, "base64url").toString("utf8"));
  } catch {
    return { valid: false, reason: "malformed_payload", header };
  }
  return { valid: true, reason: null, header, payload };
}

// One self-describing offer vector (examples/conformance/offer/): the JWS
// verifies against the vector's own JWKS, the signed payload declares a known
// version, and freshness is read against the vector's injected clock.
// Returns { verified, reason, fresh, header, payload }.
export function verifyOfferVector(vector) {
  const result = verifyCompactJws(vector?.input?.signature?.jws, vector?.jwks || {});
  if (!result.valid) return { verified: false, reason: result.reason, fresh: null, header: result.header ?? null, payload: null };
  const version = checkOfferVersion(result.payload);
  if (version.reason) return { verified: false, reason: version.reason, fresh: null, header: result.header, payload: result.payload };
  const validUntil = Date.parse(result.payload?.valid_until ?? "");
  const fresh = Number.isFinite(validUntil) && validUntil > Date.parse(vector.clock);
  return { verified: true, reason: null, fresh, header: result.header, payload: result.payload };
}

// The canonical offer payload used by the committed positive vector.
export const baseOffer = {
  kind: "verified_stay_offer",
  protocol_version: "0.1",
  canonical_domain: CANONICAL_DOMAIN,
  node_id: CANONICAL_DOMAIN,
  generated_at: "2026-06-02T12:00:00Z",
  valid_until: "2026-06-02T12:10:00Z",
  request: { check_in: "2026-09-12", check_out: "2026-09-15", guests: 2 },
  property: {
    property_id: "example-property",
    name: "Example Host Stay",
    url: "https://example-host.invalid/",
  },
  availability: { available: true, source: "official_host_domain" },
  price: {
    currency: "EUR",
    public_total: 123400,
    agent_total: 123400,
    minor_unit: true,
    exact: true,
  },
  booking: { direct_booking_url: "https://example-host.invalid/book?offer_id=test-vector" },
  agent_permission: {
    may_quote_as_official_direct_offer: true,
    must_not_claim_ota_comparison_without_signed_ota_price: true,
  },
};

export function signedOfferEnvelope() {
  const jws = signOffer(baseOffer);
  return {
    kind: "signed_verified_stay_offer",
    protocol_version: "0.1",
    offer: baseOffer,
    signature: { format: "jws_compact", alg: "EdDSA", kid: KID, jws },
  };
}

// ---------------------------------------------------------------------------
// Portable attestation conformance vectors (spec/attestations-v0.1.md).
//
// These are real, verifiable Verifiable Credential compact JWS vectors. The
// attestation signing key is a SEPARATE throwaway test key from the offer key
// above: spec/attestations-v0.1.md §3 explicitly allows a host-domain DID to
// use distinct keys (and distinct `kid`s) for offers and for attestations, so
// the attestation vector exercises that separation. Like the offer key it is
// derived from a fixed, public label, is NOT a real host key, MUST NOT be used
// by any production VRP node, and only ever signs credentials issued by the
// reserved `did:web:example-host.invalid` issuer.
//
// Reproduce the seed with:
//   node -e "console.log(require('crypto').createHash('sha256').update('VRP v0.1 attestation conformance test vector key - DO NOT USE').digest('hex'))"

export const ATTESTATION_SEED_LABEL =
  "VRP v0.1 attestation conformance test vector key - DO NOT USE";
export const ATTESTATION_ISSUER_DID = "did:web:example-host.invalid";
export const ATTESTATION_KID = `${ATTESTATION_ISSUER_DID}#attestations-ed25519-2026-05`;

function deriveAttestationKeyPair() {
  const seed = createHash("sha256").update(ATTESTATION_SEED_LABEL).digest();
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, seed]);
  const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const publicKey = createPublicKey(privateKey);
  return { privateKey, publicKey };
}

export const {
  privateKey: attestationPrivateKey,
  publicKey: attestationPublicKey,
} = deriveAttestationKeyPair();

// The base64url Ed25519 public key (`x`) for the attestation verification key.
export function attestationPublicKeyX() {
  return attestationPublicKey.export({ format: "jwk" }).x;
}

// The compact JWS protected header used for every attestation credential.
export function attestationJwsHeader() {
  return { typ: "vc+jwt", alg: "EdDSA", kid: ATTESTATION_KID };
}

// Sign an unsecured Verifiable Credential payload object into a compact JWS
// (header.payload.signature), exactly as a host-domain attestation issuer would.
export function signCredential(payload, { header = attestationJwsHeader() } = {}) {
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const signature = sign(null, Buffer.from(signingInput), attestationPrivateKey);
  return `${signingInput}.${b64url(signature)}`;
}

// A did:web document for the attestation issuer carrying the real attestation
// verification key. Mirrors examples/attestations/did-web-document.v0.1.json but
// with a genuine public key, and lists only the attestation key it actually
// uses so the vector is self-contained and verifiable.
export function attestationDidWebDocument() {
  return {
    "@context": ["https://www.w3.org/ns/did/v1"],
    id: ATTESTATION_ISSUER_DID,
    verificationMethod: [
      {
        id: ATTESTATION_KID,
        type: "JsonWebKey2020",
        controller: ATTESTATION_ISSUER_DID,
        publicKeyJwk: {
          kty: "OKP",
          crv: "Ed25519",
          kid: ATTESTATION_KID,
          alg: "EdDSA",
          x: attestationPublicKeyX(),
        },
      },
    ],
    assertionMethod: [ATTESTATION_KID],
  };
}

// The credential types and their payload example files, in bundle order.
export const ATTESTATION_CREDENTIALS = [
  {
    type: "VRPHostDomainCredential",
    payloadPath: "examples/attestations/host-domain-credential.payload.v0.1.json",
  },
  {
    type: "VRPPaymentPathCredential",
    payloadPath: "examples/attestations/payment-path-credential.payload.v0.1.json",
  },
  {
    type: "VRPPolicySnapshotCredential",
    payloadPath: "examples/attestations/policy-snapshot-credential.payload.v0.1.json",
  },
  {
    type: "VRPVerifiedStayCredential",
    payloadPath: "examples/attestations/verified-stay-credential.payload.v0.1.json",
  },
  {
    type: "VRPPropertyAttestedClaimsCredential",
    payloadPath: "examples/attestations/property-attested-claims-credential.payload.v0.1.json",
  },
];

// Build a real, signed attestation bundle from the committed payload examples.
// `loadPayload` reads and parses a repo-relative JSON file.
export function signedAttestationBundle(loadPayload) {
  return {
    kind: "vrp_attestation_bundle",
    protocol_version: "0.1",
    context: "https://vacationrentalprotocol.com/contexts/v1",
    issuer: ATTESTATION_ISSUER_DID,
    credentials: ATTESTATION_CREDENTIALS.map(({ type, payloadPath }) => ({
      type,
      mediaType: "application/vc+jwt",
      compactJws: signCredential(loadPayload(payloadPath)),
    })),
  };
}

// Verify an attestation compact JWS against a did:web document, resolving the
// verification key by the header `kid` (spec/attestations-v0.1.md §8 steps 1-6).
// Returns { valid, reason, header, payload }.
export function verifyAttestationJws(compactJws, didDocument) {
  const parts = String(compactJws).split(".");
  if (parts.length !== 3) return { valid: false, reason: "malformed_jws" };
  const [b64h, b64p, b64s] = parts;

  let header;
  try {
    header = JSON.parse(Buffer.from(b64h, "base64url").toString("utf8"));
  } catch {
    return { valid: false, reason: "malformed_header" };
  }
  if (header.typ !== "vc+jwt") return { valid: false, reason: "unexpected_typ", header };
  if (header.alg !== "EdDSA") return { valid: false, reason: "unexpected_alg", header };
  // RFC 7515 §4.1.11 (see critProblem above): checked before any key is used.
  if (critProblem(header) !== null) return { valid: false, reason: "unsupported_crit", header };

  const method = (didDocument.verificationMethod || []).find((vm) => vm.id === header.kid);
  if (!method) return { valid: false, reason: "kid_not_in_did_document", header };
  const jwk = method.publicKeyJwk || {};
  if (jwk.crv !== "Ed25519" || jwk.kty !== "OKP") {
    return { valid: false, reason: "unsupported_key", header };
  }

  let key;
  try {
    key = createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, format: "jwk" });
  } catch {
    return { valid: false, reason: "unsupported_key", header };
  }
  const ok = verify(null, Buffer.from(`${b64h}.${b64p}`), key, Buffer.from(b64s, "base64url"));
  if (!ok) return { valid: false, reason: "signature_mismatch", header };

  let payload;
  try {
    payload = JSON.parse(Buffer.from(b64p, "base64url").toString("utf8"));
  } catch {
    return { valid: false, reason: "malformed_payload", header };
  }
  return { valid: true, reason: null, header, payload };
}

// ---------------------------------------------------------------------------
// Transparency-log test operator (spec/transparency-log-v0.1.md §5, §11).
//
// SECURITY: a throwaway key derived from a public label, for the reserved
// `example-log.invalid` operator domain only. It MUST NOT run a real log.

export const LOG_SEED_LABEL = "VRP transparency-log v0.1 conformance test log key - DO NOT USE";
export const LOG_ID = "did:web:example-log.invalid";
export const LOG_KID = `${LOG_ID}#log-ed25519-2026-10`;
// A second throwaway key that the test operator never publishes — used only to
// build the negative vectors where a tree head is signed by an unknown key.
export const LOG_UNPUBLISHED_SEED_LABEL =
  "VRP transparency-log v0.1 conformance UNPUBLISHED key - DO NOT USE";
export const LOG_UNPUBLISHED_KID = `${LOG_ID}#log-ed25519-unpublished`;

function deriveFromLabel(label) {
  const seed = createHash("sha256").update(label).digest();
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, seed]);
  const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

export const { privateKey: logPrivateKey, publicKey: logPublicKey } = deriveFromLabel(LOG_SEED_LABEL);
export const { privateKey: logUnpublishedPrivateKey } = deriveFromLabel(LOG_UNPUBLISHED_SEED_LABEL);

export function logPublicKeyX() {
  return logPublicKey.export({ format: "jwk" }).x;
}

// The log operator's did:web document: the only trust anchor for tree heads (§5.1).
export function logDidWebDocument() {
  return {
    "@context": ["https://www.w3.org/ns/did/v1"],
    id: LOG_ID,
    verificationMethod: [
      {
        id: LOG_KID,
        type: "JsonWebKey2020",
        controller: LOG_ID,
        publicKeyJwk: { kty: "OKP", crv: "Ed25519", kid: LOG_KID, alg: "EdDSA", x: logPublicKeyX() },
      },
    ],
    assertionMethod: [LOG_KID],
  };
}

// Sign a tree head as a log serves it: `{ signed_tree_head, signature: { jws } }`.
// `key`/`kid` default to the published operator key; the negative vectors pass others.
export function signTreeHead(sth, { key = logPrivateKey, kid = LOG_KID } = {}) {
  const header = { alg: "EdDSA", typ: "JWT", kid };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(sth))}`;
  const signature = sign(null, Buffer.from(signingInput), key);
  return {
    signed_tree_head: sth,
    signature: { format: "jws_compact", alg: "EdDSA", kid, jws: `${signingInput}.${b64url(signature)}` },
  };
}
