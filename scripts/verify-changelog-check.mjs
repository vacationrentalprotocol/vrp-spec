// Cases for the changelog check (scripts/check-changelog.mjs).
// Offline: no network, no git, no clock. Part of `npm test`.

import { readFileSync } from "node:fs";
import { CITE, GH, cffFields, isDate, judgeCitation, judgeHistory, judgeOrder, judgePublished, judgePullRequest, parseChangelog, pullRequestOf } from "./check-changelog.mjs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const SHA = "aa1ef5bb1fca2c5bad8653dcdaba38e972af5576";
const row = (date, kind, documents, record, what = "Something changed.") =>
  `| ${date} | **${kind}.** ${what} | ${documents.map((d) => `\`${d}\``).join(", ")} | ${record} |`;
const pull = (n) => `[#${n}](${GH}/pull/${n})`;
const table = (...rows) => ["| Date | What changed | Documents | Record |", "| --- | --- | --- | --- |", ...rows].join("\n");
const parsed = (...rows) => parseChangelog(table(...rows));

const A = row("2026-10-29", "Correction", ["schemas/verified-stay-offer-v0.1.schema.json", "spec/v0.1.md"], `${pull(150)}, [ADR 0012](docs/adr/0012-offer-request-dates-and-lifetime.md)`);
const B = row("2026-05-23", "Added", ["spec/v0.1.md"], pull(1));
const C = row("2026-05-20", "Added", ["spec/v0.1.md"], `[aa1ef5b](${GH}/commit/${SHA})`);
const HISTORY = [
  { sha: "6c09887", pr: "150", date: "2026-10-29", files: ["schemas/verified-stay-offer-v0.1.schema.json", "spec/v0.1.md"] },
  { sha: "4e64d17", pr: "1", date: "2026-05-23", files: ["spec/v0.1.md"] },
  { sha: SHA, pr: null, date: "2026-05-20", files: ["spec/v0.1.md"] },
];
const NEW = row("2026-12-20", "Changed", ["spec/v0.1.md"], pull(230));
const today = "2026-12-21";
const pr = (overrides) => judgePullRequest({ added: [], commits: HISTORY, changed: [], lastTextDate: "", today, pr: "230", ...overrides });

const surfaces = { index: read("index.html"), llms: read("llms.txt"), readme: read("README.md"), changelog: read("CHANGELOG.md"), cff: read("CITATION.cff") };
const without = (key, find, replacement) => ({ ...surfaces, [key]: surfaces[key].split(find).join(replacement) });

// Each case: what it is, the faults it gives, and how many are expected.
const cases = [
  ["three well-formed rows", parsed(A, B, C).faults, 0],
  ["three rows are read", parsed(A, B, C).rows.length === 3 ? [] : ["wrong count"], 0],
  ["a table without rows", parseChangelog(table()).faults, 1],
  ["no table header", parseChangelog(A).faults, 1],
  ["a date that does not exist", parsed(row("2026-02-30", "Added", ["spec/v0.1.md"], pull(9))).faults, 1],
  ["a kind that is not one of the four", parsed(row("2026-10-29", "Fixed", ["spec/v0.1.md"], pull(9))).faults, 1],
  ["nothing said about what changed", parsed(row("2026-10-29", "Added", ["spec/v0.1.md"], pull(9), "")).faults, 2],
  ["a document outside the protocol text", parsed(row("2026-10-29", "Added", ["docs/what-is-vrp.md"], pull(9))).faults, 1],
  ["a document named twice", parsed(row("2026-10-29", "Added", ["spec/v0.1.md", "spec/v0.1.md"], pull(9))).faults, 1],
  ["a record that is not a link to the change", parsed(row("2026-10-29", "Added", ["spec/v0.1.md"], "#9")).faults, 2],
  ["a pull request link whose label names another number", parsed(row("2026-10-29", "Added", ["spec/v0.1.md"], `[#9](${GH}/pull/10)`)).faults, 1],
  ["a commit link whose label is not that commit", parsed(row("2026-10-29", "Added", ["spec/v0.1.md"], `[bbbbbbb](${GH}/commit/${SHA})`)).faults, 1],
  ["a pipe inside a cell", parsed(A, row("2026-10-29", "Added", ["spec/v0.1.md"], pull(9), "a | b")).faults, 1],
  ["two spaces after a pipe", parsed(A.replace("| **Correction", "|  **Correction")).faults, 1],
  ["the kind not in bold", parsed(A.replace("**Correction.**", "Correction.")).faults, 1],

  ["newest at the top", judgeOrder(parsed(A, B, C).rows), 0],
  ["two rows on the same day", judgeOrder(parsed(A, A.replace("#150", "#151").replace("pull/150", "pull/151")).rows), 0],
  ["a row dated later than the row above it", judgeOrder(parsed(B, A, C).rows), 1],

  ["history: every change has its row", judgeHistory(parsed(A, B, C).rows, HISTORY), 0],
  ["history: a new row above does not disturb it", judgeHistory(parsed(NEW, A, B, C).rows, HISTORY), 0],
  ["history: a change without a row", judgeHistory(parsed(A, C).rows, HISTORY), 1],
  ["history: a commit without a pull request and without a row", judgeHistory(parsed(A, B).rows, HISTORY), 1],
  ["history: a row with another date than the merge", judgeHistory(parsed(A, B.replace("2026-05-23", "2026-05-22"), C).rows, HISTORY), 1],
  ["history: a row that leaves out a changed document", judgeHistory(parsed(A.replace("`schemas/verified-stay-offer-v0.1.schema.json`, ", ""), B, C).rows, HISTORY), 1],
  ["history: a row that names a document the change left alone", judgeHistory(parsed(A, B.replace("`spec/v0.1.md`", "`spec/v0.1.md`, `spec/receipt-v1.md`"), C).rows, HISTORY), 1],
  ["history: rows out of the order of the merges", judgeHistory(parsed(A, C.replace("2026-05-20", "2026-05-23"), B.replace("2026-05-23", "2026-05-20")).rows, [HISTORY[0], { ...HISTORY[1], date: "2026-05-20" }, { ...HISTORY[2], date: "2026-05-23" }]), 1],

  ["published rows stand, a new row above them", judgePublished(parsed(A, B, C).rows, parsed(NEW, A, B, C).rows), 0],
  ["no rows on the base yet", judgePublished([], parsed(A, B, C).rows), 0],
  ["a published row reworded", judgePublished(parsed(A, B, C).rows, parsed(NEW, A.replace("Something changed.", "Something else."), B, C).rows), 1],
  ["a published row removed", judgePublished(parsed(A, B, C).rows, parsed(A, C).rows), 1],
  ["a new row put below a published row", judgePublished(parsed(A, B, C).rows, parsed(A, NEW.replace("2026-12-20", "2026-10-29"), B, C).rows), 1],

  ["a pull request that leaves the text alone", pr({}), 0],
  ["the first record: only history rows are added", pr({ added: parsed(A, B, C).rows }), 0],
  ["the text changes and the row is there", pr({ added: parsed(NEW).rows, changed: ["spec/v0.1.md"], lastTextDate: "2026-12-20" }), 0],
  ["the text changes and no row is added", pr({ changed: ["spec/v0.1.md"], lastTextDate: "2026-12-20" }), 1],
  ["the text changes and only a history row is added", pr({ added: parsed(B).rows, changed: ["spec/v0.1.md"], lastTextDate: "2026-12-20" }), 1],
  ["a changed document the row does not name", pr({ added: parsed(NEW).rows, changed: ["spec/receipt-v1.md", "spec/v0.1.md"], lastTextDate: "2026-12-20" }), 1],
  ["a named document the pull request does not change", pr({ added: parsed(NEW.replace("`spec/v0.1.md`", "`spec/v0.1.md`, `spec/receipt-v1.md`")).rows, changed: ["spec/v0.1.md"], lastTextDate: "2026-12-20" }), 1],
  ["two rows that together name every changed document", pr({ added: parsed(NEW, NEW.replace("`spec/v0.1.md`", "`schemas/jwks-v0.1.schema.json`").replace("**Changed.**", "**Correction.**")).rows, changed: ["schemas/jwks-v0.1.schema.json", "spec/v0.1.md"], lastTextDate: "2026-12-20" }), 0],
  ["a row dated before the last commit to the text", pr({ added: parsed(NEW).rows, changed: ["spec/v0.1.md"], lastTextDate: "2026-12-21" }), 1],
  ["a row dated after today", pr({ added: parsed(NEW.replace("2026-12-20", "2026-12-22")).rows, changed: ["spec/v0.1.md"], lastTextDate: "2026-12-20" }), 1],
  ["a row that cites another pull request", pr({ added: parsed(NEW.replace("#230", "#229").replace("pull/230", "pull/229")).rows, changed: ["spec/v0.1.md"], lastTextDate: "2026-12-20" }), 1],
  ["no pull request number known (a local run)", pr({ added: parsed(NEW).rows, changed: ["spec/v0.1.md"], lastTextDate: "2026-12-20", pr: null }), 0],
  ["a row that puts an earlier row right, no change to the text", pr({ added: parsed(NEW.replace("**Changed.**", "**Correction.**")).rows }), 0],

  ["the citation as this repository has it", judgeCitation(surfaces), 0],
  ["the landing page gives another line", judgeCitation(without("index", CITE, CITE.replace("CC0, ", ""))), 1],
  ["llms.txt without the name", judgeCitation(without("llms", `Cite as: ${CITE}`, `Cite as: ${CITE.replace("Rouiada Abbas, ", "")}`)), 1],
  ["README.md without the line", judgeCitation(without("readme", CITE, "")), 1],
  ["CHANGELOG.md without the line", judgeCitation(without("changelog", `\n${CITE}\n`, "\n")), 1],
  ["CITATION.cff with another author", judgeCitation(without("cff", 'given-names: "Rouiada"', 'given-names: "Someone"')), 3],
  ["CITATION.cff with another title in the preferred citation", judgeCitation(without("cff", '  title: "Vacation Rental Protocol"', '  title: "VRP"')), 2],
  ["CITATION.cff with another licence", judgeCitation(without("cff", "license: CC0-1.0", "license: Apache-2.0")), 1],
  ["CITATION.cff with another version than the draft", judgeCitation(without("cff", 'version: "0.1"', 'version: "0.2"')), 2],
  ["the landing page names another draft than llms.txt", judgeCitation(without("index", "Public draft v0.1", "Public draft v0.2")), 1],

  ["isDate", [isDate("2026-12-17"), !isDate("2026-13-01"), !isDate("2026-02-29"), isDate("2028-02-29"), !isDate("26-12-17")].every(Boolean) ? [] : ["wrong"], 0],
  ["a merge commit names its pull request", pullRequestOf("Merge pull request #214 from vacationrentalprotocol/x") === "214" ? [] : ["wrong"], 0],
  ["a squash commit names its pull request", pullRequestOf("spec: something (#62)") === "62" ? [] : ["wrong"], 0],
  ["a commit without a pull request", pullRequestOf("Add three-state examples") === null ? [] : ["wrong"], 0],
  ["CITATION.cff is read", cffFields(surfaces.cff).preferred.authors.join() === "Rouiada Abbas" ? [] : ["wrong"], 0],
];

let failed = 0;
for (const [name, faults, expected] of cases) {
  const ok = faults.length === expected;
  if (!ok) failed += 1;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: expected ${expected} fault(s), got ${faults.length}: ${JSON.stringify(faults)}`}`);
}
if (failed > 0) {
  console.error(`\n${failed} of ${cases.length} changelog-check cases failed.`);
  process.exit(1);
}
console.log(`\nChangelog check: ${cases.length} cases OK.`);
