// Regenerates the committed VRP JWS conformance vectors from the deterministic
// test seed in scripts/conformance.mjs. Run after intentionally changing the
// base offer or key label:
//
//   node scripts/generate-conformance-vectors.mjs
//
// The output is deterministic, so `git diff` stays empty unless an input changed.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  attestationDidWebDocument,
  jwks,
  signedAttestationBundle,
  signedOfferEnvelope,
} from "./conformance.mjs";
import { buildHostDomainVectors } from "./host-domain-vectors.mjs";
import { buildOfferRulesVectors } from "./offer-rules-vectors.mjs";
import { buildTlogVectors } from "./tlog-vectors.mjs";
import { buildUcpBookingCases } from "./ucp-booking-cases.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function writeJson(relPath, value) {
  const absPath = join(repoRoot, relPath);
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, `${JSON.stringify(value, null, 2)}\n`);
  console.log(`wrote ${relPath}`);
}

const loadPayload = (relPath) => JSON.parse(readFileSync(join(repoRoot, relPath), "utf8"));

writeJson("examples/conformance/jwks.v0.1.json", jwks());
writeJson("examples/conformance/verified-stay-offer.signed.v0.1.json", signedOfferEnvelope());

// Portable attestation vectors (real, verifiable VC compact JWS).
writeJson("examples/conformance/attestations/did-web-document.v0.1.json", attestationDidWebDocument());
writeJson(
  "examples/conformance/attestations/attestation-bundle.signed.v0.1.json",
  signedAttestationBundle(loadPayload),
);

// Transparency-log vectors (spec/transparency-log-v0.1.md §11): test log key,
// signed tree head, inclusion proofs for a known leaf, consistency proofs.
const tlog = buildTlogVectors();
writeJson("examples/conformance/log/did-web-document.v0.1.json", tlog.didDocument);
writeJson("examples/conformance/log/sth.signed.v0.1.json", tlog.signedSth);
for (const v of tlog.inclusion) writeJson(`examples/conformance/log/inclusion/${v.name}.json`, v);
for (const v of tlog.consistency) writeJson(`examples/conformance/log/consistency/${v.name}.json`, v);

// Host-domain vectors (spec/v0.1.md §2, §5.1, §7): host-owned domain, offer
// binding to the fetched domain, booking-URL host.
writeJson("examples/conformance/host-domain/vectors.v0.1.json", buildHostDomainVectors());
writeJson("examples/conformance/offer-rules/vectors.v0.1.json", buildOfferRulesVectors());

// Worked example, not a conformance vector (docs/interop/ucp-lodging-booking.md).
writeJson("examples/ucp-lodging/cases.json", buildUcpBookingCases());
