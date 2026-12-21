// A frame's leaves made into an OpenVDB file off the page's thread (solver/frameFile.ts), so the studio keeps drawing while a run
// writes: the leaves come in, the file's bytes go back.
import { loadVdb, writeVdb } from "@open-formats/vdb";

import { frameGrids } from "../solver/frameFile.ts";
import type { FrameOut } from "../solver/solver.ts";

self.onmessage = async (event: MessageEvent<{ id: number; out: FrameOut }>) => {
  const { id, out } = event.data;
  try {
    await loadVdb();
    const g = frameGrids(out);
    const bytes = writeVdb(g.grids, { compression: "none" });
    (self as unknown as Worker).postMessage({ id, bytes, leaves: g.leaves, max: g.max, mass: g.mass }, [bytes.buffer]);
  } catch (error) {
    (self as unknown as Worker).postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
