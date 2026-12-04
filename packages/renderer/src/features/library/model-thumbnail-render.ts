import { API_URL, api } from "../../core/api";
import type { LibraryItem } from "./library-types";

// Models get their card thumbnail from the first browser that shows one:
// render it once off-screen, store it on the server, and everyone reuses it.
const MAX_SOURCE_BYTES = 60 * 1024 * 1024;
const WIDTH = 640, HEIGHT = 480;
let queue: Promise<unknown> = Promise.resolve();

export function renderModelThumbnail(item: LibraryItem): Promise<string | null> {
  const run = queue.then(() => render(item)).catch(() => null);
  queue = run;
  return run;
}

async function render(item: LibraryItem): Promise<string | null> {
  const extension = String(item.extension || "").toLowerCase();
  if (!extension || extension === "blend" || Number(item.sizeBytes || 0) > MAX_SOURCE_BYTES) return null;
  const response = await fetch(`${API_URL}/api/library/${encodeURIComponent(item.id)}/file`, { credentials: "include" });
  if (!response.ok) return null;
  const blob = await response.blob();
  const THREE = await import("three");
  const { loadObject } = await import("../viewer/UnifiedThreeViewer");
  const { object, animations } = await loadObject(item.originalName || `${item.title}.${extension}`, extension, new THREE.LoadingManager(), blob, new Map());

  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x1b2430, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(3, 5, 4); scene.add(key);
  const rim = new THREE.DirectionalLight(0x9fd8ff, 0.9); rim.position.set(-4, 2, -3); scene.add(rim);
  scene.add(object);

  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.length() / 2, 1e-4);
  const camera = new THREE.PerspectiveCamera(32, WIDTH / HEIGHT, radius / 100, radius * 100);
  const distance = radius / Math.sin(THREE.MathUtils.degToRad(32 / 2)) * 1.05;
  camera.position.copy(center).add(new THREE.Vector3(1, 0.75, 1.15).normalize().multiplyScalar(distance));
  camera.lookAt(center);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(WIDTH, HEIGHT, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.setClearColor(0x000000, 0);
    renderer.render(scene, camera);
    let dataUrl = renderer.domElement.toDataURL("image/webp", 0.86);
    if (!dataUrl.startsWith("data:image/webp")) dataUrl = renderer.domElement.toDataURL("image/png");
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
    object.traverse((node) => {
      const mesh = node as import("three").Mesh;
      mesh.geometry?.dispose?.();
      const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const material of materials) material.dispose?.();
    });
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
