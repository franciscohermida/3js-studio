// A panel for any copy of a scene, made from what it publishes and nothing else: its parts' states, its events as
// buttons, its inputs as sliders, switches, lists and colours, with the scene's own sentences as their hints. Its name
// folds it.
import { type AssetCopy, cookedInput } from "@3js-studio/runtime";

const el = <K extends "section" | "h2" | "div" | "span" | "label" | "button" | "kbd" | "input" | "output" | "select" | "option">(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...children);
  return e;
};

export function panelFor(copy: AssetCopy, title: string, keys: Record<string, string>, extra: Node[] = [], { folded = false, onFold }: { folded?: boolean; onFold?: () => void } = {}): { root: HTMLElement; refresh(): void; send(event: string): void } {
  const { doc, interface: of } = copy.asset;
  const refreshers: (() => void)[] = [];
  const buttons = new Map<string, HTMLButtonElement>();
  const send = (event: string) => {
    copy.send(event);
    const b = buttons.get(event);
    b?.classList.add("lit");
    setTimeout(() => b?.classList.remove("lit"), 220);
  };
  const name = el("button", { type: "button", textContent: title, title: "Fold or unfold its controls" });
  const root = el("section", { className: "panel" }, el("h2", {}, name));
  const fold = (now: boolean) => {
    root.classList.toggle("folded", now);
    name.setAttribute("aria-expanded", String(!now));
  };
  name.onclick = () => {
    fold(!root.classList.contains("folded"));
    onFold?.();
  };
  fold(folded);
  for (const part of of.parts ?? []) {
    const chips = part.states.map((s) => el("span", { className: "state", textContent: s.name, title: s.doc ?? "" }));
    root.append(el("div", { className: "row" }, el("label", { textContent: part.label ?? part.key }), el("div", { className: "states" }, ...chips)));
    refreshers.push(() => {
      // Told from the inputs, whoever set them: halfway it is in no state, only on its way to one.
      const at = copy.at(part.key);
      const to = copy.moving(part.key) ? copy.state[part.key] : null;
      chips.forEach((chip, k) => {
        chip.classList.toggle("now", part.states[k]!.name === (at ?? to));
        chip.classList.toggle("moving", !at && part.states[k]!.name === to);
      });
    });
  }
  const events = el("div", { className: "row events" });
  for (const input of of.inputs) {
    if (input.type !== "trigger") continue;
    const key = Object.entries(keys).find(([, event]) => event === input.key)?.[0];
    const b = el("button", { type: "button", title: input.doc ?? "", onclick: () => send(input.key) }, input.label ?? input.key, ...(key ? [el("kbd", { textContent: key === " " ? "Space" : key.toUpperCase() })] : []));
    buttons.set(input.key, b);
    events.append(b);
  }
  if (events.childElementCount) root.append(events);
  for (const input of of.inputs) {
    if (input.type === "trigger") continue;
    const id = `${title}-${input.key}`.replaceAll(/\W/g, "-");
    const row = el("div", { className: "row", title: input.doc ?? "" }, el("label", { htmlFor: id, textContent: input.label ?? input.key }));
    const now = () => copy.inputs[input.key];
    if (input.type === "number") {
      const min = input.min ?? 0;
      const max = input.max ?? 1;
      const slider = el("input", { id, type: "range", min: String(min), max: String(max), step: String(input.step ?? (max - min) / 200), oninput: () => void (copy.inputs[input.key] = slider.valueAsNumber) });
      const out = el("output");
      // Geometry is cooked when the slider is let go, not at each step of it.
      if (cookedInput(doc, input)) slider.onchange = () => copy.cook();
      row.append(slider, out);
      refreshers.push(() => {
        if (slider.valueAsNumber !== now()) slider.value = String(now());
        out.textContent = max < 0.1 ? `${(now() * 1000).toFixed(1)} mm` : now().toFixed(2);
      });
    } else if (input.type === "boolean") {
      const box = el("input", { id, type: "checkbox", onchange: () => void (copy.inputs[input.key] = box.checked) });
      row.append(box);
      refreshers.push(() => void (box.checked = now()));
    } else if (input.type === "color") {
      const well = el("input", { id, type: "color", oninput: () => void (copy.inputs[input.key] = well.value) });
      row.append(well);
      refreshers.push(() => void (well.value !== now() && (well.value = now())));
    } else {
      const list = el("select", { id, onchange: () => void (copy.inputs[input.key] = list.value) }, ...(input.options ?? [now()]).map((o) => el("option", { value: o, textContent: o })));
      row.append(list);
      refreshers.push(() => void (list.value !== now() && (list.value = now())));
    }
    root.append(row);
  }
  root.append(...extra);
  const refresh = () => refreshers.forEach((r) => r());
  refresh();
  return { root, refresh, send };
}
