// A synthetic file handle lets us inject cancellation, concurrent changes and
// failed backups in a headless browser without granting access to a real folder.
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-library-"));
const input = path.join(work, "input"), root = path.join(work, "archive");
const data = path.join(root, "data", "library.js");
const url = file => pathToFileURL(path.join(root, file)).href;
const cli = (...args) => execFileSync(process.env.PYTHON || "python", ["-m", "interview_atlas", ...args]);

async function run() {
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, "2025-04-01-Garden.txt"),
    "Q: How did you compare the two beds?\nA: Measured the area <limit>.");
  cli("build", input, "--offline", "-o", root, "--library");
  const source = fs.readFileSync(data, "utf8");
  const browser = await chromium.launch({ executablePath: process.env.ATLAS_BROWSER || undefined,
    headless: true, args: ["--disable-background-networking", "--disable-sync"] });
  try {
    const p = await browser.newPage({ offline: true });
    const errors = [];
    p.on("pageerror", e => errors.push(e.name));
    p.setDefaultTimeout(8000);
    await p.goto(url("index.html") + "#review");
    await p.locator("#choices .choice").first().click();
    await p.getByRole("button", { name: "Edit summary" }).click();
    const edited = '花园 </script><script>window.injected=true</script> "🌱"';
    await p.fill("#field-summary", edited);
    await p.click("#editor button[type=submit]");
    await p.evaluate(initial => {
      window.disk = new Map([["library.js", initial]]);
      const folder = {
        getDirectoryHandle: async name => {
          if (!["data", "backups"].includes(name)) throw Error();
          return folder;
        },
        getFileHandle: async name => ({
          getFile: async () => new File([disk.get(name) || ""], name),
          createWritable: async () => {
            let buffer;
            return {
              write: async content => { buffer = content; },
              abort: async () => {},
              close: async () => {
                if (window.failBackup && name !== "library.js") throw Error();
                disk.set(name, buffer);
                if (window.race && name !== "library.js") disk.set("library.js", "changed");
              }
            };
          }
        })
      };
      window.showDirectoryPicker = async () => {
        if (window.cancelSave) throw new DOMException("Canceled", "AbortError");
        return folder;
      };
    }, source);
    await p.click("#saveState button");
    const save = p.getByRole("button", { name: "Save to library" });
    const message = p.locator("#export .modalHint");
    await p.evaluate(() => { window.cancelSave = true; });
    await save.click();
    await message.filter({ hasText: "canceled" }).waitFor();
    await p.evaluate(() => { window.cancelSave = false; window.failBackup = true; });
    await save.click();
    await message.filter({ hasText: "Could not verify" }).waitFor();
    assert.equal(await p.evaluate(() => disk.get("library.js")), source);
    await p.evaluate(() => { window.failBackup = false; window.race = true; });
    await save.click();
    await message.filter({ hasText: "library changed" }).waitFor();
    assert.equal(await p.evaluate(() => disk.get("library.js")), "changed");
    assert(await p.locator("#saveState").isVisible());
    await p.evaluate(initial => { window.race = false; disk.set("library.js", initial); }, source);
    await save.click();
    await message.filter({ hasText: "saved and verified" }).waitFor();
    const after = await p.evaluate(() => [...disk.entries()]);
    assert.equal(after.length, 3);
    assert(after.slice(1).every(([name, value]) => /^library-.*\.js$/.test(name) && value === source));
    assert(!after[0][1].includes("<"));
    assert(!await p.locator("#saveState").isVisible());
    fs.writeFileSync(data, after[0][1]);
    await save.click();
    assert.equal(await p.evaluate(() => disk.size), 3);

    const [download] = await Promise.all([
      p.waitForEvent("download"),
      p.getByRole("button", { name: "Download edited HTML" }).click()
    ]);
    await download.saveAs(path.join(root, "copy.html"));
    const next = path.join(work, "rebuilt");
    cli("upgrade", root);
    assert.equal(fs.readFileSync(data, "utf8"), after[0][1]);
    cli("build", input, "--offline", "--reuse", root, "-o", next);
    for (const target of [url("index.html"), url("copy.html"), pathToFileURL(path.join(next, "index.html")).href]) {
      await p.goto(target);
      assert.equal(await p.evaluate(() => JSON.parse(document.querySelector("#atlas").textContent)
        .sessions[0].summary), edited);
      assert.equal(await p.evaluate(() => window.injected), undefined);
      if (target !== url("index.html")) assert.equal(await p.locator("#master-loader").count(), 0);
    }
    assert.deepEqual(errors, []);
    console.log("Verified library save, backup, conflict protection, upgrade, HTML export and reuse.");
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(work, { recursive: true, force: true }));
