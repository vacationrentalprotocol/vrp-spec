#!/usr/bin/env node
// /.well-known/security.txt (RFC 9116): where to report a suspected
// vulnerability. Offline; no network.
//
// Default (part of `npm test`, no clock):
// - the file follows RFC 9116 section 2: one "Name: value" field per line,
//   comments and blank lines apart, LF line endings
// - Contact is present and every Contact is an https or mailto URI (2.5.3)
// - Expires is present exactly once, in RFC 3339 form (2.5.5)
// - Canonical names this file's own address (2.5.2); Policy is an https URI
//   (2.5.7) and points at SECURITY.md in this repository
// - every Contact is one SECURITY.md itself gives, in SECURITY.md's order of
//   preference, so the two cannot drift apart
// - vercel.json serves the file as text/plain; charset=utf-8 (section 3)
//
// With --expiry (its own CI step, because the answer depends on the date):
// - Expires is more than 30 days ahead and less than a year ahead (2.5.5:
//   "RECOMMENDED that the value of this field be less than a year into the
//   future"). Section 5.3: "Not having a "security.txt" file may be preferable
//   to having stale information in this file." When this fails, set a new
//   Expires date in .well-known/security.txt after confirming that the
//   contacts in it still work.

import { readFileSync } from "node:fs";

const FILE = ".well-known/security.txt";
const ROUTE = `/${FILE}`;
const ORIGIN = "https://vacationrentalprotocol.com";
const POLICY = "https://github.com/vacationrentalprotocol/vrp-spec/blob/main/SECURITY.md";
const DAY = 86400000;
const WARN_DAYS = 30;
const MAX_DAYS = 365;

let failed = 0;
const ok = (cond, msg) => {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${msg}`);
  if (!cond) failed++;
};

const text = readFileSync(FILE, "utf8");
ok(!text.includes("\r") && text.endsWith("\n"), "lines end with LF");

const fields = [];
for (const line of text.split("\n")) {
  if (line === "" || line.startsWith("#")) continue;
  const m = line.match(/^([A-Za-z][A-Za-z-]*): (\S.*)$/);
  ok(Boolean(m), `"${line}" is a "Name: value" field`);
  if (m) fields.push([m[1].toLowerCase(), m[2]]);
}
const values = (name) => fields.filter(([n]) => n === name).map(([, v]) => v);

const contacts = values("contact");
ok(contacts.length > 0, "Contact is present");
for (const c of contacts) ok(/^(https:\/\/|mailto:)\S+$/.test(c), `Contact ${c} is an https or mailto URI`);

const expires = values("expires");
ok(expires.length === 1, "Expires is present exactly once");
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;
const expiresAt = RFC3339.test(expires[0] || "") ? Date.parse(expires[0]) : NaN;
ok(!Number.isNaN(expiresAt), `Expires ${expires[0]} is an RFC 3339 date and time`);

ok(values("canonical").includes(`${ORIGIN}${ROUTE}`), `Canonical names ${ORIGIN}${ROUTE}`);
ok(values("policy").length === 1 && values("policy")[0] === POLICY, "Policy points at SECURITY.md in this repository");
ok(values("preferred-languages").length <= 1, "Preferred-Languages appears at most once");

// SECURITY.md is the policy; security.txt only repeats its contacts.
const policy = readFileSync("SECURITY.md", "utf8");
const places = contacts.map((c) => policy.indexOf(c.replace(/^mailto:/, "")));
ok(places.every((i) => i >= 0), "every Contact is one SECURITY.md gives");
ok(places.every((i, n) => n === 0 || i > places[n - 1]), "the contacts are in SECURITY.md's order of preference");

const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
const contentType = (vercel.headers.find((h) => h.source === ROUTE)?.headers || []).find((x) => x.key === "Content-Type")?.value;
ok(contentType === "text/plain; charset=utf-8", `vercel.json serves ${ROUTE} as text/plain; charset=utf-8`);

if (process.argv.includes("--expiry") && !Number.isNaN(expiresAt)) {
  const days = Math.floor((expiresAt - Date.now()) / DAY);
  ok(days > WARN_DAYS, `Expires ${expires[0]} is more than ${WARN_DAYS} days ahead (${days} days left)`);
  ok(days < MAX_DAYS, `Expires ${expires[0]} is less than a year ahead`);
}

if (failed) {
  console.error(`\n${failed} security.txt check(s) failed.`);
  process.exit(1);
}
console.log("\nsecurity.txt OK.");
