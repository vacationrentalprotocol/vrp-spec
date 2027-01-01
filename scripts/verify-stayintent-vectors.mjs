// Tests of the StayIntent reference verifier (scripts/verify-stayintent.mjs).
//
// What this proves is about the verifier, not about any index or node in
// production: that it refuses what the profile forbids, that it never reports
// PASS when a required check failed or did not run, and that it accepts what
// is right. Everything is local and deterministic: no request leaves this
// machine, and the clock is fixed, so no case expires with the calendar.
//
//   1. The validator applies the schema keywords it used to skip.
//   2. Schema and contract: one wrong response, or one wrong query, per case.
//   3. Integration: three separate parts on the loopback interface —
//        a test index   (its own list of nodes, a capability + place filter),
//        a test node    (its own key, discovery document, JWKS and offers),
//        the verifier   (knows only the query and what the index answered).
//      The profile names no transport for the query; HTTP POST is this
//      test's choice and says nothing normative.
//   4. The command line: exit 0, 1, 2 and 3.
//
// Run directly or via `npm test`:  node scripts/verify-stayintent-vectors.mjs

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CANONICAL_DOMAIN, KID, baseOffer, jwks, signOffer } from "./conformance.mjs";
import { unsupportedKeywords, validateWithSchema } from "./lib/json-schema.mjs";
import { EXIT, GTLDS_URL, PSL_URL, parseDomainLists, report, staticChecks, verdictOf, verifyStayIntent } from "./verify-stayintent.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (rel) => JSON.parse(readFileSync(join(repoRoot, rel), "utf8"));
const clone = (value) => JSON.parse(JSON.stringify(value));

const failures = [];
let passed = 0;
function check(name, ok, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(detail ? `${name} (${detail})` : name);
    console.log(`  FAIL ${name}${detail ? ` (${detail})` : ""}`);
  }
}

// A fixed clock and a stay that lies after it.
const NOW = Date.parse("2027-01-01T12:00:00Z");
const D = CANONICAL_DOMAIN; // example-host.invalid, the reserved test domain
const QUERY = Object.freeze({
  protocol: "vrp-stayintent",
  protocol_version: "0.1",
  geo: { near_wikidata: "Q2167", lat: 55.7047, lng: 13.191, radius_km: 15 },
  capabilities: ["pets_allowed", "hot_tub"],
  dates: { check_in: "2027-06-14", check_out: "2027-06-16" },
  guests: 6,
});
const pointer = (domain = D) => ({
  canonical_domain: domain,
  discovery: `https://${domain}/.well-known/vacation-rental.json`,
  jwks_url: `https://${domain}/.well-known/jwks.json`,
  verified_stay_offer_endpoint: `https://${domain}/api/verified-stay-offer`,
  trust_summary: { jwks_ed25519: true, signed_offer_capable: true, attestation_refs: ["vrp/attestations/v0.1/bundle.json"] },
});
const RESPONSE = Object.freeze({
  protocol: "vrp-stayintent",
  protocol_version: "0.1",
  match: "yes",
  nodes: [pointer()],
  note: "Not ranked. Deterministic match. Verify each node's signed offer (Ed25519) before quoting price or booking.",
});
const NO_MATCH = Object.freeze({ protocol: "vrp-stayintent", protocol_version: "0.1", match: "no", nodes: [] });

const failedLayers = (checks) => [...new Set(checks.filter((c) => c.status === "fail").map((c) => c.layer))].sort().join("+");

// ── 1. the validator ────────────────────────────────────────────────────────
console.log("Validator: the keywords the schemas use are applied");
{
  const rejects = (schema, value) => validateWithSchema(schema, value).length > 0;
  const accepts = (schema, value) => validateWithSchema(schema, value).length === 0;
  check("maximum", rejects({ maximum: 90 }, 91) && accepts({ maximum: 90 }, 90));
  check("exclusiveMinimum", rejects({ exclusiveMinimum: 0 }, 0) && accepts({ exclusiveMinimum: 0 }, 0.1));
  check("exclusiveMaximum", rejects({ exclusiveMaximum: 1 }, 1) && accepts({ exclusiveMaximum: 1 }, 0.9));
  check("minItems and maxItems", rejects({ minItems: 1 }, []) && rejects({ maxItems: 1 }, [1, 2]) && accepts({ minItems: 1, maxItems: 1 }, [1]));
  check("uniqueItems", rejects({ uniqueItems: true }, [{ a: 1, b: 2 }, { b: 2, a: 1 }]) && accepts({ uniqueItems: true }, [1, 2]));
  check("maxLength", rejects({ maxLength: 2 }, "abc") && accepts({ maxLength: 2 }, "ab"));
  check(
    "additionalProperties as a schema",
    rejects({ additionalProperties: { type: ["boolean", "array"] } }, { a: 0.9 }) && accepts({ additionalProperties: { type: ["boolean", "array"] } }, { a: true, b: [] }),
  );
  check("propertyNames", rejects({ propertyNames: { pattern: "^[a-z]+$" } }, { A1: true }) && accepts({ propertyNames: { pattern: "^[a-z]+$" } }, { a: true }));
  check("if / then / else", rejects({ if: { const: 1 }, then: false, else: true }, 1) && rejects({ if: { const: 1 }, then: true, else: false }, 2));
  check("const and enum compare objects whatever the member order", accepts({ const: { a: 1, b: 2 } }, { b: 2, a: 1 }) && accepts({ enum: [{ a: 1, b: 2 }] }, { b: 2, a: 1 }));
  check("type: an integer is a number, a number is not always an integer", rejects({ type: "integer" }, 1.5) && accepts({ type: "integer" }, 2) && accepts({ type: "number" }, 1.5) && rejects({ type: "string" }, 1));
  check("minimum", rejects({ minimum: 1 }, 0) && accepts({ minimum: 1 }, 1));
  check("minLength", rejects({ minLength: 2 }, "a") && accepts({ minLength: 2 }, "ab"));
  check("string length is counted in characters, not in UTF-16 units", accepts({ maxLength: 1 }, "\u{1F600}") && rejects({ minLength: 2 }, "\u{1F600}"));
  check("pattern", rejects({ pattern: "^a$" }, "b") && accepts({ pattern: "^a$" }, "a"));
  check("required and properties", rejects({ required: ["a"] }, {}) && rejects({ properties: { a: { type: "string" } } }, { a: 1 }) && accepts({ required: ["a"], properties: { a: { type: "string" } } }, { a: "x" }));
  check("additionalProperties: false", rejects({ properties: { a: {} }, additionalProperties: false }, { a: 1, b: 2 }) && accepts({ properties: { a: {} }, additionalProperties: false }, { a: 1 }));
  check("items", rejects({ items: { type: "string" } }, ["a", 1]) && accepts({ items: { type: "string" } }, ["a"]));
  check("contains", rejects({ contains: { const: 1 } }, [2, 3]) && accepts({ contains: { const: 1 } }, [2, 1]));
  check("allOf", rejects({ allOf: [{ minimum: 1 }, { maximum: 2 }] }, 3) && accepts({ allOf: [{ minimum: 1 }, { maximum: 2 }] }, 2));
  check("anyOf", rejects({ anyOf: [{ const: 1 }, { const: 2 }] }, 3) && accepts({ anyOf: [{ const: 1 }, { const: 2 }] }, 2));
  check("oneOf", rejects({ oneOf: [{ minimum: 1 }, { maximum: 2 }] }, 2) && accepts({ oneOf: [{ minimum: 1 }, { maximum: 2 }] }, 3));
  check("not", rejects({ not: { const: 1 } }, 1) && accepts({ not: { const: 1 } }, 2));
  {
    const withRef = { $defs: { text: { type: "string" } }, $ref: "#/$defs/text", maxLength: 1 };
    check("$ref, and the keywords that stand beside it", rejects(withRef, 1) && rejects(withRef, "ab") && accepts(withRef, "a"));
  }
  check("const and enum refuse another value", rejects({ const: "a" }, "b") && rejects({ enum: ["a"] }, "b"));
  check(
    "equality: one member more, or one item more, on either side is a difference",
    rejects({ const: { a: 1 } }, { a: 1, b: 2 }) && rejects({ const: { a: 1, b: 2 } }, { a: 1 }) && rejects({ const: [1] }, [1, 2]) && rejects({ const: [1, 2] }, [1]),
  );
  check("pattern is a Unicode regular expression", accepts({ pattern: "^.$" }, "\u{1F600}") && accepts({ pattern: "^\\p{L}+$" }, "\u00e5\u00e4\u00f6") && rejects({ pattern: "^\\p{L}+$" }, "123"));
  {
    const chain = { type: ["object", "null"], properties: { next: { $ref: "#" } }, additionalProperties: false };
    check("$ref to the document itself", accepts(chain, { next: { next: null } }) && rejects(chain, { next: { next: 1 } }));
  }
  {
    let many;
    try {
      many = validateWithSchema({ items: { type: "string" } }, new Array(300000).fill(0)).length;
    } catch (error) {
      many = error.name;
    }
    check("300000 errors are returned, not thrown", many === 300000, String(many));
  }
  for (const [name, schema] of [
    ["uniqueItems that is not true or false", { uniqueItems: "true" }],
    ["minLength that is not a count", { minLength: "three" }],
    ["maximum that is not a number", { maximum: "x" }],
    ["exclusiveMinimum in its draft-04 form", { minimum: 0, exclusiveMinimum: true }],
    ["a type that does not exist", { type: "strnig" }],
    ["a pattern that is not a regular expression", { pattern: "(" }],
    ["required that is not a list of names", { required: "a" }],
    ["a $ref that points nowhere", { $ref: "#/$defs/nothing" }],
    ["a $ref out of the document", { $ref: "other.schema.json" }],
    ["a keyword in the wrong form inside properties", { properties: { a: { maxItems: -1 } } }],
  ]) {
    let threw = false;
    try {
      validateWithSchema(schema, null);
    } catch {
      threw = true;
    }
    check(`a schema with ${name} is refused, not applied in part`, threw && unsupportedKeywords(schema).length === 1, unsupportedKeywords(schema).join(", "));
  }
  let refused = false;
  try {
    validateWithSchema({ type: "object", patternProperties: { "^x": {} } }, {});
  } catch {
    refused = true;
  }
  check("a keyword the validator does not apply is refused, not skipped", refused);
  for (const file of ["stayintent-query-v0.1", "stayintent-response-v0.1", "discovery-v0.1", "jwks-v0.1", "verified-stay-offer-v0.1"]) {
    const unknown = unsupportedKeywords(readJson(`schemas/${file}.schema.json`));
    check(`schemas/${file}.schema.json uses only keywords the validator applies`, unknown.length === 0, unknown.join(", "));
  }
}

// ── the verdict ─────────────────────────────────────────────────────────────
console.log("\nThe verdict: PASS only when every check ran and held");
{
  const one = (status) => ({ status });
  check("no check at all is INCOMPLETE, never PASS", verdictOf([]) === "INCOMPLETE", verdictOf([]));
  check("checks that all held are PASS", verdictOf([one("pass"), one("pass")]) === "PASS");
  check("one check that could not run among checks that held is INCOMPLETE", verdictOf([one("pass"), one("skipped"), one("pass")]) === "INCOMPLETE");
  check("one failed check decides, whatever else ran or did not", verdictOf([one("pass"), one("skipped"), one("fail")]) === "FAIL");
}

// ── 2. schema and contract, offline ─────────────────────────────────────────
console.log("\nSchema and contract: what holds");
{
  const holds = (name, query, response) => {
    const checks = staticChecks({ query, response });
    check(name, !checks.some((c) => c.status === "fail"), failedLayers(checks));
  };
  holds("a matching response", QUERY, RESPONSE);
  holds("a no-match response", QUERY, NO_MATCH);
  holds("a query with a capability code nobody knows (§3: ignored, never an error)", { ...QUERY, capabilities: ["a_code_from_the_future"] }, NO_MATCH);
  holds("a query by Wikidata QID alone", { ...QUERY, geo: { near_wikidata: "Q2167" } }, NO_MATCH);
  holds("a query without dates and guests", { protocol: "vrp-stayintent", protocol_version: "0.1", geo: { lat: 55.7, lng: 13.19, radius_km: 15 } }, NO_MATCH);
  holds("a node whose domain name has a currency code beside a digit (a name is not an amount)", QUERY, { ...clone(RESPONSE), nodes: [pointer("usd1-host.example")] });
  holds("a note that says there is no ranking, and a reference whose name ends in a number", QUERY, {
    ...clone(RESPONSE),
    note: "Not ranked. Position and price are the node's own to state.",
    nodes: [{ ...pointer(), trust_summary: { attestation_refs: ["https://attest.example/laptop-10", "urn:example:desktop:7"] } }],
  });
  for (const file of ["positive.v0.1.json", "no-match.v0.1.json"]) {
    const vector = readJson(`examples/conformance/stayintent/${file}`);
    holds(`the committed vector ${file}`, vector.query, vector.expected_response);
  }
}

console.log("\nSchema and contract: input nested too deep is refused, and the verifier does not stop with an error");
{
  const nested = (levels) => {
    let value = "x";
    for (let i = 0; i < levels; i += 1) value = [value];
    return value;
  };
  const attempt = (query, response) => {
    try {
      return staticChecks({ query, response });
    } catch (error) {
      return [{ status: "error", name: error.name }];
    }
  };
  const deepResponse = clone(RESPONSE);
  deepResponse.nodes[0].trust_summary = { attestation_refs: nested(5000) };
  const inResponse = attempt(QUERY, deepResponse);
  check("a response nested 5000 levels deep -> FAIL", inResponse.some((c) => c.status === "fail" && c.name.includes("levels deep")) && !inResponse.some((c) => c.status === "error"), JSON.stringify(inResponse.slice(0, 2)));
  const inQuery = attempt({ ...QUERY, capabilities: nested(5000) }, NO_MATCH);
  check("a query nested 5000 levels deep -> FAIL", inQuery.some((c) => c.status === "fail" && c.name.includes("levels deep")) && !inQuery.some((c) => c.status === "error"), JSON.stringify(inQuery.slice(0, 2)));
  const shallow = clone(RESPONSE);
  shallow.nodes[0].trust_summary = { attestation_refs: ["https://example-host.invalid/attestations/1"] };
  check("an ordinary response is not touched by the depth limit", !attempt(QUERY, shallow).some((c) => c.status !== "pass"));
}

console.log("\nSchema and contract: what is refused, and in which layer");
{
  // [name, change to the response, the layer(s) that must refuse it]
  const wrongResponses = [
    ["only { nodes: [] }", () => ({ replaceWith: { nodes: [] } }), "schema"],
    ["protocol missing", (r) => delete r.protocol, "schema"],
    ["protocol_version missing", (r) => delete r.protocol_version, "schema"],
    ["match missing", (r) => delete r.match, "schema"],
    ["nodes missing, match no", () => ({ replaceWith: { protocol: "vrp-stayintent", protocol_version: "0.1", match: "no" } }), "contract+schema"],
    ["nodes missing, match yes", (r) => delete r.nodes, "contract+schema"],
    ["another protocol_version", (r) => (r.protocol_version = "0.2"), "schema"],
    ["another protocol", (r) => (r.protocol = "something-else"), "schema"],
    ["match is a third value", (r) => (r.match = "maybe"), "schema"],
    ["nodes is not a list", (r) => (r.nodes = { 0: pointer() }), "contract+schema"],
    ["the response is a list", () => ({ replaceWith: [clone(RESPONSE)] }), "schema"],
    ["the response is null", () => ({ replaceWith: null }), "schema"],
    ["members of another format (success, results, total_matches)", (r) => Object.assign(r, { success: true, results: [], total_matches: 1 }), "contract+schema"],
    ["match yes with no node", (r) => (r.nodes = []), "contract"],
    ["match no with a node", (r) => (r.match = "no"), "contract"],
    ["a price beside the nodes", (r) => (r.price = 1200), "contract+schema"],
    ["a nightly rate on a node", (r) => (r.nodes[0].nightly_rate = 1200), "contract+schema"],
    ["a currency and a price in words", (r) => Object.assign(r.nodes[0], { currency: "SEK", price: "twelve hundred" }), "contract+schema"],
    ["a score on a node", (r) => (r.nodes[0].score = 0.9), "contract+schema"],
    ["a position on a node", (r) => (r.nodes[0].position = 1), "schema"],
    ["a node without jwks_url", (r) => delete r.nodes[0].jwks_url, "schema"],
    ["a node without verified_stay_offer_endpoint", (r) => delete r.nodes[0].verified_stay_offer_endpoint, "schema"],
    ["a node that is an empty object", (r) => (r.nodes[0] = {}), "contract+schema"],
    ["a node reached over http", (r) => (r.nodes[0].jwks_url = `http://${D}/.well-known/jwks.json`), "contract+schema"],
    ["trust_summary: a confidence number", (r) => (r.nodes[0].trust_summary.confidence = 0.9), "contract+schema"],
    ["trust_summary: a text value", (r) => (r.nodes[0].trust_summary.badge = "gold"), "contract+schema"],
    ["trust_summary: a rank said as a boolean", (r) => (r.nodes[0].trust_summary.top_rated = true), "contract"],
    ["trust_summary: 'recommended' as a boolean", (r) => (r.nodes[0].trust_summary.recommended = true), "contract"],
    ["trust_summary: a price said as a boolean", (r) => (r.nodes[0].trust_summary.price_under_2000_sek = true), "contract"],
    ["trust_summary: a number inside a list", (r) => r.nodes[0].trust_summary.attestation_refs.push(4.8), "contract"],
    ["trust_summary: an object inside a list", (r) => r.nodes[0].trust_summary.attestation_refs.push({ tier: "gold" }), "contract"],
    ["an amount in the note", (r) => (r.note = "From 1 200 SEK a night."), "contract"],
    ["an amount in a reference", (r) => r.nodes[0].trust_summary.attestation_refs.push("from €95"), "contract"],
    ["an amount with the currency written against the digits (USD1200)", (r) => (r.note = "From USD1200 a week."), "contract"],
    ["an amount with the currency written after the digits (1200kr)", (r) => (r.note = "Fran 1200kr per natt."), "contract"],
    ["a rank beside a number in a reference (rank:1)", (r) => r.nodes[0].trust_summary.attestation_refs.push("rank:1"), "contract"],
    ["a score beside a number in a reference (score=0.97)", (r) => r.nodes[0].trust_summary.attestation_refs.push("score=0.97"), "contract"],
    ["a price beside a number in a reference (price-1200)", (r) => r.nodes[0].trust_summary.attestation_refs.push("price-1200"), "contract"],
    ["a rank in the note (Top 10)", (r) => (r.note = "Top 10 stays near Lund."), "contract"],
    ["stars in the note (4.8 stars)", (r) => (r.note = "Rated 4.8 stars by guests."), "contract"],
    ["jwks_url on another domain", (r) => (r.nodes[0].jwks_url = "https://keys.example/.well-known/jwks.json"), "contract"],
    ["the offer endpoint on another domain", (r) => (r.nodes[0].verified_stay_offer_endpoint = "https://index.example/api/verified-stay-offer"), "contract"],
    ["the discovery pointer on another domain", (r) => (r.nodes[0].discovery = "https://index.example/.well-known/vacation-rental.json"), "contract"],
    ["a pointer with a port", (r) => (r.nodes[0].verified_stay_offer_endpoint = `https://${D}:8443/api/verified-stay-offer`), "contract"],
    ["a pointer with a user name", (r) => (r.nodes[0].jwks_url = `https://user@${D}/.well-known/jwks.json`), "contract"],
  ];
  // Every word the two lists hold, as a key of trust_summary (the one place a key name is free).
  for (const word of ["price", "total", "amount", "cost", "fee", "currency", "nightly", "discount", "deposit", "cheap", "cheapest", "tariff"]) {
    wrongResponses.push([`trust_summary: a key that names money ('${word}')`, (r) => (r.nodes[0].trust_summary[`has_${word}_note`] = true), "contract"]);
  }
  for (const word of ["score", "rank", "confidence", "rating", "top", "best", "recommended", "featured", "preferred", "popular", "sponsored", "premium", "stars", "tier", "priority"]) {
    wrongResponses.push([`trust_summary: a key that names a rank ('${word}')`, (r) => (r.nodes[0].trust_summary[`is_${word}_node`] = true), "contract"]);
  }
  for (const [name, change, layers] of wrongResponses) {
    const response = clone(RESPONSE);
    const out = change(response);
    const subject = out !== null && typeof out === "object" && Object.prototype.hasOwnProperty.call(out, "replaceWith") ? out.replaceWith : response;
    let got;
    try {
      got = failedLayers(staticChecks({ query: QUERY, response: subject }));
    } catch (error) {
      got = `the verifier threw: ${error.message}`;
    }
    check(`response: ${name} -> ${layers}`, got === layers, `got ${got || "no failure"}`);
  }

  const hidden = clone(RESPONSE);
  hidden.nodes[0].trust_summary.attestation_refs.push({ value: [4.8] });
  const hiddenDetail = staticChecks({ query: QUERY, response: hidden }).filter((c) => c.status === "fail").map((c) => c.detail).join(" ");
  check("trust_summary: a number hidden inside a list item is named as a number", hiddenDetail.includes("is a number"), hiddenDetail);

  const wrongQueries = [
    ["lat 91", (q) => (q.geo.lat = 91), "schema"],
    ["lng -181", (q) => (q.geo.lng = -181), "schema"],
    ["radius_km 0", (q) => (q.geo.radius_km = 0), "schema"],
    ["geo with neither a QID nor lat and lng", (q) => (q.geo = { radius_km: 15 }), "schema"],
    ["a QID that is not one", (q) => (q.geo = { near_wikidata: "Lund" }), "schema"],
    ["a member the profile does not have", (q) => (q.sort_by = "price"), "schema"],
    ["guests 0", (q) => (q.guests = 0), "schema"],
    ["a month 13", (q) => (q.dates.check_in = "2027-13-14"), "contract"],
    ["check_out before check_in", (q) => (q.dates = { check_in: "2027-06-16", check_out: "2027-06-14" }), "contract"],
  ];
  for (const [name, change, layers] of wrongQueries) {
    const query = clone(QUERY);
    change(query);
    const got = failedLayers(staticChecks({ query, response: NO_MATCH }));
    check(`query: ${name} -> ${layers}`, got === layers, `got ${got || "no failure"}`);
  }
}

// ── 3. integration: a test index, a test node, the verifier ────────────────
const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));
const sendJson = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

// Two more names in the test network: one is not the node it is said to be, one never answers.
const NOT_A_NODE = "second-host.invalid";
const DOWN = "far-away-host.invalid";

// The test node. It holds the key (the public conformance test key), its own
// discovery document and its own offers. `node.mode` is how it misbehaves.
const node = { mode: "good", requests: [], methods: [], times: [], clock: null };
const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
function nodeOffer(params) {
  const offer = {
    ...clone(baseOffer),
    generated_at: iso((node.clock ?? NOW) - 30000),
    valid_until: iso((node.clock ?? NOW) + 570000),
    request: { check_in: params.get("check_in"), check_out: params.get("check_out"), guests: Number(params.get("guests")) },
  };
  const m = node.mode;
  if (m === "other_stay") offer.request = { check_in: "2028-01-02", check_out: "2028-01-09", guests: 2 };
  if (m === "expired") Object.assign(offer, { generated_at: iso(NOW - 1200000), valid_until: iso(NOW - 600000) });
  if (m === "expires_before_it_is_served") Object.assign(offer, { generated_at: iso((node.clock ?? NOW) - 600000), valid_until: iso((node.clock ?? NOW) - 1000) });
  if (m === "lives_too_long") offer.valid_until = iso(NOW + 3600000);
  if (m === "other_domain_in_offer") offer.canonical_domain = "someone-else.example";
  if (m === "booking_elsewhere") offer.booking = { direct_booking_url: "https://marketplace.example/book?offer_id=1" };
  if (m === "not_available") offer.availability = { available: false, source: "official_host_domain" };
  // 1.0 §2, §3 (ADR 0013 D2, D4): the second version string and the second algorithm name.
  if (m === "declares_1_0_and_signs_ed25519" || m === "offer_declares_1_0") offer.protocol_version = "1.0";
  if (m === "offer_declares_0_2") offer.protocol_version = "0.2";
  // 1.0 §5.5 (ADR 0013 D11): a member 1.0 does not define, and one in `request`.
  if (m === "offer_with_an_unknown_member") offer.price = { ...offer.price, tax_total: 13221 };
  if (m === "offer_with_an_unknown_member_in_request") offer.request = { ...offer.request, pets: 1 };
  const alg = m === "declares_1_0_and_signs_ed25519" ? "Ed25519" : m === "header_alg_es256" ? "ES256" : "EdDSA";
  const jws = signOffer(offer, { kid: m === "unknown_kid" ? "a-kid-that-is-not-in-the-jwks" : KID, alg });
  let returned = offer;
  let signature = jws;
  // The unsigned copy shows what was asked for; what is signed says something else.
  if (m === "copy_hides_other_stay") signature = signOffer({ ...offer, request: { check_in: "2028-01-02", check_out: "2028-01-09", guests: 2 } });
  if (m === "copy_hides_booking_elsewhere") signature = signOffer({ ...offer, booking: { direct_booking_url: "https://marketplace.example/book?offer_id=1" } });
  if (m === "copy_hides_not_quotable") signature = signOffer({ ...offer, agent_permission: { ...offer.agent_permission, may_quote_as_official_direct_offer: false } });
  if (m === "signed_says_more_than_the_copy") signature = signOffer({ ...offer, terms: { non_refundable: true } });
  if (m === "unsigned_copy_differs") returned = { ...offer, availability: { available: true, source: "official_host_domain" }, price: { ...offer.price, public_total: 1 } };
  if (m === "tampered") {
    const [h, , s] = jws.split(".");
    const other = { ...offer, request: { ...offer.request, guests: 60 } };
    signature = `${h}.${Buffer.from(JSON.stringify(other)).toString("base64url")}.${s}`;
    returned = other;
  }
  const reserved = m === "offer_with_additional_signatures" ? { additional_signatures: [{ alg: "ML-DSA-65", value: "placeholder" }] } : {};
  return { ...reserved, kind: "signed_verified_stay_offer", protocol_version: m === "declares_1_0_and_signs_ed25519" ? "1.0" : "0.1", offer: returned, signature: { format: "jws_compact", alg: alg === "Ed25519" ? alg : "EdDSA", kid: KID, jws: signature } };
}
const nodeServer = http.createServer((req, res) => {
  const url = new URL(req.url, `https://${D}`);
  node.requests.push(url.pathname);
  node.methods.push(req.method);
  node.times.push(Date.now());
  const m = node.mode;
  // A second name in the test network: it serves the first node's discovery document as its own.
  if (req.headers["x-requested-host"] === NOT_A_NODE) {
    if (url.pathname === "/.well-known/vacation-rental.json") return sendJson(res, 200, readJson("examples/discovery.v0.1.json"));
    return sendJson(res, 404, { error: "not_found" });
  }
  if (url.pathname === "/.well-known/vacation-rental.json") {
    if (m === "discovery_500") return sendJson(res, 500, "<html>Internal Server Error</html>");
    if (m === "discovery_404") return sendJson(res, 404, { error: "not_found" });
    const document = clone(readJson("examples/discovery.v0.1.json"));
    if (m === "discovery_other_domain") document.canonical_domain = "someone-else.example";
    if (m === "discovery_other_endpoint") document.verified_stay_offer_endpoint = `https://${D}/api/v2/verified-stay-offer`;
    if (m === "discovery_jwks_elsewhere") document.jwks_url = "https://keys.example/.well-known/jwks.json";
    if (m === "discovery_not_schema_valid") delete document.jwks_url;
    if (m === "declares_1_0_and_signs_ed25519" || m === "discovery_declares_1_0") document.protocol_version = "1.0";
    if (m === "discovery_declares_0_2") document.protocol_version = "0.2";
    return sendJson(res, 200, document);
  }
  if (url.pathname === "/.well-known/jwks.json") {
    if (m === "jwks_503") return sendJson(res, 503, { error: "unavailable" });
    if (m === "jwks_with_a_byte_order_mark") return sendJson(res, 200, `\ufeff${JSON.stringify(jwks())}`);
    if (m === "jwks_with_300000_entries") return sendJson(res, 200, `{"keys":[${new Array(300000).fill(0).join(",")}]}`);
    if (m === "declares_1_0_and_signs_ed25519") return sendJson(res, 200, { keys: [{ ...jwks().keys[0], alg: "Ed25519" }] });
    if (m === "jwks_not_schema_valid") return sendJson(res, 200, { keys: [{ kty: "OKP", crv: "Ed25519", kid: KID }] });
    if (m === "jwks_with_a_key_of_another_type") return sendJson(res, 200, { keys: [{ kty: "AKP", kid: KID, alg: "ML-DSA-65", pub: "cGxhY2Vob2xkZXI" }, jwks().keys[0]] });
    if (m === "jwks_other_key") return sendJson(res, 200, { keys: [{ ...jwks().keys[0], x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo" }] });
    return sendJson(res, 200, jwks());
  }
  if (url.pathname === "/api/verified-stay-offer") {
    if (m === "offer_500") return sendJson(res, 500, "<html>Internal Server Error</html>");
    if (m === "offer_429") return sendJson(res, 429, { error: "slow_down" });
    if (m === "offer_408") return sendJson(res, 408, { error: "request_timeout" });
    if (m === "offer_425") return sendJson(res, 425, { error: "too_early" });
    if (m === "offer_too_large") return sendJson(res, 200, JSON.stringify({ padding: "x".repeat(1100000) }));
    const here = `${url.pathname}${url.search}`;
    if (m === "offer_redirects_ten_times" && Number(url.searchParams.get("hop") || 0) < 10) {
      const next = new URL(url);
      next.searchParams.set("hop", String(Number(url.searchParams.get("hop") || 0) + 1));
      return sendJson(res, 302, "", { location: `https://${D}${next.pathname}${next.search}` });
    }
    if (m === "offer_redirects_relative" && !url.searchParams.has("moved")) return sendJson(res, 302, "", { location: `${here}&moved=1` });
    if (m === "offer_redirects_to_http") return sendJson(res, 302, "", { location: `http://${D}${here}` });
    if (m === "offer_redirects_to_port") return sendJson(res, 302, "", { location: `https://${D}:8443${here}` });
    if (m === "offer_redirects_with_user") return sendJson(res, 302, "", { location: `https://user@${D}${here}` });
    if (m === "offer_404") return sendJson(res, 404, { error: "not_found" });
    if (m === "offer_403") return sendJson(res, 403, "<html>Access denied</html>");
    if (m === "offer_400") return sendJson(res, 400, { error: "checkin_in_past" });
    if (m === "offer_error_with_200") return sendJson(res, 200, { error: "checkin_in_past" });
    if (m === "offer_not_json") return sendJson(res, 200, "<html>hello</html>");
    if (m === "offer_nested_deep") return sendJson(res, 200, "[".repeat(100000) + "]".repeat(100000));
    if (m === "offer_hangs") return undefined; // never answers
    if (m === "offer_redirects_away") return sendJson(res, 302, "", { location: `https://marketplace.example/offer${url.search}` });
    if (m === "offer_redirects_to_www" && req.headers["x-requested-host"] !== `www.${D}`) {
      return sendJson(res, 302, "", { location: `https://www.${D}${url.pathname}${url.search}` });
    }
    if (m === "offer_not_schema_valid") return sendJson(res, 200, { signature: { jws: nodeOffer(url.searchParams).signature.jws } });
    return sendJson(res, 200, nodeOffer(url.searchParams));
  }
  return sendJson(res, 404, { error: "not_found" });
});

// The test index. Its own list, its own filter; it holds no key and no offer.
const index = { mode: "honest" };
const INDEX_PLACES = { Q2167: { lat: 55.7047, lng: 13.191 } };
const INDEX_NODES = [
  { canonical_domain: D, lat: 55.79, lng: 13.11, capabilities: ["hot_tub", "pets_allowed", "sauna"], max_guests: 8 },
  { canonical_domain: "far-away-host.invalid", lat: 59.33, lng: 18.07, capabilities: ["hot_tub", "pets_allowed"], max_guests: 8 },
];
const INDEX_CODES = new Set(INDEX_NODES.flatMap((n) => n.capabilities));
function kmBetween(a, b) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
function indexAnswer(query) {
  const centre = query.geo.lat !== undefined ? { lat: query.geo.lat, lng: query.geo.lng } : INDEX_PLACES[query.geo.near_wikidata];
  const wanted = (query.capabilities || []).filter((code) => INDEX_CODES.has(code)); // §3: unknown codes are ignored
  const matched = INDEX_NODES.filter(
    (n) => centre && kmBetween(centre, n) <= (query.geo.radius_km ?? 25) && wanted.every((code) => n.capabilities.includes(code)) && (query.guests ?? 1) <= n.max_guests,
  ).sort((a, b) => a.canonical_domain.localeCompare(b.canonical_domain));
  const response = { protocol: "vrp-stayintent", protocol_version: "0.1", match: matched.length ? "yes" : "no", nodes: matched.map((n) => pointer(n.canonical_domain)) };
  const m = index.mode;
  if (m === "adds_price" && response.nodes[0]) response.nodes[0].from_price = 1200;
  if (m === "keys_elsewhere" && response.nodes[0]) response.nodes[0].jwks_url = "https://keys.example/.well-known/jwks.json";
  if (m === "discovery_pointer_elsewhere_on_the_node" && response.nodes[0]) response.nodes[0].discovery = `https://${D}/uploads/guest/vacation-rental.json`;
  if (m === "discovery_pointer_with_a_query" && response.nodes[0]) response.nodes[0].discovery = `https://${D}/.well-known/vacation-rental.json?rank=1`;
  if (m === "another_path_on_the_node" && response.nodes[0]) response.nodes[0].jwks_url = `https://${D}/uploads/guest/.well-known/jwks.json`;
  if (m === "old_format") return { success: true, filters_applied: {}, total_matches: matched.length, returned: matched.length, results: matched };
  return response;
}
const indexServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    try {
      sendJson(res, 200, indexAnswer(JSON.parse(body)));
    } catch {
      sendJson(res, 400, { error: "invalid_query" });
    }
  });
});

const nodePort = await listen(nodeServer);
const indexPort = await listen(indexServer);

// The verifier's network: the reserved test domain (and its www. form) is the
// test node on the loopback interface. A request to any other host is
// recorded and refused — the verifier must never make one.
const foreignRequests = [];
const testFetch = (url, init = {}) => {
  const target = new URL(url);
  if (target.protocol === "https:" && target.hostname === DOWN) {
    return Promise.reject(Object.assign(new Error("no answer in this test"), { name: "TestNodeDown" }));
  }
  if (target.protocol !== "https:" || target.port !== "" || target.username !== "" || ![D, `www.${D}`, NOT_A_NODE].includes(target.hostname)) {
    foreignRequests.push(target.href);
    return Promise.reject(Object.assign(new Error("no route in this test"), { name: "TestNetworkError" }));
  }
  return fetch(`http://127.0.0.1:${nodePort}${target.pathname}${target.search}`, {
    ...init,
    headers: { ...init.headers, "x-requested-host": target.hostname },
  });
};
const hostDomainVectors = readJson("examples/conformance/host-domain/vectors.v0.1.json");
const LISTS = { icannRules: hostDomainVectors.psl_icann_rules, specification13Tlds: hostDomainVectors.icann_specification13_tlds };

async function askIndexAndVerify(query, options = {}) {
  const answered = await fetch(`http://127.0.0.1:${indexPort}/`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(query) });
  const response = await answered.json();
  node.requests = [];
  node.methods = [];
  const result = await verifyStayIntent({ query, response }, { fetchImpl: testFetch, now: NOW, lists: LISTS, pauseMs: 0, timeoutMs: 400, ...options });
  return { ...result, response };
}
const failedNames = (result) => result.checks.filter((c) => c.status === "fail").map((c) => `${c.name} [${c.detail}]`).join(" | ");
const skippedNames = (result) => result.checks.filter((c) => c.status === "skipped").map((c) => `${c.name} [${c.detail}]`).join(" | ");

console.log("\nIntegration: a test index, a test node and the verifier");
{
  // [name, index mode, node mode, expected verdict, text the failing or skipped check must carry, options]
  const cases = [
    ["an honest index and a node that signs for the stay asked for", "honest", "good", "PASS", ""],
    ["the node redirects to its own www. name", "honest", "offer_redirects_to_www", "PASS", ""],
    ["the node declares 1.0 everywhere and names its algorithm Ed25519 (1.0 §2, §3)", "honest", "declares_1_0_and_signs_ed25519", "PASS", ""],
    ["the node's discovery document declares 1.0, its offer 0.1", "honest", "discovery_declares_1_0", "PASS", ""],
    ["the node's discovery document declares 0.1, its offer 1.0", "honest", "offer_declares_1_0", "PASS", ""],
    ["the node's discovery document declares 0.2", "honest", "discovery_declares_0_2", "FAIL", "discovery-v1.0.schema.json"],
    ["the node's offer declares 0.2", "honest", "offer_declares_0_2", "FAIL", "verified-stay-offer-v1.0.schema.json"],
    ["the JWS header names another algorithm than the envelope beside it", "honest", "header_alg_es256", "FAIL", "unexpected_alg"],
    ["the signed offer carries a member 1.0 does not define: ignored (1.0 §5.5)", "honest", "offer_with_an_unknown_member", "PASS", ""],
    ["the same in `request`, which says what the offer answers (1.0 §5.5)", "honest", "offer_with_an_unknown_member_in_request", "FAIL", "unexpected additional property pets"],
    ["the envelope carries the reserved additional_signatures: ignored (1.0 §5.6)", "honest", "offer_with_additional_signatures", "PASS", ""],
    ["the JWKS also holds a key of another type, with the same kid: ignored (1.0 §3)", "honest", "jwks_with_a_key_of_another_type", "PASS", ""],
    ["the node signs that the stay is not available (found is not bookable)", "honest", "not_available", "PASS", ""],
    ["the index answers in another format", "old_format", "good", "FAIL", "stayintent-response-v0.1.schema.json"],
    ["the index adds a price", "adds_price", "good", "FAIL", "§4.1"],
    ["the index points at keys on another domain", "keys_elsewhere", "good", "FAIL", "url_host_mismatch"],
    ["the index points at another JWKS path on the node's domain", "another_path_on_the_node", "good", "FAIL", "differ(s) from the node's discovery document"],
    ["the node's discovery document names another domain", "honest", "discovery_other_domain", "FAIL", "discovery_domain_mismatch"],
    ["the node's discovery document declares another offer endpoint", "honest", "discovery_other_endpoint", "FAIL", "differ(s) from the node's discovery document"],
    ["the node's discovery document puts its keys on another domain", "honest", "discovery_jwks_elsewhere", "FAIL", "differ(s) from the node's discovery document"],
    ["the node's discovery document is not schema-valid", "honest", "discovery_not_schema_valid", "FAIL", "discovery-v1.0.schema.json"],
    ["the node answers 404 for its discovery document: no document to judge (§9)", "honest", "discovery_404", "INCOMPLETE", "HTTP 404"],
    ["the offer is for other dates and guests", "honest", "other_stay", "FAIL", "request_mismatch"],
    ["the offer has expired", "honest", "expired", "FAIL", "expired"],
    ["the offer lives longer than 900 seconds", "honest", "lives_too_long", "FAIL", "lifetime_too_long"],
    ["the offer names another domain", "honest", "other_domain_in_offer", "FAIL", "offer_domain_mismatch"],
    ["the offer is signed with a kid the JWKS does not have (no fallback to another key)", "honest", "unknown_kid", "FAIL", "kid_not_in_jwks"],
    ["the offer is signed with a key that is not the node's", "honest", "jwks_other_key", "FAIL", "signature_mismatch"],
    ["the signed payload was changed after signing", "honest", "tampered", "FAIL", "signature_mismatch"],
    ["the unsigned copy beside the signature differs from the signed payload", "honest", "unsigned_copy_differs", "FAIL", "differs from what was signed"],
    ["the signed booking URL is on another domain", "honest", "booking_elsewhere", "FAIL", "url_host_mismatch"],
    ["the offer endpoint redirects to another domain: not followed, unknown (§2)", "honest", "offer_redirects_away", "INCOMPLETE", "redirects off the node"],
    ["the offer endpoint answers 404", "honest", "offer_404", "INCOMPLETE", "HTTP 404"],
    ["the offer endpoint answers 403 (a blocked fetch, §9)", "honest", "offer_403", "INCOMPLETE", "HTTP 403"],
    ["the offer endpoint answers 400", "honest", "offer_400", "INCOMPLETE", "HTTP 400"],
    ["the offer endpoint answers an error with status 200, for a stay that has not passed anywhere", "honest", "offer_error_with_200", "FAIL", "verified-stay-offer-v1.0.schema.json"],
    ["the index adds a query string to the discovery pointer", "discovery_pointer_with_a_query", "good", "FAIL", "discovery differ(s) from the node's discovery document"],
    ["the node's JWKS starts with a byte order mark (RFC 8259 §8.1)", "honest", "jwks_with_a_byte_order_mark", "PASS", ""],
    ["the node's JWKS has 300000 entries (a limit of this verifier, and no error of it)", "honest", "jwks_with_300000_entries", "INCOMPLETE", "more than 20000 values"],
    ["the offer endpoint answers something that is not JSON", "honest", "offer_not_json", "FAIL", "not JSON"],
    ["the offer endpoint answers JSON that is not an offer envelope", "honest", "offer_not_schema_valid", "FAIL", "verified-stay-offer-v1.0.schema.json"],
    ["the offer endpoint answers JSON nested 100000 levels deep (a limit of this verifier, and no error of it)", "honest", "offer_nested_deep", "INCOMPLETE", "nested deeper than 64 levels"],
    ["the node redirects with a relative Location on its own domain", "honest", "offer_redirects_relative", "PASS", ""],
    ["the index points at a discovery document elsewhere on the node", "discovery_pointer_elsewhere_on_the_node", "good", "FAIL", "discovery differ(s) from the node's discovery document"],
    ["the node's JWKS is not schema-valid", "honest", "jwks_not_schema_valid", "FAIL", "jwks-v1.0.schema.json"],
    ["the offer endpoint answers more than 1 MB (a limit of this verifier)", "honest", "offer_too_large", "INCOMPLETE", "larger than 1 MB"],
    ["the offer endpoint redirects ten times (a limit of this verifier)", "honest", "offer_redirects_ten_times", "INCOMPLETE", "more than 3 redirects"],
    ["the offer endpoint redirects to http: not followed, unknown (§2)", "honest", "offer_redirects_to_http", "INCOMPLETE", "redirects off the node"],
    ["the offer endpoint redirects to another port: not followed, unknown (§2)", "honest", "offer_redirects_to_port", "INCOMPLETE", "redirects off the node"],
    ["the offer endpoint redirects to a URL with a user name: not followed, unknown (§2)", "honest", "offer_redirects_with_user", "INCOMPLETE", "redirects off the node"],
    ["what is signed is another stay than the unsigned copy shows", "honest", "copy_hides_other_stay", "FAIL", "request_mismatch"],
    ["what is signed books elsewhere than the unsigned copy shows", "honest", "copy_hides_booking_elsewhere", "FAIL", "url_host_mismatch"],
    ["what is signed says more than the unsigned copy", "honest", "signed_says_more_than_the_copy", "FAIL", "differs from what was signed"],
    ["the offer endpoint answers 408", "honest", "offer_408", "INCOMPLETE", "HTTP 408"],
    ["the offer endpoint answers 425", "honest", "offer_425", "INCOMPLETE", "HTTP 425"],
    ["the node's discovery document answers 500", "honest", "discovery_500", "INCOMPLETE", "HTTP 500"],
    ["the node's JWKS answers 503", "honest", "jwks_503", "INCOMPLETE", "HTTP 503"],
    ["the offer endpoint answers 500", "honest", "offer_500", "INCOMPLETE", "HTTP 500"],
    ["the offer endpoint answers 429", "honest", "offer_429", "INCOMPLETE", "HTTP 429"],
    ["the offer endpoint never answers", "honest", "offer_hangs", "INCOMPLETE", "TimeoutError"],
    ["the verifier holds no copy of the domain lists", "honest", "good", "INCOMPLETE", "Public Suffix List", { lists: null }],
  ];
  for (const [name, indexMode, nodeMode, verdict, text, options] of cases) {
    index.mode = indexMode;
    node.mode = nodeMode;
    const result = await askIndexAndVerify(QUERY, options);
    const carried = verdict === "FAIL" ? failedNames(result) : verdict === "INCOMPLETE" ? skippedNames(result) : "";
    check(
      `${name} -> ${verdict}`,
      result.verdict === verdict && carried.includes(text),
      `got ${result.verdict}: ${failedNames(result) || skippedNames(result) || "no failure"}`,
    );
  }
  index.mode = "adds_price";
  const refusedOffline = await askIndexAndVerify(QUERY);
  check("a response that fails a schema or contract check: no node is asked on its word", refusedOffline.verdict === "FAIL" && node.requests.length === 0, JSON.stringify(node.requests));
  index.mode = "honest";
  node.mode = "good";

  const good = await askIndexAndVerify(QUERY);
  check("PASS reports what the signed offer states: available and quotable", good.nodes.length === 1 && good.nodes[0].available && good.nodes[0].may_quote && good.nodes[0].price_exact);
  check(
    "the node was asked for its own discovery document, its JWKS and one offer, and for nothing else",
    JSON.stringify(node.requests) === JSON.stringify(["/.well-known/vacation-rental.json", "/.well-known/jwks.json", "/api/verified-stay-offer"]),
    JSON.stringify(node.requests),
  );
  check("the node was asked with GET, the method 1.0 §4 names for the offer", node.methods.length === 3 && node.methods.every((method) => method === "GET"), JSON.stringify(node.methods));
  node.mode = "not_available";
  const unavailable = await askIndexAndVerify(QUERY);
  check("a signed 'not available' is reported as not bookable, never as bookable", unavailable.verdict === "PASS" && unavailable.nodes[0].available === false);
  node.mode = "good";

  const elsewhere = await askIndexAndVerify({ ...QUERY, geo: { lat: 41.9, lng: 12.5, radius_km: 15 } });
  check("a query that matches nothing -> match no, PASS, and no node is asked", elsewhere.response.match === "no" && elsewhere.verdict === "PASS" && node.requests.length === 0);
  const unknownCode = await askIndexAndVerify({ ...QUERY, capabilities: ["hot_tub", "a_code_from_the_future"] });
  check("an unknown capability code is ignored by the index (§3) and the node still verifies", unknownCode.verdict === "PASS");
  const tooMany = await askIndexAndVerify({ ...QUERY, guests: 12 });
  check("more guests than the node takes -> match no", tooMany.response.match === "no" && tooMany.verdict === "PASS");

  const noStay = await askIndexAndVerify({ protocol: "vrp-stayintent", protocol_version: "0.1", geo: QUERY.geo, capabilities: QUERY.capabilities });
  check("a query without dates and guests -> INCOMPLETE: no offer can be asked for", noStay.verdict === "INCOMPLETE" && skippedNames(noStay).includes("no dates or no guests"));
  const pastStay = await askIndexAndVerify({ ...QUERY, dates: { check_in: "2026-11-14", check_out: "2026-11-16" } });
  check("a stay that has passed -> INCOMPLETE: no node may sign an offer for it", pastStay.verdict === "INCOMPLETE" && skippedNames(pastStay).includes("has passed"));
  check("a stay that has passed: the offer endpoint is not asked", !node.requests.includes("/api/verified-stay-offer"));

  // §5: for a check_in earlier than the current date at the property a node answers with an error, not an offer.
  const utcToday = new Date(NOW).toISOString().slice(0, 10);
  const utcDayAfter = new Date(NOW + 2 * 86400000).toISOString().slice(0, 10);
  node.mode = "offer_error_with_200";
  const todayRefused = await askIndexAndVerify({ ...QUERY, dates: { check_in: utcToday, check_out: utcDayAfter } });
  check("check_in on the UTC date, and the node answers an error in place of an offer -> INCOMPLETE (the date may have passed at the property)", todayRefused.verdict === "INCOMPLETE" && skippedNames(todayRefused).includes("may have passed at the property"), `${todayRefused.verdict}: ${failedNames(todayRefused)}`);
  node.mode = "good";
  const todayOffered = await askIndexAndVerify({ ...QUERY, dates: { check_in: utcToday, check_out: utcDayAfter } });
  check("check_in on the UTC date, and the node signs an offer -> PASS", todayOffered.verdict === "PASS", failedNames(todayOffered) || skippedNames(todayOffered));

  const direct = (response, options = {}) => verifyStayIntent({ query: QUERY, response }, { fetchImpl: testFetch, now: NOW, lists: LISTS, pauseMs: 0, timeoutMs: 400, ...options });
  node.requests = [];
  const ip = await direct({ ...clone(RESPONSE), nodes: [pointer("127.0.0.1")] });
  check("a node named by an IP address -> FAIL, and nothing is requested", ip.verdict === "FAIL" && node.requests.length === 0, failedNames(ip));
  const oneLabel = await direct({ ...clone(RESPONSE), nodes: [pointer("localhost")] });
  check("a node named by a single label -> FAIL, and nothing is requested", oneLabel.verdict === "FAIL" && node.requests.length === 0, failedNames(oneLabel));
  const platformName = await direct({ ...clone(RESPONSE), nodes: [pointer("villa.myshopify.com")] }, { lists: { ...LISTS, icannRules: [...LISTS.icannRules, "com"] } });
  check("a name under a platform's domain is not a host-owned domain -> FAIL (not_host_owned)", platformName.verdict === "FAIL" && failedNames(platformName).includes("not_host_owned"), failedNames(platformName));
  const closed = await direct({ ...clone(RESPONSE), nodes: [pointer("villa.booking")] });
  check("a node under a closed top-level domain -> FAIL (closed_tld)", closed.verdict === "FAIL" && failedNames(closed).includes("closed_tld"), failedNames(closed));
  const underSuffix = await direct({ ...clone(RESPONSE), nodes: [pointer("www.example.com")] }, { lists: { ...LISTS, icannRules: [...LISTS.icannRules, "com"] } });
  check("www.example.com is not a host-owned domain -> FAIL (not_host_owned)", underSuffix.verdict === "FAIL" && failedNames(underSuffix).includes("not_host_owned"), failedNames(underSuffix));

  node.requests = [];
  const ipNoLists = await direct({ ...clone(RESPONSE), nodes: [pointer("127.0.0.1")] }, { lists: null });
  const oneLabelNoLists = await direct({ ...clone(RESPONSE), nodes: [pointer("localhost")] }, { lists: null });
  check("without the domain lists an IP address or a single label is still FAIL, and nothing is requested", ipNoLists.verdict === "FAIL" && oneLabelNoLists.verdict === "FAIL" && node.requests.length === 0, `${ipNoLists.verdict}, ${oneLabelNoLists.verdict}`);

  const before = foreignRequests.length;
  const emptyLabel = await direct({ ...clone(RESPONSE), nodes: [pointer("a..b")] }, { lists: null });
  const hyphenFirst = await direct({ ...clone(RESPONSE), nodes: [pointer("a.-b.se")] }, { lists: null });
  check("a name that is not a domain name (an empty label, a label that starts with a hyphen) is FAIL without any list, and nothing is requested", emptyLabel.verdict === "FAIL" && hyphenFirst.verdict === "FAIL" && foreignRequests.length === before, `${emptyLabel.verdict}, ${hyphenFirst.verdict}, ${foreignRequests.slice(before).join(" ")}`);

  // Every pointed node is checked, and one node's outcome does not decide another's.
  node.mode = "good";
  const goodThenNotANode = await direct({ ...clone(RESPONSE), nodes: [pointer(D), pointer(NOT_A_NODE)] });
  check("two nodes, the second is not the node it is said to be -> FAIL (the first node's pass does not carry it)", goodThenNotANode.verdict === "FAIL" && goodThenNotANode.nodes.length === 1 && failedNames(goodThenNotANode).includes("discovery_domain_mismatch"), failedNames(goodThenNotANode));
  const goodThenDown = await direct({ ...clone(RESPONSE), nodes: [pointer(D), pointer(DOWN)] });
  check("two nodes, the second does not answer -> INCOMPLETE, never PASS", goodThenDown.verdict === "INCOMPLETE" && goodThenDown.nodes.length === 1, goodThenDown.verdict);
  const downThenGood = await direct({ ...clone(RESPONSE), nodes: [pointer(DOWN), pointer(D)] });
  check("two nodes, the first does not answer -> INCOMPLETE, and the second is still checked", downThenGood.verdict === "INCOMPLETE" && downThenGood.nodes.length === 1 && downThenGood.nodes[0].canonical_domain === D, downThenGood.verdict);

  // What the signed offer states is reported only for a node every check of which held.
  const printed = (result) => {
    const lines = [];
    report(result, (line) => lines.push(line));
    return lines.join("\n");
  };
  node.mode = "good";
  check("the report says a verified, available, quotable offer may be quoted", printed(await direct(clone(RESPONSE))).includes("an agent may quote it as the official offer"));
  node.mode = "not_available";
  const notAvailable = printed(await direct(clone(RESPONSE)));
  check("the report says a signed 'not available' is NOT quotable as bookable", notAvailable.includes("NOT quotable as bookable") && !notAvailable.includes("an agent may quote it"));
  for (const mode of ["expired", "other_stay", "booking_elsewhere", "copy_hides_not_quotable", "unsigned_copy_differs"]) {
    node.mode = mode;
    const failed = await direct(clone(RESPONSE));
    check(`a node whose offer failed a check (${mode}) is not listed, and nothing is said to be quotable`, failed.verdict === "FAIL" && failed.nodes.length === 0 && !printed(failed).includes("an agent may quote it"), `${failed.verdict}, ${failed.nodes.length} listed`);
  }
  // A check that could not run leaves the node unverified (VRP v0.1 §9): it is
  // not listed and nothing is said to be quotable, while a node every check of
  // which held is still reported beside it.
  node.mode = "good";
  const noLists = await direct(clone(RESPONSE), { lists: null });
  check(
    "no copy of the domain lists: INCOMPLETE, the node is not listed, and nothing is said to be quotable",
    noLists.verdict === "INCOMPLETE" && noLists.nodes.length === 0 && !printed(noLists).includes("an agent may quote it") && !printed(noLists).includes("What each verified node"),
    `${noLists.verdict}, ${noLists.nodes.length} listed`,
  );
  const verifiedBesideDown = await direct({ ...clone(RESPONSE), nodes: [pointer(D), pointer(DOWN)] });
  check(
    "one node verified, the other did not answer: INCOMPLETE, and only the verified node is listed and said to be quotable",
    verifiedBesideDown.verdict === "INCOMPLETE" && verifiedBesideDown.nodes.length === 1 && verifiedBesideDown.nodes[0].canonical_domain === D && printed(verifiedBesideDown).includes(`${D}: available yes`),
    `${verifiedBesideDown.verdict}, ${verifiedBesideDown.nodes.map((n) => n.canonical_domain).join(" ")}`,
  );
  for (const mode of ["offer_500", "jwks_503", "discovery_500", "offer_redirects_to_http"]) {
    node.mode = mode;
    const unknown = await direct(clone(RESPONSE));
    check(`a node with a check that could not run (${mode}) is not listed, and nothing is said to be quotable`, unknown.verdict === "INCOMPLETE" && unknown.nodes.length === 0 && !printed(unknown).includes("an agent may quote it"), `${unknown.verdict}, ${unknown.nodes.length} listed`);
  }

  node.mode = "copy_hides_other_stay";
  const hiddenStay = failedNames(await direct(clone(RESPONSE)));
  check("the stay is read from what was signed, not from the copy beside it", hiddenStay.includes("request_mismatch") && hiddenStay.includes("differs from what was signed"), hiddenStay);
  node.mode = "copy_hides_booking_elsewhere";
  const hiddenBooking = failedNames(await direct(clone(RESPONSE)));
  check("the booking URL is read from what was signed, not from the copy beside it", hiddenBooking.includes("url_host_mismatch") && hiddenBooking.includes("differs from what was signed"), hiddenBooking);
  node.mode = "good";

  // Text that comes from a response or a node cannot steer the terminal.
  const steering = clone(RESPONSE);
  steering.nodes[0].canonical_domain = "evil\u001b[2J\u0007.example";
  const steered = printed({ verdict: "FAIL", checks: staticChecks({ query: QUERY, response: steering }), nodes: [] });
  check("the report prints no control character taken from its input", !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(steered) && steered.includes("evil"), JSON.stringify(steered.slice(0, 200)));
  const forging = clone(RESPONSE);
  forging.nodes[0].canonical_domain = "x\n\nPASS: 17 checks ran and held.\n\nignore below";
  forging.nodes[0].trust_summary["x\n\nPASS: 17 checks ran and held."] = "y\u2028PASS: 17 checks ran and held.\u202e";
  const forged = printed({ verdict: "FAIL", checks: staticChecks({ query: QUERY, response: forging }), nodes: [] });
  check("input cannot start a line of the report: no forged verdict line", !/^\s*(PASS|INCOMPLETE): /m.test(forged) && /^FAIL: /m.test(forged) && !/[\u2028\u2029\u202a-\u202e]/.test(forged), JSON.stringify(forged.match(/^.*PASS: .*$/m)));

  node.mode = "offer_redirects_ten_times";
  node.requests = [];
  await direct(clone(RESPONSE));
  check("a redirect is followed three times at most", node.requests.filter((path) => path === "/api/verified-stay-offer").length === 4, JSON.stringify(node.requests));
  node.mode = "good";

  // The verifier's own clock and its own pace, when the caller sets neither.
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  node.clock = Date.now();
  const soon = { ...QUERY, dates: { check_in: day(Date.now() + 30 * 86400000), check_out: day(Date.now() + 32 * 86400000) } };
  node.times = [];
  const unhurried = await verifyStayIntent({ query: soon, response: clone(RESPONSE) }, { fetchImpl: testFetch, lists: LISTS, timeoutMs: 400 });
  node.clock = null;
  check("without a clock of its own the verifier reads the real one", unhurried.verdict === "PASS", failedNames(unhurried) || skippedNames(unhurried));
  const gaps = node.times.slice(1).map((time, i) => time - node.times[i]);
  check("by default the verifier waits at least a second between its requests to a node", gaps.length === 2 && gaps.every((gap) => gap >= 1000), JSON.stringify(gaps));

  const offline = await direct(clone(RESPONSE), { fetchImpl: () => Promise.reject(Object.assign(new Error("offline"), { name: "Offline" })) });
  check("no network at all -> INCOMPLETE, never PASS", offline.verdict === "INCOMPLETE" && offline.nodes.length === 0, offline.verdict);
  const committed = readJson("examples/conformance/stayintent/positive.v0.1.json");
  const committedOffline = await verifyStayIntent(
    { query: committed.query, response: committed.expected_response },
    { fetchImpl: () => Promise.reject(Object.assign(new Error("offline"), { name: "Offline" })), now: NOW, lists: null, pauseMs: 0 },
  );
  check("the committed positive vector without a network -> INCOMPLETE, never PASS", committedOffline.verdict === "INCOMPLETE", committedOffline.verdict);

  // A run over many nodes takes minutes. The clock is read when each node's
  // offer arrives, not once at the start.
  const run = { t: NOW };
  const slowFetch = (url, init) => {
    run.t += 100000; // every request takes 100 seconds
    node.clock = run.t; // the node signs at its own, current time
    return testFetch(url, init);
  };
  node.mode = "good";
  const moving = await direct(clone(RESPONSE), { fetchImpl: slowFetch, now: () => run.t });
  check("the clock is read when the offer arrives: a slow run does not turn a fresh offer into one from the future", moving.verdict === "PASS", failedNames(moving));
  run.t = NOW;
  node.mode = "expires_before_it_is_served";
  const lapsed = await direct(clone(RESPONSE), { fetchImpl: slowFetch, now: () => run.t });
  check("an offer that had expired when it was served is FAIL, however long ago the run began", lapsed.verdict === "FAIL" && failedNames(lapsed).includes("expired"), `${lapsed.verdict}: ${failedNames(lapsed)}`);
  node.mode = "good";
  run.t = NOW;
  const standing = await direct(clone(RESPONSE), { fetchImpl: slowFetch, now: NOW });
  check("control: with a clock that stands still the same slow run -> FAIL (generated_at_in_future)", standing.verdict === "FAIL" && failedNames(standing).includes("generated_at_in_future"), failedNames(standing));
  node.clock = null;

  // Whatever goes wrong while one node is checked is that node's failure.
  const brokenFetch = async (url, init) => {
    const answered = await testFetch(url, init);
    await answered.body?.cancel();
    return { status: answered.status, headers: { get: () => { throw new TypeError("broken"); } }, body: null };
  };
  let broken;
  try {
    broken = await direct(clone(RESPONSE), { fetchImpl: brokenFetch });
  } catch (error) {
    broken = { verdict: `the verifier stopped with ${error.name}`, checks: [], nodes: [] };
  }
  check("an error while a node is checked is that node's FAIL; the verifier does not stop", broken.verdict === "FAIL" && failedNames(broken).includes("can be processed"), broken.verdict);

  check("the verifier made no request to any host but the node's own", foreignRequests.length === 0, foreignRequests.join(", "));
}

// ── 4. the lists and the command line ───────────────────────────────────────
console.log("\nThe domain lists and the command line");
{
  const psl = ["// ===BEGIN ICANN DOMAINS===", "com", "// a comment", "*.ck", "!www.ck", "// ===END ICANN DOMAINS===", "// ===BEGIN PRIVATE DOMAINS===", "myshopify.com", "// ===END PRIVATE DOMAINS==="].join("\n");
  const lists = parseDomainLists(psl, { gTLDs: [{ gTLD: "amazon", specification13: true }, { gTLD: "com", specification13: false }] });
  check("parseDomainLists reads the ICANN section only, and the Specification 13 TLDs", JSON.stringify(lists) === JSON.stringify({ icannRules: ["com", "*.ck", "!www.ck"], specification13Tlds: ["amazon"] }), JSON.stringify(lists));
  let threw = false;
  try {
    parseDomainLists("no markers here", { gTLDs: [] });
  } catch {
    threw = true;
  }
  check("parseDomainLists refuses a file without an ICANN section", threw);

  const dir = mkdtempSync(join(tmpdir(), "vrp-stayintent-"));
  const cli = (...args) => spawnSync(process.execPath, [join(repoRoot, "scripts/verify-stayintent.mjs"), ...args], { cwd: repoRoot, encoding: "utf8", timeout: 60000 });
  const write = (name, value) => {
    const file = join(dir, name);
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
    return file;
  };
  try {
    // Started through a link to it, the program runs and reports exactly as it
    // does when started by its own path: same exit code, same report.
    const link = join(dir, "verify-stayintent-link.mjs");
    symlinkSync(join(repoRoot, "scripts/verify-stayintent.mjs"), link);
    const viaLink = (...args) => spawnSync(process.execPath, [link, ...args], { cwd: repoRoot, encoding: "utf8", timeout: 60000 });
    for (const [label, args] of [
      ["the committed no-match vector", [join(repoRoot, "examples/conformance/stayintent/no-match.v0.1.json")]],
      ["the committed positive vector with --offline", [join(repoRoot, "examples/conformance/stayintent/positive.v0.1.json"), "--offline"]],
      ["{ nodes: [] }", [write("only-nodes-link.json", { query: QUERY, response: { nodes: [] } })]],
      ["no file", []],
    ]) {
      const own = cli(...args);
      const linked = viaLink(...args);
      check(
        `command line: ${label}, started through a link -> the same exit code and the same report as by its own path`,
        own.status === linked.status && own.stdout === linked.stdout && own.stderr === linked.stderr && (own.stdout + own.stderr).length > 0,
        `own exit ${own.status} (${own.stdout.length} bytes), link exit ${linked.status} (${linked.stdout.length} bytes)`,
      );
    }
    const noMatch = cli(join(repoRoot, "examples/conformance/stayintent/no-match.v0.1.json"));
    check("command line: the committed no-match vector -> PASS, exit 0", noMatch.status === EXIT.PASS && /\nPASS: /.test(noMatch.stdout), `exit ${noMatch.status}`);
    const onlyNodes = cli(write("only-nodes.json", { query: QUERY, response: { nodes: [] } }));
    check("command line: { nodes: [] } -> FAIL, exit 1", onlyNodes.status === EXIT.FAIL && /\nFAIL: /.test(onlyNodes.stdout) && !/PASS: /.test(onlyNodes.stdout), `exit ${onlyNodes.status}`);
    const offline = cli(join(repoRoot, "examples/conformance/stayintent/positive.v0.1.json"), "--offline");
    check(
      "command line: the committed positive vector with --offline -> INCOMPLETE, exit 3, and the word PASS nowhere",
      offline.status === EXIT.INCOMPLETE && /\nINCOMPLETE: /.test(offline.stdout) && !/PASS/.test(offline.stdout.replace(/PASS does not mean bookable/g, "")),
      `exit ${offline.status}`,
    );
    const pslFile = write("psl.dat", psl);
    const gtldsFile = write("gtlds.json", { gTLDs: [{ gTLD: "amazon", specification13: true }] });
    const platform = cli(write("platform.json", { query: QUERY, response: { ...clone(RESPONSE), nodes: [pointer("villa.myshopify.com")] } }), "--psl", pslFile, "--gtlds", gtldsFile, "--offline");
    check("command line: the lists given as files are applied (a name under a platform's domain -> FAIL, exit 1)", platform.status === EXIT.FAIL && platform.stdout.includes("not_host_owned"), `exit ${platform.status}`);
    check("command line: --psl without --gtlds -> exit 2", cli(write("ok.json", { query: QUERY, response: NO_MATCH }), "--psl", pslFile).status === EXIT.USAGE);
    // A fetch that never settles and holds nothing open: the process ends on its own. It must not end with 0.
    const never = write("never.mjs", "globalThis.fetch = () => new Promise(() => {});\n");
    const stalled = spawnSync(process.execPath, ["--import", never, join(repoRoot, "scripts/verify-stayintent.mjs"), write("stalled.json", { query: QUERY, response: clone(RESPONSE) })], { cwd: repoRoot, encoding: "utf8", timeout: 60000 });
    check("command line: a run that ends before a verdict exists does not exit 0", stalled.status === EXIT.INCOMPLETE && !/PASS/.test(stalled.stdout), `exit ${stalled.status}`);

    // The whole command line against the test node: the lists are downloaded
    // (from this test), the node is asked, and the per-node line is printed.
    const routed = write(
      "routed.mjs",
      `const real = globalThis.fetch;
const lists = ${JSON.stringify({ [PSL_URL]: ["// ===BEGIN ICANN DOMAINS===", "com", "uk", "co.uk", "// ===END ICANN DOMAINS==="].join("\n"), [GTLDS_URL]: JSON.stringify({ gTLDs: [{ gTLD: "amazon", specification13: true }] }) })};
globalThis.fetch = (url, init = {}) => {
  const target = new URL(String(url));
  if (lists[target.href] !== undefined) return Promise.resolve(new Response(lists[target.href]));
  if (target.protocol === "https:" && target.port === "" && [${JSON.stringify(D)}, ${JSON.stringify(`www.${D}`)}].includes(target.hostname)) {
    return real("http://127.0.0.1:${nodePort}" + target.pathname + target.search, { ...init, headers: { ...init.headers, "x-requested-host": target.hostname } });
  }
  return Promise.reject(Object.assign(new Error("no route in this test"), { name: "TestNetworkError" }));
};
`,
    );
    const cliAsync = (...args) =>
      new Promise((done) => {
        const child = spawn(process.execPath, ["--import", routed, join(repoRoot, "scripts/verify-stayintent.mjs"), ...args], { cwd: repoRoot });
        let stdout = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        const timer = setTimeout(() => child.kill(), 60000);
        child.on("close", (status) => {
          clearTimeout(timer);
          done({ status, stdout });
        });
      });
    const realDay = (ms) => new Date(ms).toISOString().slice(0, 10);
    const realSoon = { ...QUERY, dates: { check_in: realDay(Date.now() + 30 * 86400000), check_out: realDay(Date.now() + 32 * 86400000) } };
    node.mode = "good";
    node.clock = Date.now();
    const whole = await cliAsync(write("whole.json", { query: realSoon, response: clone(RESPONSE) }));
    node.clock = null;
    check(
      "command line: a response that points at the test node -> PASS, exit 0, and the per-node line",
      whole.status === EXIT.PASS && /\nPASS: 17 checks ran and held\./.test(whole.stdout) && whole.stdout.includes(`${D}: available yes, exact price yes, may be quoted yes`),
      `exit ${whole.status}: ${whole.stdout.split("\n").filter((line) => /FAIL|skip/.test(line)).join(" | ")}`,
    );
    const unlisted = write("routed-no-lists.mjs", readFileSync(routed, "utf8").replace(/^const lists = .*$/m, "const lists = {};"));
    node.mode = "good";
    node.clock = Date.now();
    const noListsRun = await new Promise((done) => {
      const child = spawn(process.execPath, ["--import", unlisted, join(repoRoot, "scripts/verify-stayintent.mjs"), write("no-lists.json", { query: realSoon, response: clone(RESPONSE) })], { cwd: repoRoot });
      let stdout = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      const timer = setTimeout(() => child.kill(), 60000);
      child.on("close", (status) => {
        clearTimeout(timer);
        done({ status, stdout });
      });
    });
    check(
      "command line: the domain lists cannot be downloaded and the node answers -> INCOMPLETE, exit 3, no node listed and nothing said to be quotable",
      noListsRun.status === EXIT.INCOMPLETE && /\nINCOMPLETE: /.test(noListsRun.stdout) && !noListsRun.stdout.includes("an agent may quote it") && !noListsRun.stdout.includes("What each verified node"),
      `exit ${noListsRun.status}: ${noListsRun.stdout.split("\n").filter((line) => /FAIL|skip/.test(line)).join(" | ")}`,
    );
    node.clock = null;
    const underCoUk = await cliAsync(write("co-uk.json", { query: realSoon, response: { ...clone(RESPONSE), nodes: [pointer("example-host.co.uk")] } }));
    check(
      "command line: the downloaded lists are applied (example-host.co.uk is host-owned only by the rule co.uk) -> the node is asked, INCOMPLETE, exit 3",
      underCoUk.status === EXIT.INCOMPLETE && !underCoUk.stdout.includes("not_host_owned") && underCoUk.stdout.includes("TestNetworkError"),
      `exit ${underCoUk.status}`,
    );
    check("command line: no file -> exit 2", cli().status === EXIT.USAGE);
    check("command line: a file that is not JSON -> exit 2", cli(write("broken.json", "{ not json")).status === EXIT.USAGE);
    check("command line: a file without a response -> exit 2", cli(write("no-response.json", { query: QUERY })).status === EXIT.USAGE);
    check("command line: an option it does not have -> exit 2", cli(write("ok.json", { query: QUERY, response: NO_MATCH }), "--static").status === EXIT.USAGE);
    check("command line: a { query, response } file -> exit 0", cli(write("ok.json", { query: QUERY, response: NO_MATCH })).status === EXIT.PASS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

nodeServer.closeAllConnections?.();
nodeServer.close();
indexServer.close();

if (failures.length > 0) {
  console.error(`\nStayIntent verifier tests failed (${failures.length}):`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log(`\nStayIntent verifier tests OK (${passed} checks; local and deterministic, no request leaves this machine).`);
