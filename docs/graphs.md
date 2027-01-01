# Procedural graphs: the design (draft)

The studio's half of the procedural core: one core, many faces. A draft, with its first slice built (below). The
attribute model is open-formats'; the references are Max's MCG, Houdini, Blender,
Polygonjs and ArtCraft.

## What is built

- **The document**: a graph object's base is `{ kind: "graph", graph: { nodes, output, ui } }` (packages/scene). A node
  is `{ op: "type@version", params, inputs, bypass?, name? }`, its inputs the ids of the nodes wired into it (null an
  empty socket), so a link is held on the node that takes it, as the Slate editor's are. `output` is the node the object
  is (Houdini's render flag); `ui.at` where each node sits. The document's check refuses inputs naming no node and loops.
- **The cooker** (packages/cook, graph.ts re-exporting graph/: `types.ts` an operator, `util.ts` what operators share,
  `ops/` the operators by the editor's categories, `registry.ts` every operator by `type@version`, `evaluate.ts` the
  evaluator, `three.ts` a result as three.js geometry): `evaluateGraph(graph, at?)` runs what a node needs, each result
  kept under a hash of its operator, settings, the values of the graph settings its expressions read (an operator
  lists its expression settings in `expressions`) and its inputs' keys (`GraphCache`, 256 results), with each node's points, primitives,
  time and attributes, and a failing operator's reason. `graphThreeGeometry` hands the views and the stack polygons,
  points that belong to no polygon as small diamonds and polylines as thin tubes, as Houdini draws them. A node's
  settings are written whole when it is made; lengths default in metres, scaled to the scene's unit.
- **The operators** (`graphOperators`), each naming what Houdini and Blender call it: Grid, Box, Sphere; Scatter
  (points by area, Poisson-thinned, each with its face's normal and an id); Attribute Noise and Attribute Randomize;
  Displace (along normals by an attribute), Transform, Smooth (Taubin); Copy to Points (scaled by an attribute, along
  normals, spun by id), Merge; Points to Surface (melted spheres and their skin, at most 160 voxels across), Clip by
  Attribute, Delete Small Parts. Each is one of the core's operators: the six first written here (Scatter, the two attribute
  operators, Displace, Copy to Points, Points to Surface) moved there the same day, with the same settings and random
  streams. Points to Surface now also carries the points' attributes onto the skin.
- **More operators**: Phyllotaxis (points by the golden angle on a disc or a ring, a dome
  lifting the middle, normals off the dome or straight out, `up` along Z so flat copies on outward normals lie flat), Grow Vines (the core's least-cost network from a
  surface's lowest points to scattered targets, its branches tubes as thick as the tips they feed: Houdini's Find
  Shortest Path and PolyWire, a space-colonization look), Realize (Unpack; Realize Instances), and Transform's X, Y and
  Z scales (1 when missing, so older graphs keep their meaning). Phyllotaxis and Grow Vines moved to open-formats
  the same day; Copy to Points turns copies as Houdini does there (a `rotation` quaternion, else +Z onto `normal` with
  +Y toward `up`, a three-number `scale` along the copy's axes). Every operator is the core's but Object Merge, which
  reads the scene and is the evaluator's own.
- **Instancing**: Copy to Points' Pack and Instance makes one packed primitive per point (open-formats' packed
  primitives, attributes.md); the views draw them as an InstancedMesh per placed geometry, in the object's space, with
  its material. The object's modifiers don't reach them, as Houdini's deformers move a packed primitive whole. The
  cooker writes them out as real geometry unless the app asks for `instances` (docs/hosts.md).
- **Object Merge**: a node naming another graph object (by its name or id) takes that one's result, under its key, so
  it changes exactly when that one does; the views re-cook the readers when what they read changes, or when a node is
  made, deleted, renamed or given another object (a name may then mean another one). Taken in the other's object space.
- **The editor** (Graph Editors > Geometry Graph Editor, GraphEditor.vue): the selected graph object's network, top to
  bottom as Houdini's, on Vue Flow as Slate is. Operators listed by what they do; Tab searches at the pointer by our
  name, Houdini's or Blender's, adding after the picked node (the output moves to a node added after it); a wire let go
  over nothing searches for what joins it; Delete removes wires and nodes; each node shows its points, primitives and
  time, or why it failed. Flags: Bypass (saved), Display (what the views show, each person's own, never saved) and
  Output (saved). The picked node's settings, what it is in Houdini and Blender, and its point attributes are on the
  right. Starting graphs: Rock, Pebble Bed, Moss Patches, Empty.
- **The scene as input** (Houdini Engine's inputs; Volume from Objects reads it too, below): World (the triangles drawn around the object, in its space),
  Guide (a Point's place or a Line's knots, by name), Host Generator (a host app's generator package, cooked
  inside the graph against that world, its settings and guides as fields in the editor), and Object Merge. The
  evaluator is handed a `GraphContext` (the studio's `graphContextFor`; the game gives its own); each answer has a key
  of what it read (the meshes in reach and where they stand, the guide's points, the host's instance), so a reload or a
  moved wall cooks it again and nothing else does. Graphs reading the scene are no world to each other, nor is what is
  made from one (conformed to it, cut by it, merging it: `outsideWorld`), and they cook again
  a moment after the scene settles, when their key changed. A named guide is read from the scene; a host generator
  naming none gets its package's sample guides.
- **Attributes as colour** (Houdini's visualisers, Blender's Viewer): an attribute picked in the editor's info (or the
  page tool `show_graph`) colours the views through a ramp over its range (Infinity, a distance past its limit, grey),
  a colour as it is, a vector by its parts; carried through the stack as `color`. Each person's, not saved.
- **Color Ramp and colour settings** (cooker 0.2.28): Color Ramp takes a number attribute (on points,
  vertices or primitives) from `from` to `to` through colour stops into `color` (or another name), in linear light, the
  vertex colour a material reads. A stop is `{ at, color }`, its colour "#rrggbb" or "=name", one of the graph's
  **colour settings** (Add a Colour in the graph's settings: a palette entry with a picker). A node is keyed by the
  colours it uses, so changing one cooks again what reads it; renaming one rewrites the stops that name it.
  Expressions don't read colour settings: they are colours, not numbers.
- **Attribute Math** (expression.ts): one line of arithmetic over point attributes, parsed into closures, never run as
  code: operators, comparisons, `?:`, min, max, clamp, exp, pow, fit, smoothstep and the rest; a value or a group.
  Randomness as VEX has it: `rand(x, seed)` (the same for the same numbers, so `rand(curvenum, 57)` is one value per
  curve), `noise(x, y, z, seed)` and `fbm(x, y, z, octaves, seed)` (the core's gradient noise). Expressions split by
  commas write a vector (`P.x - centre.x, P.y - centre.y, P.z - centre.z`), and an attribute named with a component
  (`motion.w`, `motion[3]`) writes only that part (made with Size parts when new). `P` and `N` are the position and the
  normal, written as they are read: three expressions, or one part (`P.z`); one number for the whole is refused. A
  group keeps the name it is given, `N` too.
  `length(P)` is a whole attribute's, `length(x, y, z)` of numbers.
- **An empty graph says why** (`GraphResult.empty`): the node that left nothing on the way to the output, and what of it
  ("Clip by Attribute: nothing is left of the 42 points it takes in", a socket nothing is wired into, a World whose box
  holds nothing), or the node that failed. In the editor's header, `graph_stats`, a step's geometry report and the
  cooker's `problems`. For want of a Guide that is optional it is `meant`: told where one asks, reported nowhere.
- **Growth operators**, from open-formats: Skin from Triangles (a field over the world's triangles, flood, Surface
  Nets, crease), Geodesic Distance, Pick Points, Grow Network (with a prefix for a second one), Network Radius (the pipe
  model), Curves to Surface (capsules melted), Simplify (QEM, on the engine's kernels), Sweep, Bead Curves, Vein Curves,
  Vein Web, Visible From (with a BVH) and Growth Mask; and PolyWire here (tubes for strands too fine for a field). The
  field operators run on the engine's Rust kernels (`useKernels(fieldKernels())`), 2 to 4 times faster. Together they
  grow organic forms over a room: a mass grown from a guide, tendrils as a least-cost network over the skin, twigs
  walked over it, beads and bulbs, and a film laid on the walls, all driven by graph settings.
- **Resample Curves** (Chaikin, then even steps, every attribute carried, and each point's `curveu`, `curvenum` and
  `curvelength`, as Houdini's Resample writes curveu and Blender's Spline Parameter gives factor, index and length).
- **Twig fans** as three general nodes:
  - **Curve Ends**: a point at each polyline's end (free ends only, by default), heading the way it went, with every
    attribute it had there;
  - **Fan Seeds** (the core's `fanSeeds`): each into a fan of starts opened about the surface's normal (the seed's up
    or normal, else a Surface's field), a heading straight into the surface turned along it;
  - **Walk Surface** (the core's `walkSurface`): curves walked over the field Skin from Triangles hands on, turning,
    forking to a depth and thinning, each point with the surface's normal, radius, the curve attributes, depth, fan,
    walkDistance (on through forks), walkEnd and the age carried on; bounded (a step of at least 2 mm, forks on at
    most a fifth of the steps, walks capped so the points stay under 500,000). What Houdini does in a Solver or
    For-Each with a wrangle, and Blender in a Repeat Zone.
  Curves to Surface's voxel floor (300 across) is measured over what it melts, not the skin it carries. A node whose
  input failed doesn't run and says so; the cache keeps at most 384 MB.
- **Graph settings** (Houdini's spare parameters on an asset, Blender's Group Input): a graph's own numbers by name
  (`graph.settings`, each with a value and optionally a label, range, step and order). Any node's number or yes-or-no
  may be written over them as a formula (`"=reach * 1.25"`, the same expression language as Attribute Math), worked out
  before the node's key is made, so a setting changed re-cooks exactly what reads it; Attribute Math reads a point
  attribute, else a detail attribute, else a setting. Renaming a setting rewrites the formulas and expressions that
  name it. They are keyable (`object:<id>/base/graph/settings/<name>/value`; the script API's `key(frame, { settings })`
  and the page tool `set_key`), so a graph animates by them: a Growth Mask's Grown keyed from 0 to 1 grows a form out
  of its start, the skin and the network kept and only what is below the mask cooked again. They are what a graph
  packaged for reuse will expose. The editor lists them when no node is picked; ƒ beside a number makes it a formula,
  its value shown beside it.
- **Packaging** (as Houdini, Blender, Unreal's PCG and materials, MaterialX and MCG do it): a graph saved in a scene
  version is the definition, its settings the interface, and each placement of that scene an instance holding only the
  values it sets (the rest follow the file). The editor's ⇱ beside a setting exposes it in the scene's `asset.exposed`
  (keyed by its name, labelled as it is); a placement's Modify panel shows it with the setting's range (stacks.ts
  `settingAt`); the cooker writes each placement's values in before cooking, so the game cooks a placed graph as the
  studio shows it (check-cook: one graph file placed with sizes 1 and 2, and a third following the file). One binding
  mechanism, by name, as MaterialX's `interfacename`. Next: typed settings (colour, choice, object), geometry inputs,
  subgraphs; and for materials an Attribute map, material instances and map subgraphs.
- **Attribute map** (materials reading what a graph writes): Slate's map type `geompropvalue` (MaterialX's name;
  Blender's Attribute node), labelled Attribute: an attribute's name, a range and two colours, wired into a colour or
  number setting. A material wiring one is drawn as a node material (three's TSL `attribute()`, through the views'
  WebGPU renderer); every other material stays as it was. A graph object keeps on what it draws the attributes its
  material reads (the stack carries them), and cooks again when its material's wiring changes what is read. Checked in a
  headless page: a ground's moss noise colouring it brown to green. Not yet in MuTracer (it has no geompropvalue) or
  boa-ray, which take the material's constant.
- **World's Fit To**, and its box kept to: World puts the box it read on its output (detail `worldMin`, `worldMax`), and
  Skin from Triangles reads only that box: a wall's triangles reach far past it (on one room, 251,886 skin points
  against 69,440 within the box). The box is fitted to what is wired in (the guides), grown by a margin, instead of a
  box about the object; read wider, every node after it pays. A Blast or Clip removing nothing passes its input on.
- **Material ID** (Max's Material ID modifier; Houdini's Material, Blender's Set Material Index): primitives given an
  ID (the primitive attribute `material`, the ID less one), drawn with that slot of the object's Multi/Sub-Object, and
  cooked for a game as a CookedMesh per ID with its slot's record (cooker 0.2.6).
- **Extend Curves** (Houdini's PolyExtend): a curve drawn on past its end in small steps, every point told `fromEnd`
  (its distance to the new end), to round an end off over: a bulb is a ball whose far side is the end
  (`r · sqrt(1 − ((fromEnd − r)/r)²)`), and a tendril can end in a half ball, where a swelling peaking at the last point
  would be cut flat by Sweep's cap. **Ends and Length by Attribute** (cooker 0.2.12): either end or both drawn on, by an
  attribute at that end times Length, with `fromStart` written beside `fromEnd`. **Bead Curves' Profile**: soft is
  (1 − x²)² over 1.4 half-lengths; round met the strand with a step.
- **Settle onto Field** (Houdini's Ray onto a surface; open-formats' `settlePoints`): points stepped down a field's
  gradient to a height off what the field was made of, normals from the field there. Skin from Triangles lays its skin
  three quarters of a voxel off what it wraps (3.8 cm at a 5 cm voxel), so growth over it floated off the walls and its
  voxel-stepped normals twisted sweeps into flaps; the skin is settled to 2 mm.
- **Shading:** a graph with no normals is smooth across faces within 40 degrees, in the studio and in a game alike; to choose otherwise, end it with a Normal node (On vertex, Split Past: 0 for facets, 180 for smooth all over).
- **Typed attributes** (cooker 0.2.11): Attribute Math's Type (keep, value, point, vector, normal, color) is Houdini's
  type info, and the game cook turns each attribute by it when it places a graph in three's axes and scales it to
  metres. A vector left as a value would reach the game in Max's axes.
- **The cache frees fields**: a field in geo's kernel is kept until JavaScript's collector runs, which a tab cooking
  again and again outran (every node from World on failed with "Array buffer allocation failed"). The cache counts
  each field once against its budget and frees one no result holds when the outermost evaluation ends (`field.free()`).
- **Film on Surface** (cooker 0.2.13, geo's filmOnSurface): a film laid on the Surface input's own polygons as a decal
  is, from discs at source points (reach, a core band the noise never takes, age), its side read from a guide whose
  probe stands at the skin's own height.
- **Volume from Mesh, Volume Occlusion, Sample Volume** (0.2.16; Houdini's VDB from Polygons, an SDF occlusion
  wrangle, Volume Sample): a distance field round a mesh, how shut in each point is read from a field, and a field's
  value at each point, written as attributes for a material to shade by.
- **Signed volumes** (Houdini's VDB from Polygons, VDB Combine and Convert VDB; Blender's Mesh to SDF Grid and SDF Grid
  Boolean; geo's `solidField`, `combineSolids`): closed meshes as distances under nought inside, added, cut and crossed, and
  made a mesh again.
  - **Volume from Mesh's Signed**, off unless asked for, so a graph saved before it cooks to the same bits. An open mesh
    stops the node with how many edges are open, where the first is and what mends it. A shell inside another is a hollow only
    when it is turned inward.
  - **Combine Volumes**: Add, Cut or Cross, with a Softness. What it hands on is held only as far as it is right (the shorter
    reach of the two, less the softness), so a next softness past that is refused rather than blended wrongly; the message
    says by how much to raise Band. Unlike voxel sizes are refused, and so is a volume with no inside.
  - **Volume from Objects**: many pieces in one node, read from the scene by name, each with its operation and softness, in
    order. A list of objects and not of inputs, because a wire holds no settings of its own here, World, Guide and Object Merge
    name what they read too, a Boolean's operands are listed the same way, and the pieces keep their gizmos and stacks. It
    works out how far each must be measured. Its Start takes a volume the graph made. An object made from the graph itself is
    refused by name. A piece that is a graph gives its output, its packed copies made real, whatever node the views show; one
    mirrored keeps its hollows. An instance of the graph object is the same solid in the instance's place. A clip or an input
    that moves a piece needs a cook, as one that moves a Boolean's cutter does. World doesn't see the solid, as it sees no
    graph that reads the scene.
  - **Mesh from Volume**: the skin, closed and facing outward (Surface Nets), grown or shrunk by an Offset. The mesh alone: a
    geometry holding a volume can't be moved or copied.
  - A voxel that would take minutes is refused with one that wouldn't, by the grid points it spans and those its triangles reach.
- **Graphs that take seconds cook in a worker alone** (an operator's `slow`, `graphIsSlow`; the studio's `cookedElsewhere`).
  The page keeps the last drawing until the next lands; edits 80 ms apart cook once; an edit during a cook drops it, and stops
  it once it has run for a second; a graph deleted stops its own at once. The editor, `graph_stats` and a step's report take what the worker said. Other graphs cook
  on the page as they did.
- **Project onto Surface** (0.2.22–0.2.23; geo's projectOntoSurface, Houdini's Ray): points cast along a direction onto a
  surface's real faces and set off them, a miss left alone, At Most Moved capping a landing (a concave corner's ray takes
  the other face). A 5 cm field holds no gap between a wall panel and the wall 2.4 cm behind it; a ray onto the faces does.
- **Curves to Surface's Keep Field and Blast's Of Kind** (0.2.17): the melted surface's own signed distance field handed
  on as "field" (geo's keepField), and Blast picking primitives of one kind only, so the field is dropped before the
  output.
- **Settings read the first input's detail** (0.2.15): an expression in a node's setting names a graph setting or,
  failing that, a detail attribute of its first input, as Houdini's detail() in a parameter (`npoints` is that input's
  point count): `=12 + round(patchCount / 5)`. The graph editor works settings out from the graph's settings alone, so
  such a name shows as "no setting" in its formula preview. **Pick Points' Keep Only and Tries**: picked over the whole
  From group (Tries of them), those in Keep Only kept in the order picked up to At Most, so a pick left out still takes
  its space.
- **Volume from Points** (Houdini's VDB from Particles) and **Project onto Field** (a ray onto a VDB): spheres at a
  group's points melted into a field, which replaces any field the input carried, and a group's points dropped along
  their normals onto it, offset by an attribute; a point that misses settles onto a fallback field (cooker 0.2.9).
- **Group by Bounds** (Houdini's Group with a bounding object): the points inside the second input's box (all of
  them when it is empty, so an optional box keeps everything). **Guide** may be optional (none there is nothing, not a
  failure). **Geodesic Distance** takes a start per source from a point attribute (a head start, the core's `start`);
  a From point far off the surface is found by one scan, not ever-wider rings (a guide 10 m off took 87 s).
- **Attribute Transfer** (Houdini's; Blender's Sample Nearest with Sample Index; open-formats' `attributeTransfer`):
  point attributes copied from the From input's nearest point within a distance, or blended from its k nearest, each
  point settled onto From's field first when asked (the side of a thin wall it lies on), a lookup per cell when asked,
  a Default where none is that near.
- **General nodes**: Blast (delete or keep what a pattern or group picks), Group (by pattern or a comparison, joined
  with one there), Attribute Promote, Attribute Rename (how a graph hands its words to what reads it: a material's), and
  Attribute Delete, from the core's operators; Switch, which cooks only the input it picks (design point 8).
- **In the game** (packages/cook's AssetCooker): a graph object cooks with what the app's `CookHost.graphContext`
  answers (the game's own room for World, Guides and Host Generators); what it leaves out is read from the document,
  as in the studio: World the nodes shown, with placed scenes and their pieces, and Guide its Points and Lines. The
  points of a World come in another order than the studio's, so what is numbered by them (a Scatter on it) can fall
  elsewhere. The runtime cooks a graph once: a wall moved or hidden by an input or a clip doesn't cook it again
  (docs/runtime.md). It hands on every attribute it writes (a material reads them) without the editor's aids (lines drawn
  as tubes, loose points as dots); its modifiers run after it, as in the studio.
- **With the stack**: the object's modifiers run on what the graph makes, as on a primitive's (a Bend on a rock); its
  Modify panel's base row opens the editor.

Not yet: lists and fields as values on wires (only geometry flows), node groups, exposed settings in the Create and
Modify panels, a graph as a modifier, time-dependence, a Pick button for Object Merge, and a host's world query as a node.

## The layers

| Layer | Taken from | Where it lives |
| --- | --- | --- |
| Data: one geometry (points, vertices, primitives of several kinds, detail) with attributes and groups; lists; functions | Houdini's model, with Blender's and MCG's lists and functions | open-formats (operators and the attribute model) |
| Authoring: nodes, fields, node groups, the node editor | Blender's ergonomics, Houdini's network editor where it is better | here: the scene document, the editor |
| Packaging: a graph becomes a tool, with exposed settings in the Create and Modify panels | Max's MCG (and Houdini's digital assets) | here |
| Faces: MCG, Data Channel, one day Blender and Houdini files | each tool's own format | translators onto the core |

Each face tests the core against its tool's expectations: what one can't express is fixed once in the core.

## What the studio needs of it

1. **One system with the stack.** A modifier stack is a straight-line graph: base, then each modifier in order. Three
   things the stack has that a plain graph doesn't, which the graph takes on before the stack becomes a view of it:
   - a node shared by several objects' graphs (an instanced modifier: one record, several holders);
   - each holder's own context for it (`SceneObject.contexts`), as an input per object;
   - the sub-object selection passed up the chain (`PolyMesh.selection`), as a group attribute.
2. **Everything referenced by id, never by name.** Nodes, links and the objects operators read (an object merge, a
   Conform target, a picked spline, a host's world query) by id, as Conform's `targets` and picks are now. (Polygonjs
   keys nodes and links by name: a rename rewrites every link and every expression path.)
3. **One packaging mechanism: scenes in scenes.** A graph saved for reuse is a scene file whose `asset.exposed` binds
   keys to node settings by path; a use of it is a placed scene with `values`; opening it is opening that scene. No
   second definition table, no lock and unlock mode, no expressions for exposed settings. (Polygonjs needed three
   mechanisms for this one idea: spare parameters, `ch()` paths, and locked node definitions.)
4. **Every operator versioned, every setting written.** A graph node saves its operator as `type@version` and all of its
   settings, never "left out at its default": a default changed in code would otherwise change old files silently.
   Choices are strings, never indexes. Migrations live with each operator in open-formats. (The rest of the document
   keeps its own convention; this is for graph nodes.)
5. **The cooker evaluates graphs, synchronously at its core.** The game cooks what the studio shows, with the same code.
   Async stays at the edges (loading files, starting WebAssembly, a worker hop), where each request carries a generation
   number and a late result for an old one is dropped. (Polygonjs awaits every input and setting: a promise per node and
   races hard to see.)
6. **Results keyed by content.** A node's result is cached under a hash of its operator and version, its settings, its
   inputs' keys, and the frame only when it depends on time, in a cache with a size budget. No dirty flags; undo finds
   its results again; equal subgraphs share one; cycles are refused when a link is made; independent branches can run in
   parallel. (MaterialCraft does this; the stack already compares each row by content.) Writes in one frame are evaluated once, as generators are now.
7. **Time-dependence a property, not a hidden node.** A node depends on time when it reads time, one of its settings is
   animated (`doc.animation`), or an input does; scrubbing re-cooks only that part.
8. **Lazy branches.** An operator that picks one input (a switch) says which inputs it needs; the others never cook.
9. **Host packages as nodes.** A host app's generator (ivy, cables, a growth) is a node with its settings as
   inputs and its world query as an input, so recipes become graphs.
10. **Max-first surface.** The node editor opens as a window, as the Slate Material Editor does; the Create and Modify
    panels show what graphs became, as Max shows MCG tools.
11. **What a graph can become** (MCG's outputs): a primitive, a shape, a modifier, a utility, a script function, and an
    animation controller (float, position, rotation, scale, transform).
12. **Memory measured.** check-cook counts live geometries and buffers after a cook, an undo and a re-cook, and the
    cooker keeps disposing what it doesn't hand out (`AssetCooker.dispose`). (Polygonjs's author rewrote it because he
    couldn't tell what was freed.)

## The document (draft shape)

- A graph is a base kind holding its record inline: `{ kind: "graph", nodes, links, ui }`. Nodes by id, each with its
  operator (`type@version`), all its settings, and its inputs; links from a node's output to a node's input; `ui` a side
  table (positions, comments, frames) that cooking never reads.
- A graph that modifies is a modifier record of type `graph` holding the same; one that animates is a controller, when
  controllers exist.
- Which node the views show (Houdini's display flag) is each person's view state, as Show End Result is, never saved:
  two people in a shared scene would fight over it. Bypass is saved (as a modifier's on and off is).
- No compiled code in a document: fields are compiled from the graph when it loads, never stored as code strings and
  run (a shared scene treats other clients as untrusted, SceneRoom.ts).
- **Open:** the value types links carry (the attribute model's geometry, fields, lists, functions, numbers and vectors).

## Contexts

One graph model, one editor, one evaluator; what flows on a graph's wires is a property of the graph. Per-element logic
is one field node set, run on the CPU over attributes for geometry, or translated to three.js's TSL for materials.
(Polygon's second version merged its separate GPU and CPU node sets: two were a mistake.) The Slate Material Editor stays
as it is (links held on the consumer, as Max's) until materials need geometry attributes; then it gets a translator.
Events, actors and post effects stay out until something needs them.

## The editor

- Its canvas comes out of the Slate Material Editor's (Vue Flow, with Max's wiring rules) once the graph editor's first
  screen is designed, so it is shaped by both its users.
- From Houdini and Blender: Tab or typing searches and adds a node at the pointer; a node dropped on a wire goes into it;
  a wire dragged from a socket into empty space opens the search filtered by type; bypass per node. Keys in
  packages/behaviour/data, as every other key. A node's settings panel is made from its operator's settings schema, as
  the Modify panel is from `modifierParameters`.

## Faces

- **MCG**: a typed functional graph (arrays, functions as values, bind and apply) over geometry and math; read from its
  `.maxtool` and `.maxcompound` XML. Needs lists and functions in the core.
- **Data Channel**: a straight-line stack over one per-element channel with a blend at each step: a modifier whose
  inside is a small graph.
- **three.js's attributes** (three-modifiers carries them through its stack as map channels from 1000 up): part of the
  three.js translator, not the model, and gone once the stack runs on the core's geometry (open-formats'
  attributes.md, its mapping section).
- **Blender, Houdini**: later.
