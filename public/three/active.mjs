// Is the 3D world drawing behind the Kaplay canvas right now? Import-safe with
// no three.js dependency, so the 2D scenes can ask without loading the 3D bundle.
export function threeActive() {
  return window.__three?.active === true;
}

// Hide a scene's 2D scenery while the 3D world is drawing, and bring it back
// the moment 3D stops (frame-rate downgrade, WebGL loss, leaving a world
// state). `objects` are the Kaplay objects that are pure backdrop; controls,
// text and HUD must not be in the list.
export function yieldSceneryTo3D(k, objects) {
  const was = new Map(objects.map((o) => [o, o.hidden]));
  let on = null;
  const sync = () => {
    const now = threeActive();
    if (now === on) return;
    on = now;
    for (const [o, hidden] of was) o.hidden = now ? true : hidden;
  };
  sync();
  k.onUpdate(sync);
  return sync;
}

// Dark backing behind text that sits straight on the scenery. The drawn sky is
// calm enough to read against; 3D hills and grass are not, so this shows only
// while the 3D world is drawing. Add it before the text it backs. `when` is an
// optional extra condition, for text that comes and goes.
export function backingFor3D(k, { x, y, w, h, z = 0, when = () => true }) {
  const box = k.add([k.rect(w, h, { radius: 4 }), k.pos(x, y), k.color(24, 26, 44), k.opacity(0.72), k.z(z)]);
  const sync = () => { box.hidden = !(threeActive() && when()); };
  sync();
  k.onUpdate(sync);
  return box;
}
