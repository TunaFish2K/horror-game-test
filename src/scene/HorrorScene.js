import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export const ZONES = [
  {
    id: 0,
    name: '01 // 废弃入口玄关（近墙反光致盲测试）',
    spawn: new THREE.Vector3(0.35, 1.42, 1.55),
    yaw: 0.14,
    pitch: -0.02,
    fogFactor: 0.35,
    outdoorFactor: 0.0,
  },
  {
    id: 1,
    name: '02 // 积水反光长廊（菲涅尔高光与体积光）',
    spawn: new THREE.Vector3(0.15, 1.42, -5.8),
    yaw: 0.03,
    pitch: -0.04,
    fogFactor: 0.6,
    outdoorFactor: 0.12,
  },
  {
    id: 2,
    name: '03 // 死黑储藏室（无月光 · 仅手电与反弹GI）',
    spawn: new THREE.Vector3(-4.2, 1.42, -9.8),
    yaw: Math.PI * 0.48,
    pitch: -0.03,
    fogFactor: 0.4,
    outdoorFactor: 0.0,
  },
  {
    id: 3,
    name: '04 // 迷雾月光庭院（暗适应轮廓与雾气远光效应）',
    spawn: new THREE.Vector3(0.0, 1.42, -22.2),
    yaw: 0.0,
    pitch: 0.02,
    fogFactor: 1.35,
    outdoorFactor: 1.0,
  },
];

export class HorrorScene {
  constructor(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x010204);
    this.scene.fog = new THREE.FogExp2(0x030508, 0.042);

    this.colliders = [];      // { minX, maxX, minZ, maxZ }
    this.raycastTargets = []; // Meshes for flashlight bounce GI & volumetric clipping
    this.puddleMeshes = [];
    this.mistSprites = [];
    this.dustParticles = null;
    this.emergencyLight = null;
    this.emergencyBulbMat = null;
    this.workLight = null;
    this.workBulbMat = null;
    this.floodLight = null;
    this.floodBulbMat = null;
    this.sceneLightSources = []; // Tracked for physical eye adaptation & occluded lens glare!
    this.enableSceneLights = true;
    this.moonLight = null;
    this.hemiLight = null;
    this.lightningLight = null;
    this.lightningFlash = 0;

    this.baseFogDensity = 0.042;
    this.fogMultiplier = 1.0;
    this.moonMultiplier = 1.0;

    this.textureLoader = new THREE.TextureLoader();
    this.gltfLoader = new GLTFLoader();
    this.materials = {};
    this.models = {};
  }

  async load(onProgress) {
    const texSpecs = [
      { key: 'plaster', dir: '/assets/textures/damaged_plaster', repeat: [2, 1.4], rough: 0.92 },
      { key: 'concrete', dir: '/assets/textures/chipped_concrete', repeat: [1.5, 1.5], rough: 0.88 },
      { key: 'asphalt', dir: '/assets/textures/asphalt_02', repeat: [4, 4], rough: 0.78 },
      { key: 'rust', dir: '/assets/textures/rusty_corrugated_iron', repeat: [2, 2], rough: 0.65, metal: 0.72 },
      { key: 'brick', dir: '/assets/textures/brick_moss_001', repeat: [4, 2], rough: 0.9 },
    ];

    const modelSpecs = [
      { key: 'wheelchair', url: '/assets/models/wheelchair_01/wheelchair_01_1k.gltf' },
      { key: 'barrel', url: '/assets/models/Barrel_01/Barrel_01_1k.gltf' },
      { key: 'caged_light', url: '/assets/models/caged_hanging_light/caged_hanging_light_1k.gltf' },
      { key: 'shelf', url: '/assets/models/Shelf_01/Shelf_01_1k.gltf' },
      { key: 'crate', url: '/assets/models/old_military_crate/old_military_crate_1k.gltf' },
      { key: 'chair', url: '/assets/models/SchoolChair_01/SchoolChair_01_1k.gltf' },
      { key: 'trashbag', url: '/assets/models/trashbag/trashbag_1k.gltf' },
      { key: 'trashcan', url: '/assets/models/metal_trash_can/metal_trash_can_1k.gltf' },
      { key: 'medbox', url: '/assets/models/medical_box/medical_box_1k.gltf' },
      { key: 'cardboard', url: '/assets/models/cardboard_box_01/cardboard_box_01_1k.gltf' },
    ];

    const total = texSpecs.length + modelSpecs.length;
    let done = 0;
    const tick = (label) => {
      done++;
      if (onProgress) onProgress(done / total, label);
    };

    // Load PBR textures
    await Promise.all(
      texSpecs.map(async (spec) => {
        const [map, normalMap, roughnessMap] = await Promise.all([
          this._loadTex(`${spec.dir}/diffuse.jpg`, true, spec.repeat),
          this._loadTex(`${spec.dir}/nor_gl.jpg`, false, spec.repeat),
          this._loadTex(`${spec.dir}/rough.jpg`, false, spec.repeat),
        ]);
        this.materials[spec.key] = new THREE.MeshStandardMaterial({
          map,
          normalMap,
          normalScale: new THREE.Vector2(1.15, 1.15),
          roughnessMap,
          roughness: spec.rough,
          metalness: spec.metal || 0.04,
          envMapIntensity: 0.25,
        });
        tick(`已加载材质: ${spec.key}`);
      })
    );

    // Load GLTF models
    await Promise.all(
      modelSpecs.map(async (spec) => {
        try {
          const gltf = await this.gltfLoader.loadAsync(spec.url);
          gltf.scene.traverse((child) => {
            if (child.isMesh) {
              child.castShadow = true;
              child.receiveShadow = true;
              if (child.material) {
                child.material.envMapIntensity = 0.25;
              }
            }
          });
          this.models[spec.key] = gltf.scene;
        } catch (err) {
          console.warn('Model load failed:', spec.key, err);
        }
        tick(`已加载模型: ${spec.key}`);
      })
    );

    this._setupEnvironmentAndSky();
    this._setupAmbientAndMoonLights();
    this._buildArchitecture();
    this._buildPuddles();
    this._placeProps();
    this._buildEerieSilhouettes();
    this._buildAtmosphereParticles();
  }

  _loadTex(url, isColor, repeat) {
    return new Promise((resolve) => {
      this.textureLoader.load(
        url,
        (tex) => {
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
          tex.repeat.set(repeat[0], repeat[1]);
          tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
          if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
          resolve(tex);
        },
        undefined,
        () => resolve(null)
      );
    });
  }

  _cloneMat(key, rx, ry, extra = {}) {
    const base = this.materials[key];
    const mat = base.clone();
    if (base.map) {
      mat.map = base.map.clone();
      mat.map.repeat.set(rx, ry);
      mat.map.needsUpdate = true;
    }
    if (base.normalMap) {
      mat.normalMap = base.normalMap.clone();
      mat.normalMap.repeat.set(rx, ry);
      mat.normalMap.needsUpdate = true;
    }
    if (base.roughnessMap) {
      mat.roughnessMap = base.roughnessMap.clone();
      mat.roughnessMap.repeat.set(rx, ry);
      mat.roughnessMap.needsUpdate = true;
    }
    Object.assign(mat, extra);
    return mat;
  }

  _setupEnvironmentAndSky() {
    // Subtle dark overcast night sky dome for the open courtyard + subtle PMREM for puddle Fresnel reflections
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 512;
    skyCanvas.height = 256;
    const ctx = skyCanvas.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, '#050811');
    grad.addColorStop(0.45, '#09101d');
    grad.addColorStop(0.65, '#060a12');
    grad.addColorStop(1.0, '#010203');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 256);

    // Subtle overcast cloud wisps
    for (let i = 0; i < 60; i++) {
      const x = Math.random() * 512;
      const y = Math.random() * 140;
      const r = 18 + Math.random() * 55;
      const g = ctx.createRadialGradient(x, y, 2, x, y, r);
      g.addColorStop(0, 'rgba(30, 44, 68, 0.14)');
      g.addColorStop(1, 'rgba(5, 8, 14, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }

    // Pale moon halo behind clouds (positioned toward courtyard far sky -Z)
    const mx = 260, my = 66;
    const mg = ctx.createRadialGradient(mx, my, 2, mx, my, 72);
    mg.addColorStop(0.0, 'rgba(200, 222, 255, 0.55)');
    mg.addColorStop(0.18, 'rgba(130, 165, 215, 0.22)');
    mg.addColorStop(0.55, 'rgba(55, 80, 120, 0.07)');
    mg.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = mg;
    ctx.fillRect(0, 0, 512, 256);

    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    skyTex.mapping = THREE.EquirectangularReflectionMapping;

    // Sky dome mesh
    const skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(95, 32, 16),
      new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false })
    );
    this.scene.add(skyDome);

    // PMREM for realistic specular puddle reflection
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envRT = pmrem.fromEquirectangular(skyTex);
    this.scene.environment = envRT.texture;
    this.scene.environmentIntensity = 0.22;
    pmrem.dispose();
  }

  _setupAmbientAndMoonLights() {
    // True night moonlight: physically very dim (~0.26) so flashlight (~105.0) completely overpowers it (~400:1),
    // but once dark-adapted (EV ~ -2.2), silhouettes and wet puddles emerge clearly!
    this.moonLight = new THREE.DirectionalLight(0x94bcf0, 0.26);
    this.moonLight.position.set(12, 36, -42);
    this.moonLight.target.position.set(0, 0, -29);
    this.moonLight.castShadow = true;
    this.moonLight.shadow.mapSize.set(2048, 2048);
    this.moonLight.shadow.camera.near = 5;
    this.moonLight.shadow.camera.far = 85;
    const d = 24;
    this.moonLight.shadow.camera.left = -d;
    this.moonLight.shadow.camera.right = d;
    this.moonLight.shadow.camera.top = d;
    this.moonLight.shadow.camera.bottom = -d;
    this.moonLight.shadow.bias = -0.0005;
    this.moonLight.shadow.normalBias = 0.03;
    this.scene.add(this.moonLight, this.moonLight.target);

    // Extremely faint sky/ground bounce (modulated down to ~0 indoors!)
    this.hemiLight = new THREE.HemisphereLight(0x20324d, 0x050608, 0.045);
    this.scene.add(this.hemiLight);

    // Distant thunderstorm lightning light (triggered with E)
    this.lightningLight = new THREE.DirectionalLight(0xd2e6ff, 0.0);
    this.lightningLight.position.set(-14, 34, -52);
    this.lightningLight.target.position.set(0, 0, -24);
    this.scene.add(this.lightningLight, this.lightningLight.target);

    // 1. Dying red/amber emergency indicator lamp deep in the wet corridor (z = -16.8)
    this.emergencyLight = new THREE.PointLight(0xff3416, 2.2, 13, 2);
    this.emergencyLight.position.set(2.38, 2.75, -16.8);
    this.emergencyLight.castShadow = true;
    this.emergencyLight.shadow.mapSize.set(512, 512);
    this.emergencyLight.shadow.bias = -0.001;
    this.scene.add(this.emergencyLight);

    this.emergencyBulbMat = new THREE.MeshStandardMaterial({
      color: 0x330804,
      emissive: 0xff2c12,
      emissiveIntensity: 14.0,
      roughness: 0.15,
    });
    const emHousing = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.24, 0.16),
      new THREE.MeshStandardMaterial({ color: 0x1a1c1f, roughness: 0.7, metalness: 0.8 })
    );
    emHousing.position.set(2.68, 2.78, -16.8);
    const emBulb = new THREE.Mesh(new THREE.SphereGeometry(0.075, 12, 10), this.emergencyBulbMat);
    emBulb.position.set(2.55, 2.75, -16.8);
    this.scene.add(emHousing, emBulb);

    // 2. Flickering caged industrial ceiling worklight in Zone 2 Corridor (right near storage doorway!)
    // Creates dramatic bright-vs-dark eye adaptation contrast right outside the pitch-black storage room!
    this.workLight = new THREE.PointLight(0xffd699, 13.5, 15, 2);
    this.workLight.position.set(0.0, 2.74, -7.2);
    this.workLight.castShadow = true;
    this.workLight.shadow.mapSize.set(1024, 1024);
    this.workLight.shadow.bias = -0.0008;
    this.workLight.shadow.normalBias = 0.025;
    this.scene.add(this.workLight);

    this.workBulbMat = new THREE.MeshStandardMaterial({
      color: 0xfff0d4,
      emissive: 0xffcf88,
      emissiveIntensity: 26.0,
      roughness: 0.1,
    });
    const workBulb = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.72, 10), this.workBulbMat);
    workBulb.rotation.z = Math.PI / 2;
    workBulb.position.set(0.0, 2.74, -7.2);
    this.scene.add(workBulb);

    // 3. Blinding Industrial Security Floodlight on the Courtyard Watchtower (aimed across the courtyard!)
    // Staring into this floodlight dazzles your eyes & bodycam lens, plunging surrounding shadows into pitch black!
    this.floodLight = new THREE.SpotLight(0xdcebff, 155.0, 38, 0.62, 0.58, 2.0);
    this.floodLight.position.set(-5.35, 3.85, -35.15);
    this.floodLight.target.position.set(0.8, 0.8, -23.5);
    this.floodLight.castShadow = true;
    this.floodLight.shadow.mapSize.set(1024, 1024);
    this.floodLight.shadow.bias = -0.0005;
    this.floodLight.shadow.normalBias = 0.03;
    this.scene.add(this.floodLight, this.floodLight.target);

    const floodHousing = new THREE.Mesh(
      new THREE.BoxGeometry(0.46, 0.30, 0.24),
      new THREE.MeshStandardMaterial({ color: 0x1b1f24, roughness: 0.6, metalness: 0.75 })
    );
    floodHousing.position.set(-5.42, 3.88, -35.25);
    floodHousing.lookAt(0.8, 0.8, -23.5);
    this.floodBulbMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xd8ecff,
      emissiveIntensity: 42.0,
      roughness: 0.05,
    });
    const floodFace = new THREE.Mesh(new THREE.PlaneGeometry(0.38, 0.22), this.floodBulbMat);
    floodFace.position.set(-5.32, 3.84, -35.10);
    floodFace.lookAt(0.8, 0.8, -23.5);
    this.scene.add(floodHousing, floodFace);

    // Register all environmental light sources for real occluded eye-adaptation & optical lens glare!
    const floodDir = new THREE.Vector3(0.8, 0.8, -23.5).sub(this.floodLight.position).normalize();
    this.sceneLightSources = [
      {
        id: 'emergency',
        position: new THREE.Vector3(2.55, 2.75, -16.8),
        color: new THREE.Color(1.0, 0.20, 0.08),
        glarePower: 14.0,
        evWeight: 1.6,
        spotDir: null,
        spotCos: -1,
        currentStrength: 1.0,
      },
      {
        id: 'worklight',
        position: new THREE.Vector3(0.0, 2.74, -7.2),
        color: new THREE.Color(1.0, 0.80, 0.52),
        glarePower: 38.0,
        evWeight: 2.8,
        spotDir: null,
        spotCos: -1,
        currentStrength: 1.0,
      },
      {
        id: 'floodlight',
        position: new THREE.Vector3(-5.30, 3.84, -35.08),
        color: new THREE.Color(0.82, 0.92, 1.0),
        glarePower: 220.0,
        evWeight: 4.5,
        spotDir: floodDir,
        spotCos: 0.45, // Blinding when you stand inside its beam cone!
        currentStrength: 1.0,
      },
    ];
  }

  _addBox(w, h, d, x, y, z, material, collide = true, castShadow = true) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    this.raycastTargets.push(mesh);
    if (collide) {
      this.colliders.push({
        minX: x - w / 2,
        maxX: x + w / 2,
        minZ: z - d / 2,
        maxZ: z + d / 2,
      });
    }
    return mesh;
  }

  _buildArchitecture() {
    const H = 3.6;
    const plasterMat = this._cloneMat('plaster', 2.4, 1.3);
    const plasterLong = this._cloneMat('plaster', 5.5, 1.3);
    const plasterBaffle = this._cloneMat('plaster', 1.4, 1.3, { color: new THREE.Color(0xc8c6be) }); // Pale plaster for strong close bounce glare!
    const concreteMat = this._cloneMat('concrete', 1.2, 1.5);
    const ceilMat = this._cloneMat('rust', 3.5, 6.0, { roughness: 0.78, metalness: 0.55 });
    const floorIndoor = this._cloneMat('asphalt', 4.5, 10.0, { roughness: 0.62 });
    const floorStorage = this._cloneMat('concrete', 3.2, 4.0, { roughness: 0.85 });
    const floorCourtyard = this._cloneMat('asphalt', 11, 9, { roughness: 0.58 });
    const brickLong = this._cloneMat('brick', 8, 2.2);
    const brickSide = this._cloneMat('brick', 6, 2.2);

    // ===== FLOORS =====
    // Entry + Main Corridor floor: x [-3, 3], z [3, -20.5]
    this._addBox(6.2, 0.2, 23.6, 0, -0.1, -8.8, floorIndoor, false, false);
    // Storage Room floor: x [-10.2, -2.8], z [-5.2, -14.8]
    this._addBox(7.4, 0.2, 9.6, -6.5, -0.1, -10.0, floorStorage, false, false);
    // Courtyard floor: x [-14.5, 14.5], z [-20.5, -42.5]
    this._addBox(29, 0.2, 22, 0, -0.1, -31.5, floorCourtyard, false, false);

    // ===== CEILINGS (Indoor only — Courtyard is open to night sky!) =====
    this._addBox(6.4, 0.25, 23.8, 0, H + 0.12, -8.8, ceilMat, false, true);
    this._addBox(7.6, 0.25, 9.8, -6.5, H + 0.12, -10.0, ceilMat, false, true);

    // ===== ZONE 1: ENTRY HALLWAY (z: 2.8 -> -4.5, x: -2.8 -> 2.8) =====
    // Back wall behind spawn
    this._addBox(6.0, H, 0.35, 0, H / 2, 2.8, plasterMat);
    // Right wall from z=2.8 to z=-20.5 (continuous corridor right wall)
    this._addBox(0.35, H, 23.5, 2.8, H / 2, -8.85, plasterLong);
    // Left wall segment 1: z=2.8 to z=-8.6 (stops before storage doorway)
    this._addBox(0.35, H, 11.4, -2.8, H / 2, -2.9, this._cloneMat('plaster', 3.6, 1.3));
    // Left wall segment 2: z=-11.4 to z=-20.5 (after storage doorway)
    this._addBox(0.35, H, 9.2, -2.8, H / 2, -16.0, this._cloneMat('plaster', 3.0, 1.3));
    // Doorway lintel into storage room (z=-8.6 to -11.4)
    this._addBox(0.4, 1.0, 2.9, -2.8, H - 0.5, -10.0, concreteMat, false);

    // CLOSE-WALL GLARE BAFFLE RIGHT AHEAD OF SPAWN!
    // Sits at z = -0.75, covering x = [-2.6, 0.55], leaving walk gap x = [0.55, 2.65]
    // Player spawns at z = 1.55 -> ~2.3m directly facing this pale peeling plaster wall!
    this._addBox(3.15, H, 0.28, -1.02, H / 2, -0.75, plasterBaffle);

    // Painted warning stencil sign squarely centered on the baffle wall ("SECTOR 04 / QUARANTINE")
    this._addWallDecal(-0.72, 1.54, -0.59, 1.55, 0.68, 'SECTOR 04 // QUARANTINE', 'DO NOT ENTER WITHOUT ILLUMINATION');

    // Second partial choke arch between Entry & Corridor (z = -4.5)
    this._addBox(1.4, H, 0.35, -2.0, H / 2, -4.5, concreteMat);
    this._addBox(1.4, H, 0.35, 2.0, H / 2, -4.5, concreteMat);
    this._addBox(2.8, 0.85, 0.38, 0, H - 0.42, -4.5, concreteMat, false);

    // ===== ZONE 2: CORRIDOR PILLARS & OVERHEAD BEAMS =====
    const pillarZs = [-6.8, -10.0, -13.6, -17.2];
    for (const pz of pillarZs) {
      // Right pillars
      this._addBox(0.45, H, 0.45, 2.45, H / 2, pz, concreteMat);
      // Left pillars (skip doorway z=-10.0)
      if (Math.abs(pz + 10.0) > 1.0) {
        this._addBox(0.45, H, 0.45, -2.45, H / 2, pz, concreteMat);
      }
      // Overhead concrete ceiling ribs
      this._addBox(5.6, 0.32, 0.36, 0, H - 0.16, pz, concreteMat, false);
    }

    // Industrial ceiling pipes running down the corridor
    const pipeMat = new THREE.MeshStandardMaterial({ color: 0x2b3036, roughness: 0.45, metalness: 0.82 });
    for (const px of [-1.85, -1.55, 1.75]) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 21.5, 10), pipeMat);
      pipe.rotation.x = Math.PI / 2;
      pipe.position.set(px, H - 0.38, -9.8);
      pipe.castShadow = true;
      pipe.receiveShadow = true;
      this.scene.add(pipe);
    }

    // Exit Wall to Courtyard (z = -20.5) with wide loading bay doorway (x: -2.0 to 2.0)
    this._addBox(1.1, H, 0.4, -2.4, H / 2, -20.5, concreteMat);
    this._addBox(1.1, H, 0.4, 2.4, H / 2, -20.5, concreteMat);
    this._addBox(5.8, 0.8, 0.45, 0, H - 0.4, -20.5, concreteMat, false);
    // Partially lowered rusty roll-up shutter above exit doorway
    this._addBox(4.1, 0.55, 0.12, 0, H - 0.95, -20.5, this._cloneMat('rust', 2.0, 0.6), false);

    // ===== ZONE 3: PITCH-BLACK STORAGE ROOM (x: -10.0 -> -2.8, z: -5.4 -> -14.6) =====
    this._addBox(7.4, H, 0.35, -6.4, H / 2, -5.4, this._cloneMat('plaster', 3.2, 1.3));
    this._addBox(7.4, H, 0.35, -6.4, H / 2, -14.6, this._cloneMat('plaster', 3.2, 1.3));
    this._addBox(0.35, H, 9.4, -10.0, H / 2, -10.0, this._cloneMat('concrete', 3.6, 1.3));
    // Central structural column inside storage room (great for casting shadows & bounce)
    this._addBox(0.55, H, 0.55, -6.4, H / 2, -9.8, concreteMat);

    // ===== ZONE 4: OPEN FOGGY MOONLIGHT COURTYARD (x: -14 -> 14, z: -20.5 -> -42) =====
    const CH = 5.4;
    // South courtyard wings (connecting to corridor exit wall at z = -20.5)
    this._addBox(11.4, CH, 0.45, -8.5, CH / 2, -20.5, brickSide);
    this._addBox(11.4, CH, 0.45, 8.5, CH / 2, -20.5, brickSide);
    // West, East, North perimeter walls
    this._addBox(0.45, CH, 22.0, -14.0, CH / 2, -31.5, brickLong);
    this._addBox(0.45, CH, 22.0, 14.0, CH / 2, -31.5, brickLong);
    this._addBox(28.5, CH, 0.45, 0, CH / 2, -42.2, brickLong);

    // Loading bay canopy overhang right outside the exit (z: -20.5 -> -24.5)
    this._addBox(8.6, 0.22, 4.2, 0, 3.65, -22.6, this._cloneMat('rust', 3, 1.5), false, true);
    this._addBox(0.28, 3.65, 0.28, -3.9, 1.82, -24.5, concreteMat);
    this._addBox(0.28, 3.65, 0.28, 3.9, 1.82, -24.5, concreteMat);

    // Distant dilapidated concrete shelter / watchtower silhouette in the courtyard (great dark-adaptation landmark!)
    this._addBox(4.8, 4.2, 0.35, -7.8, 2.1, -35.5, concreteMat);
    this._addBox(0.35, 4.2, 4.6, -10.0, 2.1, -37.6, concreteMat);
    this._addBox(5.2, 0.3, 5.0, -7.8, 4.25, -37.6, this._cloneMat('rust', 2, 2), false);

    // Low concrete roadblocks / Jersey barriers in courtyard
    this._addBox(2.2, 0.85, 0.55, 4.2, 0.42, -28.0, concreteMat);
    this._addBox(2.2, 0.85, 0.55, -3.6, 0.42, -31.8, concreteMat);
    this._addBox(2.2, 0.85, 0.55, 1.8, 0.42, -35.4, concreteMat);
  }

  _addWallDecal(x, y, z, w, h, title, sub) {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 512, 256);

    // Grungy yellow/black industrial stencil sign
    ctx.fillStyle = 'rgba(22, 20, 18, 0.72)';
    ctx.fillRect(16, 20, 480, 216);
    ctx.strokeStyle = 'rgba(185, 138, 34, 0.75)';
    ctx.lineWidth = 8;
    ctx.strokeRect(24, 28, 464, 200);

    ctx.fillStyle = 'rgba(210, 165, 50, 0.85)';
    ctx.font = 'bold 34px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(title, 256, 112);

    ctx.fillStyle = 'rgba(205, 200, 190, 0.78)';
    ctx.font = 'bold 18px monospace';
    ctx.fillText(sub, 256, 166);

    // Grime splatters
    for (let i = 0; i < 45; i++) {
      ctx.fillStyle = `rgba(18, 16, 14, ${0.15 + Math.random() * 0.45})`;
      ctx.beginPath();
      ctx.arc(Math.random() * 512, Math.random() * 256, 3 + Math.random() * 14, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshStandardMaterial({
        map: tex,
        transparent: true,
        roughness: 0.88,
        metalness: 0.05,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    mesh.position.set(x, y, z);
    mesh.receiveShadow = true;
    this.scene.add(mesh);
  }

  _buildPuddles() {
    // Organic irregular puddle alpha mask generated on Canvas
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 256, 256);

    const drawBlob = (cx, cy, rx, ry, alpha) => {
      const g = ctx.createRadialGradient(cx, cy, Math.min(rx, ry) * 0.25, cx, cy, Math.max(rx, ry));
      g.addColorStop(0, `rgba(255,255,255,${alpha})`);
      g.addColorStop(0.68, `rgba(255,255,255,${alpha * 0.85})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(rx / Math.max(rx, ry), ry / Math.max(rx, ry));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(rx, ry), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    drawBlob(128, 128, 95, 72, 1.0);
    drawBlob(85, 108, 52, 46, 0.9);
    drawBlob(168, 142, 58, 42, 0.9);
    drawBlob(122, 170, 48, 32, 0.85);

    const alphaMap = new THREE.CanvasTexture(c);
    // High-gloss dark water film: ultra-low roughness catches razor-sharp Fresnel reflections of moonlight & flashlight!
    const puddleMat = new THREE.MeshStandardMaterial({
      color: 0x06090e,
      roughness: 0.022,
      metalness: 0.24,
      alphaMap,
      transparent: true,
      opacity: 0.88,
      envMapIntensity: 3.8,
      normalMap: this.materials.asphalt.normalMap,
      normalScale: new THREE.Vector2(0.04, 0.04),
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });

    const puddlePlacements = [
      // Corridor puddles (catch flashlight + dying red emergency light)
      { x: -0.35, z: -7.8, sx: 2.6, sz: 3.4, rot: 0.2 },
      { x: 0.65, z: -13.2, sx: 2.8, sz: 4.2, rot: -0.3 },
      { x: 0.3, z: -17.4, sx: 3.1, sz: 3.6, rot: 0.15 },
      // Courtyard puddles (catch pale moonlight sky!)
      { x: -0.6, z: -25.8, sx: 5.5, sz: 4.2, rot: 0.4 },
      { x: 3.8, z: -31.2, sx: 6.2, sz: 4.8, rot: -0.5 },
      { x: -4.2, z: -34.5, sx: 5.8, sz: 5.2, rot: 0.8 },
      { x: 0.5, z: -38.0, sx: 7.0, sz: 4.6, rot: 0.1 },
    ];

    for (const p of puddlePlacements) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(p.sx, p.sz), puddleMat);
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = p.rot;
      m.position.set(p.x, 0.008, p.z);
      m.receiveShadow = true;
      this.scene.add(m);
      this.puddleMeshes.push(m);
    }
  }

  _placeModel(key, x, y, z, rotY = 0, scale = 1, collideRadius = 0) {
    const src = this.models[key];
    if (!src) return null;
    const obj = src.clone(true);
    obj.position.set(x, y, z);
    obj.rotation.y = rotY;
    obj.scale.setScalar(scale);
    obj.traverse((c) => {
      if (c.isMesh) {
        c.castShadow = true;
        c.receiveShadow = true;
        this.raycastTargets.push(c);
      }
    });
    this.scene.add(obj);
    if (collideRadius > 0) {
      this.colliders.push({
        minX: x - collideRadius,
        maxX: x + collideRadius,
        minZ: z - collideRadius,
        maxZ: z + collideRadius,
      });
    }
    return obj;
  }

  _placeProps() {
    // Zone 1: Entry Hallway
    this._placeModel('crate', -1.85, 0, 1.5, 0.25, 1.0, 0.45);
    this._placeModel('medbox', -1.85, 0.52, 1.5, -0.35, 1.15, 0);
    this._placeModel('chair', 1.95, 0, 0.2, -2.3, 1.1, 0.35);
    this._placeModel('trashbag', 2.1, 0, 2.0, 0.8, 1.1, 0);
    this._placeModel('caged_light', 0.4, 3.35, 0.5, 0, 1.2, 0);

    // Zone 2: Wet Corridor
    this._placeModel('caged_light', 0.0, 3.38, -7.2, 0, 1.2, 0);
    this._placeModel('caged_light', 0.0, 3.38, -14.2, 0, 1.2, 0);
    // Iconic abandoned wheelchair in the dark corridor!
    this._placeModel('wheelchair', -0.75, 0, -12.6, 0.65, 1.15, 0.48);
    this._placeModel('barrel', 2.05, 0, -8.2, 0.4, 1.05, 0.38);
    this._placeModel('barrel', 1.85, 0, -9.05, 1.9, 1.05, 0.38);
    this._placeModel('trashcan', -2.15, 0, -6.2, 0.3, 1.1, 0.3);
    this._placeModel('cardboard', 1.95, 0, -14.8, 0.35, 1.25, 0.38);
    this._placeModel('trashbag', -2.1, 0, -16.4, 1.1, 1.15, 0);
    this._placeModel('chair', -2.0, 0, -18.5, 1.15, 1.1, 0.32);

    // Zone 3: Pitch-Black Storage Room
    this._placeModel('shelf', -9.2, 0, -7.2, Math.PI / 2, 1.15, 0.55);
    this._placeModel('shelf', -9.2, 0, -10.2, Math.PI / 2, 1.15, 0.55);
    this._placeModel('shelf', -4.8, 0, -13.9, 0, 1.15, 0.55);
    this._placeModel('crate', -7.2, 0, -6.4, 0.12, 1.05, 0.45);
    this._placeModel('crate', -6.1, 0, -6.5, -0.25, 1.0, 0.45);
    this._placeModel('medbox', -7.1, 0.54, -6.4, 0.6, 1.1, 0);
    this._placeModel('barrel', -8.8, 0, -13.2, 0.2, 1.05, 0.38);
    this._placeModel('barrel', -7.9, 0, -13.6, 1.2, 1.05, 0.38);
    this._placeModel('cardboard', -5.4, 0, -11.5, 0.5, 1.3, 0.38);
    this._placeModel('chair', -6.8, 0, -11.4, -0.8, 1.1, 0.32);
    this._placeModel('caged_light', -6.4, 3.35, -8.0, 0, 1.2, 0);

    // Zone 4: Foggy Moonlight Courtyard
    this._placeModel('barrel', -4.6, 0, -24.8, 0.5, 1.1, 0.4);
    this._placeModel('barrel', -5.4, 0, -25.4, 2.1, 1.1, 0.4);
    this._placeModel('barrel', 5.2, 0, -26.5, 0.9, 1.1, 0.4);
    this._placeModel('crate', 4.6, 0, -25.2, -0.3, 1.15, 0.5);
    this._placeModel('crate', -6.8, 0, -30.5, 0.4, 1.15, 0.5);
    this._placeModel('trashcan', 3.4, 0, -23.5, 0.2, 1.15, 0.32);
    this._placeModel('trashbag', 2.8, 0, -23.2, 1.4, 1.2, 0);
    this._placeModel('wheelchair', -2.8, 0, -35.8, -0.5, 1.15, 0.48);
    this._placeModel('chair', 6.5, 0, -33.0, -1.2, 1.15, 0.35);
    this._placeModel('cardboard', -5.6, 0, -36.5, 0.8, 1.35, 0.4);
  }

  _buildEerieSilhouettes() {
    // Two subtle, creepy dark silhouettes (coat-rack/mannequin-like figures) with tiny glossy eye-glints
    // One tucked in the dark corner of the Storage Room, one standing far out in the foggy Moonlight Courtyard!
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x090a0d,
      roughness: 0.88,
      metalness: 0.05,
    });
    const eyeGlintMat = new THREE.MeshStandardMaterial({
      color: 0x1a1e24,
      roughness: 0.02,
      metalness: 0.95,
      emissive: 0x222a34,
      emissiveIntensity: 0.25,
    });

    const createFigure = (x, z, rotY) => {
      const g = new THREE.Group();
      // Torso / coat
      const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.28, 1.22, 12), darkMat);
      torso.position.y = 0.86;
      torso.castShadow = true;
      g.add(torso);
      // Shoulders
      const shoulders = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.16, 0.22), darkMat);
      shoulders.position.y = 1.42;
      shoulders.castShadow = true;
      g.add(shoulders);
      // Head
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 12), darkMat);
      head.scale.set(0.88, 1.12, 0.94);
      head.position.set(0, 1.66, 0.01);
      head.castShadow = true;
      g.add(head);
      // Subtle specular eye-beads (only catch flashlight reflection!)
      for (const ex of [-0.042, 0.042]) {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.013, 8, 8), eyeGlintMat);
        eye.position.set(ex, 1.67, 0.115);
        g.add(eye);
      }
      g.position.set(x, 0, z);
      g.rotation.y = rotY;
      this.scene.add(g);
      return g;
    };

    // Figure 1: Far dark corner of Storage Room (facing doorway)
    this.storageFigure = createFigure(-9.15, -13.65, 0.72);
    // Figure 2: Far in the foggy Moonlight Courtyard (emerges ONLY when dark-adapted or lightning flashes!)
    this.courtyardFigure = createFigure(1.4, -39.2, 0.08);
  }

  _buildAtmosphereParticles() {
    // 1. Floating dust motes across indoor + courtyard (glint when caught inside flashlight beam!)
    const count = 900;
    const positions = new Float32Array(count * 3);
    const speeds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const inStorage = i < 180;
      const inCourtyard = i >= 520;
      if (inStorage) {
        positions[i * 3] = -9.6 + Math.random() * 6.6;
        positions[i * 3 + 1] = 0.2 + Math.random() * 3.0;
        positions[i * 3 + 2] = -14.2 + Math.random() * 8.4;
      } else if (inCourtyard) {
        positions[i * 3] = -12 + Math.random() * 24;
        positions[i * 3 + 1] = 0.2 + Math.random() * 4.2;
        positions[i * 3 + 2] = -40 + Math.random() * 19;
      } else {
        positions[i * 3] = -2.5 + Math.random() * 5.0;
        positions[i * 3 + 1] = 0.2 + Math.random() * 3.2;
        positions[i * 3 + 2] = -20.0 + Math.random() * 22.0;
      }
      speeds[i] = 0.2 + Math.random() * 0.8;
    }

    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    dustGeo.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));

    // Lit-only dust motes shader: 100% invisible in pitch dark, ONLY sparkle when hit by flashlight cone!
    this.dustMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uFlashPos: { value: new THREE.Vector3() },
        uFlashDir: { value: new THREE.Vector3(0, 0, -1) },
        uFlashPower: { value: 0.0 },
        uMoonFactor: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        attribute float aSpeed;
        uniform vec3 uFlashPos;
        uniform vec3 uFlashDir;
        uniform float uFlashPower;
        uniform float uMoonFactor;
        varying float vAlpha;

        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vec4 mvPos = viewMatrix * worldPos;
          gl_Position = projectionMatrix * mvPos;

          // Physical spotlight cone illumination for each dust speck (strictly culled off-screen when unlit!)
          vec3 toP = worldPos.xyz - uFlashPos;
          float dist = length(toP);
          vec3 dirP = toP / max(dist, 0.001);
          float cone = smoothstep(0.84, 0.98, dot(dirP, normalize(uFlashDir)));
          float atten = 1.0 / (1.0 + dist * dist * 0.35);
          float nearClip = smoothstep(0.85, 2.0, dist);

          float flashLit = cone * atten * nearClip * uFlashPower * 0.32;
          float moonLit = uMoonFactor * 0.008 * smoothstep(2.5, 12.0, dist);
          vAlpha = clamp(flashLit + moonLit, 0.0, 0.38);

          if (vAlpha < 0.008 || mvPos.z > -0.6) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            gl_PointSize = 0.0;
            return;
          }

          float pxSize = (12.0 + aSpeed * 8.0) / max(1.0, -mvPos.z);
          gl_PointSize = clamp(pxSize, 1.0, 3.8);
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        void main() {
          if (vAlpha < 0.008) discard;
          vec2 d = gl_PointCoord - 0.5;
          float r2 = dot(d, d);
          if (r2 > 0.25) discard;
          float soft = exp(-r2 * 16.0);
          gl_FragColor = vec4(vec3(0.82, 0.88, 0.95) * soft * vAlpha, soft * vAlpha);
        }
      `,
    });

    this.dustParticles = new THREE.Points(dustGeo, this.dustMat);
    this.scene.add(this.dustParticles);

    // 2. Low-lying Courtyard Volumetric Fog Billboards (drifting ground mist)
    const fc = document.createElement('canvas');
    fc.width = 256;
    fc.height = 256;
    const fctx = fc.getContext('2d');
    const fg = fctx.createRadialGradient(128, 128, 10, 128, 128, 124);
    fg.addColorStop(0, 'rgba(130, 155, 190, 0.26)');
    fg.addColorStop(0.45, 'rgba(95, 118, 150, 0.14)');
    fg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    fctx.fillStyle = fg;
    fctx.fillRect(0, 0, 256, 256);
    const fogTex = new THREE.CanvasTexture(fc);

    const mistMat = new THREE.MeshLambertMaterial({
      map: fogTex,
      color: 0x182230,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    for (let i = 0; i < 24; i++) {
      const s = 5.5 + Math.random() * 5.0;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(s, s * 0.55), mistMat);
      m.position.set(
        -10 + Math.random() * 20,
        0.75 + Math.random() * 1.1,
        -22.5 - Math.random() * 17.5
      );
      m.userData = {
        baseX: m.position.x,
        phase: Math.random() * Math.PI * 2,
        speed: 0.08 + Math.random() * 0.12,
      };
      this.scene.add(m);
      this.mistSprites.push(m);
    }
  }

  triggerLightning() {
    this.lightningFlash = 1.0;
  }

  getZoneForPosition(pos) {
    if (pos.z < -20.5) return ZONES[3];
    if (pos.x < -2.9) return ZONES[2];
    if (pos.z < -4.4) return ZONES[1];
    return ZONES[0];
  }

  update(dt, elapsed, playerPos, camera, flashlight = null) {
    const zone = this.getZoneForPosition(playerPos);

    // Dynamically attenuate ambient/environment light indoors so the sealed Storage Room is truly PITCH BLACK!
    const targetOutdoor = zone.outdoorFactor;
    const moonIntensity = (0.26 * this.moonMultiplier) * (0.25 + 0.75 * targetOutdoor);
    this.moonLight.intensity = moonIntensity;

    // Indoor sealed rooms get almost zero hemisphere fill; courtyard gets faint night sky bounce
    this.hemiLight.intensity = (0.004 + 0.068 * targetOutdoor) * this.moonMultiplier;
    this.scene.environmentIntensity = (0.03 + 0.34 * targetOutdoor) * Math.max(0.2, this.moonMultiplier);

    // Physically deep night fog color in linear HDR space (even at 5x dark-adapted exposure stays dark midnight mist, never milky grey!)
    this.scene.fog.color.setRGB(
      0.0012 + 0.0022 * targetOutdoor * this.moonMultiplier,
      0.0018 + 0.0036 * targetOutdoor * this.moonMultiplier,
      0.0028 + 0.0065 * targetOutdoor * this.moonMultiplier
    );

    // Update lit-only dust motes shader uniforms so dust ONLY sparkles inside the flashlight beam!
    if (this.dustMat && flashlight) {
      this.dustMat.uniforms.uFlashPos.value.copy(flashlight.origin);
      this.dustMat.uniforms.uFlashDir.value.copy(flashlight.direction);
      this.dustMat.uniforms.uFlashPower.value = flashlight.enableVolumetric
        ? flashlight.powerCurve * flashlight.intensityMultiplier
        : 0.0;
      this.dustMat.uniforms.uMoonFactor.value = targetOutdoor * this.moonMultiplier;
    }

    // Dynamic fog density (thicker in courtyard)
    const targetFog = this.baseFogDensity * (0.65 + 0.85 * zone.fogFactor) * this.fogMultiplier;
    this.scene.fog.density += (targetFog - this.scene.fog.density) * Math.min(1, dt * 2.5);

    // 1. Dying emergency corridor light realistic fluorescent/filament stutter
    const sceneOn = this.enableSceneLights ? 1.0 : 0.0;
    const flickerNoise =
      Math.sin(elapsed * 23.0) * Math.sin(elapsed * 57.0) +
      Math.sin(elapsed * 7.3) * 0.6;
    const isDrop = flickerNoise > 1.25;
    const emPower = sceneOn * (isDrop ? 0.12 : 0.92 + 0.12 * Math.sin(elapsed * 4.5));
    this.emergencyLight.intensity = emPower * 2.2;
    this.emergencyBulbMat.emissiveIntensity = emPower * 15.0;

    // 2. Corridor overhead caged worklight (mostly steady warm-amber industrial bulb with rare voltage micro-dip)
    const workDip = Math.sin(elapsed * 11.7) * Math.sin(elapsed * 31.3) > 0.92 ? 0.55 : 1.0;
    const workPower = sceneOn * workDip * (0.96 + 0.04 * Math.sin(elapsed * 3.1));
    this.workLight.intensity = workPower * 13.5;
    this.workBulbMat.emissiveIntensity = workPower * 26.0;

    // 3. Courtyard Watchtower Security Floodlight (steady cold-white blinding beam)
    const floodPower = sceneOn * (0.98 + 0.02 * Math.sin(elapsed * 1.9));
    this.floodLight.intensity = floodPower * 155.0;
    this.floodBulbMat.emissiveIntensity = floodPower * 42.0;

    // Sync real-time strength to tracked scene light sources for eye adaptation & lens glare
    if (this.sceneLightSources.length >= 3) {
      this.sceneLightSources[0].currentStrength = emPower;
      this.sceneLightSources[1].currentStrength = workPower;
      this.sceneLightSources[2].currentStrength = floodPower;
    }

    // Distant thunderstorm lightning envelope (double-strike realistic flash!)
    this.lightningPulse = 0;
    if (this.lightningFlash > 0.001) {
      this.lightningFlash = Math.max(0, this.lightningFlash - dt * 2.6);
      const t = 1.0 - this.lightningFlash;
      // Sharp primary bolt + quick restrike
      const pulse =
        Math.exp(-Math.pow((t - 0.06) / 0.05, 2)) * 1.0 +
        Math.exp(-Math.pow((t - 0.24) / 0.07, 2)) * 0.65;
      const outdoorBoost = 0.25 + 0.75 * targetOutdoor;
      this.lightningPulse = pulse * outdoorBoost;
      this.lightningLight.intensity = pulse * 22.0 * outdoorBoost;
      this.scene.background.setRGB(
        0.004 + pulse * 0.14 * outdoorBoost,
        0.008 + pulse * 0.20 * outdoorBoost,
        0.016 + pulse * 0.34 * outdoorBoost
      );
    } else {
      this.lightningLight.intensity = 0;
      this.scene.background.setRGB(0.004, 0.008, 0.016);
    }

    // Drift dust motes subtly
    if (this.dustParticles) {
      const posAttr = this.dustParticles.geometry.getAttribute('position');
      const arr = posAttr.array;
      for (let i = 0; i < arr.length; i += 3) {
        arr[i] += Math.sin(elapsed * 0.35 + i) * dt * 0.03;
        arr[i + 1] += Math.cos(elapsed * 0.25 + i * 0.7) * dt * 0.018;
      }
      posAttr.needsUpdate = true;
    }

    // Billboard & drift courtyard ground mist
    for (const m of this.mistSprites) {
      m.position.x = m.userData.baseX + Math.sin(elapsed * m.userData.speed + m.userData.phase) * 1.6;
      m.lookAt(camera.position.x, m.position.y, camera.position.z);
      m.visible = this.fogMultiplier > 0.05;
      m.material.opacity = Math.min(0.18, 0.11 * this.fogMultiplier);
    }

    return zone;
  }
}
