// What a scene publishes, to try over the picture as a game would have it (the studio's Play Controls): its events as buttons, the states of its
// parts, its inputs, and the clips nothing of it plays. Nothing here changes the shared scene: it is this page's own copy that moves.
import { type AssetCopy, cookedInput, type SceneInput } from "@3js-studio/runtime";
import { clipTracks, interfaceOf, type SceneDocument } from "@3js-studio/scene";

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k in e) (e as unknown as Record<string, unknown>)[k] = v;
  else e.setAttribute(k, String(v));
  e.append(...children);
  return e;
}

const freeClips = (doc: SceneDocument): string[] => {
  const driven = new Set(interfaceOf(doc).inputs.flatMap((i) => (i.drives ?? []).flatMap((d) => ("clip" in d ? [d.clip] : []))));
  return (doc.animation?.clips ?? []).filter((c) => !driven.has(c.name) && clipTracks(doc, c.name)?.tracks.length).map((c) => c.name);
};
/** As many decimals as its steps have, or as tell a hundredth of its range apart. */
const decimals = (i: SceneInput, span: number) => Math.min(i.step ? (String(i.step).split(".")[1]?.length ?? 0) : Math.max(2 - Math.floor(Math.log10(span || 1)), 0), 4);

/** The controls of a copy; null when the scene publishes none. `asked` after any was used. */
export function controlsFor(copy: AssetCopy, asked: () => void, cooked: () => void): { root: HTMLElement; refresh(): void } | null {
  const { doc, interface: of } = copy.asset;
  const clips = freeClips(doc);
  if (!of.inputs.length && !of.parts?.length && !clips.length) return null;
  const refreshers: (() => void)[] = [];
  const list = el("div", { className: "controls" });
  let count = 0;
  const row = (label: string, hint: string | undefined, ...what: Node[]) => {
    const id = `control-${++count}`;
    const first = what[0] as HTMLElement;
    const named = first.matches("input, select");
    if (named) first.id = id;
    else first.setAttribute("aria-labelledby", id);
    list.append(el("div", { className: "row", title: hint ?? "" }, named ? el("label", { htmlFor: id, textContent: label }) : el("span", { className: "label", id, textContent: label }), ...what));
  };

  const events = of.inputs.filter((i) => i.type === "trigger");
  if (events.length) {
    const buttons = events.map((i) => {
      const b = el("button", { type: "button", title: i.doc ?? "", textContent: i.label ?? i.key });
      b.onclick = () => (copy.send(i.key), asked());
      refreshers.push(() => void (b.disabled = !copy.can(i.key)));
      return b;
    });
    list.append(el("div", { className: "events" }, ...buttons));
  }
  for (const part of of.parts ?? []) {
    const states = part.states.map((s) => {
      const b = el("button", { type: "button", role: "radio", title: s.doc ?? s.name, textContent: s.name });
      b.onclick = () => ((copy.state[part.key] = s.name), asked());
      return b;
    });
    row(part.label ?? part.key, part.doc, el("div", { className: "states", role: "radiogroup" }, ...states));
    refreshers.push(() => {
      const at = copy.at(part.key);
      const to = copy.moving(part.key) ? copy.state[part.key] : null;
      states.forEach((b, k) => {
        const { name } = part.states[k]!;
        b.setAttribute("aria-checked", String(name === at));
        b.classList.toggle("coming", !at && name === to);
      });
    });
  }
  for (const input of of.inputs) {
    if (input.type === "trigger") continue;
    const now = () => copy.inputs[input.key];
    const set = (value: unknown) => ((copy.inputs[input.key] = value), asked());
    // Geometry is made again when a slider is let go, not at each step of it.
    const settle = () => cookedInput(doc, input) && cooked();
    const label = input.label ?? input.key;
    if (input.type === "number") {
      const ranged = input.min !== undefined && input.max !== undefined;
      const span = ranged ? Math.abs(input.max! - input.min!) : 1;
      const field = el("input", { type: ranged ? "range" : "number", step: String(input.step ?? "any"), ...(input.min !== undefined && { min: String(input.min) }), ...(input.max !== undefined && { max: String(input.max) }) });
      field.oninput = () => Number.isFinite(field.valueAsNumber) && set(field.valueAsNumber);
      field.onchange = settle;
      const out = el("output");
      row(label, input.doc, field, ...(ranged ? [out] : []));
      refreshers.push(() => {
        const v = Number(now());
        if (document.activeElement !== field || ranged) if (field.valueAsNumber !== v) field.value = String(v);
        out.textContent = v.toFixed(decimals(input, span));
      });
    } else if (input.type === "boolean") {
      const box = el("input", { type: "checkbox" });
      box.onchange = () => (set(box.checked), settle());
      row(label, input.doc, box);
      refreshers.push(() => void (box.checked = !!now()));
    } else if (input.type === "color") {
      const well = el("input", { type: "color" });
      well.oninput = () => set(well.value);
      well.onchange = settle;
      row(label, input.doc, well);
      refreshers.push(() => void (well.value !== now() && (well.value = String(now()))));
    } else if (input.options) {
      const choice = el("select", {}, ...input.options.map((o) => el("option", { value: o, textContent: o })));
      choice.onchange = () => (set(choice.value), settle());
      row(label, input.doc, choice);
      refreshers.push(() => void (choice.value !== now() && (choice.value = String(now()))));
    } else {
      const field = el("input", { type: "text" });
      field.onchange = () => (set(field.value), settle());
      row(label, input.doc, field);
      refreshers.push(() => void (document.activeElement !== field && (field.value = String(now() ?? ""))));
    }
  }
  if (clips.length) {
    const buttons = clips.map((name) => {
      const b = el("button", { type: "button" });
      b.onclick = () => ((copy.playing(name) ? copy.stop(name) : copy.play(name)), asked());
      refreshers.push(() => {
        const on = copy.playing(name);
        b.textContent = `${on ? "❚❚" : "▶"} ${name}`;
        b.setAttribute("aria-pressed", String(on));
        b.setAttribute("aria-label", `${on ? "Stop" : "Play"} ${name}`);
      });
      return b;
    });
    list.append(el("div", { className: "events" }, ...buttons));
  }
  const back = el("button", { type: "button", className: "back", textContent: "Put back", title: "Everything as the scene has it" });
  back.onclick = () => (copy.reset(), copy.needsCook && cooked(), asked());
  list.append(back);
  const refresh = () => refreshers.forEach((r) => r());
  refresh();
  return { root: el("details", { className: "panel play", open: matchMedia("(min-width: 700px)").matches }, el("summary", { textContent: "Controls" }), list), refresh };
}
