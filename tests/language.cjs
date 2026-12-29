// Local-file storage is not available in every browser or profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

async function check() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-language-"));
  const input = path.join(root, "transcripts");
  const output = path.join(root, "archive");
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, "sample.txt"), "What did you measure?\nI measured latency.");
  execFileSync(process.env.PYTHON || "python", ["-m", "interview_atlas", "build", input, "-o", output]);
  const url = pathToFileURL(path.join(output, "index.html")).href;
  const browser = await chromium.launch({ executablePath: process.env.ATLAS_BROWSER || undefined, headless: true });
  try {
    for (const storage of ["available", "blocked", "invalid"]) {
      const context = await browser.newContext({ offline: true });
      await context.addInitScript(mode => {
        if (mode === "blocked") {
          Object.defineProperty(window, "localStorage", { get() { throw new Error("Storage disabled"); } });
        } else if (mode === "invalid") {
          localStorage.setItem("interview-atlas.language", "unrecognized");
        }
      }, storage);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const language = async () => {
        await page.waitForSelector("#translate");
        return page.locator("html").getAttribute("lang");
      };
      await page.goto(url);
      assert.equal(await language(), "en");
      await page.click("#translate");
      assert.equal(await language(), "zh-CN");
      await page.reload();
      assert.equal(await language(), storage === "available" ? "zh-CN" : "en");
      if (storage === "available") {
        await page.click("#translate");
        await page.reload();
        assert.equal(await language(), "en");
      }
      assert.deepEqual(errors, []);
      await context.close();
      console.log("PASS", storage);
    }
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
