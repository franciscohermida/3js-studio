// The 3D mouse: a 3Dconnexion puck (SpaceNavigator, SpaceMouse) read through WebHID moves the active viewport, as
// 3DxWare does in 3ds Max. Camera mode follows a MAXScript driver for Max: the eye
// moves in the view's own frame at a pace set by its distance to the target, turns about the world's up and tilts about
// its own right, no roll. Object mode moves the scene with the hand instead (pan, push away, turn about the selection).
// Viewports.drive3D does the moving; this reads the device, shapes and eases its axes, and keeps the dials.
// The reading and the axes' directions were checked on a SpaceNavigator.
//
// Chrome and Edge only (WebHID), on https or localhost. Chrome asks once which device to use (Customize > 3D Mouse,
// Connect); after that it opens by itself on every load. 3DxWare drives a browser as a mouse wheel (scrolling,
// zooming): turn the device off for the browser in 3DxWare's settings, or the wheel zooms the view too; WebHID still
// reads it.

import { useLocalStorage } from "@vueuse/core";
import { reactive, ref } from "vue";
import { actions, viewports } from "./studio.ts";

/** 3Dconnexion's vendor ids: Logitech's (the older pucks, a SpaceNavigator among them) and their own. */
const VENDORS = [0x046d, 0x256f];
/** A multi-axis controller (HID Generic Desktop, usage 8): the puck, never one of Logitech's mice or keyboards. */
const FILTERS = VENDORS.map((vendorId) => ({ vendorId, usagePage: 0x01, usage: 0x08 }));
/** An axis's report at full push, about; past it the axis reads 1. */
const FULL = 350;
/** Below this share of a full push the puck reads still: it never rests at exactly zero. */
const DEAD = 0.05;
/** The response past the dead zone: a light touch moves slowly, a firm push quickly (1 would be straight). */
const CURVE = 1.8;
/** Turn and tilt at a full push, degrees a second, before the Turn dial. */
const TURN_MAX = 90;
const TILT_MAX = 60;

export type Axis = "forward" | "right" | "up" | "yaw" | "pitch";
export const AXES: { id: Axis; label: string }[] = [
  { id: "forward", label: "Push and pull" },
  { id: "right", label: "Left and right" },
  { id: "up", label: "Lift and press" },
  { id: "yaw", label: "Twist" },
  { id: "pitch", label: "Tilt" },
];

export const BUTTON_ACTIONS = [
  { id: "slower", label: "Slower" },
  { id: "faster", label: "Faster" },
  { id: "fit", label: "Zoom Extents Selected" },
  { id: "mode", label: "Switch Object and Camera" },
  { id: "none", label: "Nothing" },
] as const;
export type ButtonAction = (typeof BUTTON_ACTIONS)[number]["id"];

/** The dials, kept in this browser. */
export const spaceMouse = useLocalStorage(
  "3js-studio.spaceMouse",
  {
    mode: "camera" as "camera" | "object",
    /** A full push moves this many times the view's distance to its target a second. */
    speed: 1,
    /** Turn and tilt, a share of TURN_MAX and TILT_MAX. */
    turn: 0.5,
    /** Seconds the axes ease over: 0 follows the puck at once. */
    smooth: 0.15,
    moves: true,
    turns: true,
    invert: { forward: false, right: false, up: false, yaw: false, pitch: false } as Record<Axis, boolean>,
    buttons: { left: "slower", right: "faster" } as { left: ButtonAction; right: ButtonAction },
  },
  { mergeDefaults: true },
);

/** The 3D Mouse window, open or closed. */
export const spaceMouseOpen = ref(false);
actions.register("customize.spaceMouse", () => (spaceMouseOpen.value = !spaceMouseOpen.value));

export const device = reactive({
  /** Whether this browser can read one at all (WebHID: Chrome and Edge, on localhost or https). */
  supported: typeof navigator !== "undefined" && "hid" in navigator,
  /** The open device's name, or "" when none is open. */
  name: "",
  error: "",
  /** The puck as it is pushed now, each axis −1 to 1 after the dead zone, the curve and the inverts (the window's meter). */
  axes: { forward: 0, right: 0, up: 0, yaw: 0, pitch: 0 } as Record<Axis, number>,
});

// The device's six axes as it last reported them, in its own units (x right, y toward you, z down; rx, ry, rz about
// those), before any shaping.
const hid = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 };
let buttons = 0;

/** −1 to 1 from a report, the dead zone taken out and the curve applied. */
function shape(v: number): number {
  const a = Math.min(1, Math.abs(v) / FULL);
  if (a <= DEAD) return 0;
  return Math.sign(v) * ((a - DEAD) / (1 - DEAD)) ** CURVE;
}

function update() {
  // Pushed away is forward, lifted is up, twisted clockwise (seen from above) turns right, tilted forward looks down
  // (rx reads negative tilted forward on a SpaceNavigator).
  const v: Record<Axis, number> = {
    forward: -shape(hid.y),
    right: shape(hid.x),
    up: -shape(hid.z),
    yaw: shape(hid.rz),
    pitch: -shape(hid.rx),
  };
  const dials = spaceMouse.value;
  for (const { id } of AXES) device.axes[id] = dials.invert[id] ? -v[id] : v[id];
  wake();
}

function press(action: ButtonAction) {
  const dials = spaceMouse.value;
  if (action === "slower") dials.speed = Math.max(0.05, +(dials.speed / 1.5).toFixed(3));
  else if (action === "faster") dials.speed = Math.min(20, +(dials.speed * 1.5).toFixed(3));
  else if (action === "fit") actions.run("viewport.zoomExtents");
  else if (action === "mode") dials.mode = dials.mode === "camera" ? "object" : "camera";
}

/**
 * Whether this tab is the one the puck drives: the browser hands its reports to every tab that opened it, so each studio
 * tab open moved its views at once. As 3DxWare drives only the application in front, only the tab with the focus acts
 * (another window or program in front: none does).
 */
const driving = () => document.visibilityState === "visible" && document.hasFocus();

function onReport(e: { reportId: number; data: DataView }) {
  if (!driving()) return;
  const d = e.data;
  const at = (i: number) => d.getInt16(i * 2, true);
  if (e.reportId === 1) {
    hid.x = at(0);
    hid.y = at(1);
    hid.z = at(2);
    // The newer pucks send all six axes in one report.
    if (d.byteLength >= 12) {
      hid.rx = at(3);
      hid.ry = at(4);
      hid.rz = at(5);
    }
    update();
  } else if (e.reportId === 2) {
    hid.rx = at(0);
    hid.ry = at(1);
    hid.rz = at(2);
    update();
  } else if (e.reportId === 3 && d.byteLength > 0) {
    const now = d.getUint8(0);
    const pressed = now & ~buttons;
    buttons = now;
    if (pressed & 1) press(spaceMouse.value.buttons.left);
    if (pressed & 2) press(spaceMouse.value.buttons.right);
  }
}

// WebHID's few shapes used here (no @types for it in the repo).
interface HidDevice extends EventTarget {
  opened: boolean;
  productName: string;
  vendorId: number;
  collections: { usagePage: number; usage: number }[];
  open(): Promise<void>;
  close(): Promise<void>;
}
interface Hid extends EventTarget {
  getDevices(): Promise<HidDevice[]>;
  requestDevice(o: { filters: typeof FILTERS }): Promise<HidDevice[]>;
}
const hidApi = () => (device.supported ? (navigator as unknown as { hid: Hid }).hid : null);

let open: HidDevice | null = null;
const listener = (e: Event) => onReport(e as unknown as { reportId: number; data: DataView });

const isPuck = (d: HidDevice) =>
  VENDORS.includes(d.vendorId) && d.collections.some((c) => c.usagePage === 0x01 && c.usage === 0x08);

async function use(d: HidDevice) {
  if (open === d) return;
  try {
    if (!d.opened) await d.open();
    open?.removeEventListener("inputreport", listener);
    open = d;
    d.addEventListener("inputreport", listener);
    device.name = d.productName || "3D mouse";
    device.error = "";
  } catch (err) {
    device.error = `It wouldn't open: ${(err as Error).message}`;
  }
}

/** Ask the browser for the puck (needs a click: the window's Connect). */
export async function connectSpaceMouse() {
  const api = hidApi();
  if (!api) return;
  try {
    const [d] = await api.requestDevice({ filters: FILTERS });
    if (d) await use(d);
  } catch (err) {
    device.error = (err as Error).message;
  }
}

/** Let go of the puck until the next Connect (the browser keeps its permission). */
export async function disconnectSpaceMouse() {
  const d = open;
  forget();
  await d?.close().catch(() => {});
}

function forget() {
  open?.removeEventListener("inputreport", listener);
  open = null;
  device.name = "";
  for (const k of Object.keys(hid) as (keyof typeof hid)[]) hid[k] = 0;
  update();
}

// The focus leaving the tab lets go of the puck where it was held: a push in progress doesn't carry on in the background.
const release = () => {
  for (const k of Object.keys(hid) as (keyof typeof hid)[]) hid[k] = 0;
  buttons = 0;
  update();
};
window.addEventListener("blur", release);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") release();
});

// On each load, the puck the browser was already allowed to use opens by itself, as does one plugged in later.
{
  const api = hidApi();
  if (api) {
    void api.getDevices().then((ds) => {
      const d = ds.find(isPuck);
      if (d) void use(d);
    });
    api.addEventListener("connect", (e) => {
      const d = (e as unknown as { device: HidDevice }).device;
      if (!open && isPuck(d)) void use(d);
    });
    api.addEventListener("disconnect", (e) => {
      if ((e as unknown as { device: HidDevice }).device === open) forget();
    });
  }
}

// The axes as the view takes them, eased over the Smoothing dial; a frame runs while the puck or its easing moves.
const eased: Record<Axis, number> = { forward: 0, right: 0, up: 0, yaw: 0, pitch: 0 };
let frame = 0;
let last = 0;

function wake() {
  if (frame || !open) return;
  last = performance.now();
  frame = requestAnimationFrame(step);
}

function step(now: number) {
  frame = 0;
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  const dials = spaceMouse.value;
  const k = dials.smooth <= 0 ? 1 : 1 - Math.exp(-dt / dials.smooth);
  let moving = false;
  for (const { id } of AXES) {
    const target = (id === "yaw" || id === "pitch" ? dials.turns : dials.moves) ? device.axes[id] : 0;
    eased[id] += (target - eased[id]) * k;
    if (Math.abs(eased[id]) < 1e-4 && target === 0) eased[id] = 0;
    if (eased[id] || target) moving = true;
  }
  const v = viewports.value;
  if (v && moving && dt > 0) {
    const turn = (dials.turn * Math.PI) / 180;
    v.drive3D(
      {
        forward: eased.forward * dials.speed,
        right: eased.right * dials.speed,
        up: eased.up * dials.speed,
        yaw: eased.yaw * TURN_MAX * turn,
        pitch: eased.pitch * TILT_MAX * turn,
      },
      dials.mode,
      dt,
    );
  }
  if (moving) frame = requestAnimationFrame(step);
}
