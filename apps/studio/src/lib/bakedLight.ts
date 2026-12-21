// A baked lightmap as a surface takes it, for the views. A plain lightmap is the light on the surface's own normal; with
// its direction beside it (a path-traced bake), a normal map turns the surface in that light: per colour channel, with d the
// light's mean direction, n the surface's normal and m the normal map's, the light × (1 + 2 d·m) / (1 + 2 d·n), boa-ray's
// encoding (first-band spherical harmonics, the value on n kept exact).
// The environment is in the bake, so its diffuse light is taken off the surface, or it would be counted twice; its
// reflection stays, dimmed where the bake says little of the sky arrives, or a dark room would mirror a bright sky.
import * as THREE from "three";
import { dot, faceDirection, float, luminance, max, normalWorld, normalWorldGeometry, texture, uv, vec2, vec3 } from "three/tsl";
import { EnvironmentNode, IrradianceNode } from "three/webgpu";

// TSL's types change with each method used; the graph here is built by hand and drawn by three.
type Any = any;

/** The light on the surface as drawn, its normal map read through `direction` (three images one above another: red, green, blue). */
export function bakedIrradiance(map: THREE.Texture, direction?: THREE.Texture): Any {
  const at: Any = uv(map.channel);
  const light: Any = (texture(map, at) as Any).rgb;
  if (!direction) return light;
  const third = (direction.image as { height: number }).height / 3;
  // Kept half a texel inside each third, so the filter doesn't read the next one.
  const v: Any = at.y.clamp(0.5 / third, 1 - 0.5 / third);
  const turned = (k: number): Any => {
    const d: Any = (texture(direction, vec2(at.x, v.add(k).div(3)) as Any) as Any).rgb;
    const on = (n: Any) => (dot(d, n) as Any).mul(2).add(1);
    // A face seen from behind has its drawn normal turned over, and the light was baked on its front.
    return (max(on((normalWorld as Any).mul(faceDirection)), 0) as Any).div(max(on(normalWorldGeometry), 0.05));
  };
  return light.mul(vec3(turned(0), turned(1), turned(2)));
}

/** The environment on a surface that wears a lightmap: its reflection alone, by how much of the sky's light the bake has there. */
class BakedEnvironmentNode extends EnvironmentNode {
  static get type() {
    return "StudioBakedEnvironmentNode";
  }
  light: Any;
  constructor(environment: Any, light: Any) {
    super(environment);
    this.light = light;
  }
  setup(builder: Any) {
    const { context } = builder;
    const coat = context.lightingModel?.clearcoatRadiance ?? null;
    // three's own step, into values of our own: it adds to whatever the context holds.
    const held = { radiance: context.radiance, iblIrradiance: context.iblIrradiance };
    const radiance: Any = (vec3(0) as Any).toVar();
    const sky: Any = (vec3(0) as Any).toVar();
    const coated: Any = coat && (vec3(0) as Any).toVar();
    Object.assign(context, { radiance, iblIrradiance: sky });
    if (coat) context.lightingModel.clearcoatRadiance = coated;
    try {
      super.setup(builder);
    } finally {
      Object.assign(context, held);
      if (coat) context.lightingModel.clearcoatRadiance = coat;
    }
    const seen: Any = (luminance(this.light) as Any).div(max(luminance(sky), 1e-6)).clamp(0, 1);
    context.radiance.addAssign(radiance.mul(seen));
    if (coat) coat.addAssign(coated.mul(seen));
    return undefined as Any;
  }
}

/** Gives a node material a baked light in place of three's own lightmap. `intensity` is a uniform, so it changes without a compile. */
export function wearBakedLight(material: THREE.Material, map: THREE.Texture, direction: THREE.Texture | undefined, intensity: Any): void {
  const light: Any = (bakedIrradiance(map, direction) as Any).mul(intensity ?? float(1));
  const m = material as Any;
  // Not enumerable: a material's copy() takes each property it can list from the other, and put three's own steps back.
  const set = (name: string, value: Any) => Object.defineProperty(m, name, { value, enumerable: false, configurable: true });
  set("setupLightMap", () => new IrradianceNode(light));
  const environmentOf = m.setupEnvironment;
  set("setupEnvironment", function (this: Any, builder: Any) {
    const environment = environmentOf.call(this, builder);
    return environment ? new BakedEnvironmentNode(environment.envNode, light) : null;
  });
  // Its images are bound by the graph, not read from the material: a program of its own for each bake.
  const key = m.customProgramCacheKey.bind(m);
  set("customProgramCacheKey", () => `${key()}/${map.uuid}/${direction?.uuid ?? ""}`);
}
