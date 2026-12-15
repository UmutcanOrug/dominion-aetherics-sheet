import test from "node:test";
import assert from "node:assert/strict";
import { ID } from "../scripts/constants.js";
import { EQUIP, FORMER_BACKPACK, UNASSIGNED, contentsOf, gearFlags, gearSnapshot, storageList } from "../scripts/services/gear-state.js";
import { applyGearSuggestions, deleteGear, deleteStorage, gearDestinations, importGear, moveGear, saveGearArt, saveGearConfig, saveStorage, storeLegacyGear, suggestLegacyGear } from "../scripts/services/inventory-placement.js";
import { setup } from "./helpers.mjs";
import { GearActor, GearItem, makeGear, nativeEquip, swadeMethod, swadePhysicalPreUpdate } from "./gear-fixture.mjs";

const dest = (kind, id) => ({ kind, id });
const slot = id => dest("slot", id), container = id => dest("container", id), storage = id => dest("storage", id);
const config = (slots, limits = {}) => ({ slots, container: { enabled: true, types: [], ...limits } });
const place = item => gearFlags(item).placement;
const weight = swadeMethod("calcInventoryWeight");
function boot() {
  setup(); let id = 0; globalThis.foundry = { utils: { randomID: () => `storage${++id}` } };
  const actor = new GearActor();
  const vest = makeGear(actor, "Vest", "armor", { weight: 5, armor: 2, locations: { torso: true } }, config(["torso"]));
  const bag = makeGear(actor, "Backpack", "gear", { weight: 2 }, config(["backpack"]));
  const rifle = makeGear(actor, "Rifle", "weapon", { weight: 10, damage: "2d8", currentShots: 12 });
  const magazines = makeGear(actor, "Magazines", "gear", { weight: 1, quantity: 3 });
  const supplies = makeGear(actor, "Supplies", "consumable", { weight: 8 });
  return { actor, vest, bag, rifle, magazines, supplies };
}

test("SWADE release constants and actual encumbrance function agree with the 28 lb gear scenario", async () => {
  assert.deepEqual(EQUIP, nativeEquip);
  const { actor, vest, bag, rifle, magazines, supplies } = boot();
  const spare = makeGear(actor, "Spare", "weapon", { weight: 15 });
  makeGear(actor, "Unassigned", "gear", { weight: 7 });
  await saveStorage(actor, null, "Train Storage", "icons/svg/chest.svg");
  await moveGear(actor, rifle.id, slot("main")); await moveGear(actor, vest.id, slot("torso")); await moveGear(actor, bag.id, slot("backpack"));
  await moveGear(actor, magazines.id, container(vest.id)); await moveGear(actor, supplies.id, container(bag.id));
  await moveGear(actor, spare.id, storage(storageList(actor)[0].id));
  assert.equal(rifle.system.equipStatus, EQUIP.MAIN_HAND); assert.equal(vest.system.equipStatus, EQUIP.EQUIPPED);
  assert.equal(magazines.system.equipStatus, EQUIP.CARRIED); assert.equal(supplies.system.equipStatus, EQUIP.CARRIED);
  assert.equal(spare.system.equipStatus, EQUIP.STORED); assert.equal(weight.call(actor), 28);
  assert.equal(rifle.system.currentShots, 12);
});

test("hand, holster, shield and occupied slot transitions use native SWADE states", async () => {
  const { actor, rifle } = boot(); const pistol = makeGear(actor, "Pistol", "weapon"), shield = makeGear(actor, "Shield", "shield");
  await moveGear(actor, rifle.id, slot("main"));
  await assert.rejects(moveGear(actor, pistol.id, slot("main")), /GearOccupied/);
  await moveGear(actor, pistol.id, slot("holster")); assert.equal(pistol.system.equipStatus, EQUIP.CARRIED);
  await moveGear(actor, pistol.id, slot("off")); assert.equal(pistol.system.equipStatus, EQUIP.OFF_HAND);
  await moveGear(actor, pistol.id, slot("secondary")); assert.equal(pistol.system.equipStatus, EQUIP.CARRIED);
  await moveGear(actor, shield.id, slot("off")); assert.equal(shield.system.equipStatus, EQUIP.EQUIPPED);
  await moveGear(actor, rifle.id, UNASSIGNED); assert.equal(rifle.system.equipStatus, EQUIP.STORED);
  await saveGearConfig(actor, rifle.id, { slots: ["main"], twoHands: true, container: { enabled: false, types: [] } });
  await assert.rejects(moveGear(actor, rifle.id, slot("main")), /GearBothHands/);
  await moveGear(actor, shield.id, UNASSIGNED); await moveGear(actor, rifle.id, slot("main"));
  assert.equal(rifle.system.equipStatus, EQUIP.TWO_HANDS); assert.equal(actor.items.length, 7);
});

test("weapon swaps move both original Items in one write and preserve carried weight", async () => {
  const { actor, rifle } = boot();
  const pistol = makeGear(actor, "Pistol", "weapon", { weight: 2 });
  await moveGear(actor, rifle.id, slot("main"));
  await moveGear(actor, pistol.id, slot("holster"));
  const writes = actor.itemWrites.length;
  await moveGear(actor, pistol.id, slot("main"));
  assert.equal(actor.itemWrites.length, writes + 1);
  assert.equal(actor.itemWrites.at(-1).length, 2);
  assert.deepEqual(place(rifle), slot("holster"));
  assert.equal(rifle.system.equipStatus, EQUIP.CARRIED);
  assert.equal(pistol.system.equipStatus, EQUIP.MAIN_HAND);
  assert.equal(rifle.system.currentShots, 12);
  assert.equal(weight.call(actor), 12);
  await moveGear(actor, rifle.id, slot("off"));
  await moveGear(actor, rifle.id, slot("main"));
  assert.equal(pistol.system.equipStatus, EQUIP.OFF_HAND);
  assert.equal(rifle.system.equipStatus, EQUIP.MAIN_HAND);
  assert.equal(weight.call(actor), 12);
});

test("swaps reject incompatible return slots and two-handed conflicts before either Item moves", async () => {
  const { actor, rifle } = boot();
  const pistol = makeGear(actor, "Pistol", "weapon", {}, { slots: ["main"] });
  await moveGear(actor, rifle.id, slot("holster"));
  await moveGear(actor, pistol.id, slot("main"));
  await assert.rejects(moveGear(actor, rifle.id, slot("main")), /GearIncompatibleSlot/);
  assert.equal(actor.itemWrites.length, 2);
  assert.deepEqual(place(rifle), slot("holster"));
  assert.deepEqual(place(pistol), slot("main"));
  await saveGearConfig(actor, pistol.id, { slots: ["main", "holster"], twoHands: false, container: { enabled: false, types: [] } });
  await saveGearConfig(actor, rifle.id, { slots: ["main", "holster"], twoHands: true, container: { enabled: false, types: [] } });
  const shield = makeGear(actor, "Shield", "shield");
  await moveGear(actor, shield.id, slot("off"));
  await assert.rejects(moveGear(actor, rifle.id, slot("main")), /GearBothHands/);
  assert.ok(!gearDestinations(gearSnapshot(actor), rifle).some(choice => choice.destination.id === "main"));
  await moveGear(actor, shield.id, UNASSIGNED);
  await moveGear(actor, rifle.id, slot("main"));
  assert.equal(rifle.system.equipStatus, EQUIP.TWO_HANDS);
  assert.deepEqual(place(pistol), slot("holster"));
});

test("Send to lists only available destinations, caps partial stacks and rechecks stale choices", async () => {
  const { actor, rifle, bag, vest, magazines } = boot();
  await saveGearConfig(actor, vest.id, { ...config(["torso"], { types: ["gear"], maxQuantity: 2 }), twoHands: false });
  await moveGear(actor, vest.id, slot("torso"));
  await moveGear(actor, bag.id, slot("backpack"));
  await saveStorage(actor, null, "Depot");
  const choices = gearDestinations(gearSnapshot(actor), rifle);
  assert.ok(choices.some(choice => choice.destination.id === bag.id));
  assert.ok(choices.some(choice => choice.destination.id === "storage1"));
  assert.ok(!choices.some(choice => choice.destination.id === vest.id));
  const option = gearDestinations(gearSnapshot(actor), magazines).find(choice => choice.destination.id === vest.id);
  assert.equal(option.maximum, 2);
  await moveGear(actor, magazines.id, option.destination, option.maximum, option);
  assert.equal(magazines.system.quantity, 1);
  assert.ok(!gearDestinations(gearSnapshot(actor), magazines).some(choice => choice.destination.id === vest.id));
  const oldBag = choices.find(choice => choice.destination.id === bag.id);
  await moveGear(actor, bag.id, UNASSIGNED);
  await assert.rejects(moveGear(actor, rifle.id, oldBag.destination, 1, oldBag), /GearReviewChanged/);
  assert.equal(place(rifle), undefined);
});

test("SWADE ammunition cannot fill equipment slots, while stacks still fit in configured carriers", async () => {
  const { actor } = boot();
  const belt = makeGear(actor, "Belt", "gear", {}, config(["belt"], { maxQuantity: 10 }));
  const rounds = makeGear(actor, "Rounds", "gear", { isAmmo: true, equippable: true, quantity: 8 }, config(["belt", "pouch"]));
  const magazine = makeGear(actor, "Box Magazine", "consumable", { subtype: "magazine", quantity: 2 });
  const battery = makeGear(actor, "Energy Cell", "consumable", { subtype: "battery" });
  await assert.rejects(moveGear(actor, rounds.id, slot("belt"), 1), /GearAmmoInContainer/);
  await assert.rejects(moveGear(actor, magazine.id, slot("pouch"), 1), /GearAmmoInContainer/);
  await assert.rejects(moveGear(actor, battery.id, slot("backpack")), /GearAmmoInContainer/);
  assert.equal(actor.itemWrites.length, 0);
  await moveGear(actor, belt.id, slot("belt"));
  await moveGear(actor, rounds.id, container(belt.id)); await moveGear(actor, magazine.id, container(belt.id));
  await assert.rejects(moveGear(actor, battery.id, container(belt.id)), /GearQuantityLimit/);
  assert.equal(rounds.system.quantity, 8); assert.equal(magazine.system.quantity, 2);
  assert.equal(rounds.system.equipStatus, EQUIP.CARRIED); assert.equal(magazine.system.equipStatus, EQUIP.CARRIED);
  assert.equal(gearSnapshot(actor).slots.get("belt"), belt.id);
});

test("plain Misc gear can use a utility slot without becoming readied, and a configured pouch keeps its contents", async () => {
  const { actor } = boot();
  const tool = makeGear(actor, "Tool", "gear", { equippable: false });
  const pouch = makeGear(actor, "Pouch", "gear", { equippable: false }, config(["pouch"], { types: ["gear"] }));
  await moveGear(actor, tool.id, slot("belt")); assert.equal(tool.system.equipStatus, EQUIP.CARRIED);
  await assert.rejects(moveGear(actor, pouch.id, slot("belt")), /GearIncompatibleSlot/);
  await moveGear(actor, pouch.id, slot("pouch"));
  await moveGear(actor, tool.id, container(pouch.id)); assert.equal(place(tool).id, pouch.id);
  await moveGear(actor, pouch.id, UNASSIGNED); assert.equal(tool.system.equipStatus, EQUIP.STORED);
  await moveGear(actor, pouch.id, slot("pouch")); assert.equal(tool.system.equipStatus, EQUIP.CARRIED);
  assert.equal(place(tool).id, pouch.id);
});

test("Face, Neck, Hands and Feet accept Armor and ordinary Misc by default", async () => {
  const { actor } = boot();
  const accessory = makeGear(actor, "Accessory", "gear", { equippable: false });
  const armor = makeGear(actor, "Light Armor", "armor");
  for (const id of ["face", "neck", "hands", "feet"]) {
    await moveGear(actor, accessory.id, slot(id));
    assert.equal(accessory.system.equipStatus, EQUIP.CARRIED);
    await moveGear(actor, accessory.id, UNASSIGNED);
    await moveGear(actor, armor.id, slot(id));
    assert.equal(armor.system.equipStatus, EQUIP.EQUIPPED);
  }
});

test("SWADE's published physical-item update applies and suspends equipment effects for the chosen locations", async () => {
  const { actor, vest, rifle } = boot();
  const nativePreUpdate = swadePhysicalPreUpdate();
  const originalUpdate = GearActor.prototype.updateEmbeddedDocuments.bind(actor);
  for (const item of [vest, rifle]) item.effects = [{ id: `effect-${item.id}`, disabled: true }];
  actor.updateEmbeddedDocuments = async (type, updates) => {
    if (type === "Item") for (const { _id, ...changes } of updates) {
      const item = actor.items.get(_id);
      item.updateEmbeddedDocuments = async (type, writes) => {
        assert.equal(type, "ActiveEffect");
        for (const write of writes) item.effects.find(effect => effect.id === write._id).disabled = write.disabled;
      };
      await nativePreUpdate.call({ parent: item, toObject: () => item.system }, changes);
    }
    return originalUpdate(type, updates);
  };
  await moveGear(actor, vest.id, slot("torso")); await moveGear(actor, rifle.id, slot("main"));
  assert.equal(vest.effects[0].disabled, false); assert.equal(rifle.effects[0].disabled, false);
  await moveGear(actor, vest.id, UNASSIGNED); await moveGear(actor, rifle.id, slot("holster"));
  assert.equal(vest.effects[0].disabled, true); assert.equal(rifle.effects[0].disabled, true);
});

test("a populated Armor moves between worn, backpack, storage and unassigned without losing its children", async () => {
  const { actor, vest, bag, magazines } = boot();
  await moveGear(actor, vest.id, slot("torso")); await moveGear(actor, bag.id, slot("backpack"));
  await moveGear(actor, magazines.id, container(vest.id));
  await moveGear(actor, vest.id, container(bag.id));
  assert.deepEqual(contentsOf(gearSnapshot(actor).placements, "container", bag.id).map(child => child.id), [vest.id, magazines.id]);
  assert.equal(weight.call(actor), 10);
  await saveStorage(actor, null, "Train Storage"); await moveGear(actor, bag.id, storage("storage1"));
  assert.equal(weight.call(actor), 0); assert.equal(magazines.system.equipStatus, EQUIP.STORED); assert.equal(place(magazines).id, vest.id);
  await moveGear(actor, bag.id, UNASSIGNED); assert.equal(place(vest).id, bag.id); assert.equal(weight.call(actor), 0);
  await moveGear(actor, bag.id, slot("backpack")); await moveGear(actor, vest.id, slot("torso"));
  assert.equal(vest.system.equipStatus, EQUIP.EQUIPPED); assert.equal(magazines.system.equipStatus, EQUIP.CARRIED); assert.equal(weight.call(actor), 10);
});

test("former built-in Backpack gear retains its carried state and can move to an equipped bag", async () => {
  const { actor, vest, bag, magazines, rifle } = boot();
  vest.flags[ID].gear.placement = { ...FORMER_BACKPACK };
  vest.system.equipStatus = EQUIP.CARRIED;
  await moveGear(actor, magazines.id, container(vest.id));
  assert.equal(gearSnapshot(actor).slots.has("backpack"), false);
  assert.equal(vest.system.equipStatus, EQUIP.CARRIED);
  assert.equal(magazines.system.equipStatus, EQUIP.CARRIED);
  assert.equal(weight.call(actor), 8);
  const restored = new GearActor(actor.uuid);
  for (const item of actor.items) new GearItem(restored, item.id, item.type, item.toObject());
  assert.deepEqual(contentsOf(gearSnapshot(restored).placements, FORMER_BACKPACK.kind, FORMER_BACKPACK.id).map(row => row.id), [vest.id, magazines.id]);
  await assert.rejects(moveGear(restored, rifle.id, FORMER_BACKPACK), /GearInvalidDestination/);
  await moveGear(restored, bag.id, slot("backpack"));
  await moveGear(restored, vest.id, container(bag.id));
  assert.deepEqual(contentsOf(gearSnapshot(restored).placements, "container", bag.id).map(row => row.id), [vest.id, magazines.id]);
  assert.equal(weight.call(restored), 10);
});

test("storage rename and populated deletion keep the documents and default to unassigned", async () => {
  const { actor, rifle, vest, magazines } = boot();
  await saveStorage(actor, null, "Locker", "icons/svg/chest.svg"); await saveStorage(actor, null, "Armory");
  await saveStorage(actor, "storage1", "Train Storage", "icons/svg/chest.svg");
  assert.equal(storageList(actor).find(entry => entry.id === "storage1").name, "Train Storage");
  await moveGear(actor, rifle.id, storage("storage1")); await moveGear(actor, vest.id, storage("storage1")); await moveGear(actor, magazines.id, container(vest.id));
  await deleteStorage(actor, "storage1", "storage2"); assert.equal(place(rifle).id, "storage2"); assert.equal(place(magazines).id, vest.id);
  await deleteStorage(actor, "storage2"); assert.equal(place(rifle).kind, "unassigned"); assert.equal(actor.items.length, 5);
  assert.equal(weight.call(actor), 0);
  await deleteGear(actor, vest.id, ""); assert.equal(actor.items.get(vest.id), undefined);
  assert.equal(place(magazines).kind, "unassigned"); assert.equal(magazines.system.quantity, 3);
});

test("splitting 10 magazines between three containers preserves quantities, flags, effects and source identity", async () => {
  const { actor, vest, bag, magazines } = boot();
  const belt = makeGear(actor, "Belt", "armor", {}, config(["belt"]));
  magazines.system.quantity = 10; magazines.system.currentShots = 7; magazines.flags["sound-archive"] = { sound: "magazine.ogg" };
  magazines.effects.push({ _id: "effect", name: "Cargo", changes: [], disabled: true });
  await moveGear(actor, vest.id, slot("torso")); await moveGear(actor, belt.id, slot("belt")); await moveGear(actor, bag.id, slot("backpack"));
  await moveGear(actor, magazines.id, container(vest.id), 4); await moveGear(actor, magazines.id, container(belt.id), 2); await moveGear(actor, magazines.id, container(bag.id));
  const stacks = actor.items.filter(item => item.name === magazines.name);
  assert.deepEqual(Array.from(stacks, item => item.system.quantity).sort((a, b) => a - b), [2, 4, 4]);
  assert.equal(stacks.reduce((count, item) => count + item.system.quantity, 0), 10);
  assert.equal(actor.items.get(magazines.id), magazines);
  for (const stack of stacks) {
    assert.equal(stack.flags["sound-archive"].sound, "magazine.ogg"); assert.equal(stack.system.currentShots, 7);
    assert.deepEqual(stack.effects[0].changes, []); assert.equal(stack.effects[0].name, "Cargo");
  }
});

test("split failure restores original quantity and native state", async () => {
  const { actor, bag, magazines } = boot(); await moveGear(actor, bag.id, slot("backpack"));
  actor.rejectCreate = true;
  await assert.rejects(moveGear(actor, magazines.id, container(bag.id), 1), /test create failure/);
  assert.equal(magazines.system.quantity, 3); assert.equal(magazines.system.equipStatus, EQUIP.STORED);
  assert.equal(place(magazines), undefined); assert.equal(actor.items.length, 5);
});

test("a stack that actually grants documents or holds loaded ammunition cannot be split", async () => {
  const { actor, bag, magazines, rifle } = boot();
  await moveGear(actor, bag.id, slot("backpack"));
  magazines.system.grants = [{ uuid: "Item.Granted" }];
  await assert.rejects(moveGear(actor, magazines.id, container(bag.id), 1), /GearCannotSplit/);
  rifle.system.quantity = 2; rifle.flags.swade = { loadedAmmo: { name: "Magazine" } };
  await assert.rejects(moveGear(actor, rifle.id, container(bag.id), 1), /GearCannotSplit/);
  assert.equal(actor.items.length, 5); assert.equal(magazines.system.quantity, 3); assert.equal(rifle.system.quantity, 2);
});

test("containers enforce categories, direct quantities and cycles while ignoring old weight limits", async () => {
  const { actor, vest, bag, rifle, magazines } = boot();
  await saveGearConfig(actor, vest.id, { ...config(["torso"], { types: ["gear"], maxQuantity: 2 }), twoHands: false });
  await saveGearConfig(actor, bag.id, { ...config(["backpack"], { maxQuantity: 1 }), twoHands: false });
  bag.flags[ID].gear.config.container.maxWeight = 0;
  await moveGear(actor, vest.id, slot("torso")); await moveGear(actor, bag.id, slot("backpack"));
  const writes = actor.itemWrites.length;
  await assert.rejects(moveGear(actor, rifle.id, container(vest.id)), /GearWrongCategory/);
  await assert.rejects(moveGear(actor, magazines.id, container(vest.id)), /GearQuantityLimit/);
  await assert.rejects(moveGear(actor, bag.id, container(bag.id)), /GearCycle/);
  assert.equal(actor.itemWrites.length, writes);
  await moveGear(actor, vest.id, container(bag.id));
  await assert.rejects(moveGear(actor, bag.id, container(vest.id)), /GearCycle/);
  await assert.rejects(moveGear(actor, rifle.id, container(bag.id)), /GearQuantityLimit/);
  const [loaded] = await moveGear(actor, magazines.id, container(vest.id), 2);
  assert.equal(loaded.system.quantity, 2);
  assert.equal(magazines.system.quantity, 1);
});

test("existing equipped and carried Gear is reviewed without native writes, and original placement can be adopted", async () => {
  const { actor, rifle, bag, magazines, vest } = boot();
  rifle.system.equipStatus = EQUIP.MAIN_HAND; vest.system.equipStatus = EQUIP.EQUIPPED; magazines.system.equipStatus = EQUIP.CARRIED;
  await moveGear(actor, bag.id, slot("backpack"));
  const review = suggestLegacyGear(actor); const before = weight.call(actor), writes = actor.itemWrites.length;
  assert.equal(review.length, 3); assert.equal(actor.itemWrites.length, writes);
  await applyGearSuggestions(actor, review); assert.equal(weight.call(actor), before);
  assert.equal(place(rifle).id, "main"); assert.equal(place(magazines).id, bag.id);
  rifle.system.equipStatus = EQUIP.STORED; // Simulate change from an official sheet/macro.
  assert.equal(gearSnapshot(actor).slots.has("main"), false); assert.equal(rifle.system.equipStatus, EQUIP.STORED);
  const older = makeGear(actor, "Legacy", "gear", { equipStatus: EQUIP.CARRIED });
  assert.ok(gearSnapshot(actor).legacy.includes(older)); assert.equal(older.system.equipStatus, EQUIP.CARRIED);
  await storeLegacyGear(actor, [older.id]); assert.equal(older.system.equipStatus, EQUIP.STORED);
});

test("legacy placement suggests carried gear only for an equipped backpack", async () => {
  const { actor, bag, magazines } = boot(); magazines.system.equipStatus = EQUIP.CARRIED;
  assert.deepEqual(suggestLegacyGear(actor), []);
  await moveGear(actor, bag.id, slot("backpack"));
  const review = suggestLegacyGear(actor);
  assert.equal(review.length, 1); assert.deepEqual(review[0].destination, container(bag.id));
  await applyGearSuggestions(actor, review);
  assert.deepEqual(place(magazines), container(bag.id)); assert.equal(weight.call(actor), 5);
});

test("NPC external item imports correct SWADE preCreate status, preserve data, and require source ownership", async () => {
  const { actor, bag } = boot(); actor.type = "npc";
  const foreign = new GearActor("Actor.Foreign"); const weapon = makeGear(foreign, "Rifle", "weapon", { currentShots: 5 });
  await moveGear(actor, bag.id, slot("backpack"));
  const nativeCreate = data => actor.createEmbeddedDocuments("Item", [data]);
  const [copied] = await importGear(actor, weapon, container(bag.id), nativeCreate);
  assert.equal(copied.system.equipStatus, EQUIP.CARRIED); assert.equal(copied.system.currentShots, 5);
  assert.equal(weapon.system.equipStatus, EQUIP.STORED); assert.notEqual(copied.id, weapon.id);
  game.user.isGM = false; foreign.allowed = false;
  await assert.rejects(importGear(actor, weapon, UNASSIGNED, nativeCreate), /NoPermission/);
});

test("owner and GM permissions, art, synthetic token persistence and other flags", async () => {
  const { actor, rifle } = boot();
  const token = new GearActor("Scene.S.Token.T.Actor.A"); const tokenRifle = makeGear(token, rifle.id, "weapon");
  tokenRifle.flags["sound-archive"] = { file: "click.wav" };
  game.user.isGM = false;
  await saveGearArt(token, "https://assets.example.test/portrait.webp"); await moveGear(token, rifle.id, slot("main"));
  assert.throws(() => saveGearConfig(token, rifle.id, config(["main"])), /GMOnly/);
  assert.equal(rifle.system.equipStatus, EQUIP.STORED); assert.equal(gearFlags(actor).image, undefined);
  assert.equal(tokenRifle.flags["sound-archive"].file, "click.wav");
  const restored = new GearActor(token.uuid); restored.flags = structuredClone(token.flags);
  new GearItem(restored, rifle.id, "weapon", tokenRifle.toObject());
  assert.equal(gearSnapshot(restored).slots.get("main"), rifle.id);
  assert.equal(gearFlags(restored).image, "https://assets.example.test/portrait.webp");
  token.allowed = false; assert.throws(() => moveGear(token, rifle.id, UNASSIGNED), /NoPermission/);
});
