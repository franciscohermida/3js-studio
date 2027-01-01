// What an editor's keys and mouse do, kept as data so more than one editor can read it: 3js Studio
// today, a Blender take later. An action is a neutral id ("viewport.zoomExtents"); a keymap binds
// actions and mouse gestures for one profile ("max", later "blender"). Each app maps action ids to
// its own code. The JSON in data/ is the source; this file only types it.
import actionsData from "../data/actions.json" with { type: "json" };
import maxData from "../data/keymaps/max.json" with { type: "json" };
import maxPanelsData from "../data/panels/max.json" with { type: "json" };
import maxMenusData from "../data/menus/max.json" with { type: "json" };
import maxQuadData from "../data/menus/quad.json" with { type: "json" };

export interface Action {
  id: string;
  /** The name a user knows it by, as the profile's application names it. */
  label: string;
  description?: string;
}

export type KeyModifier = "ctrl" | "alt" | "shift";
export type MouseButton = "left" | "middle" | "right";

/** A mouse drag: which button, and exactly which modifiers are held. */
export interface Gesture {
  button: MouseButton;
  modifiers: KeyModifier[];
}

export interface KeyBinding {
  action: string;
  /** A chord such as "Ctrl+Shift+Z", "Alt+W", "F3" or "Z": modifiers first, then one key. */
  keys: string;
  /** Goes on running while the keys are held; any other binding runs once a press. */
  repeat?: boolean;
}

export interface Keymap {
  profile: string;
  label: string;
  keys: KeyBinding[];
  navigation: {
    pan: Gesture;
    orbit: Gesture;
    zoom: Gesture;
    /** What the wheel does: zoom toward the point under the cursor. */
    wheel: "zoomAtCursor";
  };
  /** The modifier held while clicking to add to the selection, and to take from it. */
  selection: { add: KeyModifier; remove: KeyModifier };
}

export const actions: Action[] = actionsData.actions;
export const maxKeymap = maxData as Keymap;

/** The chord bound to an action in a keymap, for menus and tooltips. */
export function chordFor(keymap: Keymap, action: string): string | undefined {
  return keymap.keys.find((k) => k.action === action)?.keys;
}

/**
 * One group of a modifier's panel: a heading and the settings under it, in order. A modifier with many settings (Array)
 * shows only what applies: a group or an item with `when` is shown while those settings hold one of those values.
 */
export interface PanelGroup {
  group: string;
  parameters: PanelItem[];
  when?: PanelCondition;
  /** Starts closed: settings most uses leave alone (Array's per-copy variation). */
  collapsed?: boolean;
  /**
   * Settings shown greyed until a condition holds, as Max greys them: Chamfer's Min Angle until Limit Effect is on, its
   * value until Min Angle is ticked too. They are kept, and act again once it holds.
   */
  enabled?: Record<string, PanelCondition>;
}

/**
 * A setting by name; one shown only `when`, or under another label where the layout reuses it (Array's Count X along
 * a spline is its Count); or a row of settings side by side under one label (Count X, Y and Z as "Count").
 */
export type PanelItem = string | { parameter: string; when?: PanelCondition; label?: string } | { row: string; parameters: string[]; when?: PanelCondition };

/** Settings and the values that show something: one value, any of a list, or a number at least so large. */
export type PanelCondition = Record<string, string | number | boolean | (string | number | boolean)[] | { atLeast: number }>;

/** The settings an item names. */
export const panelItemNames = (item: PanelItem): string[] => (typeof item === "string" ? [item] : "row" in item ? item.parameters : [item.parameter]);

/** Whether a condition holds for these settings (`valueOf` gives each one's value, its default when left out). */
export function panelShows(when: PanelCondition | undefined, valueOf: (name: string) => unknown): boolean {
  if (!when) return true;
  return Object.entries(when).every(([name, want]) => {
    const value = valueOf(name);
    if (want && typeof want === "object" && !Array.isArray(want)) return typeof value === "number" && value >= want.atLeast;
    return (Array.isArray(want) ? want : [want]).includes(value as never);
  });
}

/**
 * How a profile lays out each modifier's settings, by modifier type. The settings themselves
 * (labels, kinds, ranges, defaults) come from the modifier library; this is only grouping and order.
 */
export interface CreateCategory {
  id: string;
  label: string;
  subcategories: { label: string; objects: string[] }[];
}

export interface PanelLayouts {
  profile: string;
  modifiers: Record<string, PanelGroup[]>;
  /** An object's own settings shown greyed until a condition holds (an Ellipse's Thickness until Outline is on), by object type: its panel lists them in the type's order. */
  objects: Record<string, Record<string, PanelCondition>>;
  /** The Create panel: categories, their subcategories, and each one's object types in order. */
  create: { categories: CreateCategory[] };
}

export const maxPanels = maxPanelsData as PanelLayouts;

/** A menu of the menu bar: action ids in order, "-" for a separator. */
export interface Menu {
  label: string;
  items: string[];
}

export interface MenuBar {
  profile: string;
  menus: Menu[];
}

export const maxMenus = maxMenusData as MenuBar;

/** The quad menu: four quadrants of action ids, each from the centre outward. */
export interface QuadMenu {
  profile: string;
  quadrants: { corner: "top-left" | "top-right" | "bottom-left" | "bottom-right"; label: string; items: string[] }[];
}

export const maxQuad = maxQuadData as QuadMenu;
