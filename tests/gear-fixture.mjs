import { readFileSync } from "node:fs";
import vm from "node:vm";
import { ID } from "../scripts/constants.js";
import { Actor } from "./helpers.mjs";

const upstream = readFileSync(".reference/runtime/swade.js", "utf8");
export const nativeEquip = Object.fromEntries([...upstream.match(/EQUIP_STATE: \{([\s\S]*?)\n    \}/)[1].matchAll(/([A-Z_]+): (\d+)/g)].map(([, key, value]) => [key, Number(value)]));
const models = Object.fromEntries(["Armor", "Weapon", "Shield", "Gear", "Consumable", "Vehicle", "Group"].map(name => [`${name}Data`, class {}]));
const runtime = vm.createContext({ ...models, constants: { EQUIP_STATE: nativeEquip, ARMOR_STACKING: { CORE: "core" } }, game: { settings: { get: () => "core" } } });
vm.runInContext("Array.prototype.partition = function(predicate) { return [this.filter(x => !predicate(x)), this.filter(predicate)]; };", runtime);
export function swadeMethod(name) {
  const method = upstream.match(new RegExp(`\\n    ${name}\\([^\\n]*?\\) \\{[\\s\\S]*?\\n    \\}`))[0];
  return vm.runInContext(`({${method}}).${name}`, runtime);
}

export function swadePhysicalPreUpdate() {
  const physical = upstream.match(/class SwadePhysicalItemData extends SwadeBaseItemData \{[\s\S]*?\n\}/)[0];
  const method = physical.match(/\n    async _preUpdate\([\s\S]*?\n    \}/)[0];
  const context = vm.createContext({ constants: { EQUIP_STATE: nativeEquip }, foundry: { utils: {
    diffObject: (_original, changed) => changed,
    hasProperty: (data, key) => Object.hasOwn(data, key), getProperty: (data, key) => data[key]
  } } });
  return vm.runInContext(`(class extends (class { async _preUpdate() {} }) {${method}}).prototype._preUpdate`, context);
}

let serial = 0;
export class GearItem {
  documentName = "Item";
  constructor(actor, id, type, { name = id, system = {}, flags = {}, effects = [], img = "icons/svg/item-bag.svg" } = {}) {
    this.actor = actor; this.parent = actor; this.id = id; this.type = type; this.name = name; this.img = img;
    this.uuid = `${actor?.uuid ? `${actor.uuid}.` : ""}Item.${id}`;
    this.flags = structuredClone(flags); this.effects = structuredClone(effects); this.sheet = { render: () => {} };
    const model = models[`${type[0].toUpperCase()}${type.slice(1)}Data`];
    this.system = Object.assign(new model(), { equipStatus: 0, weight: 1, quantity: 1, ...system });
    actor?.items.push(this);
  }
  getFlag(namespace, key) { return this.flags[namespace]?.[key]; }
  get canGrantItems() { return true; } // SWADE treats every physical item as grant-capable.
  get grantsItems() { return this.system.grants ?? []; }
  testUserPermission(user, permission) { return this.actor?.testUserPermission(user, permission) ?? true; }
  toObject() { return structuredClone({ _id: this.id, type: this.type, name: this.name, img: this.img, system: this.system, flags: this.flags, effects: this.effects }); }
}

function put(doc, path, value) {
  const parts = path.split("."); let target = doc;
  for (const part of parts.slice(0, -1)) { target[part] ??= {}; target = target[part]; }
  target[parts.at(-1)] = structuredClone(value);
}

export class GearActor extends Actor {
  itemWrites = [];
  get itemTypes() { return Object.groupBy(this.items, item => item.type); }
  async updateEmbeddedDocuments(type, updates) {
    if (type !== "Item") return super.updateEmbeddedDocuments(type, updates);
    this.itemWrites.push(structuredClone(updates));
    return updates.map(({ _id, ...changes }) => {
      const item = this.items.get(_id);
      for (const [path, value] of Object.entries(changes)) put(item, path, value);
      return item;
    });
  }
  async createEmbeddedDocuments(type, sources) {
    if (type !== "Item") return super.createEmbeddedDocuments(type, sources);
    if (this.rejectCreate) throw new Error("test create failure");
    return sources.map(source => {
      const item = new GearItem(this, `new${++serial}`, source.type, source);
      if (this.type === "npc" && item.type === "weapon") item.system.equipStatus = nativeEquip.MAIN_HAND;
      if (this.type === "npc" && item.type === "armor") item.system.equipStatus = nativeEquip.EQUIPPED;
      return item;
    });
  }
  async deleteEmbeddedDocuments(type, ids) {
    if (type !== "Item") return super.deleteEmbeddedDocuments(type, ids);
    this.items = this.items.filter(item => !ids.includes(item.id));
  }
}

export const makeGear = (actor, id, type, system = {}, config) => new GearItem(actor, id, type, {
  system, flags: config ? { [ID]: { gear: { config } } } : {}
});
