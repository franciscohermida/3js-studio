# The scene graph

What the studio's scene is made of, where each idea comes from, and how it moves to and from 3ds Max
and the apps that use it. Built in `packages/scene`, except where noted.

## Three sources, one model

- **3ds Max** supplies the shape, because a Max user's hands expect it and because a `.max` scene
  has to arrive whole.
- **A web app's scene document** supplies what Max lacks
  for the web: references to other scenes by version, render flags stored only when they differ from
  the default, and views with a physical lens.
- **Pascal Editor** (`pascalorg/editor`, MIT) supplies the engineering: a core that runs without
  three.js, node kinds as registry entries with capabilities, one implementation per operation
  shared by UI and agents, every edit reversible.

## What we keep from Max

- **Node and object are separate.** A node holds the transform, its parent, material, wire colour,
  layer and display flags. Its object is a base (a primitive with parameters, a spline, an editable
  mesh) plus a modifier stack. This separation is what instancing is made of, so it is in the
  model from the start.
- **Instance and Reference.** Instances are nodes sharing one object: the base and the whole stack.
  References share the base and the stack below a line, and each adds modifiers above it. In the
  document that is an object table, with nodes pointing into it; drawing follows (shared
  BufferGeometry, InstancedMesh when copies are many). The reader already shows Max's instances: two
  nodes with the same `object.index`.
- **Everything has an id and a path.** Objects, bases and modifiers are records that nodes point
  at, and every parameter is addressable (`node:12/transform/position/0`, `object:7/base/params/height`,
  `modifier:31/params/angle`), as Max's Track View shows its tree and Blender's F-curves name an RNA path.
  Instance, Reference and Auto Key all rest on it.
- **The pivot is separate from the transform.** Max's object offset is where the geometry sits
  relative to the node (Affect Pivot Only edits it). open-formats reads it as `objectOffset`.
- **Layers sit beside the hierarchy, not in it.** Linking (parent and child) says what moves with
  what; layers say how things are organised and shown. Each layer has hide, freeze and renderable
  switches. A node's display properties are its own or "By Layer". Layers nest. There is a current
  layer: new objects go into it.
- **Groups** are a node that its members are linked to, closed (picked as one) or open. A placed
  scene, kept as "one closed group", is the same idea.
- **Named selection sets**: names for selections, chosen from a list in the toolbar.
- **Object properties**: Max's renderable, visible to camera, visible to reflection/refraction,
  cast and receive shadows are the same set as the web scene document's render flags. One list, Max's names.
- **XRefs are scene references.** Max places another file's objects or whole scene by reference; the
  web scene document places another scene at a fixed version or "current". Ours: a URI to a scene,
  with an optional version.

## What we don't keep from Max

- **Controllers everywhere.** In Max every animatable value is a controller in a tree. Ours are plain
  values in the document, and animation is a separate list of tracks, each keyed by a property's
  path (node, then stack entry, then parameter). That is how Blender keeps animation (F-curves on
  property paths) and how three's AnimationClip already binds.
- **Class IDs and plugin dependencies.** A node's kind is a registry name ("box", "bend"), as in
  Pascal, and an unknown kind survives a round trip as opaque data rather than
  failing the load.

## To and from 3ds Max

- **From Max**: open-formats reads `.max` (nodes, hierarchy, transforms, object offsets, stacks,
  materials, lights, cameras, splines). It also reads
  layers, hide and freeze, wire colour, groups and selection sets, and the studio imports them
  (`apps/studio/src/lib/importMax.ts`). A node's modifier stack comes into the document as records;
  its lights and cameras don't yet.
- **To Max**: writing `.max` stays out of scope (an undocumented binary, easy to corrupt). The
  better route back is an importer run inside Max: a MAXScript or pymxs script that reads our
  document and its `.glb` files and rebuilds the nodes, layers and hierarchy, with **live Max
  modifiers** for each stack entry. That works because our modifiers carry Max's names and
  parameters (open-formats matches them vertex by vertex), so a Bend in the studio becomes a real
  Bend in Max, still editable. A file export (`.glb`, later FBX or USD) bakes the stacks and is for
  every other program. Built as File > Export MAXScript ([scripting.md](scripting.md#back-to-max)).

## Used by other apps

The schema lives in a package of this repo (with the scene model in `packages/editor`), so an app
can adopt it as its own scene document. The package stays free of open-formats and of three.js (as
Pascal's core is), which also lets it run on a server or in a Worker.
