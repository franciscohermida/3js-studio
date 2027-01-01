# Matching a reference sheet

Status: untested (2026-12-23). From two builds against sheets of one object seen from several sides.

**The studio has:** `match_camera` (a camera from points of the picture and of the model), `look` with `reference` (the picture over the view, `blend` or
beside it), `measure`.

**Seen in use:**
- **Read the sizes before modelling.** One known size gives the sheet's scale; read every other from the straight views (front, side, top), and check each
  against a second view. Views of one sheet can disagree by a few millimetres: say which one you follow.
- **Match the camera, then lay one over the other.** `match_camera` on 10 to 20 points spread over the object, then a 50/50 blend and an overlay of the
  edges, showed errors of a millimetre that two pictures side by side hid. If it answers with a camera many metres away, the points lie too nearly in one plane.
- **Compare colours in the sheet's own light.** Under another light a part can pass that is plainly wrong: a back shell the sheet shows darker than the front
  looked right until both stood in the same soft light.
- **Take the kind of wear, not its marks.** The sheet's three scratches copied where they were read as printed dashes. Make wear of that sort and amount, in places of its own.
  Start much weaker than seems right.
- **Go all the way round before the hand-over.** The views of the sheet are the ones everybody checks. A dozen pictures of one full turn showed a black patch
  on a side the sheet's views never showed: a mask in a code map with no limit on one side.

**Open:** how few points `match_camera` needs for each kind of view.
