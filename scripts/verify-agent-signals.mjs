#!/usr/bin/env node
// Agent signals: Content-Signal in robots.txt and Markdown for
// Accept: text/markdown (middleware.js). Offline; no network.
//
// - every User-agent group in robots.txt carries one Content-Signal line
// - middleware.js answers Markdown only when text/markdown is preferred, and
//   every twin it can name for a published page exists in the repository
// - the HTML paths it covers send Vary: Accept (vercel.json)

import { existsSync, readFileSync, readdirSync } from "node:fs";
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

if (failed) {
  console.error(`\n${failed} agent-signal check(s) failed.`);
  process.exit(1);
}
console.log("\nAgent signals OK.");
