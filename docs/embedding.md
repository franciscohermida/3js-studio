# Embedding: what another app can import

3js Studio is meant to be used in parts by other apps, not only run whole. Two ways in, and one rule that keeps the
second open.

## The host contract

An app with procedural generators of its own hands the studio one module (docs/hosts.md): its packages, materials,
surroundings, and how its set pieces load and save. That module is the stable contract. It works the same whether the
studio runs on its own, as today, or one day inside the app: the app writes it once.

## Importing by path

Wherever the studio is linked (a monorepo beside it, a workspace link), an app can import a single file by its path;
nothing needs to be a package of its own for that. What matters is what the file brings with it.

- **The packages** (`packages/scene`, `editor`, `viewport`, `poly`, `script`, `renderers`, `behaviour`) hold no UI
  framework and no editor state. Anything in them can be imported.
- **`packages/cook`** is what an app ships to draw what the studio edits: a scene document cooked to three.js geometry,
  in a browser or in Node, by the same code the studio draws with (Max's primitives, a record as the engine takes it,
  picked splines, where things stand). An app outside the monorepo takes its packed build, a versioned tarball
  (docs/hosts.md, "Assets").
- **`packages/runtime`** puts a scene in a game and drives it by what it publishes: inputs, states, events
  ([runtime.md](runtime.md)). It takes three.js and the cooker.
- **`packages/materials`** draws the materials a cooked scene names (`materialFor(doc, id)`), as the studio does: every
  family's maps, node materials where a map needs them, a plain twin for a renderer (`renderTwinOf`). The app says
  where Bitmaps' images come from once (`useMaterialImages`: a key, a loader, a version); the studio's are its assets
  and its project folder (apps/studio/src/lib/materials/build.ts). Browser only (it bakes Checker, Noise and Gradient
  on a canvas).
- **`apps/studio/src/lib/studio.ts` builds the whole editor as it loads**: the scene, the views, the actions, the
  panels' state. Any file that imports it, however indirectly, starts the studio when it is imported.
- **The embeddable files** never reach it:
  - `src/lib/core/`: the host bridge's core (`hosts.ts`): the contract's types, guides to and from scene records, the
    world a generator reads, the order generators cook in, and a recipe's modifiers on what they cook.
  - `src/lib/sceneView.ts`: the scene document drawn as three.js objects, kept in step with its changes.
  - `src/viewer/show.ts`: a scene shown with nothing to edit it with, on any element: lit as the studio's views are, its cameras, its published controls,
    mouse, touch and keys. It is what a shared scene that can only be viewed opens to; the page round it (`open.ts`) says where the scene comes from.
    Kept apart for a page of another site one day; the studio serves nothing to another site's frame yet.
  - `src/lib/core/MaxGizmo.vue`: 3ds Max's transform gizmo as a TresJS component. Inside a TresCanvas,
    `<MaxGizmo :object="mesh" mode="rotate" :size="1.2" @object-change="save" />`: it draws with Tres's camera at a
    constant size on screen, takes the canvas's pointer before OrbitControls does, pauses the scene's controls while a
    handle is held, and only ever moves its object (`mouseDown` and `mouseUp` bracket a drag, for an undo step). For
    plain three.js, the class itself: `MaxTransformControls` from `@3js-studio/viewport/maxGizmo` (three and nothing
    else), driven like three's TransformControls with the pointer handed to it. `/gizmo.html` in development shows
    it beside three's.

`apps/studio/scripts/check-embeddable.ts`, run by `pnpm type-check`, follows each embeddable file's imports (static and
dynamic) and fails, naming the chain, if one reaches `studio.ts`, or if an import isn't a file it can follow. A file
that should be importable goes in `src/lib/core/`, or is added to the script's list.

What an app importing them provides:

- **One three.js.** A file imported by path resolves `three` from the studio's own `node_modules`, so the app and the
  studio would each have a copy, and a mesh of one is not an instance of the other's classes. Dedupe it in the app's
  Vite config (`resolve: { dedupe: ["three"] }`). The core takes meshes by `isMesh` and builds its own bounds trees, so
  its world still works with two copies, if more slowly (the app's meshes are hit without three-mesh-bvh's raycast).
- **The modifier engine, loaded.** `applyRecipe` runs on three-modifiers: `await loadModifiers()` on the copy the core
  imports (dedupe `@open-formats/three-modifiers` too, if the app has its own) before cooking a recipe.

## A service that keeps shared scenes

A shared scene goes once nobody has opened or edited it for 30 days. A service of the site's owner, such as one with accounts, can keep one
for good: another Worker on the same Cloudflare account, bound to the studio's `Rooms` entrypoint
(`apps/studio/server/Rooms.ts`). Nothing public reaches it, and without such a Worker every scene lives as above.

```jsonc
// The service's wrangler.jsonc; `service` is the `name` in the studio's.
"services": [{ "binding": "ROOMS", "service": "3js-studio", "entrypoint": "Rooms" }]
```

| Call | Answer | What it does |
| --- | --- | --- |
| `keep({ room, by, secret })` | `{ ok: true, already }` | The scene never expires. `by` names who keeps it: any text of 1 to 128 characters, stored with the room and shown to nobody. `secret` is the one of the browser that shared the scene (below). Again with the same `by`, it needs no secret and `already` is true |
| `create({ room, by })` | `{ ok: true, already, path }` | A new scene, empty, kept for `by` from the start, its access `"none"`: only a pass opens it. `room` is an id of the service's own making that nobody can guess, 6 to 64 letters, digits, `-` and `_`. Again with the same `by`, nothing changes and `already` is true; where somebody else's scene is, `kept-by-another` |
| `release({ room, by })` | `{ ok: true }` | No longer kept: its 30 days start now |
| `remove({ room, by })` | `{ ok: true }` | The scene and its files are deleted for good (cut short, what is left goes within minutes). Only who keeps a scene can delete it. Whoever has it open is told, and what is on their screen becomes a scene of their own. The link says its owner deleted it, and the address never takes another scene |
| `share({ room, by, access?, copies? })` | `{ ok: true, access, copies, path }` | Who may open the scene (below); what is left out stays as it is, and with neither it only answers how things stand. `path` is the link's, `/s/<room>` or `/s/<room>/<word>`: ask for it rather than build it |
| `newLink({ room, by })` | the same | The scene gets another link, and the one before stops working at once. Asked again, it makes yet another; an answer lost is had from `share({ room, by })` |
| `pass({ room, by, who, access, seconds? })` | `{ ok: true, pass, until }` | Lets one person in whatever the link does, to `"view"` or to `"edit"`. `who` is any text of 1 to 128 characters that means them to the service: stored with the room, shown to nobody. Good for `seconds` (30 to 86,400; 600 when left out), until `until` (ms since 1970), as often as it is used |
| `end({ room, by, who? })` | `{ ok: true }` | `who`'s passes end, and what they opened with one closes, now; so does what their agents could do (below). Without `who`, everyone's |
| `info({ room })` | `{ ok: true, state, kept, access, copies, usedAt, people, storedBytes }` | `state` is `open`, `expired`, `deleted` or `none`. `usedAt` is when it was last opened or edited (ms since 1970, right to the hour; null unless `open`), `people` who has it open now, agents left out, `storedBytes` what its files hold, the scene itself left out |

**Who may open it.** `access` is what the link gives: `"edit"` (every scene until told otherwise), `"view"`, or `"none"`, when only a pass opens it. `copies` is whether
the viewer offers Make a Copy; without it the button is gone and no more, as the scene is in the viewer's browser all the same. The room holds both and decides by
itself, so links go on working with the service down, and a change counts at once: whoever may no longer edit is told so and let out, and what is on their screen
becomes a scene of their own.

**What someone who may only look isn't given.** The room leaves it out before it sends the scene, to the viewer, to an agent that can only read, and so to Make a Copy: the
notes, their marks and drawings and whatever else is on the Notes layer (a drawing that something visible is made from keeps its shape, hidden and without a word of the note); what no object of the scene uses; the name of the project folder; and the folders of every file named, of which the name is left
(`wood.jpg`, not where it was on somebody's disk). A part added to the form later isn't sent until somebody has decided it is (`shownDocument`, `packages/scene/src/shown.ts`). What they are given:
the names of objects, layers, materials, selection sets and cameras, the scene's own name and those of the files it was made from, a `.glb` as it was opened, and `extensions`, what another app
keeps in the scene: an input may drive it and Make a Copy would lose it, so **put nothing in `extensions` that whoever may look shouldn't read**. In a pack made before 2027-01-01, a
material straight from a `.max` file can still name its textures with their folders.

**A person's agents.** Whoever is in by a pass to edit can let agents of theirs into that one scene, and the studio's page does it when they copy the agent prompt or the agent address. The room makes
the key and the service is asked nothing. It is good at the scene's agent address alone, in an `Authorization` header: it edits, reads, and uses that person's own tab, and can't open the page, change who may open the scene,
make a link, a pass or another key, keep the scene or delete it. It ends after 12 hours, when the person takes it back, and with `end`, `release` and `remove`. It doesn't end when a pass runs out or its
person closes the page, so **call `end` whenever somebody's right to a scene ends**: a call missed leaves their agents in until the 12 hours are over.

- Only who keeps a scene can call `share`, `newLink`, `pass` and `end` (else `kept-by-another`, also when nobody keeps it). While nobody does, the browser that shared it sets
  `edit` or `view` and makes new links, by its secret; that ends with `keep`, which changes neither the setting nor the link.
- `release` leaves the setting as it is and ends every pass. A scene of `"none"` then opens for the browser that shared it alone; one the service made has no such browser, so letting it go while it is `"none"` is refused (`bad-input`).
- What was opened with a pass stays open after `until`: the pass is for coming in, and coming back after a break takes one that is still good. So `end` is to be called when someone
  loses what they had: removed, signed out everywhere, their account closed. While the link itself gives `"edit"`, `end` closes nobody's scene, as they could come back by it.
- A pass is a bearer secret: it goes to the page in an answer's body and from there to the room in the socket's first message or an `Authorization` header, never in an address.
- Someone the room doesn't let in is told the scene is private, or that its link has changed, without which of the two, and neither its name nor its owner.

`room` is the id in the link, `/s/<room>`. A refusal is a value, `{ ok: false, reason, message }`, with `message` a sentence to show a person:

| `reason` | When |
| --- | --- |
| `bad-id` | `room` can't be a scene's id, or `by` is empty or too long |
| `no-scene` | Nobody has shared a scene there |
| `expired`, `deleted` | Its scene has gone |
| `wrong-secret` | `keep` without the secret of the browser that shared it |
| `kept-by-another` | Another `by` keeps it; for `remove`, `share`, `newLink`, `pass` and `end`, also when nobody does |
| `bad-input` | An `access`, `copies`, `who` or `seconds` that can't be one |

A call that throws didn't reach the room, or its answer was lost: ask again, as every call can be repeated. `info` leaves nothing behind for an address
nobody shared. It answers from a list of the scenes the site has held: one last open before the list was kept says `none` until its link is
opened again.

Everyone in a scene is told when it is kept or let go, and the Share panel says so in place of the 30 days.

**The scenes a browser shared**, for a service to offer once someone signs in, are in its localStorage under `3js-studio:shared-scenes`:

```json
{ "v": 1, "scenes": [{ "room": "…", "secret": "…", "sharedAt": 1797934472168, "name": "chair" }] }
```

The newest comes first, 50 at most. `sharedAt` is in ms since 1970, and `name` is that of the scene's file without its extension, when it had one. Only a page on the site's own origin can
read it, and only the studio writes it. A scene leaves the list when this browser opens its link and finds it expired or deleted, so
ask `info` before offering one; a kept scene stays on it. `v` goes up if the form changes: leave a version you don't know alone. The secret proves who shared
the scene: pass it to `keep`, and don't store or log it.

**Putting it live.** The studio goes first: an older one hasn't these calls, and a service that asks for them gets an error. From the first scene that is `"view"` or
`"none"`, or that has another link, **the studio can't go back to a build from before this (2026-12-31)**: that build knows no setting and lets anyone with a room's address
edit it. Every scene shared before stays as it was, its link letting anyone edit. A page open from before goes on editing a scene its link may edit; once a scene
is closed to it, it is let out as anyone is. The service can go back freely: the rooms hold everything.

### The page beside it

The studio's page can show such a service's part: who is signed in, Keep in my scenes in the Share panel, and a picture of each kept scene. The
build names the path the service answers under, on the site's own origin:

```sh
STUDIO_ACCOUNT_SERVICE=/account pnpm build
```

(PowerShell: `$env:STUDIO_ACCOUNT_SERVICE = "/account"`. Git Bash on Windows turns a leading `/` into a folder, and the build then stops.) Without it nothing
shows and nothing is asked. The page calls these under that path, with the site's cookie, and follows no redirect:

| Call | Answer |
| --- | --- |
| `GET /me` | 200 `{ name, picture?, scenes, signOut }`, or 401 `{ signIn }`. All but `name` are addresses. Anything else means there is no account service: nothing shows and nothing is said |
| `GET /scenes/<room>` | 200 `{ mine: true, url, sharing? }` when the scene is among the person's, else 404. `sharing` is the address of the service's page where who may open it is changed |
| `POST /scenes/<room>/pass` | 200 `{ pass, until }` for someone who may open the scene whatever its link gives, else 404. No body. Asked when the room doesn't let the page in by its link, and again when a pass has run out. 429, a 5xx, or nothing within 8 s means that it couldn't be asked: someone who had a pass stays in the scene, offline, and asks again later |
| `PUT /scenes/<room>/access` with `{ access }` | 204, or 4xx `{ message }`. The Share panel's way to close a scene, `"none"` or `"view"`: the service takes it only when it gives less than before, as giving more is asked of the person on the service's own page |
| `POST /scenes` with `{ room, secret, name }` | 201 `{ url }`, or 4xx `{ message }`. The service passes `secret` to `keep`. The page asks once the room holds the scene |
| `PUT /scenes/<room>/picture` | 204. A WebP 640 pixels wide, 100 KB at most |

- **A failure** is 503 with `{ message }`. A refusal's or a failure's `message` is shown to the person as it is.
- **Addresses** are `https:` or a path of the site; the page uses no other. It adds `returnUrl` to `signIn` and `signOut`: its own path with its hash, where
  the person goes back to. The scene open there is kept in the browser first, unsaved edits too.
- **The picture** is the active view without its grid, selection and icons. The tab of whoever keeps the scene sends it 5 seconds after the edits rest,
  and at most once a minute, never during a drag, playback or a render. A browser that can't write WebP sends none.
- **`/#new`** opens the studio on an empty scene, for a service's own New scene link. What the tab had open is in File > Recover Scene, and a reload
  brings back what was made since.

**The page can act as the person signed in.** Scripts of the person's own agent, and those they type in the Script Listener, run in the page and can
call whatever the site's cookie opens. So what can't be undone, or gives something away (deleting a scene, the account's settings, inviting people), must
ask the person again on the service's own pages, and not rest on the cookie alone. Another site's page mustn't be able to do it either: check the `Origin` of
what isn't a GET, and let no GET change anything.

**What comes with a scene can't.** No scene, link or note holds a script the page runs or offers to run, and a shared scene's agents run theirs in a sandbox
with no network. An address a scene names (a `.glb`'s images and buffers, a MaterialX map's file, a camera's background) is never asked for with the
cookie, and of this site it reaches only what the studio serves for scenes. Another site's address that redirects back here arrives as anyone's
would, without the cookie.

## One editor per page, for now

The editor's parts are single objects in `studio.ts`, which suits one editor on a page: the studio itself, or a
development page in another app mounting it whole. For several on one page, each would need its own. Code written from
now on takes the parts from `editor` (`studio.ts`'s `EditorContext`: the model, the scene view, the views, the
selection, the actions), read where they are used rather than as a module loads, since `studio.ts` imports many of the
modules that use it. Older code moves over as it is touched, so the switch to one context per editor, when it is
needed, is a change in one place.
