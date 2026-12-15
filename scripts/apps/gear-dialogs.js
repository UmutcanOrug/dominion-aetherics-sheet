import { ROOT, t } from "../constants.js";
import { EQUIP, GEAR_TYPES, SLOTS, compatibleSlots, containerRules, gearFlags, gearSnapshot, isAmmunition, quantity, rawChildren, slotLabel, storageList, supportsSlot } from "../services/gear-state.js";
import { deleteGear, deleteStorage, gearDestinations, moveGear, saveGearConfig, saveGearFraming, saveStorage } from "../services/inventory-placement.js";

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

export function chooseQuantity(item, slot, maximum = quantity(item)) {
  if (quantity(item) === 1) return 1;
  return gearDialog(t("GearMoveQuantity"), { itemName: item.name, quantity: true, maximum: slot ? 1 : maximum },
    form => form.elements.gearQuantity.valueAsNumber, t("GearMove"));
}

export async function sendGear(actor, item) {
  const snapshot = gearSnapshot(actor);
  const choices = gearDestinations(snapshot, item);
  if (!choices.length) return ui.notifications.info(t("GearNoDestinations"));
  const groups = {
    slot: { title: t("GearEquipment"), options: [] },
    container: { title: t("GearContainers"), options: [] },
    storage: { title: t("GearStorage"), options: [] }
  };
  for (const [index, { destination, swapId, parent }] of choices.entries()) {
    const { kind, id } = destination;
    const swap = snapshot.items.get(swapId);
    const option = { index, swap: swap?.name };
    if (kind === "slot") {
      const slot = SLOTS.find(entry => entry.id === id);
      groups.slot.options.push({ ...option, label: slotLabel(id), icon: slot.icon });
    } else if (kind === "container") {
      const label = snapshot.items.get(id).name;
      const location = parent.kind === "slot" ? slotLabel(parent.id) :
        parent.kind === "storage" ? snapshot.storages.find(storage => storage.id === parent.id).name : snapshot.items.get(parent.id).name;
      groups.container.options.push({ ...option, label, icon: "bag-shopping", location: label !== location ? location : "" });
    } else {
      const label = kind === "storage" ? snapshot.storages.find(storage => storage.id === id).name : t("GearUnassigned");
      groups.storage.options.push({ ...option, label, icon: kind === "storage" ? "box-archive" : "arrow-down" });
    }
  }
  const choice = await gearDialog(t("GearSendTo"), { itemName: item.name, sendGroups: Object.values(groups) },
    form => choices[form.querySelector('input[name="gearDestination"]:checked')?.value], t("GearMove"));
  if (!choice) return;
  const amount = await chooseQuantity(item, choice.destination.kind === "slot", choice.maximum);
  if (amount != null) return moveGear(actor, item.id, choice.destination, amount, choice);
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
