#!/usr/bin/env node
// Agent signals: Content-Signal in robots.txt and Markdown for
// Accept: text/markdown (middleware.js). Offline; no network.
//
// - every User-agent group in robots.txt carries one Content-Signal line
// - middleware.js answers Markdown only when text/markdown is preferred, and
//   every twin it can name for a published page exists in the repository
// - the HTML paths it covers send Vary: Accept (vercel.json)
// - /.well-known/api-catalog (RFC 9727) and /.well-known/agent-skills/index.json
//   point only at files in this repository, and every skill digest matches
// - /.well-known/ai-catalog.json (AI Catalog v0.9) says "0.9", has the members
//   that version requires, is served under its own media type, and is
//   advertised by Agentmap in robots.txt and rel="ai-catalog" in index.html;
//   an entry carries a version only where this repository can keep it true
// - llms.txt, README.md and index.html name the IETF Internet-Draft in the
//   words ietf/README.md requires

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { prefersMarkdown, markdownTwin, config } from "../middleware.js";

let failed = 0;
const ok = (cond, msg) => {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${msg}`);
  if (!cond) failed++;
};

// robots.txt
const robots = readFileSync("robots.txt", "utf8");
const groups = robots.split(/\n\s*\n/).filter((g) => /^User-agent:/im.test(g));
ok(groups.length > 0, "robots.txt has at least one User-agent group");
for (const g of groups) {
  const signals = g.match(/^Content-Signal:.*$/gim) || [];
  ok(signals.length === 1, `group "${g.split("\n")[0]}" has exactly one Content-Signal`);
  ok(/search=yes/.test(signals[0] || "") && /ai-input=yes/.test(signals[0] || ""), "Content-Signal allows search and ai-input");
}

// Accept negotiation
const cases = [
  ["text/markdown", true],
  ["text/markdown, text/html;q=0.9", true],
  ["text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", false],
  ["text/html, text/markdown;q=0.5", false],
  ["text/markdown;q=0", false],
  ["", false],
];
for (const [accept, want] of cases) ok(prefersMarkdown(accept) === want, `Accept "${accept}" -> ${want ? "Markdown" : "HTML"}`);

// Every twin the middleware names for a published Markdown document exists.
ok(markdownTwin("/") === "/llms.txt" && existsSync("llms.txt"), "/ -> /llms.txt exists");
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
for (const file of [...walk("spec"), ...walk("docs")].filter((f) => f.endsWith(".md"))) {
  const route = `/${file.replace(/\.md$/, "")}`;
  const twin = markdownTwin(route);
  ok(twin === `/${file}` && existsSync(file), `${route} -> /${file}`);
}
ok(markdownTwin("/spec/v0.1.md") === null, "a .md request passes through");
ok(markdownTwin("/docs/../robots") === null, "a path with .. passes through");
ok(JSON.stringify(config.matcher) === JSON.stringify(["/", "/spec/:path*", "/docs/:path*"]), "middleware runs only on /, /spec/*, /docs/*");

// Vary: Accept on the HTML paths the middleware covers.
const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
for (const source of config.matcher) {
  const rule = vercel.headers.find((h) => h.source === source && h.headers.some((x) => x.key === "Vary" && /Accept/.test(x.value)));
  ok(Boolean(rule), `vercel.json sends Vary: Accept on ${source}`);
}

// API catalog (RFC 9727): every link is a file published from this repository.
const ORIGIN = "https://vacationrentalprotocol.com";
const localFile = (href) => {
  if (!href.startsWith(`${ORIGIN}/`)) return null;
  const p = href.slice(ORIGIN.length + 1);
  if (existsSync(p)) return p;
  if (existsSync(`pages/${p}.html`)) return `pages/${p}.html`;
  return null;
};
const catalog = JSON.parse(readFileSync(".well-known/api-catalog", "utf8"));
ok(Array.isArray(catalog.linkset) && catalog.linkset.length > 0, "api-catalog has a linkset");
for (const entry of catalog.linkset || []) {
  ok(typeof entry.anchor === "string" && entry.anchor.startsWith(`${ORIGIN}/`), `api-catalog anchor ${entry.anchor} is on this site`);
  for (const rel of ["service-doc", "service-desc"]) {
    ok(Array.isArray(entry[rel]) && entry[rel].length > 0, `api-catalog entry has ${rel}`);
    for (const link of entry[rel] || []) ok(Boolean(localFile(link.href)), `${rel} ${link.href} is published from this repository`);
  }
}
const header = (source, key) => (vercel.headers.find((h) => h.source === source)?.headers || []).find((x) => x.key === key)?.value || "";
ok(/application\/linkset\+json/.test(header("/.well-known/api-catalog", "Content-Type")) && /rfc9727/.test(header("/.well-known/api-catalog", "Content-Type")), "api-catalog is served as application/linkset+json with the RFC 9727 profile");
ok(readFileSync("index.html", "utf8").includes('<link rel="api-catalog" href="/.well-known/api-catalog"'), "index.html links rel=api-catalog");

// AI Catalog (ai-catalog.io, v0.9 release candidate; ARD v0.91 section 5.1).
// The catalog says the version it implements ("1.0" is reserved for the final
// specification), carries the members that version requires, is served under
// its own media type, and is advertised where a consumer looks for it. The
// Link header for / is checked in scripts/check-public-routes.mjs.
const AI_CATALOG = "/.well-known/ai-catalog.json";
const aiCatalog = JSON.parse(readFileSync(AI_CATALOG.slice(1), "utf8"));
ok(aiCatalog.specVersion === "0.9", 'ai-catalog specVersion is "0.9"');
ok(typeof aiCatalog.host?.displayName === "string" && aiCatalog.host.displayName.length > 0, "ai-catalog host has a displayName");
ok(Array.isArray(aiCatalog.entries) && aiCatalog.entries.length > 0, "ai-catalog has entries");
const seen = new Set();
for (const e of aiCatalog.entries || []) {
  ok(typeof e.identifier === "string" && e.identifier.startsWith("urn:air:vacationrentalprotocol.com:") && !seen.has(e.identifier), `${e.identifier} is a urn:air identifier of this domain, listed once`);
  seen.add(e.identifier);
  ok(typeof e.type === "string" && e.type.length > 0, `${e.identifier} has a type`);
  ok(("url" in e) !== ("data" in e), `${e.identifier} has exactly one of url and data`);
}
const agentmaps = robots.match(/^Agentmap:.*$/gim) || [];
ok(agentmaps.length === 1 && agentmaps[0] === `Agentmap: ${ORIGIN}${AI_CATALOG}`, "robots.txt has one Agentmap line, and it points at the AI Catalog");
ok(readFileSync("index.html", "utf8").includes(`<link rel="ai-catalog" href="${AI_CATALOG}" type="application/ai-catalog+json" />`), "index.html links rel=ai-catalog");
ok(header(AI_CATALOG, "Content-Type") === "application/ai-catalog+json", "ai-catalog is served as application/ai-catalog+json");
ok(header(AI_CATALOG, "Access-Control-Allow-Origin") === "*", "ai-catalog is readable from any origin");
// AI Catalog, "version": "When the artifact declares its own release version, a
// present entry version MUST equal that version. A mismatch is a publishing
// error." The member is optional. This repository can keep it true only for
// what it publishes itself, so an entry that points elsewhere (the npm
// registry, GitHub) carries none, and an entry on this site carries the draft
// version llms.txt states.
const draft = readFileSync("llms.txt", "utf8").match(/^Current draft: v(\S+)$/m)?.[1];
ok(Boolean(draft), "llms.txt states the current draft version");
for (const e of aiCatalog.entries || []) {
  const onSite = typeof e.url === "string" && (e.url === ORIGIN || e.url.startsWith(`${ORIGIN}/`));
  if (!onSite) ok(!("version" in e), `${e.identifier} points outside this site and carries no version`);
  else if ("version" in e) ok(e.version === draft, `${e.identifier} version is the current draft (${draft})`);
}

// IETF Internet-Draft. ietf/README.md ("Discipline") gives the words: an
// Internet-Draft is work in progress, never a standard, never approved. Every
// place that names the draft says so and links the datatracker. The link is
// compared as a whole URL, not looked for as a piece of text.
const IETF_WORDS = "submitted to the IETF as an individual Internet-Draft (work in progress)";
const IETF_URL = "https://datatracker.ietf.org/doc/draft-abbas-vrp-offer-verification/";
ok(readFileSync("ietf/README.md", "utf8").replace(/\s+/g, " ").includes(IETF_WORDS), "ietf/README.md gives the wording for the Internet-Draft");
for (const file of ["llms.txt", "README.md", "index.html"]) {
  const words = readFileSync(file, "utf8").replace(/\s+/g, " ");
  const links = words.match(/https:\/\/[^\s<>"')]+/g) || [];
  ok(words.includes(IETF_WORDS) && links.some((link) => link === IETF_URL), `${file} names the IETF Internet-Draft as work in progress, with its datatracker link`);
  ok(!/IETF[ -](standard|approved)/i.test(words), `${file} does not call it an IETF standard or IETF-approved`);
}

// Agent Skills index: every skill in skills/ is listed with the digest of its bytes.
const index = JSON.parse(readFileSync(".well-known/agent-skills/index.json", "utf8"));
ok(index.$schema === "https://schemas.agentskills.io/discovery/0.2.0/schema.json", "agent-skills index uses the 0.2.0 discovery schema");
const skillDirs = readdirSync("skills", { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
ok(index.skills.length === skillDirs.length, `agent-skills index lists all ${skillDirs.length} skill(s)`);
for (const name of skillDirs) {
  const file = `skills/${name}/SKILL.md`;
  const entry = index.skills.find((s) => s.name === name);
  const bytes = readFileSync(file);
  const want = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  ok(Boolean(entry), `${name} is listed`);
  ok(entry?.type === "skill-md" && entry?.url === `${ORIGIN}/${file}`, `${name} points at ${ORIGIN}/${file}`);
  ok(entry?.digest === want, `${name} digest matches the file`);
  ok(entry?.description === bytes.toString().match(/^description: (.*)$/m)?.[1], `${name} description matches the skill's own`);
}

if (failed) {
  console.error(`\n${failed} agent-signal check(s) failed.`);
  process.exit(1);
}
console.log("\nAgent signals OK.");
