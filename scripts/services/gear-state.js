import { ID, t } from "../constants.js";

export const GEAR_FLAG = `flags.${ID}.gear`;
export const GEAR_TYPES = ["weapon", "armor", "shield", "consumable", "gear"];
// SWADE 5.1.0 constants.EQUIP_STATE. Checked against the published runtime in tests.
export const EQUIP = Object.freeze({ STORED: 0, CARRIED: 1, OFF_HAND: 2, EQUIPPED: 3, MAIN_HAND: 4, TWO_HANDS: 5 });
export const SLOTS = [
  ["head", "GearHead", "helmet-safety"], ["face", "GearFace", "mask"], ["neck", "GearNeck", "gem"],
  ["torso", "GearTorso", "shirt"], ["outer", "GearOuter", "shield-halved"], ["hands", "GearHands", "hand"],
  ["legs", "GearLegs", "person-walking"], ["feet", "GearFeet", "shoe-prints"],
  ["backpack", "GearBackpack", "bag-shopping"], ["belt", "GearBelt", "grip-lines"], ["pouch", "GearPouch", "box"],
  ["main", "GearMain", "hand-fist"], ["off", "GearOff", "hand"], ["secondary", "GearSecondary", "crosshairs"], ["holster", "GearHolster", "bullseye"]
].map(([id, label, icon], i) => ({ id, label, icon, left: i < 8 }));
export const UNASSIGNED = Object.freeze({ kind: "unassigned" });
// Read old built-in Backpack placements so they can be recovered from the Gear tab.
export const FORMER_BACKPACK = Object.freeze({ kind: "backpack", id: null });
export const isGear = item => GEAR_TYPES.includes(item?.type) && Number.isInteger(item.system?.equipStatus);
export const gearFlags = doc => doc.getFlag(ID, "gear") ?? {};
export const quantity = item => Number(item.system.quantity);
export const itemWeight = item => Number(item.system.weight) * quantity(item);
export const slotLabel = id => t(SLOTS.find(slot => slot.id === id)?.label ?? "GearSlot");
const ACCESSORY_SLOTS = ["face", "neck", "hands", "feet"];
const UTILITY_SLOTS = ["belt", "pouch"];
export const isUtilitySlot = id => UTILITY_SLOTS.includes(id);

// SWADE 5.1.0 identifies loose ammunition on Gear and reloadable magazines/batteries on Consumables.
export function isAmmunition(item) {
  return item.type === "gear" && item.system.isAmmo === true ||
    item.type === "consumable" && ["magazine", "battery"].includes(item.system.subtype);
}

export function supportsSlot(item, id) {
  if (isAmmunition(item)) return false;
  if (item.type === "weapon") return ["main", "off", "secondary", "holster"].includes(id);
  if (item.type === "shield") return id === "off";
  if (item.type === "gear" && id === "holster") return true;
  return (item.type === "armor" || item.type === "gear" && (item.system.equippable || id === "backpack" || isUtilitySlot(id) || ACCESSORY_SLOTS.includes(id))) &&
    SLOTS.some(slot => slot.id === id) && !["main", "off", "secondary", "holster"].includes(id);
}

export function compatibleSlots(item) {
  const config = gearFlags(item).config;
  if (Array.isArray(config?.slots)) return config.slots.filter(id => supportsSlot(item, id));
  if (item.type === "weapon") return ["main", "off", "secondary", "holster"];
  if (item.type === "shield") return ["off"];
  if (item.type === "gear") return ["backpack", ...UTILITY_SLOTS, ...ACCESSORY_SLOTS].filter(id => supportsSlot(item, id));
  if (item.type !== "armor") return [];
  const locations = item.system.locations ?? {};
  const slots = [];
  if (locations.head) slots.push("head");
  if (locations.torso) slots.push("torso", "outer");
  if (locations.arms) slots.push("hands");
  if (locations.legs) slots.push("legs");
  return [...new Set([...(slots.length ? slots : ["torso", "outer"]), ...ACCESSORY_SLOTS])];
}

export function containerRules(item, placement) {
  const raw = gearFlags(item).config?.container;
  const slot = placement?.kind === "slot" ? placement.id : null;
  const compatible = compatibleSlots(item);
  const automatic = isUtilitySlot(slot) || slot === "backpack";
  const configurable = item.type === "armor" || item.type === "gear" &&
    (compatible.includes("backpack") || compatible.includes("holster") || compatible.some(isUtilitySlot));
  const enabled = slot !== "head" && (automatic || configurable && raw?.enabled === true);
  return { enabled, types: raw?.types ?? [], maxQuantity: raw?.maxQuantity ?? null };
}

export function slotState(item, slot) {
  if (item.type === "weapon") {
    if (slot === "main") return (gearFlags(item).config?.twoHands ?? item.system.equipStatus === EQUIP.TWO_HANDS) ? EQUIP.TWO_HANDS : EQUIP.MAIN_HAND;
    if (slot === "off") return EQUIP.OFF_HAND;
    return EQUIP.CARRIED;
  }
  return item.type === "gear" && !item.system.equippable ? EQUIP.CARRIED : EQUIP.EQUIPPED;
}

export function storageList(actor) {
  const storages = gearFlags(actor).storages;
  return Array.isArray(storages) ? storages.filter(entry => typeof entry?.id === "string" && typeof entry.name === "string") : [];
}

/** Existing unorganized gear retains its native values until its owner moves it. */
export function gearSnapshot(actor) {
  const items = new Map(actor.items.filter(isGear).map(item => [item.id, item]));
  const storages = storageList(actor), storageIds = new Set(storages.map(storage => storage.id));
  const placements = new Map(), slots = new Map(), declared = new Map();
  for (const [id, item] of items) {
    const p = gearFlags(item).placement;
    const status = item.system.equipStatus;
    if (p?.kind === "slot" && compatibleSlots(item).includes(p.id) && status === slotState(item, p.id) && !slots.has(p.id)) {
      slots.set(p.id, id);
      placements.set(id, p);
    } else if ((p?.kind === "unassigned" || p?.kind === "storage" && storageIds.has(p.id)) && status === EQUIP.STORED) {
      placements.set(id, p);
    } else if (p?.kind === FORMER_BACKPACK.kind && status === EQUIP.CARRIED) {
      placements.set(id, FORMER_BACKPACK);
    } else if (p?.kind === "container" && items.has(p.id)) declared.set(id, p);
  }
  for (const [id, p] of declared) {
    const visited = new Set([id]);
    let cursor = p;
    while (cursor && !visited.has(cursor.id)) {
      visited.add(cursor.id);
      cursor = declared.get(cursor.id);
    }
    if (cursor) continue;
    const parent = items.get(p.id), item = items.get(id);
    const expected = parent.system.equipStatus === EQUIP.STORED ? EQUIP.STORED : EQUIP.CARRIED;
    if (item.system.equipStatus === expected) placements.set(id, p);
  }
  const legacy = [...items.values()].filter(item => !placements.has(item.id) && item.system.equipStatus !== EQUIP.STORED);
  return { items, placements, slots, storages, legacy };
}

export function childrenOf(placements, kind, id) {
  return [...placements].filter(([, p]) => p.kind === kind && p.id === id).map(([key]) => key);
}

export function contentsOf(placements, kind, id, depth = 0) {
  return childrenOf(placements, kind, id).flatMap(key => [{ id: key, depth }, ...contentsOf(placements, "container", key, depth + 1)]);
}

export function rawChildren(actor, id) {
  return actor.items.filter(item => {
    const placement = gearFlags(item).placement;
    return isGear(item) && placement?.kind === "container" && placement.id === id;
  });
}
