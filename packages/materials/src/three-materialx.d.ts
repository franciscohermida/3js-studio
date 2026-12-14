// three's MaterialX node registry (examples/jsm/loaders/materialx), which ships without declarations.
declare module "three/addons/loaders/materialx/MaterialXNodeInterfaceRegistry.js" {
  const registry: { nodedefs: Record<string, { node: string; inputs: Record<string, { type: string; value?: string; defaultgeomprop?: string }>; outputs: Record<string, string> }> };
  export default registry;
}
