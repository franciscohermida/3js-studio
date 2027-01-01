# {{name}}: a 3js Studio project

This folder is a 3js Studio project: one production's scenes, the files they use, and what they made. 3js Studio is
a 3D editor in the browser that works the way 3ds Max does. An agent works in it through the studio's page tools, an
MCP server on the studio's local server, and through this folder.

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
number. A full path (from a drive or from `/`) works too, but it stays behind when the project moves: copy the file into
`assets/` and name it by its path here.

## Working in it

1. Connect to the page tools: `http://localhost:8440/__mcp` (every tool) or `http://localhost:8440/__mcp-lean` (a few
   tools and scripts). A call goes to the studio tab looked at last; the header `x-page-tab` names another (the tool
   `pages` lists the tabs).
2. Open this project in the tab: `project_open` with this folder's full path. `project` says which project the tab is
   in, and `project_files` lists what this folder holds. A tab stays in its project through a reload, and each tab can
   be in a project of its own.
3. Put files in with the file system: copy them under `assets/`, then set a file setting by its path here with
   `set_file` (a Volume Grid's Input: `assets/volumes/steam.####.vdb` for a sequence, `steam.0200.vdb` for one frame).
   `create_volume_grid` makes a Volume Grid from one by path. `project_files` with `sequences` shows numbered files as
   one sequence, and `volume_grids` lists the grids a volume file holds.
4. Build with `run_script` (`script_reference` has its API) and look at the result with `look`.
5. `export_vrscene` with a `folder` writes into `exports/<folder>/` and answers the scene file's full path, for boa-ray's
   command line or V-Ray; the files it links are named by their full paths.
6. Save: `save_scene_file` answers the scene as a `.3js` (base64); write it under `scenes/`.
