import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { ClassicLevel } from "classic-level";
import { zipSync, unzipSync } from "fflate";
import "./check.mjs";

const roots=["module.json","assets","scripts","templates","styles","lang","README.md","LICENSE","CHANGELOG.md","docs"];
const entries={};
async function add(file, archivePath = file) {
  const stat=await fs.stat(file);
  if(stat.isDirectory()) { for(const name of (await fs.readdir(file)).sort()) await add(path.join(file,name), path.join(archivePath,name)); return; }
  entries[archivePath.replaceAll("\\","/")]=[new Uint8Array(await fs.readFile(file)),{mtime:new Date(2000,0,1,0,0,0)}];
}

async function addItemPack(pack) {
  assert.equal(pack.type, "Item");
  const items = JSON.parse(await fs.readFile(`pack-sources/${pack.name}.json`, "utf8"));
  assert.ok(items.length > 0, `${pack.name} must contain items`);
  assert.equal(new Set(items.map(item => item._id)).size, items.length, `Duplicate item ID in ${pack.name}`);
  const records = items.map(item => {
    assert.match(item._id, /^[A-Za-z0-9]{16}$/);
    return [`!items!${item._id}`, item];
  });
  const folder = await fs.mkdtemp(path.join("dist", ".pack-"));
  const db = new ClassicLevel(folder, { valueEncoding: "json" });
  try {
    await db.batch(records.map(([key, value]) => ({ type: "put", key, value })));
    await db.close();
    for (const name of (await fs.readdir(folder)).sort()) {
      // Foundry needs the journal (e.g. 000003.log). The session log and lock are temporary.
      if (!["LOCK", "LOG", "LOG.old"].includes(name)) await add(path.join(folder, name), path.join(pack.path, name));
    }
    await db.open({ createIfMissing: false });
    assert.deepEqual(new Map(await db.iterator().all()), new Map(records));
  } finally {
    await db.close();
    for (const name of await fs.readdir(folder)) await fs.unlink(path.join(folder, name));
    await fs.rmdir(folder);
  }
}

await fs.mkdir("dist", { recursive: true });
for(const file of roots)await add(file);
const manifest = JSON.parse(await fs.readFile("module.json", "utf8"));
for (const pack of manifest.packs) await addItemPack(pack);
const zip=zipSync(entries,{level:9});
const unpacked=unzipSync(zip);
assert.ok(unpacked["module.json"]);
assert.ok(unpacked["assets/element.svg"], "Bundled fallback icon must be installable");
assert.ok(unpacked["assets/body-silhouette.svg"], "The Gear silhouette must be installable");
assert.ok(unpacked["assets/new_default.jpg"], "The default Gear character art must be installable");
for (const pack of manifest.packs) assert.ok(unpacked[`${pack.path}/CURRENT`], `Missing ${pack.name} database`);
assert.equal(JSON.parse(new TextDecoder().decode(unpacked["module.json"])).id,"dominion-aetherics-sheet");
for(const name of Object.keys(unpacked))assert.ok(!name.startsWith(".")&&!/node_modules|\.reference|package-lock|tests\//.test(name));
await fs.writeFile("dist/module.zip",zip);
await fs.copyFile("module.json","dist/module.json");
const sums=[];
for(const name of ["module.json","module.zip"])sums.push(`${createHash("sha256").update(await fs.readFile("dist/"+name)).digest("hex")}  ${name}`);
await fs.writeFile("dist/SHA256SUMS.txt",sums.join("\n")+"\n");
console.log(`Built dist/module.zip: ${Object.keys(unpacked).length} files, ${zip.length} bytes; manifest at ZIP root.`);
