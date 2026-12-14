import { report } from "./constants.js";
import { GearRenderer } from "./gear-renderer.js";
import { isGear } from "./services/gear-state.js";
import { createUnassignedGear } from "./services/inventory-placement.js";

export function createImprovedSheet(DominionSheet) {
  return class DominionImprovedSheet extends DominionSheet {
    static get defaultOptions() {
      const options = super.defaultOptions;
      return { ...options, classes: [...options.classes, "dominion-improved-sheet"] };
    }

    async _renderInner(data) {
      const html = await super._renderInner(data);
      this._dominionGear?.dispose();
      if (this.actor.limited) return html;
      this._dominionGear ??= new GearRenderer(this);
      try { await this._dominionGear.prepare(html[0], data); }
      catch (error) { this._dominionGear.dispose(); report(error); }
      return html;
    }

    activateListeners(html) {
      super.activateListeners(html);
      this._dominionGear?.bind();
    }

    async _onDropItem(event, data) {
      const destination = this._dominionGear?.destination(event.target);
      if (!destination) return super._onDropItem(event, data);
      if (!this.isEditable) return false;
      try {
        const item = await this._dominionGear.resolveDropItem(event, data);
        if (!item) return false;
        if (!isGear(item)) return super._onDropItem(event, data);
        const moved = await this._dominionGear.drop(item, destination, itemData => this._onDropItemCreate(itemData));
        this._dominionGear.refreshCarryWeight();
        return moved;
      } catch (error) { report(error); return false; }
    }

    async _inlineItemCreate(button) {
      if (!button.closest("[data-gear-native]")) return super._inlineItemCreate(button);
      if (!this.isEditable) return;
      try { return await createUnassignedGear(this.actor, button.dataset.type); }
      catch (error) { report(error); }
    }

    async close(options) {
      this._dominionGear?.dispose();
      return super.close(options);
    }
  };
}
