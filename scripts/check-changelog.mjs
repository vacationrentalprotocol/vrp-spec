#!/usr/bin/env node
// CHANGELOG.md, the dated record of every change to the protocol text (the
// files under spec/, schemas/ and contexts/), and the citation line.
//
// Default (part of `npm test`; offline: no git, no clock, no network):
// - every table line of CHANGELOG.md is the header, the separator or a
//   well-formed row: a date, what changed (opening with one of four kinds, in
//   bold), the documents (each under spec/, schemas/ or contexts/) and a
//   record whose first link is the change itself, a pull request or a commit
//   of this repository
// - no row is dated later than the row above it
// - the citation line is the same, character for character, on the landing
//   page, in llms.txt, in README.md, in CHANGELOG.md and in CITATION.cff, and
//   CITATION.cff carries the same author, title, licence, address and version
//
// With a base ref (its own CI step on pull requests; needs the full history):
// - history: every change to the text that reached the base before this record
//   existed has its row, with the day (UTC) it was merged and exactly the
//   documents it changed, in the order the changes were merged
// - published rows stand: every row on the base is still there, unchanged, and
//   new rows are above it
// - a pull request that changes the text adds its row: the new rows name
//   exactly the documents the pull request changes, cite the pull request
//   (PR_NUMBER), and are dated on or after its last commit to the text and not
//   after today (UTC)
//
// Usage: node scripts/check-changelog.mjs [<base-ref>]
// scripts/verify-changelog-check.mjs holds the cases for the rules below.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const CITE = "Rouiada Abbas, Vacation Rental Protocol, CC0, https://vacationrentalprotocol.com";
export const TEXT = ["spec", "schemas", "contexts"];
export const KINDS = ["Added", "Changed", "Correction", "Editorial"];
export const GH = "https://github.com/vacationrentalprotocol/vrp-spec";
const HEADER = "| Date | What changed | Documents | Record |";
const SEPARATOR = "| --- | --- | --- | --- |";
const WHAT = new RegExp(`^\\*\\*(${KINDS.join("|")})\\.\\*\\* (\\S.*)$`);
const DOCUMENT = /^`((?:spec|schemas|contexts)\/[A-Za-z0-9._/-]+)`$/;
const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;

export function isDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [y, m, d] = text.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

// The rows of the table, top to bottom, and what is wrong with any table line.
export function parseChangelog(markdown) {
  const rows = [];
  const faults = [];
  let header = false;
  markdown.split("\n").forEach((line, index) => {
    if (!line.startsWith("|")) return;
    if (line === HEADER) return void (header = true);
    if (line === SEPARATOR) return;
    const where = `CHANGELOG.md line ${index + 1}`;
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length !== 6 || cells[0] !== "" || cells[5] !== "") {
      return void faults.push(`${where}: a row has four cells (date, what changed, documents, record) and no "|" inside a cell`);
    }
    const [, date, whatCell, documentsCell, record] = cells;
    if (line !== `| ${date} | ${whatCell} | ${documentsCell} | ${record} |`) faults.push(`${where}: one space on each side of every "|"`);
    if (!isDate(date)) faults.push(`${where}: "${date}" is not a date (YYYY-MM-DD)`);
    const [, kind, what] = whatCell.match(WHAT) || [];
    if (!kind) faults.push(`${where}: "What changed" opens with the kind in bold, then says what changed: **${KINDS.join(".** / **")}.** …`);
    const documents = [];
    for (const item of documentsCell.split(", ")) {
      const match = item.match(DOCUMENT);
      if (!match) faults.push(`${where}: documents are paths under ${TEXT.join("/, ")}/ in backticks, separated by ", ": ${item || "(none)"}`);
      else if (documents.includes(match[1])) faults.push(`${where}: ${match[1]} is named twice`);
      else documents.push(match[1]);
    }
    const links = [...record.matchAll(LINK)];
    if (links.map((link) => link[0]).join(", ") !== record) faults.push(`${where}: the record is one or more links, separated by ", "`);
    const [, label, target] = links[0] || [];
    const pull = (target || "").match(new RegExp(`^${GH}/pull/(\\d+)$`));
    const commit = (target || "").match(new RegExp(`^${GH}/commit/([0-9a-f]{40})$`));
    let change = null;
    if (pull && label === `#${pull[1]}`) change = { pr: pull[1] };
    else if (commit && /^[0-9a-f]{7,40}$/.test(label) && commit[1].startsWith(label)) change = { sha: commit[1] };
    else faults.push(`${where}: the record starts with the change itself: [#N](${GH}/pull/N), or [abc1234](${GH}/commit/<the full id>) where there is no pull request`);
    rows.push({ line, where, date, kind, what, documents, change });
  });
  if (!header) faults.push(`CHANGELOG.md: the table header is missing: ${HEADER}`);
  if (rows.length === 0) faults.push("CHANGELOG.md: the table has no rows");
  return { rows, faults };
}

// Newest at the top: no row is dated later than the row above it.
export function judgeOrder(rows) {
  const faults = [];
  for (let i = 1; i < rows.length; i += 1) {
    if (rows[i].date > rows[i - 1].date) faults.push(`${rows[i].where}: dated ${rows[i].date}, later than the row above it (${rows[i - 1].date})`);
  }
  return faults;
}

// The fields of CITATION.cff this repository relies on. The file is YAML of
// one known shape, read without a YAML library (the repository has no npm
// dependencies).
export function cffFields(text) {
  const body = text.split("\n").filter((line) => !line.startsWith("#")).join("\n");
  const [top, preferred = ""] = body.split(/^preferred-citation:[ \t]*$/m);
  const value = (block, indent, key) => (block.match(new RegExp(`^${indent}${key}: "?([^"\\n]*?)"?$`, "m")) || [])[1];
  const authors = (block) =>
    [...block.matchAll(/^\s*- family-names: "?([^"\n]*?)"?\n\s*given-names: "?([^"\n]*?)"?$/gm)].map((m) => `${m[2]} ${m[1]}`);
  return {
    cffVersion: value(top, "", "cff-version"),
    message: value(top, "", "message"),
    title: value(top, "", "title"),
    version: value(top, "", "version"),
    url: value(top, "", "url"),
    authors: authors(top),
    preferred: {
      type: value(preferred, "  ", "type"),
      title: value(preferred, "  ", "title"),
      version: value(preferred, "  ", "version"),
      license: value(preferred, "  ", "license"),
      url: value(preferred, "  ", "url"),
      authors: authors(preferred),
    },
  };
}

// One citation line on every surface, and a CITATION.cff that says the same.
export function judgeCitation({ index, llms, readme, changelog, cff }) {
  const faults = [];
  const hasLine = (text, line) => text.split("\n").includes(line);
  if (!index.includes(`<code id="cite-text">${CITE}</code>`)) faults.push(`index.html: the citation line is <code id="cite-text">${CITE}</code>`);
  if (!hasLine(llms, `Cite as: ${CITE}`)) faults.push(`llms.txt: a line "Cite as: ${CITE}"`);
  if (!hasLine(readme, CITE)) faults.push(`README.md: the citation line on a line of its own: ${CITE}`);
  if (!hasLine(changelog, CITE)) faults.push(`CHANGELOG.md: the citation line on a line of its own: ${CITE}`);

  const draft = (llms.match(/^Current draft: v(\S+)$/m) || [])[1];
  const stamp = (index.match(/Public draft v([\d.]+) &middot; updated/) || [])[1];
  if (!draft) faults.push('llms.txt: a line "Current draft: v<version>"');
  if (stamp !== draft) faults.push(`index.html says "Public draft v${stamp}", llms.txt says "Current draft: v${draft}"`);

  const fields = cffFields(cff);
  const want = (name, got, expected) => {
    if (got !== expected) faults.push(`CITATION.cff: ${name} is ${JSON.stringify(expected)}, not ${JSON.stringify(got)}`);
  };
  want("cff-version", fields.cffVersion, "1.2.0");
  want("message", fields.message, `To cite the Vacation Rental Protocol, use: ${CITE}`);
  for (const [where, block] of [["", fields], ["preferred-citation ", fields.preferred]]) {
    want(`${where}title`, block.title, "Vacation Rental Protocol");
    want(`${where}version`, block.version, draft);
    want(`${where}url`, block.url, "https://vacationrentalprotocol.com");
    want(`${where}authors`, block.authors.join("; "), "Rouiada Abbas");
  }
  want("preferred-citation type", fields.preferred.type, "standard");
  want("preferred-citation license", fields.preferred.license, "CC0-1.0");
  const built = `${fields.preferred.authors[0]}, ${fields.preferred.title}, CC0, ${fields.preferred.url}`;
  if (built !== CITE) faults.push(`CITATION.cff: author, title and address give "${built}", the citation line is "${CITE}"`);
  return faults;
}

export const pullRequestOf = (subject) => (subject.match(/^Merge pull request #(\d+) /) || subject.match(/\(#(\d+)\)$/) || [])[1] || null;
const nameOf = (commit) => (commit.pr ? `pull request #${commit.pr}` : `commit ${commit.sha.slice(0, 7)}`);
const cites = (row, commit) => Boolean(row.change) && (commit.pr ? row.change.pr === commit.pr : row.change.sha === commit.sha);
const sameSet = (a, b) => a.length === b.length && a.every((item) => b.includes(item));

// History: `commits` are the changes to the text that reached the base branch
// before the record existed, newest first: { sha, pr, date, files }.
export function judgeHistory(rows, commits) {
  const faults = [];
  let above = -1;
  for (const commit of commits) {
    const mine = rows.map((row, index) => ({ row, index })).filter(({ row }) => cites(row, commit));
    if (mine.length === 0) {
      faults.push(`no row for ${nameOf(commit)}, merged ${commit.date}, which changed ${commit.files.join(", ")}`);
      continue;
    }
    for (const { row } of mine) {
      if (row.date !== commit.date) faults.push(`${row.where}: ${nameOf(commit)} was merged ${commit.date}, the row says ${row.date}`);
    }
    const named = [...new Set(mine.flatMap(({ row }) => row.documents))];
    if (!sameSet(named, commit.files)) {
      faults.push(`${mine[0].row.where}: ${nameOf(commit)} changed ${commit.files.join(", ")}; the row names ${named.join(", ")}`);
    }
    if (mine[0].index <= above) faults.push(`${mine[0].row.where}: ${nameOf(commit)} is out of order: rows are in the order the changes were merged, newest at the top`);
    above = mine[mine.length - 1].index;
  }
  return faults;
}

// Published rows stand: the rows on the base are the last rows of the table.
export function judgePublished(baseRows, rows) {
  if (rows.length < baseRows.length) return [`CHANGELOG.md: ${baseRows.length - rows.length} published row(s) removed; published rows are not rewritten`];
  const tail = rows.slice(rows.length - baseRows.length);
  const moved = baseRows.filter((row, index) => tail[index].line !== row.line);
  if (moved.length === 0) return [];
  return [
    `CHANGELOG.md: ${moved.length} published row(s) changed, removed or moved. Published rows are not rewritten: put a mistake right with a new row at the top. First one: ${moved[0].line.slice(0, 120)}`,
  ];
}

// A pull request: `added` are the rows it adds, `commits` the history commits
// (their rows are judged by judgeHistory), `changed` the text files it changes.
export function judgePullRequest({ added, commits, changed, lastTextDate, today, pr }) {
  const faults = [];
  const fresh = added.filter((row) => !commits.some((commit) => cites(row, commit)));
  const example = `| ${today} | **<${KINDS.join(" / ")}>.** <what changed, in one or two sentences> | ${changed.map((f) => `\`${f}\``).join(", ") || "`spec/…`"} | [#${pr || "N"}](${GH}/pull/${pr || "N"}) |`;
  if (changed.length > 0 && fresh.length === 0) {
    faults.push(`this pull request changes the protocol text (${changed.join(", ")}) and adds no row to CHANGELOG.md. Add one at the top of the table:\n    ${example}`);
    return faults;
  }
  if (changed.length > 0) {
    const named = [...new Set(fresh.flatMap((row) => row.documents))];
    const missing = changed.filter((file) => !named.includes(file));
    const extra = named.filter((file) => !changed.includes(file));
    if (missing.length > 0) faults.push(`CHANGELOG.md: this pull request changes ${missing.join(", ")}, and no new row names ${missing.length > 1 ? "them" : "it"}`);
    if (extra.length > 0) faults.push(`CHANGELOG.md: a new row names ${extra.join(", ")}, which this pull request does not change`);
  }
  for (const row of fresh) {
    if (row.date > today) faults.push(`${row.where}: dated ${row.date}, after today (${today} UTC)`);
    if (lastTextDate && row.date < lastTextDate) faults.push(`${row.where}: dated ${row.date}, before this pull request's last commit to the text (${lastTextDate} UTC)`);
    if (pr && !(row.change && row.change.pr === String(pr))) faults.push(`${row.where}: the record of a new row starts with this pull request: [#${pr}](${GH}/pull/${pr})`);
  }
  return faults;
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", env: { ...process.env, TZ: "UTC" }, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
}
const lines = (text) => text.split("\n").filter(Boolean);
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

// The changes to the text on `tip`'s first-parent line, newest first. The first
// parent of a commit on the base branch is the branch as it was before, so one
// entry is one merge. Dates are committer dates in UTC.
function textCommits(tip) {
  return lines(git(["log", "--first-parent", "--format=%H", tip, "--", ...TEXT])).map((sha) => {
    let parent = EMPTY_TREE;
    try {
      parent = git(["rev-parse", "--verify", "--quiet", `${sha}^1`]);
    } catch {
      // The root commit: compare with the empty tree.
    }
    return {
      sha,
      pr: pullRequestOf(git(["log", "-1", "--format=%s", sha])),
      date: git(["log", "-1", "--format=%cd", "--date=format-local:%Y-%m-%d", sha]),
      files: lines(git(["diff", "--no-renames", "--name-only", parent, sha, "--", ...TEXT])),
    };
  });
}

function main() {
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const base = process.argv[2];
  const changelog = read("CHANGELOG.md");
  const { rows, faults } = parseChangelog(changelog);
  faults.push(...judgeOrder(rows));
  faults.push(...judgeCitation({ index: read("index.html"), llms: read("llms.txt"), readme: read("README.md"), changelog, cff: read("CITATION.cff") }));
  const notes = [`${rows.length} rows, each with its date, its kind, its documents and its record`, "the citation line is the same on every surface, and CITATION.cff agrees with it"];

  if (base) {
    const head = git(["rev-parse", "HEAD"]);
    const mergeBase = git(["merge-base", base, "HEAD"]);
    // History ends where the record begins: at the first parent of the commit
    // that added CHANGELOG.md to the base branch, or at the base itself while
    // the base has no record.
    const added = lines(git(["log", "--first-parent", "-m", "--diff-filter=A", "--format=%H", base, "--", "CHANGELOG.md"]));
    const commits = textCommits(added.length > 0 ? `${added[added.length - 1]}^1` : base);
    faults.push(...judgeHistory(rows, commits));
    notes.push(`history: ${commits.length} changes to the text before the record began, each with its row`);

    let baseRows = [];
    try {
      baseRows = parseChangelog(git(["show", `${mergeBase}:CHANGELOG.md`])).rows;
    } catch {
      // The base has no CHANGELOG.md yet: every row is new.
    }
    const stand = judgePublished(baseRows, rows);
    faults.push(...stand);
    const changed = mergeBase === head ? [] : lines(git(["diff", "--no-renames", "--name-only", `${mergeBase}..HEAD`, "--", ...TEXT]));
    if (stand.length === 0) {
      const lastTextDate = changed.length > 0 ? git(["log", "-1", "--no-merges", "--format=%cd", "--date=format-local:%Y-%m-%d", `${mergeBase}..HEAD`, "--", ...changed]) : "";
      const pr = /^\d+$/.test(process.env.PR_NUMBER || "") ? process.env.PR_NUMBER : null;
      faults.push(
        ...judgePullRequest({ added: rows.slice(0, rows.length - baseRows.length), commits, changed, lastTextDate, today: new Date().toISOString().slice(0, 10), pr }),
      );
    }
    notes.push(`published rows stand: ${baseRows.length} on the base, ${rows.length - baseRows.length} new`);
    notes.push(changed.length > 0 ? `this change to the text has its row: ${changed.join(", ")}` : "this change does not touch the protocol text");
  }

  if (faults.length > 0) {
    console.error("check-changelog: FAIL");
    for (const fault of faults) console.error(`- ${fault}`);
    process.exit(1);
  }
  for (const note of notes) console.log(`  ok   ${note}`);
  console.log(`\nChangelog OK${base ? ` (against ${base})` : ""}.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) main();
