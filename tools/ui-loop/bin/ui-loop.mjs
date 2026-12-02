#!/usr/bin/env node
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { chromium } from "playwright";
import { validateConfig } from "../src/contracts.mjs";
import { observeRegions, installRefinements } from "../src/browser.mjs";
import { runLoop } from "../src/loop.mjs";

const [command, configPath, extra, refinementPath] = process.argv.slice(2);
const outputRoot = path.resolve(process.env.UI_LOOP_OUTPUT_DIR ?? path.join(os.tmpdir(), "hoop-hub-ui-loop"));
try {
  if (!["inspect", "run", "preview"].includes(command) || !configPath) {
    console.log("Usage: node bin/ui-loop.mjs inspect CONFIG [DIRECTORY] [REFINEMENTS_JSON]\n       node bin/ui-loop.mjs run CONFIG [DIRECTORY]\n       node bin/ui-loop.mjs preview CONFIG ACCEPTED_REFINEMENTS_JSON");
    process.exitCode = 1;
  } else {
    const config = validateConfig(JSON.parse(await readFile(path.resolve(configPath), "utf8")));
    if (command === "run") {
      const directory = path.resolve(extra ?? path.join(outputRoot, new Date().toISOString().replace(/[:.]/g, "-")));
      const state = await runLoop(config, directory);
      console.log(`Finished: ${state.status}\nEvidence: ${path.join(directory, "report.html")}`);
      if (["infrastructure_error", "budget_exhausted"].includes(state.status)) process.exitCode = 2;
    } else {
      const preview = command === "preview";
      const refinements = preview || refinementPath ? JSON.parse(await readFile(path.resolve(preview ? extra : refinementPath), "utf8")) : { regions: config.regions, operations: [] };
      const directory = path.resolve(preview ? path.join(outputRoot, "preview") : extra ?? path.join(outputRoot, "inspection"));
      await mkdir(directory, { recursive: true });
      const browser = await chromium.launch({ headless: !preview, ...(config.browserChannel ? { channel: config.browserChannel } : {}) });
      try {
        const context = await browser.newContext({ viewport: config.viewport, colorScheme: config.colorScheme ?? "light", reducedMotion: "reduce", deviceScaleFactor: 1 });
        if (config.auth) {
          const response = await context.request.post(config.auth.url, { data: config.auth.body });
          if (!response.ok()) throw new Error(`Login returned ${response.status()}`);
        }
        await context.addInitScript(installRefinements, refinements);
        if (config.readOnly) await context.route("**/*", route => ["GET", "HEAD", "OPTIONS"].includes(route.request().method()) ? route.continue() : route.abort());
        const page = await context.newPage();
        if (preview) {
          await page.goto(new URL(config.tasks[0].start, config.origin).href);
          console.log("Preview uses temporary browser refinements. Close the browser window when finished.");
          await page.waitForEvent("close", { timeout: 0 });
        } else {
          const observations = [];
          for (const task of config.tasks) {
            await page.setViewportSize(task.viewport ?? config.viewport);
            await page.goto(new URL(task.start, config.origin).href);
            await page.locator(task.ready ?? config.ready ?? "main").first().waitFor({ timeout: 15000 });
            await page.waitForTimeout(600);
            await page.screenshot({ path: path.join(directory, `${task.id}.png`), animations: "disabled" });
            observations.push({ taskId: task.id, actualPath: new URL(page.url()).pathname, regions: await observeRegions(page, config.regions), body: (await page.locator("body").innerText()).slice(0, 18000) });
          }
          await writeFile(path.join(directory, "inspection.json"), JSON.stringify(observations, null, 2));
          console.log(`Inspection saved: ${directory}. No model calls made.`);
        }
        await context.close();
      } finally { await browser.close(); }
    }
  }
} catch (error) { console.error(error.message); process.exitCode = 2; }
