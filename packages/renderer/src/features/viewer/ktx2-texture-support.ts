import basisTranscoderJsUrl from "three/examples/jsm/libs/basis/basis_transcoder.js?url";
import basisTranscoderWasmUrl from "three/examples/jsm/libs/basis/basis_transcoder.wasm?url";
import type { WebGLRenderer } from "three";
import type { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

// The server's optimized GLBs carry KTX2 (Basis Universal) textures, which the
// GPU takes in compressed form. One loader is shared by the viewer and the
// Library thumbnails: it keeps a small pool of transcoder workers, and three
// warns when several loaders each start their own.
const KTX2_EXTENSION = "KHR_texture_basisu";
const GLB_MAGIC = 0x46546c67;
let sharedLoader: Promise<KTX2Loader> | null = null;
let supportDetected = false;

/** True when a glTF/GLB says it uses KTX2 textures. Reads only the JSON chunk. */
export function gltfUsesBasisTextures(source: string | ArrayBuffer) {
  try {
    let text = typeof source === "string" ? source : "";
    if (typeof source !== "string") {
      if (source.byteLength < 20) return false;
      const view = new DataView(source);
      if (view.getUint32(0, true) !== GLB_MAGIC) return false;
      const length = Math.min(view.getUint32(12, true), source.byteLength - 20);
      text = new TextDecoder().decode(new Uint8Array(source, 20, length));
    }
    const json = JSON.parse(text) as { extensionsUsed?: unknown; extensionsRequired?: unknown };
    const names = [...(Array.isArray(json.extensionsUsed) ? json.extensionsUsed : []), ...(Array.isArray(json.extensionsRequired) ? json.extensionsRequired : [])];
    return names.includes(KTX2_EXTENSION);
  } catch {
    return false;
  }
}

async function createLoader() {
  const THREE = await import("three");
  const { KTX2Loader } = await import("three/addons/loaders/KTX2Loader.js");
  // KTX2Loader finds its transcoder next to its own module. Point it at the
  // copies this build emitted instead, which works in dev and in the bundle.
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (/basis_transcoder[^/?#]*\.wasm(?:$|[?#])/i.test(url)) return basisTranscoderWasmUrl;
    if (/basis_transcoder[^/?#]*\.js(?:$|[?#])/i.test(url)) return basisTranscoderJsUrl;
    return url;
  });
  return new KTX2Loader(manager).setWorkerLimit(2);
}

/**
 * Detecting the GPU's compressed formats needs a WebGL context. When the caller
 * has none yet (thumbnails render after loading), a throwaway one is used once.
 */
function detectSupport(loader: KTX2Loader, THREE: typeof import("three"), renderer?: WebGLRenderer | null) {
  if (supportDetected) return;
  if (renderer) {
    loader.detectSupport(renderer);
  } else {
    const probe = new THREE.WebGLRenderer({ canvas: document.createElement("canvas"), antialias: false, alpha: false });
    try { loader.detectSupport(probe); }
    finally { probe.dispose(); probe.forceContextLoss(); }
  }
  supportDetected = true;
}

/** Lets the GLTF loader read KTX2 textures when the model uses them. */
export async function enableBasisTextures(gltfLoader: GLTFLoader, source: string | ArrayBuffer, renderer?: WebGLRenderer | null) {
  if (!gltfUsesBasisTextures(source)) return;
  const THREE = await import("three");
  sharedLoader ??= createLoader();
  try {
    const loader = await sharedLoader;
    detectSupport(loader, THREE, renderer);
    gltfLoader.setKTX2Loader(loader);
  } catch (error) {
    sharedLoader = null;
    throw error;
  }
}
