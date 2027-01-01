# Solids that melt together: signed volumes

Status: untested (2026-12-28).

**The studio has:** a graph object that reads other objects as one solid and gives it one skin. Its nodes are Volume from
Objects (a list: each object added, cut or crossed, in order, with a softness of its own), Combine Volumes and Volume from
Mesh's Signed for what is made inside a graph, and Mesh from Volume. `script_reference` has the topic `volumes`, with an example.

**A volume or a Boolean:**
- **A Boolean** for made things: a hole, a slot, a panel's outline. Its edges stay exactly where the parts put them, its flat
  faces stay whole, and it cooks at once.
- **A volume** for what grew, melted or wore: land, rock, a cave, clay, a weld's bead. Parts run into one another over a
  length (the softness), and any number of them, however they overlap or meet, come out as one closed skin.
- **A volume loses what is finer than a voxel:** a box's sharp edge comes out rounded, up to two thirds of a voxel off where three
  faces meet; a flat face becomes a grid of triangles as wide as a voxel, with no UVs or material IDs of its parts.

**What was measured** (2026-12-28):
- The distances of boxes added, cut, crossed and softly cut are right to a ten-millionth of a metre, in metres as in centimetres.
- A cave of 22 parts and flat land, 34 m across, softnesses of 0.2 to 0.8 m: at a voxel of 0.5 m, 1.5 to 2 s and 147,000
  triangles (most of them the flat land's); at 0.25 m, 35 s and 590,000. None of 171,051 points was on the wrong side.
- **Softness costs more than the voxel**: each part is measured as far round as the softness of all those after it adds up to, and
  every triangle takes its share. Few triangles in the parts, soft only where it shows, and the softest parts early in the list where the order allows.

**Building one:**
- Model the parts as simple closed solids and hide them: they stay live, and moving one makes the solid again.
- Each part must be closed. One that isn't stops the graph, named, with how many edges are open and where the first is: Cap Holes.
- **A hollow is a shell turned inward** (a Normal modifier's Flip Normals) inside another; turned outward like the shell round it, it is only more
  solid. Cutting an object out is the plainer way.
- Start from a voxel about a tenth of the smallest thing that must show, and make it finer last.
- A cut's softness rounds the cut's rim, an add's fills the crease between the two.
- World doesn't see the solid. To scatter on it, bring it into that graph with an Object Merge. A [Cable](cables.md) lies on
  it by itself.
- To move or copy the skin inside its graph, do it after Mesh from Volume: a volume itself can't be moved.

**Missing:** sharp edges kept in the skin, and a coarser voxel while something is dragged.
