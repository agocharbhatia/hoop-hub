import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { plainPunctuation } from "../src/contracts.mjs";

const exec = promisify(execFile);
const script = fileURLToPath(new URL("../bin/export-source-patch.mjs", import.meta.url));

test("exported JSX copy patch applies cleanly and records its source fingerprint", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "ui-loop-export-test-"));
  try {
    await mkdir(path.join(directory, "app"));
    await writeFile(path.join(directory, "app", "Panel.tsx"), 'export const Panel = () => <header title="Old" />;\n');
    const config = { sourceRoot: directory, regions: [{ id: "title", source: { file: "app/Panel.tsx", find: 'title="Old"', format: "jsx-attribute", attribute: "title" } }] };
    await writeFile(path.join(directory, "config.json"), JSON.stringify(config));
    await writeFile(path.join(directory, "accepted.json"), JSON.stringify({ operations: [{ region: "title", kind: "text", value: 'New "quoted" copy' }] }));
    const patch = path.join(directory, "change.patch");
    await exec(process.execPath, [script, path.join(directory, "config.json"), path.join(directory, "accepted.json"), patch]);
    await exec("git", ["apply", "--check", patch], { cwd: directory });
    await exec("git", ["apply", patch], { cwd: directory });
    assert.match(await readFile(path.join(directory, "app", "Panel.tsx"), "utf8"), /title=\{"New \\"quoted\\" copy"\}/);
    const provenance = JSON.parse(await readFile(`${patch}.provenance.json`, "utf8"));
    assert.match(provenance.files[0].expectedOriginalSha256, /^[a-f0-9]{64}$/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("an ambiguous source match cannot produce a patch", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "ui-loop-export-test-"));
  try {
    await mkdir(path.join(directory, "app"));
    const original = 'const labels = ["Old", "Old"];\n';
    await writeFile(path.join(directory, "app", "Panel.tsx"), original);
    await writeFile(path.join(directory, "config.json"), JSON.stringify({ sourceRoot: directory, regions: [{ id: "title", source: { file: "app/Panel.tsx", find: '"Old"', format: "string-literal" } }] }));
    await writeFile(path.join(directory, "accepted.json"), JSON.stringify({ operations: [{ region: "title", kind: "text", value: "New" }] }));
    await assert.rejects(exec(process.execPath, [script, path.join(directory, "config.json"), path.join(directory, "accepted.json"), path.join(directory, "change.patch")]), /ambiguous/);
    assert.equal(await readFile(path.join(directory, "app", "Panel.tsx"), "utf8"), original);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("plain copy uses conventional punctuation without changing its factual words", () => {
  assert.equal(plainPunctuation("Track forecast hours—logged time plus assigned work—against each TA’s limit."), "Track forecast hours (logged time plus assigned work) against each TA's limit.");
});
