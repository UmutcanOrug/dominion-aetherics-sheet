import { ROOT, report, t } from "./constants.js";
import { imagePath } from "./images.js";
import { EQUIP, FORMER_BACKPACK, SLOTS, UNASSIGNED, compatibleSlots, containerRules, contentsOf, gearFlags, gearSnapshot, isAmmunition, isGear, isUtilitySlot, itemWeight, quantity, rawChildren, slotLabel } from "./services/gear-state.js";
import { applyGearSuggestions, importGear, moveGear, planGearMove, saveGearArt, storeLegacyGear, suggestLegacyGear } from "./services/inventory-placement.js";
import { chooseQuantity, configureGear, editGearFraming, editStorage, removeContainer, sendGear } from "./apps/gear-dialogs.js";

export const DEFAULT_GEAR_ART = `${ROOT}/assets/new_default.jpg`;
const GEAR_DRAG_TYPE = "application/x-dominion-gear";
function slotTip(item, label) {
  const text = [`${label} · ${item.name} × ${quantity(item)}`];
  if (item.system.damage) text.push(`${item.system.damage} · ${game.i18n.localize("SWADE.Ap")} ${item.system.ap ?? 0}`);
  if (item.type === "armor") text.push(t("GearArmorInfo", { armor: item.system.armor, min: item.system.minStr || "—" }));
  return text.join(" — ");
}
const number = value => new Intl.NumberFormat(game.i18n.lang, { maximumFractionDigits: 2 }).format(value);

export class GearRenderer {
  constructor(sheet) { this.sheet = sheet; this.actor = sheet.actor; this.collapsed = new Map(); this.query = ""; }

  async prepare(root, data) {
    const tab = root.querySelector('section.tab[data-tab="inventory"]');
    const native = tab?.querySelector("section.inventory");
    if (!native) return;
    const { actor } = this, snapshot = gearSnapshot(actor);
    const { items, placements, slots, storages, legacy } = snapshot;
    const editable = this.sheet.isEditable, gm = editable && game.user.isGM;
    const { image, framing } = gearFlags(actor);
    const bound = (value, min, fallback) => Number.isFinite(value) ? Math.min(100, Math.max(min, value)) : fallback;
    const weightUnit = data.settingrules?.weightUnit ?? "";
    const itemData = item => ({ id: item.id, name: item.name, image: imagePath(item.img), quantity: quantity(item), weight: number(itemWeight(item)),
      damage: item.type === "weapon" ? item.system.damage : undefined,
      consumable: item.type === "consumable", favorite: item.system.favorite, editable, gm, weightUnit });
    const container = (kind, id, item, storage) => {
      const contents = contentsOf(placements, kind, id);
      const key = `${kind}:${id}`;
      const containerWeight = contents.reduce((sum, child) => sum + itemWeight(items.get(child.id)), 0);
      const units = contents.filter(child => storage || child.depth === 0).reduce((sum, child) => sum + quantity(items.get(child.id)), 0);
      const rules = item ? containerRules(item, placements.get(item.id)) : { enabled: !!storage };
      return { id, key, kind, storage: !!storage, item: item ? itemData(item) : null,
        name: item?.name ?? storage?.name, image: item ? imagePath(item.img) : storage?.icon,
        open: this.collapsed.get(key) !== true, editable, gm, drop: rules.enabled && editable,
        weight: number(containerWeight), units, weightUnit,
        maxQuantity: rules.maxQuantity == null ? "" : number(rules.maxQuantity),
        armor: item?.type === "armor" ? t("GearArmorInfo", { armor: item.system.armor, min: item.system.minStr || "—" }) : "",
        contents: contents.map(child => ({ ...itemData(items.get(child.id)), depth: Math.min(6, child.depth),
          // Direct contents have a single visible row, including nested bags and armor.
          nestedDrop: editable && kind !== FORMER_BACKPACK.kind && containerRules(items.get(child.id), placements.get(child.id)).enabled })) };
    };
    const equipped = [...slots].map(([slot, id]) => ({ slot, item: items.get(id) }));
    const backpackId = slots.get("backpack");
    const wornContainers = equipped.filter(({ slot, item }) => slot !== "backpack" && containerRules(item, placements.get(item.id)).enabled);
    const listedContainers = new Set([backpackId, ...wornContainers.map(({ item }) => item.id)]);
    const formerBackpack = container(FORMER_BACKPACK.kind, FORMER_BACKPACK.id);
    const packed = [...items.values()].filter(item => {
      const p = placements.get(item.id);
      return (!p || p.kind === "unassigned" || p.kind === "slot" && !listedContainers.has(item.id)) && contentsOf(placements, "container", item.id).length;
    });
    const slotData = SLOTS.map(slot => {
      const item = items.get(slots.get(slot.id));
      const carrier = item && (isUtilitySlot(slot.id) || slot.id === "holster" && containerRules(item, placements.get(item.id)).enabled);
      const tooltip = item && slotTip(item, slotLabel(slot.id));
      return { ...slot, name: slotLabel(slot.id), gm, carrier,
        reserved: slot.id === "off" && items.get(slots.get("main"))?.system.equipStatus === EQUIP.TWO_HANDS,
        item: item ? { ...itemData(item), tooltip: carrier ? `${tooltip} — ${t("GearDropContents")}` : tooltip } : null };
    });
    const markup = await foundry.applications.handlebars.renderTemplate(`${ROOT}/templates/improved-gear.hbs`, {
      editable, gm, body: image || DEFAULT_GEAR_ART, defaultArt: DEFAULT_GEAR_ART, search: this.query,
      framing: { scale: bound(framing?.scale, 50, 100), x: bound(framing?.x, 0, 50), y: bound(framing?.y, 0, 50) },
      slots: slotData,
      wornContainers: wornContainers.map(({ item }) => container("container", item.id, item)),
      equippedBackpack: backpackId ? container("container", backpackId, items.get(backpackId)) : null,
      formerBackpack: formerBackpack.contents.length ? formerBackpack : null,
      storage: storages.map(storage => container("storage", storage.id, null, storage)),
      packed: packed.map(item => ({ ...container("container", item.id, item), drop: false })), legacy: legacy.length,
      legacyNames: legacy.map(item => item.name).join(", "), hasSuggestions: editable && legacy.length > 0 && suggestLegacyGear(actor).length > 0
    });
    native.insertAdjacentHTML("beforebegin", markup);
    this.root = tab;
    this.refreshCarryWeight();
    const skip = new Set([...placements].filter(([, p]) => p.kind !== "unassigned").map(([id]) => id));
    const legacyIds = new Set(legacy.map(item => item.id));
    for (const row of native.querySelectorAll("li.item[data-item-id]")) {
      const id = row.dataset.itemId;
      if (skip.has(id)) { row.remove(); continue; }
      const item = items.get(id);
      if (!item) continue;
      row.dataset.gearSearch = item.name;
      if (legacyIds.has(id)) {
        const label = row.querySelector(".item-name");
        if (label) {
          const badge = document.createElement("small"); badge.className = "da-gear-review-mark";
          const suggested = item.system.equipStatus >= EQUIP.OFF_HAND ? compatibleSlots(item).map(slotLabel) : [];
          badge.textContent = t("GearReview"); badge.title = suggested.join(", "); label.append(badge);
        }
      }
      if (gm) {
        const controls = row.querySelector(".item-controls");
        if (!controls) continue;
        const button = document.createElement("button"); button.type = "button"; button.dataset.gearAction = "configure";
        button.title = t("GearConfigureItem"); button.setAttribute("aria-label", button.title);
        button.innerHTML = '<i class="fa-solid fa-sliders"></i>'; controls.append(button);
      }
    }
    native.dataset.gearDrop = "unassigned";
    native.dataset.gearNative = "";
  }

  bind() {
    const root = this.root;
    if (!root) return;
    this.abort = new AbortController();
    const options = { signal: this.abort.signal };
    root.addEventListener("input", event => {
      if (event.target.matches("[data-gear-filter]")) { this.query = event.target.value; this.filter(); }
    }, options);
    root.addEventListener("toggle", event => {
      if (event.target.dataset.gearDetails) this.collapsed.set(event.target.dataset.gearDetails, !event.target.open);
    }, { ...options, capture: true });
    const art = root.querySelector("[data-gear-body]");
    const fallback = () => { if (art.getAttribute("src") !== DEFAULT_GEAR_ART) art.setAttribute("src", DEFAULT_GEAR_ART); };
    art?.addEventListener("error", fallback, options);
    if (art?.complete && art.naturalWidth === 0) fallback();
    this.filter();
    if (!this.sheet.isEditable) return;
    root.addEventListener("click", event => {
      const nativeDelete = event.target.closest("[data-gear-native] .item-delete");
      if (nativeDelete && rawChildren(this.actor, nativeDelete.closest("li.item").dataset.itemId).length) {
        event.preventDefault(); event.stopImmediatePropagation();
        void removeContainer(this.actor, nativeDelete.closest("li.item").dataset.itemId, false).catch(report);
      }
    }, { ...options, capture: true });
    root.addEventListener("click", event => {
      const button = event.target.closest("[data-gear-action]");
      if (!button) return;
      event.preventDefault(); void this.action(button).catch(report);
    }, options);
    root.addEventListener("dragstart", event => {
      const row = event.target.closest("li.item[data-item-id]");
      const item = row && this.actor.items.get(row.dataset.itemId);
      if (!isGear(item)) return;
      this.dragItem = item.id;
      event.dataTransfer?.setData(GEAR_DRAG_TYPE, item.uuid);
    }, options);
    root.addEventListener("dragover", event => this.highlight(event), options);
    root.addEventListener("dragleave", event => {
      const zone = event.target.closest("[data-gear-drop]");
      if (zone && !zone.contains(event.relatedTarget)) zone.classList.remove("da-drop-ok", "da-drop-no");
    }, options);
    root.addEventListener("dragend", () => this.clearDrag(), options);
    root.addEventListener("drop", () => this.clearDrag(), options);
  }

  filter() {
    const query = this.query.trim().toLocaleLowerCase();
    for (const row of this.root.querySelectorAll("[data-gear-search]")) row.hidden = !!query && !row.dataset.gearSearch.toLocaleLowerCase().includes(query);
  }

  addContextEntry(entries) {
    if (!this.sheet.isEditable || !this.root || entries.some(entry => entry.name === "DA.GearSendTo")) return;
    const gearAt = row => {
      if (!this.sheet.isEditable || !this.root?.contains(row)) return;
      const item = this.actor.items.get(row.dataset.itemId);
      if (isGear(item)) return item;
    };
    const edit = entries.findIndex(entry => entry.name === "SWADE.Ed");
    entries.splice(edit + 1, 0, {
      name: "DA.GearSendTo",
      icon: '<i class="fa-solid fa-arrow-right-to-bracket"></i>',
      condition: row => !!gearAt(row),
      callback: async row => {
        const item = gearAt(row);
        if (!item) return;
        try {
          await sendGear(this.actor, item);
          this.refreshCarryWeight();
        } catch (error) { report(error); }
      }
    });
  }

  async action(button) {
    const { actor } = this;
    const itemId = button.closest("li.item")?.dataset.itemId ?? button.dataset.id;
    const item = actor.items.get(itemId);
    switch (button.dataset.gearAction) {
      case "body": return new foundry.applications.apps.FilePicker.implementation({ current: gearFlags(actor).image, type: "image",
        callback: path => { void saveGearArt(actor, path).catch(report); } }).render({ force: true });
      case "reset-body": return saveGearArt(actor, null);
      case "frame-body": return editGearFraming(actor);
      case "configure": if (item && game.user.isGM) return configureGear(actor, item); return;
      case "new-storage": return editStorage(actor);
      case "edit-storage": return editStorage(actor, itemId);
      case "delete-storage": return removeContainer(actor, itemId, true);
      case "delete-item": return removeContainer(actor, itemId, false);
      case "unassign": return moveGear(actor, itemId, UNASSIGNED);
      case "suggestions": {
        const suggestions = suggestLegacyGear(actor);
        if (!suggestions.length) return;
        const list = document.createElement("ul");
        for (const { item, destination } of suggestions) {
          const row = document.createElement("li");
          const target = destination.kind === "slot" ? slotLabel(destination.id) : actor.items.get(destination.id).name;
          row.textContent = `${item.name} → ${target}`; list.append(row);
        }
        if (await foundry.applications.api.DialogV2.confirm({ window: { title: t("GearSuggestions") }, content: list.outerHTML, modal: true, rejectClose: false, yes: { default: false }, no: { default: true } })) {
          return applyGearSuggestions(actor, suggestions);
        }
        return;
      }
      case "review": {
        const reviewed = gearSnapshot(actor).legacy;
        if (!reviewed.length) return;
        const paragraph = document.createElement("p"); paragraph.textContent = t("GearReviewConfirm", { names: reviewed.map(item => item.name).join(", ") });
        if (await foundry.applications.api.DialogV2.confirm({ window: { title: t("GearReview") }, content: paragraph.outerHTML, modal: true, rejectClose: false, yes: { default: false }, no: { default: true } })) {
          return storeLegacyGear(actor, reviewed.map(item => item.id));
        }
        return;
      }
    }
  }

  destination(target) {
    const zone = target?.closest?.("[data-gear-drop]");
    if (!this.root?.contains(zone)) return null;
    return { kind: zone.dataset.gearDrop, id: zone.dataset.gearTarget };
  }

  resolveDropItem(event, data) {
    // Foundry can turn a serialized payload into a new, unowned Item even when it came from this Actor.
    const uuid = event.dataTransfer?.getData(GEAR_DRAG_TYPE) || data.uuid;
    const embeddedPrefix = `${this.actor.uuid}.Item.`;
    if (typeof uuid === "string" && uuid.startsWith(embeddedPrefix)) {
      return this.actor.items.get(uuid.slice(embeddedPrefix.length));
    }
    return CONFIG.Item.documentClass.fromDropData(data);
  }

  refreshCarryWeight() {
    const display = this.root?.querySelector(".encumbrance > .value");
    const separator = display?.textContent.indexOf("/") ?? -1;
    if (separator < 0 || display.childElementCount) return;
    const weight = this.actor.calcInventoryWeight?.();
    if (Number.isFinite(weight)) display.textContent = `${number(weight)} ${display.textContent.slice(separator)}`;
  }

  highlight(event) {
    const destination = this.destination(event.target);
    if (!destination) return;
    const types = Array.from(event.dataTransfer?.types ?? []);
    if (!types.includes("text/plain") && !types.includes(GEAR_DRAG_TYPE)) return;
    event.preventDefault();
    const zone = event.target.closest("[data-gear-drop]"), item = this.actor.items.get(this.dragItem);
    if (zone.classList.contains("da-drop-ok") || zone.classList.contains("da-drop-no")) return;
    try {
      if (isGear(item)) planGearMove(gearSnapshot(this.actor), item, destination, 1);
      zone.classList.remove("da-drop-no"); zone.classList.add("da-drop-ok");
      if (event.dataTransfer) event.dataTransfer.dropEffect = item ? "move" : "copy";
    } catch {
      zone.classList.remove("da-drop-ok"); zone.classList.add("da-drop-no");
      if (event.dataTransfer) event.dataTransfer.dropEffect = item ? "move" : "copy";
    }
  }

  clearDrag() {
    this.dragItem = null;
    for (const zone of this.root?.querySelectorAll(".da-drop-ok, .da-drop-no") ?? []) zone.classList.remove("da-drop-ok", "da-drop-no");
  }

  async drop(item, destination, create) {
    if (!isGear(item)) return false;
    if (destination.kind === "slot" && isAmmunition(item)) throw new Error(t("GearAmmoInContainer"));
    if (item.actor?.uuid !== this.actor.uuid) return importGear(this.actor, item, destination, create);
    const old = gearSnapshot(this.actor).placements.get(item.id);
    if (old?.kind === "slot" && destination.kind === "container" && destination.id === item.id) return [];
    if (old?.kind === destination.kind && (old.id === destination.id || old.kind === "unassigned")) return [];
    const amount = await chooseQuantity(item, destination.kind === "slot");
    if (amount == null) return [];
    return moveGear(this.actor, item.id, destination, amount);
  }

  dispose() { this.abort?.abort(); this.clearDrag(); this.root = null; }
}
