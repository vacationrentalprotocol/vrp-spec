// The offer request (spec/v1.0.md §4, ADR 0013 D10).
//
// 1.0 names the HTTP method: a verifier asks for an offer with GET, with
// `check_in`, `check_out` and `guests` in the query component and no request
// body, and a node MUST answer that request. v0.1 names no method.
//
// Offline (npm test): runs every vector in
// examples/conformance/offer-request/vectors.v1.0.json.
//
//   requests — the endpoint a discovery document declares and a stay, and the
//              one request a verifier sends.
//   nodes    — what a node answered that request with, for a stay it can
//              offer, and whether it meets §4. Three outcomes (§9): "yes",
//              "no", and "unknown" for an answer that does not say.
//
// The verifiers this repository publishes are held to the same request where
// they run: /verify and /demo in scripts/verify-web-pages.mjs, the StayIntent
// verifier in scripts/verify-stayintent-vectors.mjs.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const vectorsPath = join(repoRoot, "examples/conformance/offer-request/vectors.v1.0.json");

// The request §4 describes.
export function offerRequest(endpoint, { check_in, check_out, guests }) {
  const url = new URL(endpoint);
  url.searchParams.set("check_in", check_in);
  url.searchParams.set("check_out", check_out);
  url.searchParams.set("guests", String(guests));
  return { method: "GET", url: url.href, body: null };
}

// What a node answered the GET request with: { status, body }. RFC 9110 gives
// two statuses that refuse the method itself, 405 (§15.5.6) and 501 (§15.6.2).
// Any other error may have another cause, so it does not show that GET is not
// supported, nor that it is.
export function answersGet({ status, body }) {
  if (status === 405 || status === 501) return { meets: "no", reason: "the node refuses the method GET" };
  if (status >= 200 && status < 300) {
    const jws = body !== null && typeof body === "object" ? body.signature?.jws : undefined;
    return typeof jws === "string" && jws.split(".").length === 3
      ? { meets: "yes", reason: "a signed offer envelope" }
      : { meets: "no", reason: "a success status and no signed offer envelope" };
  }
  return { meets: "unknown", reason: `HTTP ${status} does not say whether GET is supported` };
}

function runVectors() {
  const manifest = JSON.parse(readFileSync(vectorsPath, "utf8"));
  const failures = [];
  const expect = (name, got, want) => {
    const same = JSON.stringify(got) === JSON.stringify(want);
    console.log(`  ${same ? " ok " : "FAIL"} ${name}`);
    if (!same) failures.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  };
  for (const v of manifest.requests) expect(`request: ${v.name}`, offerRequest(v.endpoint, v.stay), v.expected);
  for (const v of manifest.nodes) expect(`node: ${v.name}`, answersGet(v.get).meets, v.expected.meets);
  // Each outcome is held by at least one vector, so none can be lost unnoticed.
  for (const outcome of ["yes", "no", "unknown"]) {
    expect(`corpus: a node vector expects "${outcome}"`, manifest.nodes.some((v) => v.expected.meets === outcome), true);
  }
  if (failures.length) {
    console.error(`\nOffer-request vectors FAILED:\n- ${failures.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`\nOffer-request vectors OK (${manifest.requests.length} requests, ${manifest.nodes.length} node answers).`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) runVectors();
