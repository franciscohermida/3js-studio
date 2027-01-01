# {{name}}: a 3js Studio project

This folder is a 3js Studio project: one production's scenes, the files they use, and what they made. 3js Studio is
a 3D editor in the browser that works the way 3ds Max does. This project was made in the published studio, where the
browser holds the folder: a folder chosen on this computer (Chrome, Edge), or the browser's own private storage
(Firefox, Safari), which only the studio's page reaches.

## What goes where

- `project.json`: the project's name, its format's version and its places. Leave it as it is.
- `scenes/`: the scenes, as `.3js` files.
- `assets/`: what the scenes use: images, volumes (`assets/volumes/`), meshes, sequences.
- `renders/`: rendered frames and films.
- `exports/`: scenes exported for a renderer outside the studio, a folder each.
- `autoback/`, once there is one: the studio's automatic copies of the scenes worked on here, the newest three of each. A net, not
  the scenes: those are in `scenes/`. File > Recover Scene lists them, and any opens as a scene. The studio removes
  only files it wrote there, and a browser whose data was cleared no longer knows which: old copies can be deleted by
  hand. Git leaves the folder out.

A scene names a file by its path in this folder: `assets/volumes/steam.####.vdb`, where `####` stands for the frame's
number. The page can't read a file by its full path: a file from elsewhere is copied in first.

## Working in it

1. An agent works in the person's studio tab, through `window.studio` in the page (`studio.hello()` says what it is, and
   `studio.tools` holds the page tools). `await studio.tools.project({})` says which project the tab is in, and
   `project_files` lists what this folder holds. A tab stays in its project through a reload.
2. Files come in through the person: File > Add Files or Add Folder (or Add Files in Browse's dialog) copies what they
   pick into the project. Where this is a folder on the computer, copying files into it works too.
3. Set a file setting by its path here with `set_file` (a Volume Grid's Input: `assets/volumes/steam.####.vdb` for a
   sequence, `steam.0200.vdb` for one frame); `create_volume_grid` makes a Volume Grid from one by path. `project_files`
   with `sequences` shows numbered files as one sequence, and `volume_grids` lists the grids a volume file holds.
4. Build with `studio.run(code)` (`script_reference` has its API) and look at the result with `look`.
5. `export_vrscene` with a `folder` writes into `exports/<folder>/`; the files it links are named by their paths in this
   project, for a renderer run in this folder.
6. Save: `save_scene_file` answers the scene as a `.3js` (base64). File > Download Project takes the whole project out
   as a zip.
