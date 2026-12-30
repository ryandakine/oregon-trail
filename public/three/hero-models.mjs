// Optional authored hero models (glTF binary). The procedural rigs in
// models.mjs are always built first and stay as the fallback: a model that is
// missing, corrupt or slow simply never swaps in, and the 3D layer carries on.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const loader = new GLTFLoader();

/** Resolves with the model's root Object3D; rejects on any load/parse failure. */
export function loadModel(url) {
  return new Promise((resolve, reject) => {
    loader.load(url, (gltf) => resolve(gltf.scene), undefined, (err) => reject(err instanceof Error ? err : new Error(String(err?.message || err))));
  });
}
