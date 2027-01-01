// What a 1.0 verifier does with what it does not know (spec/v1.0.md §3, §5.5,
// §5.6; ADR 0013 D11–D13).
//
// Offline (npm test): runs every vector in
// examples/conformance/extensibility/vectors.v1.0.json with the reference
// functions of this repository.
//
//   offers     — members 1.0 does not define: ignored, never an error, except in
//                `request`; the reserved second signature: never evidence.
//   key_sets   — keys of other types beside the Ed25519 key.
//   discovery  — the keys are fetched from the URL the node names.
//   v0.1       — the v0.1 schemas, unchanged, still refuse what 1.0 adds.
//   schema     — at every object of the offer schema: one more member is allowed,
//                in `request` it is not. Read off the schema itself, so an object
//                that is closed again, or `request` opened, is found.
//
// /verify and /demo are held to the same rules in scripts/verify-web-pages.mjs,
// the StayIntent verifier in scripts/verify-stayintent-vectors.mjs.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkOfferVersion, verifyCompactJws } from "./conformance.mjs";
import { deepEqual, resolvePointer, validateWithSchema } from "./lib/json-schema.mjs";
import { checkNodeUrl } from "./verify-host-domain.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (path) => JSON.parse(readFileSync(join(repoRoot, path), "utf8"));
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** §5.5: the members of `value` that the schema does not name, by path, in the order they stand. */
export function unrecognizedMembers(root, value) {
  const found = [];
  const walk = (schema, v, path) => {
    if (!isObject(schema)) return;
    if (typeof schema.$ref === "string") walk(resolvePointer(root, schema.$ref), v, path);
    if (isObject(v) && isObject(schema.properties)) {
      for (const [k, member] of Object.entries(v)) {
        const at = path === "" ? k : `${path}.${k}`;
        if (Object.prototype.hasOwnProperty.call(schema.properties, k)) walk(schema.properties[k], member, at);
        else found.push(at);
      }
    }
    if (Array.isArray(v) && isObject(schema.items)) v.forEach((item, i) => walk(schema.items, item, `${path}[${i}]`));
  };
  walk(root, value, "");
  return found;
}

/** §3: where a verifier fetches the keys. A URL the document names on the node's domain, or none. */
export function keysFrom(discovery) {
  const reason = checkNodeUrl(discovery?.jwks_url, discovery?.canonical_domain);
  return { keys_from: reason === null ? discovery.jwks_url : null, reason };
}

// Accepted: the signature, the version, the shape and the returned offer. The
// first reason that applies is the one reported.
export function readOffer(envelope, jwks, { offerSchema, jwksSchema }) {
  const schemaValid = validateWithSchema(offerSchema, envelope).length === 0 && validateWithSchema(jwksSchema, jwks).length === 0;
  const outcome = (reason) => ({
    accepted: reason === null,
    reason,
    schema_valid: schemaValid,
    unrecognized: schemaValid ? unrecognizedMembers(offerSchema, envelope) : [],
  });
  const jws = verifyCompactJws(envelope?.signature?.jws, jwks);
  if (!jws.valid) return outcome(jws.reason);
  const version = checkOfferVersion(jws.payload);
  if (version.reason) return outcome(version.reason);
  if (!schemaValid) return outcome("schema_invalid");
  if (!deepEqual(envelope.offer, jws.payload)) return outcome("payload_mismatch");
  return outcome(null);
}

function runVectors() {
  const vectors = readJson("examples/conformance/extensibility/vectors.v1.0.json");
  const schema = (name) => readJson(`schemas/${name}.schema.json`);
  const v10 = { offerSchema: schema("verified-stay-offer-v1.0"), jwksSchema: schema("jwks-v1.0") };
  const failures = [];
  const expect = (name, got, want) => {
    const same = deepEqual(got, want);
    console.log(`  ${same ? " ok " : "FAIL"} ${name}`);
    if (!same) failures.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  };

  for (const v of vectors.offers) expect(`offer: ${v.name}`, readOffer(v.input, vectors.jwks, v10), v.expected);
  for (const v of vectors.key_sets) expect(`key set: ${v.name}`, readOffer(vectors.signed_offer, v.jwks, v10), v.expected);
  const discoverySchema = schema("discovery-v1.0");
  for (const v of vectors.discovery) {
    expect(`discovery: ${v.name}`, { ...keysFrom(v.document), schema_valid: validateWithSchema(discoverySchema, v.document).length === 0 }, v.expected);
  }
  // Each kind of outcome is held by a vector, so none can be lost unnoticed.
  for (const reason of [null, "schema_invalid", "unsupported_version", "payload_mismatch", "signature_mismatch", "unsupported_key"]) {
    expect(`corpus: a vector expects ${reason ?? "accepted"}`, [...vectors.offers, ...vectors.key_sets].some((v) => v.expected.reason === reason), true);
  }

  // v0.1 is unchanged: what 1.0 adds is still refused there.
  const o01 = schema("verified-stay-offer-v0.1");
  const j01 = schema("jwks-v0.1");
  const d01 = schema("discovery-v0.1");
  const valid = (s, value) => validateWithSchema(s, value).length === 0;
  const as01 = (envelope) => ({ ...envelope, protocol_version: "0.1", offer: { ...envelope.offer, protocol_version: "0.1" } });
  expect("v0.1: the signed offer itself is valid under the v0.1 schema", valid(o01, as01(vectors.signed_offer)), true);
  for (const v of vectors.offers.filter((x) => x.expected.accepted)) {
    expect(`v0.1: the v0.1 offer schema refuses ${v.name}`, valid(o01, as01(v.input)), false);
  }
  for (const name of ["key_of_another_type_beside", "encryption_key_beside"]) {
    expect(`v0.1: the v0.1 key-set schema refuses ${name}`, valid(j01, vectors.key_sets.find((v) => v.name === name).jwks), false);
  }
  const v01Discovery = (name) => ({ ...vectors.discovery.find((v) => v.name === name).document, protocol_version: "0.1" });
  expect("v0.1: the v0.1 discovery schema takes the usual address", valid(d01, v01Discovery("usual_address")), true);
  expect("v0.1: the v0.1 discovery schema refuses another path", valid(d01, v01Discovery("another_path")), false);

  // Every object the offer schema describes, whether or not a vector has it.
  const closed = [];
  let open = 0;
  const visit = (node, path) => {
    if (Array.isArray(node)) return node.forEach((item, i) => visit(item, `${path}[${i}]`));
    if (!isObject(node)) return;
    if (isObject(node.properties) && node.additionalProperties === false) closed.push(path);
    else if (isObject(node.properties) && node.additionalProperties === undefined) open += 1;
    else if (isObject(node.properties)) closed.push(`${path} (additionalProperties)`);
    for (const [k, v] of Object.entries(node)) visit(v, `${path}/${k}`);
  };
  visit(v10.offerSchema, "#");
  expect("schema: `request` is the one object that is closed", closed, ["#/$defs/offerPayload/properties/request"]);
  expect("schema: the other objects are open, and there are objects to be open", open >= 20, true);

  if (failures.length) {
    console.error(`\nExtensibility vectors FAILED:\n- ${failures.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`\nExtensibility vectors OK (${vectors.offers.length} offers, ${vectors.key_sets.length} key sets, ${vectors.discovery.length} discovery documents, ${open} open objects).`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) runVectors();
