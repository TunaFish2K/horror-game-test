import * as THREE from 'three';

function createProceduralEquipModel(id) {
  const g = new THREE.Group();

  if (id === 'glowstick') {
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.042, 0.042, 0.52, 16),
      new THREE.MeshStandardMaterial({
        color: 0x35e650,
        emissive: 0x26c440,
        emissiveIntensity: 0.9,
        roughness: 0.22,
        metalness: 0.05,
      })
    );
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.048, 0.048, 0.09, 16),
      new THREE.MeshStandardMaterial({ color: 0x1b201c, roughness: 0.65, metalness: 0.2 })
    );
    cap.position.y = 0.25;
    const hook = new THREE.Mesh(
      new THREE.TorusGeometry(0.032, 0.008, 8, 16),
      new THREE.MeshStandardMaterial({ color: 0x232824, roughness: 0.6 })
    );
    hook.position.y = 0.31;
    g.add(body, cap, hook);
    g.rotation.z = -0.45;
  } else if (id === 'flare') {
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.052, 0.052, 0.48, 18),
      new THREE.MeshStandardMaterial({ color: 0xa82820, roughness: 0.48, metalness: 0.18 })
    );
    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(0.054, 0.054, 0.11, 18),
      new THREE.MeshStandardMaterial({ color: 0xe6dcc8, roughness: 0.6 })
    );
    band.position.y = -0.04;
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.056, 0.056, 0.08, 18),
      new THREE.MeshStandardMaterial({ color: 0x202224, roughness: 0.5, metalness: 0.6 })
    );
    cap.position.y = 0.24;
    const tip = new THREE.Mesh(
      new THREE.SphereGeometry(0.036, 12, 10),
      new THREE.MeshStandardMaterial({
        color: 0xfff8e2,
        emissive: 0xffebb8,
        emissiveIntensity: 1.6,
        roughness: 0.15,
      })
    );
    tip.position.y = 0.29;
    g.add(body, band, cap, tip);
    g.rotation.z = -0.42;
  } else if (id === 'ping') {
    const casing = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.36, 0.11),
      new THREE.MeshStandardMaterial({ color: 0x2b322e, roughness: 0.52, metalness: 0.65 })
    );
    const screen = new THREE.Mesh(
      new THREE.BoxGeometry(0.17, 0.14, 0.02),
      new THREE.MeshStandardMaterial({
        color: 0x163842,
        emissive: 0x4ad2f0,
        emissiveIntensity: 0.85,
        roughness: 0.18,
      })
    );
    screen.position.set(0, 0.06, 0.052);
    const antenna = new THREE.Mesh(
      new THREE.CylinderGeometry(0.008, 0.012, 0.24, 8),
      new THREE.MeshStandardMaterial({ color: 0x555c58, roughness: 0.35, metalness: 0.85 })
    );
    antenna.position.set(0.07, 0.28, 0);
    const led = new THREE.Mesh(
      new THREE.SphereGeometry(0.018, 8, 8),
      new THREE.MeshStandardMaterial({ color: 0x80e8ff, emissive: 0x62dcff, emissiveIntensity: 1.8 })
    );
    led.position.set(-0.06, -0.09, 0.058);
    g.add(casing, screen, antenna, led);
    g.rotation.y = -0.35;
  } else if (id === 'boots') {
    const leatherMat = new THREE.MeshStandardMaterial({ color: 0x2a2824, roughness: 0.72, metalness: 0.08 });
    const soleMat = new THREE.MeshStandardMaterial({ color: 0x4d6b48, roughness: 0.85, metalness: 0.05 });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.125, 0.32, 14), leatherMat);
    shaft.position.set(-0.04, 0.16, 0);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.13, 0.18), leatherMat);
    foot.position.set(0.05, 0.065, 0);
    const toe = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 10), leatherMat);
    toe.scale.set(1.15, 0.72, 0.98);
    toe.position.set(0.21, 0.065, 0);
    const sole = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.038, 0.195), soleMat);
    sole.position.set(0.07, 0.015, 0);
    g.add(shaft, foot, toe, sole);
    g.rotation.y = -0.55;
  }

  return g;
}

// Renders crisp transparent 3D PBR thumbnails of real scene & equipment models using the existing WebGLRenderer!
export function generateModelThumbnails(renderer, loadedModels, lootCatalog, shopEquipment) {
  const size = 128;
  const rt = new THREE.WebGLRenderTarget(size, size, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
  });

  const thumbScene = new THREE.Scene();
  const keyLight = new THREE.DirectionalLight(0xfff4e0, 4.4);
  keyLight.position.set(2.4, 3.4, 3.2);
  const rimLight = new THREE.DirectionalLight(0xa4cce4, 2.6);
  rimLight.position.set(-2.8, 1.8, -2.2);
  const fillLight = new THREE.HemisphereLight(0xa0b09c, 0x3a4036, 1.9);
  thumbScene.add(keyLight, rimLight, fillLight);

  const cam = new THREE.PerspectiveCamera(32, 1, 0.05, 40);
  const pixels = new Uint8Array(size * size * 4);
  const outCanvas = document.createElement('canvas');
  outCanvas.width = size;
  outCanvas.height = size;
  const ctx = outCanvas.getContext('2d');
  const imgData = ctx.createImageData(size, size);

  const prevTarget = renderer.getRenderTarget();
  const prevTone = renderer.toneMapping;
  const prevExp = renderer.toneMappingExposure;
  const prevClearAlpha = renderer.getClearAlpha();
  const prevClearCol = new THREE.Color();
  renderer.getClearColor(prevClearCol);

  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.setClearColor(0x000000, 0);

  const renderObjectToDataUrl = (obj, yaw = 0.55) => {
    const holder = new THREE.Group();
    const clone = obj.clone(true);
    holder.add(clone);
    holder.rotation.y = yaw;
    holder.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(holder);
    const center = new THREE.Vector3();
    const sphere = new THREE.Sphere();
    box.getCenter(center);
    box.getBoundingSphere(sphere);
    clone.position.sub(center);

    const radius = Math.max(0.05, sphere.radius);
    const dist = (radius / Math.sin(THREE.MathUtils.degToRad(16))) * 1.02;
    cam.position.set(0, radius * 0.32, dist);
    cam.lookAt(0, 0, 0);

    thumbScene.add(holder);
    renderer.setRenderTarget(rt);
    renderer.clear(true, true, true);
    renderer.render(thumbScene, cam);
    renderer.readRenderTargetPixels(rt, 0, 0, size, size, pixels);
    thumbScene.remove(holder);

    // Flip vertically + encode linear RT RGB -> sRGB so 3D PBR thumbnails are bright, crisp & accurate!
    const invGamma = 1.0 / 2.2;
    for (let y = 0; y < size; y++) {
      const srcRow = (size - 1 - y) * size * 4;
      const dstRow = y * size * 4;
      for (let x = 0; x < size * 4; x += 4) {
        imgData.data[dstRow + x] = Math.round(Math.pow(pixels[srcRow + x] / 255, invGamma) * 255);
        imgData.data[dstRow + x + 1] = Math.round(Math.pow(pixels[srcRow + x + 1] / 255, invGamma) * 255);
        imgData.data[dstRow + x + 2] = Math.round(Math.pow(pixels[srcRow + x + 2] / 255, invGamma) * 255);
        imgData.data[dstRow + x + 3] = pixels[srcRow + x + 3];
      }
    }
    ctx.putImageData(imgData, 0, 0);
    return outCanvas.toDataURL('image/png');
  };

  const thumbs = {};

  // 1. All real CC0 Poly Haven Loot Models
  for (const spec of lootCatalog) {
    const src = loadedModels[spec.model];
    if (src) {
      thumbs[spec.icon] = renderObjectToDataUrl(src, 0.52);
    }
  }

  // 2. All Shop Equipment Models (alarm_clock uses real CC0 GLTF, others use sculpted 3D PBR meshes!)
  for (const eq of shopEquipment) {
    if (eq.id === 'decoy' && loadedModels.alarm_clock) {
      thumbs[eq.icon] = renderObjectToDataUrl(loadedModels.alarm_clock, 0.38);
    } else {
      const mesh = createProceduralEquipModel(eq.id);
      thumbs[eq.icon] = renderObjectToDataUrl(mesh, 0.35);
    }
  }

  // Restore main renderer state cleanly
  renderer.setRenderTarget(prevTarget);
  renderer.toneMapping = prevTone;
  renderer.toneMappingExposure = prevExp;
  renderer.setClearColor(prevClearCol, prevClearAlpha);
  rt.dispose();

  return thumbs;
}
