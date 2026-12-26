// RFC 7515 §4.1.11 (`crit`) in the reference verifiers, offline.
//
// The Node verifiers of this repository, scripts/conformance.mjs
// (verifyCompactJws, and verifyAttestationJws for attestations) and
// lib/vrp-jws.mjs (verifyCompactJws), are given the same signed document
// three ways, signed here with the deterministic conformance
// test key (never a production key):
//
//   P00 — the header carries an extension parameter, "x-judge", that `crit`
//         does not list. It is ignored, and the offer verifies, as before.
//   P09 — the same header, with "x-judge" listed in `crit`. Neither verifier
//         understands it, so the JWS is invalid (§4.1.11): refused before any
//         key is used, as `unsupported_crit` in the reference.
//   malformed `crit` — an empty list, not a list, a non-string, a duplicate, a
//         name RFC 7515 defines, a name absent from the header: refused.
//
// The corpus vectors (examples/conformance/) are not changed or read here.
//
// Run directly or via `npm test`:  node scripts/verify-crit.mjs

import { sign } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  baseOffer, jwks, KID, privateKey, verifyCompactJws,
  ATTESTATION_CREDENTIALS, attestationJwsHeader, signCredential, verifyAttestationJws,
} from "./conformance.mjs";
import { verifyCompactJws as libVerify } from "../lib/vrp-jws.mjs";

const failures = [];
let passed = 0;
const check = (name, cond, detail = "") => {
  if (cond) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else failures.push(detail ? `${name} (${detail})` : name);
};

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
const signWith = (header) => {
  const input = `${b64(header)}.${b64(baseOffer)}`;
  return `${input}.${sign(null, Buffer.from(input), privateKey).toString("base64url")}`;
};
const libResult = (jws) => {
  try {
    libVerify(jws, jwks());
    return "verified";
  } catch (e) {
    return String(e?.message ?? e);
  }
};

const BASE = { alg: "EdDSA", typ: "JWT", kid: KID, "x-judge": "synthetic" };
const P00 = BASE;
const P09 = { ...BASE, crit: ["x-judge"] };

// P00: the extension is present but not critical.
{
  const r = verifyCompactJws(signWith(P00), jwks());
  check("reference P00: an extension crit does not list is ignored, the offer verifies", r.valid === true && r.reason === null, JSON.stringify(r.reason));
  check("lib/vrp-jws.mjs P00: verifies", libResult(signWith(P00)) === "verified", libResult(signWith(P00)));
  const plain = verifyCompactJws(signWith({ alg: "EdDSA", typ: "JWT", kid: KID }), jwks());
  check("reference: a header without crit or extension still verifies", plain.valid === true);
}

// P09: the same extension, listed in crit.
{
  const r = verifyCompactJws(signWith(P09), jwks());
  check("reference P09: an extension listed in crit is refused as unsupported_crit", r.valid === false && r.reason === "unsupported_crit", JSON.stringify(r.reason));
  check("lib/vrp-jws.mjs P09: refused", /critical/i.test(libResult(signWith(P09))), libResult(signWith(P09)));
}

// Malformed crit: refused by both.
const MALFORMED = [
  ["an empty list", { ...BASE, crit: [] }],
  ["not a list", { ...BASE, crit: "x-judge" }],
  ["a non-string", { ...BASE, crit: [7] }],
  ["a duplicate", { ...BASE, crit: ["x-judge", "x-judge"] }],
  ["a name RFC 7515 defines", { ...BASE, crit: ["kid"] }],
  ["a name absent from the header", { alg: "EdDSA", typ: "JWT", kid: KID, crit: ["x-absent"] }],
  ["null", { ...BASE, crit: null }],
];
for (const [name, header] of MALFORMED) {
  const r = verifyCompactJws(signWith(header), jwks());
  check(`reference: crit ${name} is refused as unsupported_crit`, r.valid === false && r.reason === "unsupported_crit", JSON.stringify(r.reason));
  check(`lib/vrp-jws.mjs: crit ${name} is refused`, /critical/i.test(libResult(signWith(header))), libResult(signWith(header)));
}

// Attestations: verifyAttestationJws, with the deterministic attestation test
// key and the committed did:web document and payload (read, never changed).
{
  const read = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), "utf8"));
  const did = read("examples/conformance/attestations/did-web-document.v0.1.json");
  const credential = read(ATTESTATION_CREDENTIALS[0].payloadPath);
  const aHeader = { ...attestationJwsHeader(), "x-judge": "synthetic" };
  const a00 = verifyAttestationJws(signCredential(credential, { header: aHeader }), did);
  check("attestation P00: an extension crit does not list is ignored, the credential verifies", a00.valid === true && a00.reason === null, JSON.stringify(a00.reason));
  const a09 = verifyAttestationJws(signCredential(credential, { header: { ...aHeader, crit: ["x-judge"] } }), did);
  check("attestation P09: the same extension listed in crit is refused as unsupported_crit", a09.valid === false && a09.reason === "unsupported_crit", JSON.stringify(a09.reason));
  for (const [name, header] of MALFORMED) {
    const { alg, typ, kid, ...rest } = header;
    const r = verifyAttestationJws(signCredential(credential, { header: { ...attestationJwsHeader(), ...rest } }), did);
    check(`attestation: crit ${name} is refused as unsupported_crit`, r.valid === false && r.reason === "unsupported_crit", JSON.stringify(r.reason));
  }
}

// Order: crit is checked before any key is used, so a P09 whose kid the JWKS
// does not hold is still unsupported_crit, not kid_not_in_jwks.
{
  const r = verifyCompactJws(signWith({ ...P09, kid: "no-such-key" }), jwks());
  check("reference: crit is checked before the key is looked up", r.reason === "unsupported_crit", JSON.stringify(r.reason));
}

if (failures.length) {
  console.error(`\nverify-crit: ${failures.length} failure(s):`);
  for (const f of failures) console.error(`  FAIL ${f}`);
  process.exit(1);
}
console.log(`\nverify-crit: ${passed} checks passed.`);
