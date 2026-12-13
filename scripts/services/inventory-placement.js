import { ID, assertActor, assertGM, queueFor, safeImage, t } from "../constants.js";
import { BACKPACK, EQUIP, GEAR_FLAG, GEAR_TYPES, SLOTS, UNASSIGNED, childrenOf, compatibleSlots, containerRules, contentsOf, gearFlags, gearSnapshot, isAmmunition, isGear, itemWeight, quantity, rawChildren, slotState, storageList } from "./gear-state.js";

const queues = new WeakMap();
const change = (actor, operation) => {
  assertActor(actor, true);
  return queueFor(queues, actor, async () => { assertActor(actor, true); return operation(); });
};
const fail = (key, data) => { throw new Error(t(key, data)); };
const placementPath = `${GEAR_FLAG}.placement`;
const samePlace = (a, b) => a?.kind === b.kind && (a.id ?? null) === (b.id ?? null);
const placementData = p => ({ kind: p.kind, id: p.id ?? null });
const readableItem = item => t("GearMissingItem", { name: item?.name ?? "" });

function getOwnedItem(actor, id) {
  const item = actor.items.get(id);
  if (!isGear(item)) throw new Error(readableItem(item));
  return item;
}

function validateDestination(snapshot, item, destination, amount) {
  const { items, placements, slots, storages } = snapshot;
  const { kind, id } = destination;
  if (kind === "unassigned" || kind === BACKPACK.kind) return;
  if (kind === "storage" && storages.some(storage => storage.id === id)) return;
  if (kind === "slot") {
    if (isAmmunition(item)) fail("GearAmmoInContainer");
    if (!compatibleSlots(item).includes(id) || amount !== 1) fail("GearIncompatibleSlot");
    const occupied = slots.get(id);
    if (occupied && occupied !== item.id) fail("GearOccupied", { name: items.get(occupied).name });
    const main = slots.get("main"), off = slots.get("off");
    if (id === "off" && main && main !== item.id && slotState(items.get(main), "main") === EQUIP.TWO_HANDS) fail("GearBothHands");
    if (id === "main" && off && off !== item.id && slotState(item, id) === EQUIP.TWO_HANDS) fail("GearBothHands");
    return;
  }
  if (kind !== "container" || !items.has(id)) fail("GearInvalidDestination");
  const parent = items.get(id), rules = containerRules(parent);
  if (!rules.enabled) fail("GearCannotHold", { name: parent.name });
  if (id === item.id || contentsOf(placements, "container", item.id).some(child => child.id === id)) fail("GearCycle");
  if (rules.types.length && !rules.types.includes(item.type)) fail("GearWrongCategory", { name: parent.name });
}

/** Compute placement and capacity changes before writing any documents. */
export function planGearMove(snapshot, item, destination, amount = quantity(item), copy = false) {
  const total = quantity(item), partial = !copy && amount < total;
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > total) fail("GearBadQuantity");
  // An installed magazine or embedded grant has a single owner. It cannot be split into two independent stacks.
  const grants = item.grantsItems?.length || item.getFlag("swade", "hasGranted")?.length;
  if (partial && (childrenOf(snapshot.placements, "container", item.id).length || item.getFlag("swade", "loadedAmmo") || grants)) fail("GearCannotSplit");
  const candidate = copy ? { id: null, type: item.type, system: item.system, getFlag: item.getFlag.bind(item) } : item;
  validateDestination(snapshot, candidate, destination, amount);
  if (!copy && samePlace(snapshot.placements.get(item.id), destination)) return { updates: [], partial: false };

  const placements = new Map(snapshot.placements);
  const incomingId = copy || partial ? Symbol("new gear") : item.id;
  placements.set(incomingId, placementData(destination));
  const weightOf = id => {
    if (id === incomingId) return Number(item.system.weight) * amount;
    if (partial && id === item.id) return Number(item.system.weight) * (total - amount);
    return itemWeight(snapshot.items.get(id));
  };
  const affected = new Set();
  const collectParents = p => {
    while (p?.kind === "container") {
      affected.add(p.id);
      p = placements.get(p.id);
    }
  };
  if (!copy) collectParents(snapshot.placements.get(item.id));
  collectParents(destination);
  for (const id of affected) {
    const parent = snapshot.items.get(id);
    const rules = containerRules(parent);
    const before = contentsOf(snapshot.placements, "container", id);
    const after = contentsOf(placements, "container", id);
    const oldWeight = before.reduce((sum, child) => sum + itemWeight(snapshot.items.get(child.id)), 0);
    const newWeight = after.reduce((sum, child) => sum + weightOf(child.id), 0);
    const oldQuantity = before.filter(child => child.depth === 0).reduce((sum, child) => sum + quantity(snapshot.items.get(child.id)), 0);
    const newQuantity = after.filter(child => child.depth === 0).reduce((sum, child) => {
      if (child.id === incomingId) return sum + amount;
      if (partial && child.id === item.id) return sum + total - amount;
      return sum + quantity(snapshot.items.get(child.id));
    }, 0);
    if (rules.maxWeight != null && newWeight - 1e-8 > rules.maxWeight && newWeight - 1e-8 > oldWeight) fail("GearWeightLimit", { name: parent.name });
    if (rules.maxQuantity != null && newQuantity > rules.maxQuantity && newQuantity > oldQuantity) fail("GearQuantityLimit", { name: parent.name });
  }

  const carried = id => {
    const p = placements.get(id);
    if (!p) return snapshot.items.get(id).system.equipStatus !== EQUIP.STORED;
    if (p.kind === "container") return carried(p.id);
    return p.kind === "slot" || p.kind === BACKPACK.kind;
  };
  let status = EQUIP.STORED;
  if (destination.kind === BACKPACK.kind) status = EQUIP.CARRIED;
  if (destination.kind === "slot") status = slotState(item, destination.id);
  if (destination.kind === "container" && carried(destination.id)) status = EQUIP.CARRIED;
  const updates = [];
  if (!copy && !partial) {
    updates.push({ _id: item.id, [placementPath]: placementData(destination), "system.equipStatus": status });
    const nestedStatus = status === EQUIP.STORED ? EQUIP.STORED : EQUIP.CARRIED;
    for (const { id } of contentsOf(placements, "container", item.id)) {
      if (snapshot.items.get(id).system.equipStatus !== nestedStatus) updates.push({ _id: id, "system.equipStatus": nestedStatus });
    }
  }
  return { updates, partial, status };
}

function copySource(item, amount, status, destination) {
  const data = item.toObject();
  delete data._id;
  delete data._stats;
  data.system.quantity = amount;
  data.system.equipStatus = status;
  data.flags ??= {};
  if (data.flags.swade) delete data.flags.swade.hasGranted;
  data.flags[ID] ??= {};
  data.flags[ID].gear = { ...data.flags[ID].gear, placement: placementData(destination) };
  for (const effect of data.effects ?? []) {
    if (effect.origin === item.uuid) effect.origin = null;
    effect.disabled = status < EQUIP.OFF_HAND;
  }
  return data;
}

async function createPlaced(actor, item, amount, status, destination, create) {
  const [created] = await create(copySource(item, amount, status, destination));
  if (!created) fail("GearCreateFailed");
  try {
    // NPC item models force native equipped values during preCreate in SWADE 5.1.0.
    if (created.system.equipStatus !== status) await actor.updateEmbeddedDocuments("Item", [{ _id: created.id, "system.equipStatus": status }]);
    return created;
  } catch (error) {
    await actor.deleteEmbeddedDocuments("Item", [created.id]);
    throw error;
  }
}

export function moveGear(actor, itemId, destination, amount) {
  return change(actor, async () => {
    const item = getOwnedItem(actor, itemId), total = quantity(item);
    if (amount != null && amount < total && rawChildren(actor, item.id).length) fail("GearCannotSplit");
    const plan = planGearMove(gearSnapshot(actor), item, destination, amount);
    if (!plan.partial) return plan.updates.length ? actor.updateEmbeddedDocuments("Item", plan.updates) : [];
    await actor.updateEmbeddedDocuments("Item", [{ _id: item.id, "system.quantity": total - amount }]);
    try {
      return [await createPlaced(actor, item, amount, plan.status, destination, data => actor.createEmbeddedDocuments("Item", [data]))];
    } catch (error) {
      await actor.updateEmbeddedDocuments("Item", [{ _id: item.id, "system.quantity": total }]);
      throw error;
    }
  });
}

export function importGear(actor, item, destination, create) {
  return change(actor, async () => {
    if (!isGear(item) || !item.testUserPermission(game.user, item.actor ? "OWNER" : "OBSERVER")) fail("NoPermission");
    if (item.actor?.uuid === actor.uuid) fail("GearInvalidDestination");
    const amount = destination.kind === "slot" ? 1 : quantity(item);
    const plan = planGearMove(gearSnapshot(actor), item, destination, amount, true);
    return [await createPlaced(actor, item, amount, plan.status, destination, create)];
  });
}

export function createUnassignedGear(actor, type) {
  return change(actor, async () => {
    if (!GEAR_TYPES.includes(type)) fail("GearInvalidDestination");
    const name = CONFIG.Item.documentClass.defaultName({ type, parent: actor });
    const [item] = await actor.createEmbeddedDocuments("Item", [{ name, type, system: { equipStatus: EQUIP.STORED },
      flags: { [ID]: { gear: { placement: placementData(UNASSIGNED) } } } }]);
    if (!item) fail("GearCreateFailed");
    if (item.system.equipStatus !== EQUIP.STORED) await actor.updateEmbeddedDocuments("Item", [{ _id: item.id, "system.equipStatus": EQUIP.STORED }]);
    item.sheet?.render(true);
    return item;
  });
}

export function saveGearArt(actor, path) {
  return change(actor, () => actor.update({ [`${GEAR_FLAG}.version`]: 1, [`${GEAR_FLAG}.image`]: path ? safeImage(path) : null }));
}

export function saveGearFraming(actor, { scale, x, y }) {
  return change(actor, () => {
    if (![scale, x, y].every(Number.isFinite) || scale < 50 || scale > 100 || x < 0 || x > 100 || y < 0 || y > 100) fail("GearBadFraming");
    return actor.update({ [`${GEAR_FLAG}.version`]: 1, [`${GEAR_FLAG}.framing`]: { scale, x, y } });
  });
}

export function saveGearConfig(actor, id, config) {
  assertGM();
  return change(actor, async () => {
    assertGM();
    const item = getOwnedItem(actor, id);
    const { slots, twoHands, container } = config;
    if (!Array.isArray(slots) || slots.some(id => !SLOTS.some(slot => slot.id === id)) ||
      !Array.isArray(container.types) || container.types.some(type => !GEAR_TYPES.includes(type)) ||
      container.maxWeight != null && (!Number.isFinite(container.maxWeight) || container.maxWeight < 0) ||
      container.maxQuantity != null && (!Number.isSafeInteger(container.maxQuantity) || container.maxQuantity < 0)) fail("GearBadConfig");
    const draft = { type: item.type, system: item.system, getFlag: () => ({ config }) };
    if (compatibleSlots(draft).length !== slots.length || container.enabled && !containerRules(draft).enabled) fail("GearBadConfig");
    if (!containerRules(draft).enabled && rawChildren(actor, id).length) fail("GearContainerHasItems");
    const current = gearSnapshot(actor).placements.get(id);
    if (current?.kind === "slot" && (!compatibleSlots(draft).includes(current.id) || slotState(draft, current.id) !== item.system.equipStatus)) fail("GearUnequipFirst");
    return actor.updateEmbeddedDocuments("Item", [{ _id: id, [`${GEAR_FLAG}.config`]: { slots, twoHands, container } }]);
  });
}

export function saveStorage(actor, id, name, icon) {
  return change(actor, () => {
    const storages = storageList(actor);
    if (!name.trim() || name.length > 100 || id && !storages.some(storage => storage.id === id)) fail("GearBadStorage");
    const updated = { id: id ?? foundry.utils.randomID(), name: name.trim(), icon: icon ? safeImage(icon) : null };
    return writeStorage(actor, id ? storages.map(storage => storage.id === id ? updated : storage) : [...storages, updated]);
  });
}

function writeStorage(actor, storages) {
  return actor.update({ [`${GEAR_FLAG}.version`]: 1, [`${GEAR_FLAG}.storages`]: storages });
}

function releaseItems(snapshot, items, destination) {
  return items.flatMap(item => {
    const updates = [{ _id: item.id, [placementPath]: placementData(destination), "system.equipStatus": EQUIP.STORED }];
    for (const { id } of contentsOf(snapshot.placements, "container", item.id)) {
      if (snapshot.items.get(id).system.equipStatus !== EQUIP.STORED) updates.push({ _id: id, "system.equipStatus": EQUIP.STORED });
    }
    return updates;
  });
}

function storageDestination(snapshot, target, excluding) {
  if (!target) return UNASSIGNED;
  if (target === excluding || !snapshot.storages.some(storage => storage.id === target)) fail("GearInvalidDestination");
  return { kind: "storage", id: target };
}

export function deleteStorage(actor, id, target) {
  return change(actor, async () => {
    const snapshot = gearSnapshot(actor);
    if (!snapshot.storages.some(storage => storage.id === id)) fail("GearInvalidDestination");
    const destination = storageDestination(snapshot, target, id);
    const items = childrenOf(snapshot.placements, "storage", id).map(key => snapshot.items.get(key));
    if (items.length) await actor.updateEmbeddedDocuments("Item", releaseItems(snapshot, items, destination));
    await writeStorage(actor, snapshot.storages.filter(storage => storage.id !== id));
  });
}

export function deleteGear(actor, id, target) {
  return change(actor, async () => {
    const item = getOwnedItem(actor, id), snapshot = gearSnapshot(actor);
    const destination = storageDestination(snapshot, target);
    const children = rawChildren(actor, item.id).filter(child => child.id !== id);
    if (children.length) await actor.updateEmbeddedDocuments("Item", releaseItems(snapshot, children, destination));
    return actor.deleteEmbeddedDocuments("Item", [item.id]);
  });
}

export function storeLegacyGear(actor, reviewedIds) {
  return change(actor, async () => {
    const snapshot = gearSnapshot(actor), reviewed = new Set(reviewedIds);
    const items = snapshot.legacy.filter(item => reviewed.has(item.id));
    if (items.length) await actor.updateEmbeddedDocuments("Item", releaseItems(snapshot, items, UNASSIGNED));
  });
}

/** Suggest only placements that preserve the native state and satisfy current limits. */
export function suggestLegacyGear(actor) {
  const snapshot = gearSnapshot(actor), suggestions = [];
  const propose = (item, destination) => {
    const plan = planGearMove(snapshot, item, destination);
    if (plan.status !== item.system.equipStatus) return;
    suggestions.push({ item, destination });
    snapshot.placements.set(item.id, destination);
    if (destination.kind === "slot") snapshot.slots.set(destination.id, item.id);
  };
  for (const item of snapshot.legacy) {
    if (item.system.equipStatus <= EQUIP.CARRIED || quantity(item) !== 1) continue;
    const slots = compatibleSlots(item).filter(slot => !snapshot.slots.has(slot) && slotState(item, slot) === item.system.equipStatus);
    if (slots.length === 1) {
      try { propose(item, { kind: "slot", id: slots[0] }); }
      catch { /* Keep ambiguous or currently blocked native gear in review. */ }
    }
  }
  const equippedBackpack = snapshot.slots.get("backpack");
  for (const item of snapshot.legacy) {
    if (item.id === equippedBackpack || item.system.equipStatus !== EQUIP.CARRIED || compatibleSlots(item).includes("backpack")) continue;
    if (!Number.isSafeInteger(quantity(item)) || quantity(item) < 1) continue;
    if (equippedBackpack) {
      try { propose(item, { kind: "container", id: equippedBackpack }); continue; }
      catch { /* The built-in Backpack can carry items outside the equipped pack's limits. */ }
    }
    propose(item, BACKPACK);
  }
  return suggestions;
}

export function applyGearSuggestions(actor, approved) {
  return change(actor, async () => {
    const suggestions = suggestLegacyGear(actor);
    const approvedById = new Map(approved.map(({ item, destination }) => [item.id, destination]));
    const accepted = suggestions.filter(({ item, destination }) => samePlace(approvedById.get(item.id), destination));
    if (accepted.length !== approved.length) fail("GearReviewChanged");
    if (accepted.length) return actor.updateEmbeddedDocuments("Item", accepted.map(({ item, destination }) => ({
      _id: item.id, [placementPath]: placementData(destination)
    })));
    return [];
  });
}
