#!/usr/bin/env node
// Every workflow's Node version must equal .nvmrc, and .nvmrc is why this repo has one.
//
// WHAT THIS IS FOR, and it is not tidiness. Workflows can each declare their own NODE_VERSION, and
// nothing tells a developer working locally when a workflow's declared version has drifted from theirs.
// `engines` gives only a floor, which a machine running Node 25 satisfies, so the local runtime can be several
// majors ahead of the one that gates while every declared constraint is met.
//
// That gap has a real cost: a coverage figure is a property of the runtime, so the same file can measure
// comfortably above its floor on one Node major and below it on another. A per-file coverage gate can
// therefore pass locally and fail in CI on the same code, which reads as a rule violation when it is
// really a version mismatch.
//
// .nvmrc fixes the half a tool can fix: nvm, fnm, volta and asdf all read it, so a developer who uses any
// of them lands on the version CI runs without being told. This gate fixes the other half, which is that
// the file only helps while it agrees with the workflows. Independent copies of a version string drift,
// and the drift is silent until a job behaves differently from the one beside it.
//
// It deliberately does NOT rewrite the workflows to read .nvmrc directly. That would be the tidier shape,
// and it would change how every job resolves its runtime for a benefit this gate already delivers.

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const NVMRC = join(ROOT, ".nvmrc");
const WORKFLOWS = join(ROOT, ".github", "workflows");

if (!existsSync(NVMRC)) {
  console.error("FAIL node-version: .nvmrc is missing. It is what points a local runtime at the version CI gates on.");
  process.exit(1);
}
const want = readFileSync(NVMRC, "utf8").trim();
if (!/^\d+$/.test(want)) {
  console.error(`FAIL node-version: .nvmrc reads ${JSON.stringify(want)}, which is not a bare major version.`);
  process.exit(1);
}

if (!existsSync(WORKFLOWS)) {
  console.error("FAIL node-version: no .github/workflows directory, so this gate checked nothing.");
  process.exit(1);
}

const declared = [];
for (const name of readdirSync(WORKFLOWS)) {
  if (!name.endsWith(".yml") && !name.endsWith(".yaml")) continue;
  const body = readFileSync(join(WORKFLOWS, name), "utf8");
  // Two spellings are in use across these repos: an env var the steps interpolate, and a literal on the
  // setup-node step. Both are read, because a gate that knows one style passes a repo written in the
  // other while checking nothing.
  for (const m of body.matchAll(/^\s*NODE_VERSION:\s*"?(\d+)"?\s*$/gm)) {
    declared.push({ file: name, version: m[1], how: "NODE_VERSION" });
  }
  for (const m of body.matchAll(/node-version:\s*['"](\d+)['"]/g)) {
    declared.push({ file: name, version: m[1], how: "node-version" });
  }
}

// A gate that finds nothing to compare reads exactly like a passing gate.
if (declared.length === 0) {
  console.error(
    "FAIL node-version: no workflow declares NODE_VERSION, so nothing was compared against .nvmrc.\n" +
      "  Either the workflows stopped pinning a version, or this gate's pattern no longer matches how they do it.",
  );
  process.exit(1);
}

const wrong = declared.filter((d) => d.version !== want);
if (wrong.length > 0) {
  console.error(`FAIL node-version: ${wrong.length} workflow declaration(s) disagree with .nvmrc (${want}):\n`);
  for (const w of wrong) console.error(`  ${w.file}: ${w.how} ${w.version}`);
  console.error(
    "\nA local runtime follows .nvmrc and CI follows the workflow, so while these disagree a developer is\n" +
      "testing on one version and gating on another. Coverage, and anything else that depends on which code\n" +
      "paths execute, will differ between them without either side looking wrong.",
  );
  process.exit(1);
}

console.log(`ok   node-version: .nvmrc (${want}) matches all ${declared.length} workflow declaration(s)`);

// "engines" states the Node floor for `npm run deploy`, which runs .ts files under plain node. Node does that
// without a flag from 22.18 on the 22 line and from 23.6 on the 23 line; an earlier Node stops with
// ERR_UNKNOWN_FILE_EXTENSION. package.json and the root package in package-lock.json carry the same range.
const NODE_RANGE = ">=22.18.0 <23 || >=23.6.0";
const readJson = (name) => JSON.parse(readFileSync(join(ROOT, name), "utf8"));
const stated = [
  { file: "package.json", range: readJson("package.json").engines?.node },
  { file: "package-lock.json", range: readJson("package-lock.json").packages?.[""]?.engines?.node },
];
const off = stated.filter((s) => s.range !== NODE_RANGE);
if (off.length > 0) {
  console.error(`FAIL node-version: "engines.node" must read ${JSON.stringify(NODE_RANGE)}:\n`);
  for (const s of off) console.error(`  ${s.file}: ${JSON.stringify(s.range) ?? "none"}`);
  process.exit(1);
}
console.log(`ok   node-version: engines.node reads ${NODE_RANGE} in package.json and package-lock.json`);
