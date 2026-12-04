import { API_URL, api } from "../../core/api";
import type { LibraryItem } from "./library-types";

// Models get their card thumbnail and hover turntable from the first browser
// that shows one: render once off-screen on that GPU, store it on the server,
// and everyone reuses it.
const MAX_SOURCE_BYTES = 60 * 1024 * 1024;
const WIDTH = 640, HEIGHT = 480;
export const TURNTABLE_FRAMES = 24;
const FRAME_WIDTH = 240, FRAME_HEIGHT = 180;
let queue: Promise<unknown> = Promise.resolve();

function queued<T>(work: () => Promise<T | null>): Promise<T | null> {
  const run = queue.then(work).catch(() => null);
  queue = run;
  return run;
}

export function renderModelThumbnail(item: LibraryItem): Promise<string | null> {
  return queued(() => render(item));
}

export function renderModelTurntable(item: LibraryItem): Promise<string | null> {
  return queued(() => renderTurntable(item));
}

/** The model as a three.js object. .blend files come through the server's GLB conversion. */
async function loadModel(item: LibraryItem) {
  const extension = String(item.extension || "").toLowerCase();
  if (!extension || Number(item.sizeBytes || 0) > MAX_SOURCE_BYTES) return null;
  const blend = extension === "blend";
  const response = await fetch(`${API_URL}/api/library/${encodeURIComponent(item.id)}/${blend ? "model-preview" : "file"}`, { credentials: "include" });
  if (!response.ok) return null;
  const blob = await response.blob();
  const THREE = await import("three");
  const { loadObject } = await import("../viewer/UnifiedThreeViewer");
  const format = blend ? "glb" : extension;
  const { object, animations } = await loadObject(blend ? `${item.title}.glb` : item.originalName || `${item.title}.${extension}`, format, new THREE.LoadingManager(), blob, new Map());
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return null;
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x1b2430, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(3, 5, 4); scene.add(key);
  const rim = new THREE.DirectionalLight(0x9fd8ff, 0.9); rim.position.set(-4, 2, -3); scene.add(rim);
  scene.add(object);
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.length() / 2, 1e-4);
  const distance = radius / Math.sin(THREE.MathUtils.degToRad(32 / 2)) * 1.05;
  const dispose = () => object.traverse((node) => {
    const mesh = node as import("three").Mesh;
    mesh.geometry?.dispose?.();
    for (const material of Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []) material.dispose?.();
  });
  return { THREE, object, animations, scene, center, radius, distance, dispose };
}

function makeRenderer(THREE: typeof import("three"), width: number, height: number) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.setClearColor(0x000000, 0);
  return renderer;
}

function encode(canvas: HTMLCanvasElement) {
  const webp = canvas.toDataURL("image/webp", 0.82);
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/png");
}

async function render(item: LibraryItem): Promise<string | null> {
  const model = await loadModel(item);
  if (!model) return null;
  const { THREE, object, animations, scene, center, radius, distance } = model;
  const camera = new THREE.PerspectiveCamera(32, WIDTH / HEIGHT, radius / 100, radius * 100);
  camera.position.copy(center).add(new THREE.Vector3(1, 0.75, 1.15).normalize().multiplyScalar(distance));
  camera.lookAt(center);
  const renderer = makeRenderer(THREE, WIDTH, HEIGHT);
  try {
    renderer.render(scene, camera);
    const dataUrl = encode(renderer.domElement);
    let triangles = 0, vertices = 0, meshes = 0;
    const materials = new Set<string>();
    object.traverse((node) => {
      const mesh = node as import("three").Mesh;
      if (!mesh.isMesh || !mesh.geometry) return;
      meshes += 1;
      const positions = mesh.geometry.getAttribute("position");
      vertices += positions?.count || 0;
      triangles += mesh.geometry.index ? mesh.geometry.index.count / 3 : (positions?.count || 0) / 3;
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (material) materials.add(material.uuid);
    });
    const facts = { triangles: Math.round(triangles), vertices, meshes, materials: materials.size, animations: animations.length };
    await api(`/api/library/${encodeURIComponent(item.id)}/model-thumbnail`, { method: "PUT", body: JSON.stringify({ dataUrl, facts }) }).catch(() => null);
    return dataUrl;
  } finally {
    model.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

/** One horizontal strip of frames orbiting the model. */
async function renderTurntable(item: LibraryItem): Promise<string | null> {
  const model = await loadModel(item);
  if (!model) return null;
  const { THREE, scene, center, radius, distance } = model;
  const camera = new THREE.PerspectiveCamera(32, FRAME_WIDTH / FRAME_HEIGHT, radius / 100, radius * 100);
  const renderer = makeRenderer(THREE, FRAME_WIDTH, FRAME_HEIGHT);
  const sheet = document.createElement("canvas");
  sheet.width = FRAME_WIDTH * TURNTABLE_FRAMES; sheet.height = FRAME_HEIGHT;
  const context = sheet.getContext("2d");
  try {
    if (!context) return null;
    const elevation = distance * 0.45, flat = Math.sqrt(Math.max(0, distance ** 2 - elevation ** 2));
    for (let frame = 0; frame < TURNTABLE_FRAMES; frame += 1) {
      const angle = Math.PI / 4 + (frame / TURNTABLE_FRAMES) * Math.PI * 2;
      camera.position.set(center.x + Math.cos(angle) * flat, center.y + elevation, center.z + Math.sin(angle) * flat);
      camera.lookAt(center);
      renderer.render(scene, camera);
      context.drawImage(renderer.domElement, frame * FRAME_WIDTH, 0);
    }
    const dataUrl = encode(sheet);
    await api(`/api/library/${encodeURIComponent(item.id)}/model-turntable`, { method: "PUT", body: JSON.stringify({ dataUrl }) }).catch(() => null);
    return dataUrl;
  } finally {
    model.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
