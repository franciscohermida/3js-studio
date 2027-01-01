# Rendering while you model

Status: untested (2026-12-30).

**Look first.** `look` answers in about a quarter of a second and shows shape, placement and most of a material. A render is for what a view can't
show: light that bounces, glass, soft shadows, the final picture.

**Start it and ask again.** `frame_window { render: true, waitSeconds: 0 }` answers with a `job`. Where the answer's `in` is "this tab", there
is one at a time and a new one replaces it: wait for it before you render again.

**Get it back:** `frame_window { job, waitSeconds: 60, image: true }` answers as soon as it is `over`, or after that time with how far it is; ask again as often as you
like. `over` with `complete` is the whole picture; `over` with a `problem` says what happened. `size` asks for a smaller picture, `folder` writes the full PNG. A render that takes
long is made smaller first (`set_render_settings`: size, passes). Don't open another tab to render in: it holds the scene on the graphics card once more.

**The Corrections** are applied when you take a picture: change them and ask for the same `job` again, with no new render.

**An animation** is one job: `frame_window { render: true, from: 0, to: 90, folder: "turntable", waitSeconds: 0 }`. Don't step the time and render frame by frame. Its files are
finished with the Corrections as they were when it was sent.
