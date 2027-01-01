// Attribute expressions for graph nodes (Attribute Math): a small, safe language of numbers over a point's attributes,
// as Houdini's Attribute Wrangle and Blender's Math nodes are used for one line of arithmetic. Parsed into a tree of
// closures, never run as JavaScript (a shared scene's documents come from other people, docs/graphs.md, "The document").
//
//   max(0.04, exp(1.05 * wander) * (1 - 0.48 * crease) * (normal.z > 0.6 ? 1 + 3.6 * (normal.z - 0.6) / 0.4 : 1))
//
// Names are point attributes (`distance`, `crease`; `P` and `N` stand for position and normal), a component by `.x`
// `.y` `.z` `.w` or `[k]`; `ptnum` is the point's number, `npoints` how many there are, `pi` π. Operators, loosest first:
// `?:`, `||`, `&&`, comparisons (`< <= > >= == !=`, giving 1 or 0), `+ -`, `* / %`, unary `- !`, `^` (power, binding
// right). Functions: min, max, clamp(x, lo, hi), abs, floor, ceil, round, sqrt, exp, log, pow, sin, cos, tan, atan2,
// length(x, y, z) (of two to four numbers, or of a whole attribute by its bare name: length(P)), lerp(a, b, t), fit(x, a, b, c, d) (x from a..b onto c..d, clamped), smoothstep(a, b, x), sign, isfinite; and the
// randomness VEX has: rand(x, seed) (0..1, the same for the same numbers: rand(curvenum, 57) is one value per curve),
// noise(x, y, z, seed) (gradient noise, about −1..1) and fbm(x, y, z, octaves, seed) (its fractal sum).
import { fbm3, hash, noise3, type Noise3 } from "@open-formats/geo";

/** A number as an integer for the hash: its whole part, with its fraction (in 1/65536ths) folded in apart from it. */
const whole = (x: number) => Math.floor(x) ^ Math.imul(Math.floor((x - Math.floor(x)) * 65536), 0x9e3779b1);
const noises = new Map<number, Noise3>();
const noiseOf = (seed: number) => {
  const key = whole(seed);
  let n = noises.get(key);
  if (!n) {
    // A table per seed (a few kB each): at most 64 kept, so a seed per point can't fill the page's memory.
    if (noises.size >= 64) noises.clear();
    noises.set(key, (n = noise3(key)));
  }
  return n;
};

/** What an expression reads at one point. */
export interface ExpressionScope {
  /** An attribute's component at the point, or undefined when it has none of that name. */
  attribute(name: string, component: number): number | undefined;
  ptnum: number;
  npoints: number;
}

type Node = (s: ExpressionScope) => number;

const FUNCTIONS: Record<string, { args: number[]; run: (...a: number[]) => number }> = {
  min: { args: [2, 8], run: (...a) => Math.min(...a) },
  max: { args: [2, 8], run: (...a) => Math.max(...a) },
  clamp: { args: [3, 3], run: (x, lo, hi) => Math.min(hi!, Math.max(lo!, x!)) },
  abs: { args: [1, 1], run: (x) => Math.abs(x!) },
  floor: { args: [1, 1], run: (x) => Math.floor(x!) },
  ceil: { args: [1, 1], run: (x) => Math.ceil(x!) },
  round: { args: [1, 1], run: (x) => Math.round(x!) },
  sqrt: { args: [1, 1], run: (x) => Math.sqrt(x!) },
  exp: { args: [1, 1], run: (x) => Math.exp(x!) },
  log: { args: [1, 1], run: (x) => Math.log(x!) },
  pow: { args: [2, 2], run: (x, y) => Math.pow(x!, y!) },
  sin: { args: [1, 1], run: (x) => Math.sin(x!) },
  cos: { args: [1, 1], run: (x) => Math.cos(x!) },
  tan: { args: [1, 1], run: (x) => Math.tan(x!) },
  atan2: { args: [2, 2], run: (y, x) => Math.atan2(y!, x!) },
  sign: { args: [1, 1], run: (x) => Math.sign(x!) },
  isfinite: { args: [1, 1], run: (x) => (Number.isFinite(x!) ? 1 : 0) },
  rand: { args: [1, 3], run: (x, seed = 0, more = 0) => hash(whole(x!), whole(seed), whole(more)) },
  noise: { args: [3, 4], run: (x, y, z, seed = 0) => noiseOf(seed)(x!, y!, z!) },
  fbm: { args: [3, 5], run: (x, y, z, octaves = 3, seed = 0) => fbm3(noiseOf(seed), x!, y!, z!, Math.max(1, Math.min(8, Math.round(octaves)))) },
  length: { args: [2, 4], run: (...a) => Math.hypot(...a) },
  lerp: { args: [3, 3], run: (a, b, t) => a! + (b! - a!) * t! },
  fit: { args: [5, 5], run: (x, a, b, c, d) => c! + (d! - c!) * Math.min(1, Math.max(0, (x! - a!) / (b! - a! || 1))) },
  smoothstep: {
    args: [3, 3],
    run: (a, b, x) => {
      const t = Math.min(1, Math.max(0, (x! - a!) / (b! - a! || 1)));
      return t * t * (3 - 2 * t);
    },
  },
};

const ALIASES: Record<string, string> = { P: "position", N: "normal" };
/** The attribute a name in an expression stands for. */
export const attributeNamed = (name: string): string => (Object.hasOwn(ALIASES, name) ? ALIASES[name]! : name);
const COMPONENTS: Record<string, number> = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2 };

/** An expression compiled to a function of a point's scope; throws with where it went wrong. */
export function compileExpression(text: string): { run: Node; reads: string[] } {
  if (text.length > 4000) throw new Error("the expression is longer than 4,000 characters");
  const tokens = text.match(/\s+|\d*\.\d+(?:e[+-]?\d+)?|\d+(?:e[+-]?\d+)?|[A-Za-z_][\w]*|<=|>=|==|!=|&&|\|\||[-+*/%^()?:,<>!.[\]]/gi) ?? [];
  if (tokens.join("") !== text) throw new Error(`there is something it can't read in "${text}"`);
  const list = tokens.filter((t) => !/^\s+$/.test(t));
  let k = 0;
  let nesting = 0;
  const reads = new Set<string>();
  const peek = () => list[k];
  const take = (want?: string) => {
    const t = list[k++];
    if (want !== undefined && t !== want) throw new Error(`expected "${want}" ${t === undefined ? "at the end" : `before "${t}"`}`);
    if (t === undefined) throw new Error("it ends too soon");
    return t;
  };
  const ternary = (): Node => {
    const cond = or();
    if (peek() !== "?") return cond;
    take("?");
    const a = ternary();
    take(":");
    const b = ternary();
    return (s) => (cond(s) ? a(s) : b(s));
  };
  const binary = (next: () => Node, ops: Record<string, (a: number, b: number) => number>) => (): Node => {
    let left = next();
    while (peek() !== undefined && Object.hasOwn(ops, peek()!)) {
      const f = ops[take()]!;
      const l = left, r = next();
      left = (s) => f(l(s), r(s));
    }
    return left;
  };
  const unary = (): Node => {
    if (peek() === "-") {
      take();
      const a = unary();
      return (s) => -a(s);
    }
    if (peek() === "!") {
      take();
      const a = unary();
      return (s) => (a(s) ? 0 : 1);
    }
    return power();
  };
  const power = (): Node => {
    const base = primary();
    if (peek() !== "^") return base;
    take("^");
    const exp = unary();
    return (s) => Math.pow(base(s), exp(s));
  };
  const primary = (): Node => {
    const t = take();
    if (t === "(") {
      if (++nesting > 200) throw new Error("brackets nest more than 200 deep");
      const e = ternary();
      take(")");
      nesting--;
      return e;
    }
    if (/^\d|^\./.test(t)) {
      const v = Number(t);
      return () => v;
    }
    if (!/^[A-Za-z_]/.test(t)) throw new Error(`"${t}" can't start a value`);
    if (peek() === "(") {
      const fn = Object.hasOwn(FUNCTIONS, t) ? FUNCTIONS[t] : undefined;
      if (!fn) throw new Error(`there is no function "${t}" (${Object.keys(FUNCTIONS).join(", ")})`);
      take("(");
      // length(P): the whole attribute's, not its first part's.
      if (t === "length" && list[k + 1] === ")" && /^[A-Za-z_]/.test(peek() ?? "") && !["pi", "ptnum", "npoints"].includes(peek()!)) {
        const name = attributeNamed(take());
        take(")");
        reads.add(name);
        return (s) => {
          let sum = 0;
          for (let c = 0, v = s.attribute(name, 0); v !== undefined; v = s.attribute(name, ++c)) sum += v * v;
          return Math.sqrt(sum);
        };
      }
      const args: Node[] = [];
      if (peek() !== ")") {
        args.push(ternary());
        while (peek() === ",") {
          take(",");
          args.push(ternary());
        }
      }
      take(")");
      if (args.length < fn.args[0]! || args.length > fn.args[1]!) throw new Error(`${t} takes ${fn.args[0] === fn.args[1] ? fn.args[0] : `${fn.args[0]} to ${fn.args[1]}`} values`);
      const values = new Array<number>(args.length);
      return (s) => {
        for (let i = 0; i < args.length; i++) values[i] = args[i]!(s);
        return fn.run(...values);
      };
    }
    if (t === "pi") return () => Math.PI;
    if (t === "ptnum") return (s) => s.ptnum;
    if (t === "npoints") return (s) => s.npoints;
    const name = attributeNamed(t);
    let component = 0;
    if (peek() === ".") {
      take(".");
      const c = take();
      if (!Object.hasOwn(COMPONENTS, c)) throw new Error(`"${t}.${c}": a component is x, y, z or w`);
      component = COMPONENTS[c]!;
    } else if (peek() === "[") {
      take("[");
      component = Number(take());
      take("]");
      if (!Number.isInteger(component) || component < 0) throw new Error(`"${t}[…]" takes a whole number`);
    }
    reads.add(name);
    return (s) => {
      const v = s.attribute(name, component);
      if (v === undefined) throw new Error(component ? `"${name}" has no part ${component} (it has fewer, or is a setting)` : `there is no point attribute "${name}"`);
      return v;
    };
  };
  const b = (a: boolean) => (a ? 1 : 0);
  const or = binary(() => and(), { "||": (x, y) => b(!!x || !!y) });
  const and = binary(() => compare(), { "&&": (x, y) => b(!!x && !!y) });
  const compare = binary(() => sum(), { "<": (x, y) => b(x < y), "<=": (x, y) => b(x <= y), ">": (x, y) => b(x > y), ">=": (x, y) => b(x >= y), "==": (x, y) => b(x === y), "!=": (x, y) => b(x !== y) });
  const sum = binary(() => product(), { "+": (x, y) => x + y, "-": (x, y) => x - y });
  const product = binary(() => unary(), { "*": (x, y) => x * y, "/": (x, y) => x / y, "%": (x, y) => x % y });
  if (!list.length) throw new Error("the expression is empty");
  const run = ternary();
  if (k < list.length) throw new Error(`"${list[k]}" is left over at the end`);
  return { run, reads: [...reads] };
}
