import { readFile, writeFile, mkdir, mkdtemp, rm, realpath } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";
import { plainPunctuation } from "../src/contracts.mjs";

const [configPath, acceptedPath, outputPath] = process.argv.slice(2);
if (!configPath || !acceptedPath || !outputPath) throw new Error("Usage: node bin/export-source-patch.mjs CONFIG ACCEPTED_REFINEMENTS_JSON OUTPUT_PATCH");
const config = JSON.parse(await readFile(path.resolve(configPath), "utf8"));
const accepted = JSON.parse(await readFile(path.resolve(acceptedPath), "utf8"));
if (!accepted.operations.length) throw new Error("No confirmed refinements to export");
const sourceRoot = await realpath(config.sourceRoot);
const directory = await mkdtemp(path.join(os.tmpdir(), "ui-loop-patch-"));
const files = new Map();
const copyNormalizations = [];

/** Export only explicit source mappings; never ask a model to mutate arbitrary production code. */
try {
  for (const operation of accepted.operations) {
    const region = config.regions.find(r => r.id === operation.region);
    if (operation.kind !== "text" || !region?.source) throw new Error(`No text source mapping for ${operation.region}`);
    const mapping = region.source;
    const value = plainPunctuation(operation.value);
    if (value !== operation.value) copyNormalizations.push({ region: operation.region, testedValue: operation.value, exportedValue: value, note: "Conventional punctuation applied during export; the recorded model experiment is retained verbatim." });
    const absolute = await realpath(path.resolve(sourceRoot, mapping.file));
    if (!absolute.startsWith(sourceRoot + path.sep) || !/\.[cm]?[jt]sx?$/.test(absolute)) throw new Error("Source mapping must resolve to code inside sourceRoot");
    if (!files.has(mapping.file)) {
      const original = await readFile(absolute, "utf8");
      files.set(mapping.file, { original, updated: original, sha256: createHash("sha256").update(original).digest("hex") });
    }
    const file = files.get(mapping.file);
    if (!mapping.find || file.updated.split(mapping.find).length !== 2) throw new Error(`Source match is missing or ambiguous: ${mapping.file}`);
    let replacement;
    if (mapping.format === "jsx-attribute") {
      if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(mapping.attribute)) throw new Error("Invalid JSX attribute mapping");
      replacement = `${mapping.attribute}={${JSON.stringify(value)}}`;
    } else if (mapping.format === "string-literal") replacement = JSON.stringify(value);
    else if (mapping.format === "jsx-text") replacement = `{${JSON.stringify(value)}}`;
    else throw new Error("Unsupported source mapping format");
    file.updated = file.updated.replace(mapping.find, replacement);
  }
  const chunks = [];
  for (const [relative, file] of files) {
    for (const [side, contents] of [["a", file.original], ["b", file.updated]]) {
      const target = path.join(directory, side, relative);
      await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, contents);
    }
    try {
      await promisify(execFile)("git", ["diff", "--no-index", "--no-prefix", "--", `a/${relative}`, `b/${relative}`], { cwd: directory });
    } catch (error) {
      if (error.code !== 1 || !error.stdout) throw error;
      chunks.push(error.stdout);
    }
  }
  const target = path.resolve(outputPath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, chunks.join("\n"));
  await writeFile(`${target}.provenance.json`, JSON.stringify({ sourceRoot, files: [...files].map(([file, value]) => ({ file, expectedOriginalSha256: value.sha256 })), acceptedRefinements: path.resolve(acceptedPath), copyNormalizations }, null, 2));
  console.log(`Exported ${files.size} source file(s): ${target}. Source checkout was not modified.`);
} finally { await rm(directory, { recursive: true, force: true }); }
