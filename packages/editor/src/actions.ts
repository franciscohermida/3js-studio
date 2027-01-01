// The app's actions by id: what each one does in this app. Keymaps, menus and buttons all run
// actions through here, so a key and its menu item can never do different things.
/** What a handler returns to decline: the key then keeps its browser meaning (Ctrl+C copying selected text). */
export const DECLINE = Symbol("decline");
export type ActionHandler = () => unknown;

export class Actions {
  #handlers = new Map<string, ActionHandler>();
  #when = new Map<string, () => boolean>();

  /** `when`: whether there is anything for it to act on now; a menu leaves it out, or greys it, otherwise. */
  register(id: string, handler: ActionHandler, when?: () => boolean): void {
    this.#handlers.set(id, handler);
    if (when) this.#when.set(id, when);
    else this.#when.delete(id);
  }

  /** Whether a menu has it to offer now. */
  offers(id: string): boolean {
    return this.has(id) && (this.#when.get(id)?.() ?? true);
  }

  has(id: string): boolean {
    return this.#handlers.has(id);
  }

  /** The ids this app has handlers for. */
  ids(): string[] {
    return [...this.#handlers.keys()];
  }

  /** Runs the action; returns false when this app has nothing for it yet, or the action declined. */
  run(id: string): boolean {
    const handler = this.#handlers.get(id);
    return !!handler && handler() !== DECLINE;
  }
}
