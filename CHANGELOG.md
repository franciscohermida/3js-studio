# Changelog

What someone who uses 3js Studio can do now that they couldn't, or that works differently, newest first. One heading for each day the site
was updated ([3js.studio](https://3js.studio)). Signing in, the dashboard and private scenes are that site's: a studio built from the source alone has none of
them. Work inside, tests and speed nobody would notice are left out.

A change is written under **Next** by whoever makes it, in the same branch: a line or two, what it does and where to find it. At a deploy, Next gets the
date and is read once more as a stranger would.

## Next

**New**

- **An agent in your own tab renders an animation in one go**, each frame written as a PNG to a folder of your project: ask it for the frames you want. Its tools didn't say it could.

**Better**

- **A tab left open while 3js Studio is updated says so.** Opening a window it hadn't loaded yet, or the Share panel, could do nothing at all. Now a line under the top bar says the studio was updated, with a Reload button that keeps your scene first; when it is the connection that is down it says that instead, and goes once the connection is back. And such a tab goes on saving: one first edited after an update could neither autosave nor save. In a heavy scene its views pause for a moment at each autosave until you reload.
- **A few icons are redrawn:** the Select arrow, Select and Link, Unlink Selection, the render window, and Share while you are in a shared scene. They do what they did.

## 2027-01-01

**New**

- **Choose what a shared scene's link gives.** In the Share panel: anyone with the link can edit, or can view. It counts at once; whoever was editing keeps a copy of what they had open. New link, under it, stops the old one.
- **View-only scenes open in a page of their own**, on a phone too: turn the scene, look through its cameras, try its published controls, and Make a Copy to go on with one of your own. You can turn copies off.
- **Private scenes.** For a scene in your dashboard, Make private in the Share panel closes its link to everyone but you, and Who Can Open It leads to the page where you change that.
- **Your agent works in your private and view-only scenes.** Copy the prompt in the Agent window as always: it lets your agent edit that one scene for 12 hours. Take back, there and in the Share panel, ends it at once.
- **Who can only view gets the scene without its notes**: no notes or drawings of yours, and no folders of your disk, in the page or in a copy.
- **Chamfer vertices and open borders** in Editable Poly and Edit Poly. Pick corners and drag, or open the button's settings: Depth goes from a flat cut (0) to a rounded corner (0.5), Segments makes it smoother, Open leaves the hole. Borders take several segments and Quad.

**Better**

- **Large textures render whole.** boa-ray on the graphics card refused a scene with more than 2 GB of them; now it goes as far as your card's memory does.

## 2026-12-31

**New**

- **Sign in, and your shared scenes stay.** Sign in is at the top right; Keep in my scenes, in the Share panel, then keeps the scene with no 30 days to run out, and your dashboard lists every one with its picture. Nothing else needs an account. A kept scene's link still lets whoever has it edit.
- **A Code Map names its own inputs.** Write `paint: vec3f, wear: f32` in its function and the Slate Material Editor shows a Paint colour and a Wear slider, each with a socket to wire a map into. Set Up, under them, gives each its label, range and starting value.

**Better**

- **A shared scene opens as a file does**: framed whole, under the name it was shared with, and with your own view again after a reload. The Share panel no longer opens over it to ask for your name: Add your name, beside it, does.
- **Renders draw packed copies.** A graph's copies with Pack and Instance on, such as a tree's leaves, are in the picture with every renderer; they were left out, or drawn once.
- **Save asks before it replaces a newer file.** When another tab or a program has written the file since you opened it, you choose: save beside it, open the newer one, or replace it.
- **An agent's script waits for the scene that is opening**, as its other tools do. Run while a tab was coming back, what it built was gone once the last scene was in.
- An export for boa-ray made right after a build waits for the scene's Code Maps, instead of writing those still being compiled as plain grey.
- **A Code Map's own colours and numbers move smoothly.** Dragging one compiles nothing any more, and materials that share a function and differ only in those are one shader, so a scene of them opens sooner.

## 2026-12-29

**New**

- **Parts that slide.** Sliding Joint (Hierarchy tab) gives a drawer the line it runs along and its two ends: moved any way at all it stays on the line and stops there. Create IK Handle puts a knob on it to pull it by, and Publish as Input makes it a slider for whoever places the scene.
- **Clicks that do something.** In Utilities > Published Controls, select an object and press On a Click On under an event, or in the Set Up of a switch: clicking that object then sends the event or turns the switch over, in a game and with Play Controls open, where the pointer becomes a hand over it. A lamp's own switch turns it on, with no code.
- **Cables.** Create > Shapes > Cable: click two points or objects, and a lead lies between them as a real one would, over the desk's edge and down to the floor, never through anything. Its length, thickness, stiffness and how it fell are in the Modify panel. Move an end, or what it lies on, and it follows.
- **Stands On**, in the Hierarchy tab: an object stands on a point of another and goes with it, also a point of a scene placed inside this one. A cup stays on its tray, a plug in its socket.
- **Cables in games and exports**: a lead follows what it is plugged into in a game, and is in a `.glb` and a render as you see it.
- **What's New**, in the Help menu: this list. A dot on Help says there is something you haven't seen.

**Better**

- The studio opens with one large Perspective view. Alt+W shows all four, and it opens the way you left it from then on; a scene saved with its views keeps its own.
- An IK handle shows its gizmo as soon as it is selected, with the Select tool too. Align moves it, in a placed scene as well, the arm following while the window is open, and so it does any part a placed scene offers. Snaps no longer catch the arm's own corners.
- **boa-ray GPU stays on the GPU.** Where it can't render the scene there it stops and says why, instead of going on slowly on the processor; short of memory, it first lets go of what the studio had kept ready. ActiveShade also starts sooner on a scene just opened.
- **Large textures with boa-ray GPU.** A picture used by several materials takes the graphics card's memory once, so heavier scenes fit, looking the same. Where one still doesn't, ActiveShade shows its textures at half size or less and says so, instead of stopping. Render Setup > Renderer > ActiveShade textures starts it smaller; a Render always uses them whole.
- **Scenes with many Code Maps render several times faster** with boa-ray GPU, once the first picture is there.
- With Play Controls open, a part behind a light's icon can be drawn too.

**Fixed**

- boa-ray names the materials whose Code Map it can't draw, in ActiveShade and Render, also in scenes placed inside this one: it drew them in wrong colours and said nothing.
- The Agent prompt warns of a Windows PowerShell command that can hang before anything reaches the studio.
- An object inside a placed scene keeps its own Object Properties (Cast Shadows, Renderable, Visible to Camera and the rest) and its layer's, in the views and in renders: a bulb set to cast no shadow shut its lamp's light in once the lamp was placed. Make a Scene no longer refuses objects that differ in them.
- Wireframe and edged faces draw every edge of a placed scene, as they do of any other object: smooth parts showed next to nothing.
- Orbiting goes about the selection again when that is a placed scene, a light, a camera or a helper, and Zoom Extents Selected frames a placed scene.
- An arm keeps up with its handle as you drag it: it was drawn one frame late, and fell behind in a heavy scene.
- Turning a view with the right button and letting go over a panel or a toolbar no longer opens a menu there.

## 2026-12-28

**New**

- **IK handles.** Create IK Handle (Animation menu, Hierarchy tab) puts a point on the end of an arm of joints: move it and the arm bends, turn it and the last part turns. In a scene placed inside another it can be grabbed without opening it. It replaces Interactive IK.
- **Joints with limits**, set in the Hierarchy tab; animation stops at them too.
- **A scene can offer its parts.** Make a Scene turns a selection into a scene of its own; the parts it offers can be moved, hidden or set from any scene that places it, and put back. Apply to Source writes the changes into it as a new version.
- **Play Controls** tries a scene's states, buttons and sliders over the views. Nothing changes until Keep This Pose.
- **Signed volumes in graphs:** solids added, cut and crossed into one smooth surface (Volume from Objects, Combine Volumes, Mesh from Volume).
- **Check Scene** lists what is wrong or heavy, and each line selects its object.
- **Break Up Tiling** on a Bitmap hides the repeat of a small texture.
- **Height and normal maps** from the material bake.
- **Export glTF has a window**, and procedural materials are exported as images.
- **Extrude, Bevel, Chamfer, Inset and Outline** by dragging on the part.
- **Space** locks the selection, and **Shift+H** hides helpers.

**Better**

- The panel of a placed scene says its version and offers a newer one, opens it in its own tab, and marks what was changed with an arrow to put it back.
- Large scenes show boxes, then plain shapes, while their materials are prepared.
- Moving part of a placed scene is immediate, and its lights light the room around it.
- ActiveShade keeps drawing denoised pictures while the view moves.
- Escape closes dialogs and menus, puts back what is being dragged, and goes one level out of a placed scene. A held Ctrl+Z keeps undoing.
- Shadows are on in the views, and a Camera Map stops at what its camera can't see.

**Fixed**

- A `.3js` file finds the scenes it places from any project folder.
- A graph with its own smoothing is shaded in the views as it is in a game.
- A `.max` object with several materials keeps them through a `.3js` file, and a Bitmap's W Angle turns the way 3ds Max's does.
