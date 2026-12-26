#!/usr/bin/env node
/**
 * VRP StayIntent Discovery — reference verifier.
 *
 * Checks one StayIntent query and the response an index gave to it
 * (spec/stayintent-discovery-v0.1.md). The response is a set of
 * NON-AUTHORITATIVE pointers; authority lives at each node. Three layers:
 *
 *   1. Schema. The query and the response are valid under
 *      schemas/stayintent-query-v0.1.schema.json and
 *      schemas/stayintent-response-v0.1.schema.json.
 *   2. Contract. What the profile's text requires and the schemas do not say:
 *      `match` and `nodes` agree (§4, §5, §8), no monetary value (§4.1), no
 *      ranking signal and no number in `trust_summary` (§4.2, §4.3), and every
 *      pointer is a node URL of the node it names (VRP v0.1 §2).
 *   3. Authority, per pointed node, over the network: the node's own
 *      discovery document, its JWKS and its signed offer for the dates and
 *      guests asked for, checked by VRP v0.1 §2, §5, §5.1, §6 and §7. The
 *      rules are the ones the other verifiers in this repository apply
 *      (conformance.mjs, verify-host-domain.mjs, verify-offer-rules.mjs).
 *      A node may declare "1.0" or "0.1" and sign with either algorithm name
 *      (spec/v1.0.md §2, §3; ADR 0013 D2, D4), so the three Core schemas are
 *      read in their 1.0 edition, which every v0.1 document meets as well.
 *
 * Verdicts:
 *   PASS        every required check ran and held                     exit 0
 *   FAIL        a check ran and did not hold: the verifier holds a    exit 1
 *               document — the response, or one a node served — that
 *               breaks a rule
 *   INCOMPLETE  no check failed, but a required check could not run   exit 3
 *               (no network, a node that gave no document to judge:
 *               no answer, an HTTP status other than 2xx, a redirect
 *               off the node; no copy of the domain lists; a stay
 *               that has passed; a limit of this verifier). Nothing
 *               is affirmed: unknown is not false (VRP v0.1 §2, §9).
 *   usage, or input that cannot be read                               exit 2
 * A check that did not run never counts as passed. The exit code is the
 * verdict; the last line of the report repeats it.
 *
 * PASS says: the response is well-formed, and every pointed node answered
 * from its own domain with an offer it signed for the stay asked for. PASS
 * does NOT say that a node is bookable (§5.4: found is not bookable — the
 * per-node lines say what the signed offer states), that the nodes meet the
 * query's place and capabilities, or that the index returned every node that
 * matches. The profile gives a verifier nothing to check those against.
 *
 * Usage:
 *   node scripts/verify-stayintent.mjs <file.json> [--psl <file> --gtlds <file>] [--offline]
 *
 * <file.json> holds { "query": …, "response": … }: the query sent to an index
 * and the response it gave. A conformance vector with "expected_response" in
 * place of "response" is read the same way.
 *
 * Requests go only to https URLs on the domains the response names (and their
 * `www.` form), and, unless --psl and --gtlds give local copies, to the two
 * lists VRP v0.1 §2 names: the Public Suffix List and ICANN's gTLD list.
 * With --offline no request is made at all: layers 1 and 2 run, every check
 * of layer 3 is reported as not run, and a response that points at a node
 * can therefore be FAIL or INCOMPLETE, never PASS.
 */

import { readFileSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deepEqual, validateWithSchema } from "./lib/json-schema.mjs";
import { checkHostOwned, checkNodeUrl, checkOfferBinding, checkRedirects, registrableDomain } from "./verify-host-domain.mjs";
import { checkOfferRules, parseDate } from "./verify-offer-rules.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const readSchema = (name) => JSON.parse(readFileSync(join(repoRoot, "schemas", name), "utf8"));

export const PSL_URL = "https://publicsuffix.org/list/public_suffix_list.dat";
export const GTLDS_URL = "https://www.icann.org/resources/registries/gtlds/v2/gtlds.json";
export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, USAGE: 2, INCOMPLETE: 3 });

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;
// A limit of this verifier, not of the profile: the profile's own documents
// nest fewer than ten levels. Input decides its own depth, the call stack
// must not.
const MAX_DEPTH = 64;
// What one node may make this verifier hold and walk: a discovery document, a
// JWKS or an offer has a few hundred values at most.
const MAX_VALUES = 20000;
const DAY_MS = 86400000;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Why `value` is more than this verifier walks — nested deeper than `depth`
 * levels, or more than `values` values — or null. Iterative, so that no input
 * can exhaust the call stack.
 */
function beyondLimits(value, { depth = MAX_DEPTH, values = Infinity } = {}) {
  const pending = [[value, 1]];
  let seen = 0;
  while (pending.length > 0) {
    const [current, level] = pending.pop();
    seen += 1;
    if (seen > values) return `more than ${values} values`;
    if (current === null || typeof current !== "object") continue;
    if (level > depth) return `nested deeper than ${depth} levels`;
    for (const member of Array.isArray(current) ? current : Object.values(current)) pending.push([member, level + 1]);
  }
  return null;
}

// Text that came from a response or from a node, made safe to print on one
// line: no control character, no line or paragraph separator, no character
// that reorders or hides text. Input can then never start a line of its own.
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
const clean = (text) => String(text).replace(UNPRINTABLE, "?");

// ── check records ───────────────────────────────────────────────────────────
// { layer, subject, name, status: "pass" | "fail" | "skipped", detail }

function recorder(checks, layer, subject) {
  const add = (status) => (name, detail = "") => {
    checks.push({ layer, subject, name, status, detail });
    return status === "pass";
  };
  return { pass: add("pass"), fail: add("fail"), skip: add("skipped") };
}

/** PASS only when every check ran and held; a check that did not run makes it INCOMPLETE. */
export function verdictOf(checks) {
  if (checks.some((c) => c.status === "fail")) return "FAIL";
  if (checks.some((c) => c.status === "skipped")) return "INCOMPLETE";
  return checks.length > 0 ? "PASS" : "INCOMPLETE";
}

// ── layer 1 and 2: the query and the response, offline ──────────────────────

// §4.1: keys that name money. §4.2, §4.3: keys that name a rank. A key name is
// free only inside `trust_summary`; the schema fixes every other key. These
// two lists, and the two patterns for text, are heuristics: they cannot be complete. The rules
// that do not depend on wording are the schema (no key outside the profile's
// own) and the type rules below (no number, no non-string in `trust_summary`).
const MONEY_KEY = /price|total|amount|cost|fee|currency/i;
const RANK_KEY = /score|rank|confidence|rating/i;
const MONEY_WORDS = ["nightly", "discount", "deposit", "cheap", "cheapest", "tariff"];
const RANK_WORDS = ["top", "best", "recommended", "featured", "preferred", "popular", "sponsored", "premium", "stars", "tier", "priority"];
const CODES = "(?:SEK|EUR|USD|GBP|NOK|DKK|CHF|PLN|kr)";
const SIGNS = "[$€£¥₹]";
const MONEY_IN_TEXT = new RegExp(`${SIGNS}\\s?\\d|\\d\\s?${SIGNS}|(?<![a-z])${CODES}\\s?\\d|\\d\\s?${CODES}(?![a-z])|(?<![a-z])price\\s?[:=#-]?\\s?\\d`, "i");
// A rank said in text: one of these words beside a number ("rank:1", "score=0.97", "top 10", "4.8 stars").
const RANK_IN_TEXT = /(?<![a-z])(?:rank(?:ed|ing)?|score|rating|position|top)\s?[:=#-]?\s?\d|\d\s?stars?(?![a-z])/i;
// The pointers are pinned to the node's own domain and endpoints below; they are not free text.
const NOT_FREE_TEXT = ["canonical_domain", ...["discovery", "jwks_url", "verified_stay_offer_endpoint"]];

const wordsOf = (key) => key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const namesMoney = (key) => MONEY_KEY.test(key) || wordsOf(key).some((w) => MONEY_WORDS.includes(w));
const namesRank = (key) => RANK_KEY.test(key) || wordsOf(key).some((w) => RANK_WORDS.includes(w));

/** Every place in `value` (keys and strings, at any depth) that carries money or a rank. */
function scanResponse(value, path, found) {
  if (typeof value === "string") {
    if (MONEY_IN_TEXT.test(value)) found.money.push(`${path} (an amount in text)`);
    if (RANK_IN_TEXT.test(value)) found.rank.push(`${path} (a rank beside a number in text)`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanResponse(item, `${path}[${index}]`, found));
    return;
  }
  if (!isObject(value)) return;
  for (const [key, member] of Object.entries(value)) {
    const at = path ? `${path}.${key}` : key;
    if (namesMoney(key)) found.money.push(at);
    if (namesRank(key)) found.rank.push(at);
    if (typeof member === "string" && NOT_FREE_TEXT.includes(key) && /^nodes\[\d+\]$/.test(path)) continue;
    scanResponse(member, at, found);
  }
}

/** §4.3: `trust_summary` holds booleans and lists of references, and no number at any depth. */
function trustSummaryFaults(summary, path) {
  const faults = [];
  const numbers = (value, at) => {
    if (typeof value === "number") faults.push(`${at} is a number`);
    else if (Array.isArray(value)) value.forEach((item, index) => numbers(item, `${at}[${index}]`));
    else if (isObject(value)) for (const [key, member] of Object.entries(value)) numbers(member, `${at}.${key}`);
  };
  if (!isObject(summary)) return [`${path} is not an object`];
  for (const [key, value] of Object.entries(summary)) {
    const at = `${path}.${key}`;
    if (typeof value === "boolean") continue;
    if (!Array.isArray(value)) {
      faults.push(`${at} is neither a boolean nor a list of references`);
      numbers(value, at);
      continue;
    }
    value.forEach((item, index) => {
      if (typeof item !== "string") faults.push(`${at}[${index}] is not a reference (a string)`);
      numbers(item, `${at}[${index}]`);
    });
  }
  return faults;
}

const POINTERS = ["jwks_url", "verified_stay_offer_endpoint", "discovery"];

/** What is wrong with the node's pointers as node URLs of its own domain (VRP v0.1 §2); empty when nothing is. */
function pointerFaults(node) {
  const faults = [];
  if (!isObject(node) || typeof node.canonical_domain !== "string") return ["the node names no canonical_domain"];
  for (const field of POINTERS) {
    if (!(field in node)) continue;
    const reason = typeof node[field] === "string" ? checkNodeUrl(node[field], node.canonical_domain) : "url_invalid";
    if (reason) faults.push(`${field}: ${reason}`);
  }
  return faults;
}

/**
 * Layers 1 and 2: everything that can be said about a query and a response
 * without the network. Returns the check records.
 */
export function staticChecks({ query, response }) {
  const checks = [];
  const querySchema = recorder(checks, "schema", "query");
  const queryContract = recorder(checks, "contract", "query");
  const schema = recorder(checks, "schema", "response");
  const contract = recorder(checks, "contract", "response");

  const tooDeep = [["query", query, querySchema], ["response", response, schema]].filter(([, value]) => beyondLimits(value) !== null);
  if (tooDeep.length > 0) {
    for (const [subject, , record] of tooDeep) {
      record.fail(`the ${subject} nests at most ${MAX_DEPTH} levels deep (a limit of this verifier)`, "nested too deep to be a StayIntent document: the schemas nest no deeper than a list in trust_summary, and a list inside a list is not a list of references (§4.3); nothing else was checked");
    }
    return checks;
  }

  const queryErrors = validateWithSchema(readSchema("stayintent-query-v0.1.schema.json"), query);
  (queryErrors.length === 0 ? querySchema.pass : querySchema.fail)(
    "the query is valid under stayintent-query-v0.1.schema.json",
    queryErrors.slice(0, 5).join("; "),
  );
  if (isObject(query) && isObject(query.dates)) {
    const checkIn = parseDate(query.dates.check_in);
    const checkOut = parseDate(query.dates.check_out);
    const datesHold = !Number.isNaN(checkIn) && !Number.isNaN(checkOut) && checkOut > checkIn;
    (datesHold ? queryContract.pass : queryContract.fail)(
      "the query's dates exist and check_out is later than check_in (VRP v0.1 §5: no node may sign an offer for other dates)",
      datesHold ? "" : `check_in ${JSON.stringify(query.dates.check_in)}, check_out ${JSON.stringify(query.dates.check_out)}`,
    );
  }

  const responseErrors = validateWithSchema(readSchema("stayintent-response-v0.1.schema.json"), response);
  (responseErrors.length === 0 ? schema.pass : schema.fail)(
    "the response is valid under stayintent-response-v0.1.schema.json",
    responseErrors.slice(0, 5).join("; "),
  );

  const nodes = isObject(response) && Array.isArray(response.nodes) ? response.nodes : null;
  if (isObject(response) && response.match === "no") {
    (nodes !== null && nodes.length === 0 ? contract.pass : contract.fail)(
      'match is "no" and the response points at no node (§8)',
      nodes === null ? "nodes is not a list" : `${nodes.length} node(s) listed`,
    );
  } else if (isObject(response) && response.match === "yes") {
    (nodes !== null && nodes.length > 0 ? contract.pass : contract.fail)(
      'match is "yes" and the response points at at least one node (§5: a match is a pointer to a node)',
      "no node is listed, so there is nothing a verifier could check",
    );
  }

  const found = { money: [], rank: [] };
  scanResponse(response, "", found);
  (found.money.length === 0 ? contract.pass : contract.fail)(
    "the response carries no price and no monetary value (§4.1)",
    found.money.join(", "),
  );
  (found.rank.length === 0 ? contract.pass : contract.fail)(
    "the response carries no rank, score or confidence (§4.2, §4.3)",
    found.rank.join(", "),
  );

  (nodes || []).forEach((node, index) => {
    const label = isObject(node) && typeof node.canonical_domain === "string" ? node.canonical_domain : `nodes[${index}]`;
    const perNode = recorder(checks, "contract", `node ${label}`);
    if (isObject(node) && "trust_summary" in node) {
      const faults = trustSummaryFaults(node.trust_summary, "trust_summary");
      (faults.length === 0 ? perNode.pass : perNode.fail)(
        "trust_summary holds only booleans and lists of references, and no number (§4.3)",
        faults.join("; "),
      );
    }
    const faults = pointerFaults(node);
    (faults.length === 0 ? perNode.pass : perNode.fail)(
      "every pointer is a node URL of the node's canonical_domain (VRP v0.1 §2)",
      faults.join("; "),
    );
  });

  return checks;
}

// ── the two domain lists (VRP v0.1 §2) ──────────────────────────────────────

/** The rules of the ICANN section of a Public Suffix List file, and the Specification 13 TLDs of ICANN's gTLD list. */
export function parseDomainLists(pslText, gtlds) {
  const lines = String(pslText).split("\n");
  const begin = lines.findIndex((line) => line.includes("===BEGIN ICANN DOMAINS==="));
  const end = lines.findIndex((line) => line.includes("===END ICANN DOMAINS==="));
  if (begin < 0 || end < begin) throw new Error("the Public Suffix List has no ICANN section");
  const icannRules = lines
    .slice(begin, end)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//"));
  if (!isObject(gtlds) || !Array.isArray(gtlds.gTLDs)) throw new Error("ICANN's gTLD list has no gTLDs member");
  const specification13Tlds = gtlds.gTLDs.filter((entry) => entry && entry.specification13 === true).map((entry) => entry.gTLD);
  return { icannRules, specification13Tlds };
}

// ── layer 3: authority at the node ──────────────────────────────────────────

const pause = (ms) => (ms > 0 ? new Promise((done) => setTimeout(done, ms)) : Promise.resolve());

async function readCapped(response) {
  if (!response.body) return "";
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Lets go of a body that will not be read, so that the connection is not held open. */
function discard(response) {
  try {
    response.body?.cancel?.()?.catch?.(() => {});
  } catch {
    // nothing to let go of
  }
}

/**
 * One GET of a node resource. Only node URLs of `domain` are requested, a
 * redirect is followed only to another node URL (VRP v0.1 §2), and the body
 * is read up to 1 MB.
 *   { kind: "json", value }      the node served JSON
 *   { kind: "unknown", detail }  no document to judge: a network error, a timeout, an HTTP status
 *                                other than 2xx, a redirect off the node (§2: "MUST treat what it
 *                                would have fetched as unknown"), or a limit of this verifier.
 *                                VRP v0.1 §9: "Unreachable is not the same as negated."
 *   { kind: "broken", detail }   the node served, with a 2xx status, something that is not JSON
 */
async function getNodeJson(url, domain, ctx) {
  let next = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const reason = checkNodeUrl(next, domain);
    if (reason) return { kind: "broken", detail: `${next} is not a node URL of ${domain} (${reason}); not requested` };
    await pause(ctx.pauseMs);
    let response;
    try {
      response = await ctx.fetchImpl(next, {
        redirect: "manual",
        headers: { accept: "application/json", "user-agent": "vrp-stayintent-verifier" },
        signal: AbortSignal.timeout(ctx.timeoutMs),
      });
    } catch (error) {
      return { kind: "unknown", detail: `${next}: ${error?.cause?.code || error?.name || "network error"}` };
    }
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      discard(response);
      let target;
      try {
        target = new URL(location, next).href;
      } catch {
        return { kind: "unknown", detail: `${next} redirects to something that is not a URL; not followed` };
      }
      const off = checkRedirects([target], domain);
      if (off) return { kind: "unknown", detail: `${next} redirects off the node (${off}); not followed, and what it would have served is unknown (VRP v0.1 §2)` };
      next = target;
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      discard(response);
      return { kind: "unknown", detail: `${next}: HTTP ${response.status}` };
    }
    let text;
    try {
      text = await readCapped(response);
    } catch (error) {
      return { kind: "unknown", detail: `${next}: ${error?.cause?.code || error?.name || "the body could not be read"}` };
    }
    if (text === null) return { kind: "unknown", detail: `${next}: the body is larger than 1 MB (a limit of this verifier)` };
    let value;
    try {
      // RFC 8259 §8.1 lets a parser ignore a byte order mark.
      value = JSON.parse(text.replace(/^\ufeff/, ""));
    } catch {
      return { kind: "broken", detail: `${next}: the body is not JSON` };
    }
    const beyond = beyondLimits(value, { values: MAX_VALUES });
    if (beyond) return { kind: "unknown", detail: `${next}: the JSON is ${beyond} (a limit of this verifier)` };
    return { kind: "json", value };
  }
  return { kind: "unknown", detail: `${url}: more than ${MAX_REDIRECTS} redirects (a limit of this verifier)` };
}

// VRP v0.1 §2 rule 1, the part that needs no list: lowercase ASCII labels
// (A-labels included), at least two of them, no trailing dot; and a name whose
// last label is a number is an address, not a domain name.
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const isDomainName = (name) => {
  const labels = name.split(".");
  return name.length <= 253 && labels.length >= 2 && labels.every((label) => LABEL.test(label)) && !/^[0-9]+$/.test(labels[labels.length - 1]);
};

const sameUrl = (a, b) => {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
};

/**
 * Layer 3 for one pointed node. Appends check records and returns what the
 * signed offer states, or null when no offer was verified.
 */
async function verifyNode(node, query, ctx, checks) {
  const domain = node.canonical_domain;
  const { pass, fail, skip } = recorder(checks, "authority", `node ${domain}`);
  // What "unknown" and "broken" mean for a fetch this check depends on.
  const settle = (result, name) => {
    if (result.kind === "unknown") skip(name, `no document to judge (${result.detail}): unknown, not false (VRP v0.1 §9)`);
    else if (result.kind === "broken") fail(name, result.detail);
    return result.kind === "json";
  };

  // 1. Host-owned domain (VRP v0.1 §2). An IP address or a single label is
  //    never one, with or without the lists.
  const hostOwnedName = "canonical_domain is a host-owned domain (VRP v0.1 §2)";
  if (isIP(domain) !== 0 || !isDomainName(domain) || registrableDomain(domain, []) === null) {
    fail(hostOwnedName, `${domain} is not a registrable domain name; nothing is requested from it`);
    return null;
  }
  if (ctx.lists) {
    const reason = checkHostOwned(domain, ctx.lists);
    if (reason) {
      fail(hostOwnedName, `${reason}; nothing is requested from it`);
      return null;
    }
    pass(hostOwnedName);
  } else {
    skip(hostOwnedName, `no copy of the Public Suffix List and ICANN's gTLD list${ctx.listsDetail ? ` (${ctx.listsDetail})` : ""}: unknown (VRP v0.1 §2)`);
  }

  // 2. The node's own discovery document, from the one place §2 names.
  const discoveryUrl = `https://${domain}/.well-known/vacation-rental.json`;
  const discoveryName = "the node serves a discovery document on its own domain (VRP v0.1 §2, §7)";
  const fetchedDiscovery = await getNodeJson(discoveryUrl, domain, ctx);
  if (!settle(fetchedDiscovery, discoveryName)) return null;
  const discovery = fetchedDiscovery.value;
  const discoveryErrors = validateWithSchema(readSchema("discovery-v1.0.schema.json"), discovery);
  if (discoveryErrors.length > 0) {
    fail(discoveryName, `not valid under discovery-v1.0.schema.json: ${discoveryErrors.slice(0, 3).join("; ")}`);
    return null;
  }
  if (discovery.canonical_domain !== domain) {
    fail(discoveryName, `it names canonical_domain ${JSON.stringify(discovery.canonical_domain)} (discovery_domain_mismatch)`);
    return null;
  }
  pass(discoveryName);

  // 3. The index's pointers are the node's own endpoints (§2: "its VRP
  //    discovery endpoints"). The node's document decides, not the index.
  const pointerName = "the pointers are the endpoints the node itself declares (§2)";
  const differing = ["jwks_url", "verified_stay_offer_endpoint"].filter((field) => !sameUrl(node[field], discovery[field]));
  // The discovery pointer is the one place §2 names, with nothing added to it.
  if ("discovery" in node) {
    const pointed = new URL(node.discovery);
    if (pointed.pathname !== "/.well-known/vacation-rental.json" || pointed.search !== "" || pointed.hash !== "") differing.push("discovery");
  }
  if (differing.length > 0) {
    fail(pointerName, `${differing.join(", ")} differ(s) from the node's discovery document`);
    return null;
  }
  pass(pointerName);

  // 4. The node's JWKS, at the URL the node declares.
  const jwksName = "the node serves its JWKS on its own domain (VRP v0.1 §2, §3)";
  const fetchedJwks = await getNodeJson(discovery.jwks_url, domain, ctx);
  if (!settle(fetchedJwks, jwksName)) return null;
  const jwks = fetchedJwks.value;
  const jwksErrors = validateWithSchema(readSchema("jwks-v1.0.schema.json"), jwks);
  if (jwksErrors.length > 0) {
    fail(jwksName, `not valid under jwks-v1.0.schema.json: ${jwksErrors.slice(0, 3).join("; ")}`);
    return null;
  }
  pass(jwksName);

  // 5. The signed offer for the stay asked for (§5 step 2).
  const offerName = "the node returns a signed offer for the dates and guests asked for (§5)";
  const asked = isObject(query?.dates) && Number.isInteger(query?.guests)
    ? { check_in: query.dates.check_in, check_out: query.dates.check_out, guests: query.guests }
    : null;
  if (!asked) {
    skip(offerName, "the query names no dates or no guests, so no offer can be asked for");
    return null;
  }
  // The date at a property is the UTC date, the day before or the day after.
  const today = Math.floor(ctx.clock() / DAY_MS) * DAY_MS;
  if (parseDate(asked.check_in) < today - DAY_MS) {
    skip(offerName, `the stay asked for (check_in ${asked.check_in}) has passed, so no node may sign an offer for it (VRP v0.1 §5)`);
    return null;
  }
  const mayHavePassed = parseDate(asked.check_in) <= today;
  const offerUrl = new URL(discovery.verified_stay_offer_endpoint);
  offerUrl.searchParams.set("check_in", asked.check_in);
  offerUrl.searchParams.set("check_out", asked.check_out);
  offerUrl.searchParams.set("guests", String(asked.guests));
  const fetchedOffer = await getNodeJson(offerUrl.href, domain, ctx);
  // The clock is read when this node's offer arrives: a run over many nodes
  // takes minutes, and an offer lives at most 900 seconds.
  const receivedAt = ctx.clock();
  if (!settle(fetchedOffer, offerName)) return null;
  const envelope = fetchedOffer.value;
  const envelopeErrors = validateWithSchema(readSchema("verified-stay-offer-v1.0.schema.json"), envelope);
  if (envelopeErrors.length > 0) {
    const detail = `not valid under verified-stay-offer-v1.0.schema.json: ${envelopeErrors.slice(0, 3).join("; ")}`;
    // §5: for a check_in earlier than the current date at the property a node
    // "answers with an error instead" of an offer. That is not a failure.
    if (mayHavePassed) skip(offerName, `check_in ${asked.check_in} may have passed at the property, where a node answers with an error and not an offer (VRP v0.1 §5); ${detail}`);
    else fail(offerName, detail);
    return null;
  }
  pass(offerName);

  // 6. Signature against the node's JWKS, key chosen by `kid` and by nothing
  //    else, and the offer bound to this domain (VRP v0.1 §5, §7).
  const signatureName = "the offer's Ed25519 signature verifies against the node's JWKS, and the offer names this domain (VRP v0.1 §7)";
  let binding;
  try {
    binding = checkOfferBinding({ fetchedDomain: domain, discovery, jwks, envelope });
  } catch {
    binding = { signatureValid: false, reason: "malformed_jws" };
  }
  if (binding.reason) {
    fail(signatureName, binding.reason);
    return null;
  }
  pass(signatureName);
  const payload = JSON.parse(Buffer.from(envelope.signature.jws.split(".")[1], "base64url").toString("utf8"));

  const sameName = "the returned offer is the signed payload (VRP v0.1 §7)";
  const sameHolds = deepEqual(envelope.offer, payload);
  (sameHolds ? pass : fail)(sameName, "the unsigned copy beside the signature differs from what was signed");

  // 7. Fresh, within its lifetime, and for the stay asked for (VRP v0.1 §5, §6, §7).
  const reasons = checkOfferRules(payload, { now: receivedAt, asked });
  (reasons.length === 0 ? pass : fail)(
    "the offer is fresh, lives at most 900 seconds, and is for the dates and guests asked for (VRP v0.1 §5, §6, §7)",
    reasons.join(", "),
  );

  // 8. The direct booking URL is on the node's own domain (§5 step 3, VRP v0.1 §5.1).
  const bookingUrl = payload?.booking?.direct_booking_url;
  const bookingReason = typeof bookingUrl === "string" ? checkNodeUrl(bookingUrl, domain) : "missing";
  (bookingReason === null ? pass : fail)(
    "the signed direct_booking_url is on the node's canonical_domain (§5, VRP v0.1 §5.1)",
    bookingReason || "",
  );

  // What the signed offer states is reported only for a node every check of
  // which held: nothing is said to be quotable on the word of an offer that
  // failed one. §5.4: found is not bookable. Reported, never judged here.
  if (!sameHolds || reasons.length > 0 || bookingReason !== null) return null;
  return {
    canonical_domain: domain,
    available: payload?.availability?.available === true,
    price_exact: payload?.price?.exact === true,
    may_quote: payload?.agent_permission?.may_quote_as_official_direct_offer === true,
  };
}

/**
 * Verifies a query and the response an index gave to it.
 *
 * options:
 *   fetchImpl  fetch to use (default: global fetch)
 *   now        the verifier's clock: a function that returns ms (default: Date.now, read when each
 *              node's offer arrives), or a number of ms for a clock that stands still
 *   lists      { icannRules, specification13Tlds } (VRP v0.1 §2), or null when the verifier holds no copy
 *   pauseMs    pause before each request (default 1100; one request a second per node at most)
 *   timeoutMs  per request (default 15000)
 *
 * Returns { verdict, checks, nodes }. `nodes` is what each verified node's
 * signed offer states about availability and quoting.
 */
export async function verifyStayIntent({ query, response }, options = {}) {
  const ctx = {
    fetchImpl: options.fetchImpl || globalThis.fetch,
    clock: typeof options.now === "function" ? options.now : options.now === undefined ? Date.now : () => options.now,
    lists: options.lists || null,
    listsDetail: options.listsDetail || "",
    pauseMs: options.pauseMs ?? 1100,
    timeoutMs: options.timeoutMs ?? 15000,
  };
  const checks = staticChecks({ query, response });
  const nodes = [];
  // Nothing is requested on the word of a response that failed a check above.
  const staticHolds = !checks.some((c) => c.status === "fail");
  if (staticHolds && response.match === "yes") {
    for (const node of response.nodes) {
      const first = checks.length;
      let stated = null;
      try {
        stated = await verifyNode(node, query, ctx, checks);
      } catch (error) {
        // What a node answers must never stop the verifier or the checks of
        // the other nodes: it is this node's failure, and nothing is affirmed.
        recorder(checks, "authority", `node ${node.canonical_domain}`).fail(
          "the node's answers can be processed by this verifier",
          `${error?.name || "error"} while this node was checked`,
        );
      }
      // A node is listed only when every check of this node ran and held. A
      // check that could not run leaves the node unverified (VRP v0.1 §9), so
      // nothing is said about its offer, and nothing is said to be quotable.
      if (stated && checks.slice(first).every((c) => c.status === "pass")) nodes.push(stated);
    }
  }
  return { verdict: verdictOf(checks), checks, nodes };
}

// ── command line ────────────────────────────────────────────────────────────

const MARK = { pass: "  ok  ", fail: "  FAIL", skipped: "  skip" };

export function report({ verdict, checks, nodes }, print = console.log) {
  // What is printed comes in part from the response and from nodes. Each such
  // piece is cleaned where it enters a line (`clean`), so that input can
  // neither steer a terminal nor start a line that reads like a verdict.
  const write = (line) => print(line);
  let subject = null;
  for (const check of checks) {
    const heading = `${clean(check.subject)}, ${check.layer}`;
    if (heading !== subject) {
      subject = heading;
      write(`\n${heading}`);
    }
    write(`${MARK[check.status]} ${clean(check.name)}${check.status !== "pass" && check.detail ? `\n         ${clean(check.detail)}` : ""}`);
  }
  if (nodes.length > 0) {
    write("\nWhat each verified node's signed offer states (§5: found is not bookable)");
    for (const node of nodes) {
      const quotable = node.available && node.price_exact && node.may_quote;
      write(
        `       ${clean(node.canonical_domain)}: available ${node.available ? "yes" : "no"}, exact price ${node.price_exact ? "yes" : "no"}, ` +
          `may be quoted ${node.may_quote ? "yes" : "no"} -> ${quotable ? "an agent may quote it as the official offer (VRP v0.1 §7)" : "NOT quotable as bookable (VRP v0.1 §7)"}`,
      );
    }
  }
  write("\nNot checked by this verifier");
  write("       whether each node meets the query's place and capabilities (the profile names no node-side fact to check them against)");
  write("       whether the index returned every node that matches");
  write("       trust_summary values against the node (§4.3), and the did:web document (§5 names it as an alternative to the JWKS)");
  const fails = checks.filter((c) => c.status === "fail").length;
  const skips = checks.filter((c) => c.status === "skipped").length;
  if (verdict === "PASS") write(`\nPASS: ${checks.length} checks ran and held.${nodes.length > 0 ? " PASS does not mean bookable: see the per-node lines." : ""}`);
  else if (verdict === "FAIL") write(`\nFAIL: ${fails} check(s) did not hold${skips ? `; ${skips} could not run` : ""}.`);
  else write(`\nINCOMPLETE: no check failed, but ${skips || "the"} required check(s) could not run. Nothing is affirmed (VRP v0.1 §9).`);
}

async function loadLists(args, fetchImpl) {
  try {
    if (args.psl && args.gtlds) {
      return { lists: parseDomainLists(readFileSync(args.psl, "utf8"), JSON.parse(readFileSync(args.gtlds, "utf8"))) };
    }
    const [psl, gtlds] = await Promise.all([
      fetchImpl(PSL_URL, { signal: AbortSignal.timeout(30000) }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`)))),
      fetchImpl(GTLDS_URL, { signal: AbortSignal.timeout(30000) }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))),
    ]);
    return { lists: parseDomainLists(psl, gtlds) };
  } catch (error) {
    return { lists: null, listsDetail: `the lists could not be read: ${error?.cause?.code || error?.message || "error"}` };
  }
}

async function main(argv) {
  const args = { file: null, psl: null, gtlds: null, offline: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--psl" || argv[i] === "--gtlds") {
      args[argv[i].slice(2)] = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--offline") {
      args.offline = true;
    } else if (argv[i].startsWith("--") || args.file) {
      args.file = undefined;
      break;
    } else {
      args.file = argv[i];
    }
  }
  if (!args.file || Boolean(args.psl) !== Boolean(args.gtlds)) {
    console.error("usage: node scripts/verify-stayintent.mjs <file.json> [--psl <file> --gtlds <file>] [--offline]");
    return EXIT.USAGE;
  }
  let input;
  try {
    input = JSON.parse(readFileSync(resolve(args.file), "utf8"));
  } catch (error) {
    console.error(`${clean(args.file)}: cannot be read as JSON (${clean(error.message)})`);
    return EXIT.USAGE;
  }
  const response = isObject(input) && "response" in input ? input.response : input?.expected_response;
  if (!isObject(input) || !("query" in input) || response === undefined) {
    console.error(`${clean(args.file)}: needs "query" and "response" (or "expected_response")`);
    return EXIT.USAGE;
  }

  console.log(`StayIntent verification of ${clean(args.file)}`);
  // The lists are needed only when a node is going to be asked.
  const willAskNodes = isObject(response) && response.match === "yes" && !staticChecks({ query: input.query, response }).some((c) => c.status === "fail");
  const noNetwork = () => Promise.reject(Object.assign(new Error("offline"), { name: "not requested: --offline" }));
  const fetchImpl = args.offline ? noNetwork : globalThis.fetch;
  const { lists, listsDetail } = willAskNodes ? await loadLists(args, fetchImpl) : { lists: null };
  const result = await verifyStayIntent(
    { query: input.query, response },
    { lists, listsDetail, fetchImpl, ...(args.offline ? { pauseMs: 0 } : {}) },
  );
  report(result);
  return EXIT[result.verdict];
}

// Started as a program, by its own path or through a link to it: both name
// the same file once links are resolved. Imported by a test, it is not.
function startedAsProgram() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}
if (startedAsProgram()) {
  // Until a verdict exists the exit code says so: a run that ends before one
  // is reached, for whatever reason, does not exit 0.
  process.exitCode = EXIT.INCOMPLETE;
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      // An error of the verifier itself is never a pass.
      console.error(`verify-stayintent: ${clean(error?.message || error)}`);
      process.exitCode = EXIT.USAGE;
    },
  );
}
