import { ROOT, t } from "../constants.js";
import { EQUIP, GEAR_TYPES, SLOTS, compatibleSlots, containerRules, gearFlags, isAmmunition, quantity, rawChildren, storageList, supportsSlot } from "../services/gear-state.js";
import { deleteGear, deleteStorage, saveGearConfig, saveGearFraming, saveStorage } from "../services/inventory-placement.js";

async function gearDialog(title, fields, read, label = t("Save")) {
  const content = await foundry.applications.handlebars.renderTemplate(`${ROOT}/templates/gear-dialog.hbs`, fields);
  return foundry.applications.api.DialogV2.wait({
    window: { title }, content, modal: true, rejectClose: false,
    buttons: [
      { action: "confirm", label, callback: (_event, button) => read(button.form) },
      { action: "cancel", label: t("ActivationConfirmNo"), default: true, callback: () => null }
    ]
  });
}

export function chooseQuantity(item, slot) {
  if (quantity(item) === 1) return 1;
  return gearDialog(t("GearMoveQuantity"), { itemName: item.name, quantity: true, maximum: slot ? 1 : quantity(item) },
    form => form.elements.gearQuantity.valueAsNumber, t("GearMove"));
}

export async function configureGear(actor, item) {
  const compatible = compatibleSlots(item), rules = containerRules(item);
  const canConfigureCapacity = item.type === "armor" || item.type === "gear" && !isAmmunition(item);
  const result = await gearDialog(t("GearConfigureItem"), {
    itemName: item.name, config: true, capacity: canConfigureCapacity, ammunition: isAmmunition(item),
    weapon: item.type === "weapon", twoHands: gearFlags(item).config?.twoHands ?? item.system.equipStatus === EQUIP.TWO_HANDS,
    slots: SLOTS.filter(slot => supportsSlot(item, slot.id)).map(slot => ({ ...slot, selected: compatible.includes(slot.id) })),
    rules: { ...rules, enabled: gearFlags(item).config?.container?.enabled ?? false },
    types: GEAR_TYPES.map(type => ({ type, selected: rules.types.includes(type) }))
  }, form => ({ slots: [...form.querySelectorAll("[data-gear-slot-choice]:checked")].map(input => input.value),
    twoHands: !!form.elements.gearTwoHands?.checked,
    container: { enabled: !!form.elements.gearCanHold?.checked, types: [...form.querySelectorAll("[data-gear-type-choice]:checked")].map(input => input.value),
      maxWeight: form.elements.gearMaxWeight?.value ? form.elements.gearMaxWeight.valueAsNumber : null,
      maxQuantity: form.elements.gearMaxQuantity?.value ? form.elements.gearMaxQuantity.valueAsNumber : null }
  }));
  if (result) await saveGearConfig(actor, item.id, result);
}

export async function editStorage(actor, id) {
  const existing = storageList(actor).find(storage => storage.id === id);
  const result = await gearDialog(t(existing ? "GearRenameStorage" : "GearNewStorage"), { storage: true, existing },
    form => ({ name: form.elements.gearName.value, icon: form.elements.gearIcon.value.trim() }));
  if (result) await saveStorage(actor, id, result.name, result.icon);
}

export async function editGearFraming(actor) {
  const framing = { scale: 100, x: 50, y: 50, ...gearFlags(actor).framing };
  const result = await gearDialog(t("GearImageFraming"), { framing }, form => ({
    scale: form.elements.gearImageScale.valueAsNumber, x: form.elements.gearImageX.valueAsNumber, y: form.elements.gearImageY.valueAsNumber
  }));
  if (result) await saveGearFraming(actor, result);
}

export async function removeContainer(actor, id, virtual) {
  const item = virtual ? null : actor.items.get(id);
  if (!virtual && !item) return;
  if (!virtual && !rawChildren(actor, id).length) return item.deleteDialog();
  const result = await gearDialog(t(virtual ? "GearDeleteStorage" : "GearDeleteContainer"), {
    itemName: virtual ? storageList(actor).find(storage => storage.id === id)?.name : item.name,
    remove: true, destinations: storageList(actor).filter(storage => !virtual || storage.id !== id)
  }, form => form.elements.gearDestination.value, t("Remove"));
  if (result == null) return;
  if (virtual) await deleteStorage(actor, id, result);
  else await deleteGear(actor, id, result);
}
