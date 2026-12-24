import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { assetUrl } from '../utils/assetUrl.js';

export const TILE_SIZE = 3.2;
export const WALL_H = 3.45;

// 15x15 non-trivial multi-loop closed indoor facility (48m x 48m)
// Legend:
// '#' = solid concrete/plaster wall
// '.' = walkable floor
// 'W' = FNAF-3 glass partition window (blocks movement, lets light & sight through!)
// 'A' = West Breaker Room
// 'B' = East Breaker Room
// 'E' = Central Unprotected Extraction Atrium (4 open approaches!)
// 'S' = Random Player Spawn candidates (far rooms)
// 'L' = High-value loot room spots
// 'M' = Enemy patrol hub
export const MAP_LAYOUT = [
  '###############', // 0
  '#S..#L...L#..S#', // 1  North Wing: NW Storage | North Archive | NE Infirmary
  '#.#.#.###.#.#.#', // 2
  '#.............#', // 3  North Main Loop Corridor
  '###.#W#.#W#.###', // 4  FNAF-3 Glass Partition Windows!
  '#A..#..M..#..B#', // 5  WEST BREAKER (A) | Inner North Hall | EAST BREAKER (B)
  '#.###.#.#.###.#', // 6
  '#.....EEE.....#', // 7  Central Cross Axis & Unprotected Extraction Atrium
  '#.###.EEE.###.#', // 8
  '#L..#..M..#..L#', // 9  West Boiler | Inner South Hall | East Locker Room
  '###.#W#.#W#.###', // 10 South Glass Partition Windows
  '#.............#', // 11 South Main Loop Corridor
  '#.#.#.###.#.#.#', // 12
  '#S...L.S.L...S#', // 13 South Wing: SW Maint | South Breakroom | SE Records
  '###############', // 14
];

export const MAP_ROWS = MAP_LAYOUT.length;
export const MAP_COLS = MAP_LAYOUT[0].length;

export const LOOT_CATALOG = [
  { id: 'bust', name: '石膏半身像', model: 'marble_bust', value: 165, scale: 0.72, icon: 'bust' },
  { id: 'clock', name: '黄铜座钟', model: 'mantel_clock', value: 135, scale: 1.05, icon: 'clock' },
  { id: 'torch', name: '黄铜喷灯', model: 'blowtorch', value: 120, scale: 1.15, icon: 'torch' },
  { id: 'vase', name: '旧铜花瓶', model: 'brass_vase', value: 110, scale: 1.0, icon: 'vase' },
  { id: 'camera', name: '胶片相机', model: 'vintage_cam', value: 95, scale: 1.35, icon: 'camera' },
  { id: 'medbox', name: '急救铁盒', model: 'medbox', value: 80, scale: 1.05, icon: 'medbox' },
  { id: 'toolbox', name: '旧工具箱', model: 'toolbox', value: 65, scale: 0.95, icon: 'toolbox' },
  { id: 'cigcase', name: '金属烟盒', model: 'cigcase', value: 55, scale: 1.65, icon: 'case' },
];

export function gridToWorld(col, row, y = 0) {
  const halfC = (MAP_COLS - 1) * 0.5;
  const halfR = (MAP_ROWS - 1) * 0.5;
  return new THREE.Vector3((col - halfC) * TILE_SIZE, y, (row - halfR) * TILE_SIZE);
}

export function worldToGrid(x, z) {
  const halfC = (MAP_COLS - 1) * 0.5;
  const halfR = (MAP_ROWS - 1) * 0.5;
  const col = Math.round(x / TILE_SIZE + halfC);
  const row = Math.round(z / TILE_SIZE + halfR);
  return {
    col: Math.max(0, Math.min(MAP_COLS - 1, col)),
    row: Math.max(0, Math.min(MAP_ROWS - 1, row)),
  };
}

export class FacilityMap {
  constructor(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x010201);
    // Oppressive FNAF-3 stale greenish-black indoor air
    this.scene.fog = new THREE.FogExp2(0x030503, 0.048);

    this.colliders = [];
    this.raycastTargets = [];
    this.opaqueTargets = []; // Walls excluding glass windows (for sightlines through glass!)
    this.sceneLightSources = [];
    this.flickerLights = [];
    this.ceilingFans = [];

    this.spawnPoints = [];
    this.patrolNodes = [];
    this.lootSpawnCoords = [];
    this.breakers = [];
    this.extractionCenter = gridToWorld(7, 7.5, 0);
    this.extractionBounds = {
      minX: this.extractionCenter.x - TILE_SIZE * 1.45,
      maxX: this.extractionCenter.x + TILE_SIZE * 1.45,
      minZ: this.extractionCenter.z - TILE_SIZE * 0.95,
      maxZ: this.extractionCenter.z + TILE_SIZE * 0.95,
    };

    // Atrium physical diegetic status widgets (zero text!)
    this.atriumIndicatorMats = [];
    this.atriumFloorMat = null;
    this.atriumSpotLight = null;
    this.countdownCanvas = null;
    this.countdownCtx = null;
    this.countdownTex = null;
    this.lastCountdownStr = '';

    this.enableSceneLights = true;
    this.fogMultiplier = 1.0;
    this.moonMultiplier = 1.0;
    this.lightningPulse = 0;

    this.textureLoader = new THREE.TextureLoader();
    this.gltfLoader = new GLTFLoader();
    this.materials = {};
    this.models = {};
    this.dustMat = null;
    this.dustParticles = null;
    this._lightRaycaster = new THREE.Raycaster();
    this._tmpLightDir = new THREE.Vector3();
    this._tmpPlayerMid = new THREE.Vector3();
  }

  isWalkable(col, row) {
    if (col < 0 || col >= MAP_COLS || row < 0 || row >= MAP_ROWS) return false;
    const ch = MAP_LAYOUT[row][col];
    return ch !== '#' && ch !== 'W';
  }

  isOpaque(col, row) {
    if (col < 0 || col >= MAP_COLS || row < 0 || row >= MAP_ROWS) return true;
    return MAP_LAYOUT[row][col] === '#';
  }

  // Fast grid A* pathfinder for the stalking enemy!
  findPath(fromPos, toPos) {
    const start = worldToGrid(fromPos.x, fromPos.z);
    const goal = worldToGrid(toPos.x, toPos.z);
    if (!this.isWalkable(goal.col, goal.row)) return [];
    if (start.col === goal.col && start.row === goal.row) return [toPos.clone()];

    const key = (c, r) => r * MAP_COLS + c;
    const open = [start];
    const cameFrom = new Map();
    const gScore = new Map([[key(start.col, start.row), 0]]);
    const fScore = new Map([[key(start.col, start.row), Math.abs(goal.col - start.col) + Math.abs(goal.row - start.row)]]);
    const closed = new Set();

    const dirs = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
    ];

    while (open.length > 0) {
      let bestIdx = 0;
      let bestF = Infinity;
      for (let i = 0; i < open.length; i++) {
        const f = fScore.get(key(open[i].col, open[i].row)) ?? Infinity;
        if (f < bestF) {
          bestF = f;
          bestIdx = i;
        }
      }
      const cur = open.splice(bestIdx, 1)[0];
      const curK = key(cur.col, cur.row);
      if (cur.col === goal.col && cur.row === goal.row) {
        const pts = [];
        let k = curK;
        while (k !== undefined) {
          const r = Math.floor(k / MAP_COLS);
          const c = k % MAP_COLS;
          pts.push(gridToWorld(c, r, 0));
          k = cameFrom.get(k);
        }
        pts.reverse();
        if (pts.length > 1) pts.shift(); // skip current tile center
        return pts;
      }
      closed.add(curK);

      for (const [dc, dr] of dirs) {
        const nc = cur.col + dc;
        const nr = cur.row + dr;
        if (!this.isWalkable(nc, nr)) continue;
        const nk = key(nc, nr);
        if (closed.has(nk)) continue;
        const tentG = (gScore.get(curK) ?? Infinity) + 1;
        if (tentG < (gScore.get(nk) ?? Infinity)) {
          cameFrom.set(nk, curK);
          gScore.set(nk, tentG);
          fScore.set(nk, tentG + Math.abs(goal.col - nc) + Math.abs(goal.row - nr));
          if (!open.some((n) => n.col === nc && n.row === nr)) {
            open.push({ col: nc, row: nr });
          }
        }
      }
    }
    return [];
  }

  // DDA grid line-of-sight check (sees RIGHT THROUGH 'W' FNAF-3 glass windows!)
  hasSightLine(posA, posB) {
    const dist = Math.hypot(posB.x - posA.x, posB.z - posA.z);
    const steps = Math.max(4, Math.ceil(dist / 0.55));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = posA.x + (posB.x - posA.x) * t;
      const z = posA.z + (posB.z - posA.z) * t;
      const g = worldToGrid(x, z);
      if (this.isOpaque(g.col, g.row)) return false;
    }
    return true;
  }

  // Count distinct solid concrete wall segments between two points (for realistic multi-wall audio muffling!)
  countWalls(posA, posB) {
    const dist = Math.hypot(posB.x - posA.x, posB.z - posA.z);
    const steps = Math.max(4, Math.ceil(dist / 0.6));
    let walls = 0;
    let inWall = false;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = posA.x + (posB.x - posA.x) * t;
      const z = posA.z + (posB.z - posA.z) * t;
      const g = worldToGrid(x, z);
      const opaque = this.isOpaque(g.col, g.row);
      if (opaque && !inWall) {
        walls++;
        inWall = true;
      } else if (!opaque) {
        inWall = false;
      }
    }
    return walls;
  }

  // Fixed South Entrance Spawn (col 7, row 13) facing straight North down the green floor stripe!
  getFixedSpawn() {
    return {
      position: gridToWorld(7, 13, 1.64),
      yaw: 0.0,
    };
  }

  // Static pre-game briefing map data URL (shows fixed START, A, B, EXIT, color-coded stripes!)
  createBriefingMapDataUrl() {
    const size = 460;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');

    ctx.fillStyle = '#0c100c';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(180, 198, 165, 0.28)';
    ctx.lineWidth = 2;
    ctx.strokeRect(4, 4, size - 8, size - 8);

    const pad = 26;
    const cell = (size - pad * 2) / MAP_COLS;

    for (let r = 0; r < MAP_ROWS; r++) {
      for (let col = 0; col < MAP_COLS; col++) {
        const ch = MAP_LAYOUT[r][col];
        const x = pad + col * cell;
        const y = pad + r * cell;
        if (ch === '#') ctx.fillStyle = '#1e251e';
        else if (ch === 'W') ctx.fillStyle = '#47614f';
        else if (ch === 'E') ctx.fillStyle = '#255c22';
        else if (ch === 'A') ctx.fillStyle = '#874c16';
        else if (ch === 'B') ctx.fillStyle = '#175e6c';
        else ctx.fillStyle = '#090c09';
        ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
      }
    }

    // Draw matching color-coded floor guide lines!
    const drawLine = (c1, r1, c2, r2, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(pad + (c1 + 0.5) * cell, pad + (r1 + 0.5) * cell);
      ctx.lineTo(pad + (c2 + 0.5) * cell, pad + (r2 + 0.5) * cell);
      ctx.stroke();
    };
    drawLine(7, 3, 7, 11, '#58c948');
    drawLine(1, 7, 13, 7, '#58c948');
    drawLine(1, 3, 1, 7, '#e89638');
    drawLine(1, 3, 3, 3, '#e89638');
    drawLine(13, 3, 13, 7, '#3ec4d4');
    drawLine(11, 3, 13, 3, '#3ec4d4');

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 17px monospace';
    ctx.fillStyle = '#ffb85c';
    ctx.fillText('A', pad + 1.5 * cell, pad + 5.5 * cell);
    ctx.fillStyle = '#6ceeff';
    ctx.fillText('B', pad + 13.5 * cell, pad + 5.5 * cell);
    ctx.fillStyle = '#82ff70';
    ctx.font = 'bold 14px monospace';
    ctx.fillText('EXIT', pad + 7.5 * cell, pad + 7.9 * cell);

    // Fixed START position marker at South Entrance (col 7, row 13)
    const sx = pad + 7.5 * cell;
    const sy = pad + 13.5 * cell;
    ctx.beginPath();
    ctx.arc(sx, sy, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#f2f7e8';
    ctx.fill();
    ctx.strokeStyle = '#6eff5a';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    return c.toDataURL('image/png');
  }

  async load(onProgress) {
    const texSpecs = [
      { key: 'plaster', dir: '/assets/textures/damaged_plaster', repeat: [1.1, 1.1], rough: 0.90, tint: 0xb2b59c },
      { key: 'concrete', dir: '/assets/textures/chipped_concrete', repeat: [1.0, 1.0], rough: 0.88, tint: 0xa4a89a },
      { key: 'tiles', dir: '/assets/textures/brown_floor_tiles', repeat: [14, 14], rough: 0.56, tint: 0x9c9e8d },
      { key: 'rust', dir: '/assets/textures/rusty_corrugated_iron', repeat: [12, 12], rough: 0.78, metal: 0.55, tint: 0x8e9280 },
      { key: 'green_metal', dir: '/assets/textures/green_metal_rust', repeat: [1.2, 1.2], rough: 0.68, metal: 0.52, tint: 0xa0aa92 },
    ];

    const modelSpecs = [
      // Architecture & FNAF-3 industrial horror props
      { key: 'tv', url: '/assets/models/Television_01/Television_01_1k.gltf' },
      { key: 'fan', url: '/assets/models/ceiling_fan/ceiling_fan_1k.gltf' },
      { key: 'desk', url: '/assets/models/metal_office_desk/metal_office_desk_1k.gltf' },
      { key: 'extinguisher', url: '/assets/models/korean_fire_extinguisher_01/korean_fire_extinguisher_01_1k.gltf' },
      { key: 'fluoro', url: '/assets/models/mounted_fluorescent_lights/mounted_fluorescent_lights_1k.gltf' },
      { key: 'caged_light', url: '/assets/models/caged_hanging_light/caged_hanging_light_1k.gltf' },
      { key: 'shelf', url: '/assets/models/Shelf_01/Shelf_01_1k.gltf' },
      { key: 'barrel', url: '/assets/models/Barrel_01/Barrel_01_1k.gltf' },
      { key: 'crate', url: '/assets/models/old_military_crate/old_military_crate_1k.gltf' },
      { key: 'wheelchair', url: '/assets/models/wheelchair_01/wheelchair_01_1k.gltf' },
      { key: 'chair', url: '/assets/models/SchoolChair_01/SchoolChair_01_1k.gltf' },
      { key: 'trashcan', url: '/assets/models/metal_trash_can/metal_trash_can_1k.gltf' },
      { key: 'trashbag', url: '/assets/models/trashbag/trashbag_1k.gltf' },
      // Valuable loot & tool models
      { key: 'vintage_cam', url: '/assets/models/Camera_01/Camera_01_1k.gltf' },
      { key: 'mantel_clock', url: '/assets/models/mantel_clock_01/mantel_clock_01_1k.gltf' },
      { key: 'marble_bust', url: '/assets/models/marble_bust_01/marble_bust_01_1k.gltf' },
      { key: 'brass_vase', url: '/assets/models/brass_vase_01/brass_vase_01_1k.gltf' },
      { key: 'toolbox', url: '/assets/models/metal_toolbox/metal_toolbox_1k.gltf' },
      { key: 'medbox', url: '/assets/models/medical_box/medical_box_1k.gltf' },
      { key: 'alarm_clock', url: '/assets/models/alarm_clock_01/alarm_clock_01_1k.gltf' },
      { key: 'blowtorch', url: '/assets/models/brass_blowtorch/brass_blowtorch_1k.gltf' },
      { key: 'cigcase', url: '/assets/models/cigarette_case/cigarette_case_1k.gltf' },
    ];

    const total = texSpecs.length + modelSpecs.length;
    let done = 0;
    const tick = () => {
      done++;
      if (onProgress) onProgress(done / total);
    };

    await Promise.all(
      texSpecs.map(async (spec) => {
        const [map, normalMap, roughnessMap] = await Promise.all([
          this._loadTex(assetUrl(`${spec.dir}/diffuse.jpg`), true, spec.repeat),
          this._loadTex(assetUrl(`${spec.dir}/nor_gl.jpg`), false, spec.repeat),
          this._loadTex(assetUrl(`${spec.dir}/rough.jpg`), false, spec.repeat),
        ]);
        this.materials[spec.key] = new THREE.MeshStandardMaterial({
          color: spec.tint || 0xffffff,
          map,
          normalMap,
          normalScale: new THREE.Vector2(1.1, 1.1),
          roughnessMap,
          roughness: spec.rough,
          metalness: spec.metal || 0.05,
          envMapIntensity: 0.08,
        });
        tick();
      })
    );

    await Promise.all(
      modelSpecs.map(async (spec) => {
        try {
          const gltf = await this.gltfLoader.loadAsync(assetUrl(spec.url));
          gltf.scene.traverse((c) => {
            if (c.isMesh) {
              c.castShadow = true;
              c.receiveShadow = true;
              if (c.material) c.material.envMapIntensity = 0.1;
            }
          });
          this.models[spec.key] = gltf.scene;
        } catch (err) {
          console.warn('Model skip:', spec.key, err);
        }
        tick();
      })
    );

    // Subtle dark-vision ambient floor (pitch-black when flashlight is ON at +1~+3 EV;
    // once dark-adapted after 4-5s at -2.68 EV, Purkinje rod-vision reveals doorways & hallway contours!)
    const hemi = new THREE.HemisphereLight(0x4a5844, 0x222920, 0.22);
    this.scene.add(hemi);

    this._buildClosedFacility();
    this._buildBreakersAndAtrium();
    this._buildWayfindingGuides();
    this._buildFnaf3Lighting();
    this._decorateRooms();
    this._buildDustParticles();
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

  _buildClosedFacility() {
    const fullW = MAP_COLS * TILE_SIZE;
    const fullD = MAP_ROWS * TILE_SIZE;

    // Continuous tiled facility floor & rusty corrugated ceiling
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(fullW, fullD), this.materials.tiles);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);
    this.raycastTargets.push(floor);

    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(fullW, fullD), this.materials.rust);
    ceil.rotation.x = Math.PI / 2;
    ceil.position.y = WALL_H;
    ceil.receiveShadow = true;
    this.scene.add(ceil);
    this.raycastTargets.push(ceil);

    // Dirty FNAF-3 glass partition material
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x62745a,
      roughness: 0.16,
      metalness: 0.12,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x20261e,
      roughness: 0.62,
      metalness: 0.72,
    });

    const wallGeo = new THREE.BoxGeometry(TILE_SIZE, WALL_H, TILE_SIZE);
    const lowWallGeo = new THREE.BoxGeometry(TILE_SIZE, 1.08, 0.32);
    const topWallGeo = new THREE.BoxGeometry(TILE_SIZE, 0.65, 0.32);
    const glassGeo = new THREE.BoxGeometry(TILE_SIZE - 0.16, WALL_H - 1.73, 0.05);

    for (let r = 0; r < MAP_ROWS; r++) {
      for (let c = 0; c < MAP_COLS; c++) {
        const ch = MAP_LAYOUT[r][c];
        const pos = gridToWorld(c, r, 0);

        if (ch === '#') {
          const isOuter = r === 0 || r === MAP_ROWS - 1 || c === 0 || c === MAP_COLS - 1;
          const mat = isOuter ? this.materials.concrete : ((r + c) % 3 === 0 ? this.materials.green_metal : this.materials.plaster);
          const mesh = new THREE.Mesh(wallGeo, mat);
          mesh.position.set(pos.x, WALL_H * 0.5, pos.z);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          this.scene.add(mesh);
          this.raycastTargets.push(mesh);
          this.opaqueTargets.push(mesh);
          this.colliders.push({
            minX: pos.x - TILE_SIZE * 0.5,
            maxX: pos.x + TILE_SIZE * 0.5,
            minZ: pos.z - TILE_SIZE * 0.5,
            maxZ: pos.z + TILE_SIZE * 0.5,
          });
        } else if (ch === 'W') {
          // FNAF-3 glass partition window (blocks movement, lets light & stalking sightlines right through!)
          const low = new THREE.Mesh(lowWallGeo, this.materials.green_metal);
          low.position.set(pos.x, 0.54, pos.z);
          low.castShadow = true;
          low.receiveShadow = true;
          const top = new THREE.Mesh(topWallGeo, frameMat);
          top.position.set(pos.x, WALL_H - 0.325, pos.z);
          const pane = new THREE.Mesh(glassGeo, glassMat);
          pane.position.set(pos.x, 1.08 + (WALL_H - 1.73) * 0.5, pos.z);
          this.scene.add(low, top, pane);
          this.raycastTargets.push(low, top);
          this.colliders.push({
            minX: pos.x - TILE_SIZE * 0.5,
            maxX: pos.x + TILE_SIZE * 0.5,
            minZ: pos.z - 0.24,
            maxZ: pos.z + 0.24,
          });
        } else {
          // Walkable cell metadata
          if (ch === 'S') {
            this.spawnPoints.push(gridToWorld(c, r, 1.64));
            this.patrolNodes.push(gridToWorld(c, r, 0));
          } else if (ch === 'L') {
            this.lootSpawnCoords.push(gridToWorld(c, r, 0));
            this.patrolNodes.push(gridToWorld(c, r, 0));
          } else if (ch === 'M' || ch === 'A' || ch === 'B') {
            this.patrolNodes.push(gridToWorld(c, r, 0));
          } else if ((r === 3 || r === 11) && (c === 3 || c === 7 || c === 11)) {
            this.patrolNodes.push(gridToWorld(c, r, 0));
          }
        }
      }
    }

    // Add extra loot spawn points in corridors & side alcoves (18+ total candidate spots!)
    const extraLootTiles = [
      [3, 1], [11, 1], [7, 1],
      [2, 5], [12, 5],
      [6, 5], [8, 5],
      [2, 9], [12, 9],
      [6, 9], [8, 9],
      [3, 13], [11, 13],
    ];
    for (const [c, r] of extraLootTiles) {
      this.lootSpawnCoords.push(gridToWorld(c, r, 0));
    }
  }

  _buildBreakersAndAtrium() {
    // Two opposite industrial breaker panels: West (col 1, row 5) and East (col 13, row 5)
    const breakerSpecs = [
      { id: 'west', col: 1, row: 5, wallOffsetX: -TILE_SIZE * 0.44, rotY: Math.PI / 2 },
      { id: 'east', col: 13, row: 5, wallOffsetX: TILE_SIZE * 0.44, rotY: -Math.PI / 2 },
    ];

    const boxMat = new THREE.MeshStandardMaterial({ color: 0x262c24, roughness: 0.55, metalness: 0.72 });
    const leverMat = new THREE.MeshStandardMaterial({ color: 0x8e2418, roughness: 0.4, metalness: 0.6 });

    for (const spec of breakerSpecs) {
      const basePos = gridToWorld(spec.col, spec.row, 1.38);
      basePos.x += spec.wallOffsetX;

      const group = new THREE.Group();
      group.position.copy(basePos);
      group.rotation.y = spec.rotY;

      const panel = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.86, 0.22), boxMat);
      panel.castShadow = true;
      panel.receiveShadow = true;
      group.add(panel);

      // Pivoting physical switch lever handle
      const pivot = new THREE.Group();
      pivot.position.set(0.18, 0.0, 0.12);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.34, 0.06), leverMat);
      arm.position.set(0, 0.14, 0.06);
      const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.18, 8), leverMat);
      grip.rotation.z = Math.PI / 2;
      grip.position.set(0.06, 0.28, 0.06);
      pivot.add(arm, grip);
      pivot.rotation.x = -0.55; // UP = unpulled
      group.add(pivot);

      // Physical status bulb (crimson red when unpulled -> sickly bright green when pulled!)
      const bulbMat = new THREE.MeshStandardMaterial({
        color: 0x330804,
        emissive: 0xff2814,
        emissiveIntensity: 10.0,
        roughness: 0.15,
      });
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 10), bulbMat);
      bulb.position.set(-0.14, 0.26, 0.14);
      group.add(bulb);

      this.scene.add(group);

      const lightWorld = basePos.clone();
      lightWorld.x += spec.id === 'west' ? 0.32 : -0.32;
      lightWorld.y += 0.24;

      const light = new THREE.PointLight(0xff2c16, 2.4, 9.5, 2.0);
      light.position.copy(lightWorld);
      this.scene.add(light);

      const glareSrc = {
        id: `breaker_${spec.id}`,
        position: lightWorld.clone(),
        color: new THREE.Color(1.0, 0.18, 0.08),
        glarePower: 14.0,
        evWeight: 1.5,
        spotDir: null,
        spotCos: -1,
        currentStrength: 1.0,
      };
      this.sceneLightSources.push(glareSrc);

      this.breakers.push({
        id: spec.id,
        position: basePos.clone(),
        pulled: false,
        pivot,
        bulbMat,
        light,
        glareSrc,
      });
    }

    // ===== CENTRAL UNPROTECTED EXTRACTION ATRIUM (col 6..8, row 7..8) =====
    // Marked floor hazard zone border (4 glowing industrial corner strips — zero text!)
    const zoneW = this.extractionBounds.maxX - this.extractionBounds.minX;
    const zoneD = this.extractionBounds.maxZ - this.extractionBounds.minZ;
    this.atriumFloorMat = new THREE.MeshStandardMaterial({
      color: 0x26281c,
      emissive: 0x6b7c2e,
      emissiveIntensity: 0.35,
      roughness: 0.65,
    });

    const addStrip = (w, d, x, z) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.025, d), this.atriumFloorMat);
      m.position.set(x, 0.012, z);
      this.scene.add(m);
    };
    addStrip(zoneW, 0.14, this.extractionCenter.x, this.extractionBounds.minZ);
    addStrip(zoneW, 0.14, this.extractionCenter.x, this.extractionBounds.maxZ);
    addStrip(0.14, zoneD, this.extractionBounds.minX, this.extractionCenter.z);
    addStrip(0.14, zoneD, this.extractionBounds.maxX, this.extractionCenter.z);

    // Overhead 2-sided Extraction Countdown Board hanging in the Atrium (visible from all 4 approaches!)
    // Purely visual: [Left Breaker Lamp]  [ 00 ]  [Right Breaker Lamp] — ZERO WORDS!
    this.countdownCanvas = document.createElement('canvas');
    this.countdownCanvas.width = 512;
    this.countdownCanvas.height = 192;
    this.countdownCtx = this.countdownCanvas.getContext('2d');
    this.countdownTex = new THREE.CanvasTexture(this.countdownCanvas);
    this.countdownTex.colorSpace = THREE.SRGBColorSpace;

    const boardMat = new THREE.MeshStandardMaterial({
      color: 0x101310,
      map: this.countdownTex,
      emissive: 0xffffff,
      emissiveMap: this.countdownTex,
      emissiveIntensity: 2.2,
      roughness: 0.35,
    });
    const boardBody = new THREE.Mesh(
      new THREE.BoxGeometry(2.6, 0.96, 0.18),
      new THREE.MeshStandardMaterial({ color: 0x1a1e18, roughness: 0.6, metalness: 0.7 })
    );
    boardBody.position.set(this.extractionCenter.x, WALL_H - 0.62, this.extractionCenter.z);
    const faceN = new THREE.Mesh(new THREE.PlaneGeometry(2.44, 0.84), boardMat);
    faceN.position.set(this.extractionCenter.x, WALL_H - 0.62, this.extractionCenter.z - 0.095);
    faceN.rotation.y = Math.PI;
    const faceS = new THREE.Mesh(new THREE.PlaneGeometry(2.44, 0.84), boardMat);
    faceS.position.set(this.extractionCenter.x, WALL_H - 0.62, this.extractionCenter.z + 0.095);
    this.scene.add(boardBody, faceN, faceS);

    // Two thick concrete cover pillars inside the Extraction Atrium (lets skilled players break sightlines while holding out for 00!)
    const pillarGeo = new THREE.BoxGeometry(0.68, WALL_H, 0.68);
    for (const [ox, oz] of [[-2.35, -0.75], [2.35, 0.75]]) {
      const px = this.extractionCenter.x + ox;
      const pz = this.extractionCenter.z + oz;
      const pMesh = new THREE.Mesh(pillarGeo, this.materials.concrete);
      pMesh.position.set(px, WALL_H * 0.5, pz);
      pMesh.castShadow = true;
      pMesh.receiveShadow = true;
      this.scene.add(pMesh);
      this.raycastTargets.push(pMesh);
      this.opaqueTargets.push(pMesh);
      this.colliders.push({
        minX: px - 0.36,
        maxX: px + 0.36,
        minZ: pz - 0.36,
        maxZ: pz + 0.36,
      });
    }

    // Overhead Atrium industrial lamp (dim sickly olive until armed -> pulsing alert amber/green!)
    this.atriumSpotLight = new THREE.PointLight(0x88a448, 3.2, 13, 2.0);
    this.atriumSpotLight.position.set(this.extractionCenter.x, WALL_H - 0.3, this.extractionCenter.z);
    this.scene.add(this.atriumSpotLight);

    // Subtle diegetic orientation micro-lights at outer corridor corners & CRT offices
    // (gives dark-adapted eyes faint spatial anchors without brightening lit gameplay!)
    const pilotGeo = new THREE.SphereGeometry(0.032, 8, 8);
    const pilotMat = new THREE.MeshBasicMaterial({ color: 0x628044 });
    const cornerGuides = [
      [1, 3], [13, 3], [1, 11], [13, 11],
      [6, 5], [8, 9],
    ];
    for (const [c, r] of cornerGuides) {
      const gp = gridToWorld(c, r, 2.35);
      const led = new THREE.Mesh(pilotGeo, pilotMat);
      led.position.copy(gp);
      this.scene.add(led);
      const glow = new THREE.PointLight(0x6d8c4c, 0.42, 6.2, 2.0);
      glow.position.set(gp.x, 2.2, gp.z);
      this.scene.add(glow);
    }

    this.updateAtriumDisplay(false, false, -1);
  }

  updateAtriumDisplay(westPulled, eastPulled, countdownSec) {
    const key = `${westPulled}_${eastPulled}_${countdownSec >= 0 ? Math.ceil(countdownSec) : -1}`;
    if (key === this.lastCountdownStr) return;
    this.lastCountdownStr = key;

    const ctx = this.countdownCtx;
    ctx.fillStyle = '#070907';
    ctx.fillRect(0, 0, 512, 192);

    // Left breaker indicator dot
    ctx.beginPath();
    ctx.arc(82, 96, 26, 0, Math.PI * 2);
    ctx.fillStyle = westPulled ? '#6cff52' : '#d9261c';
    ctx.fill();

    // Right breaker indicator dot
    ctx.beginPath();
    ctx.arc(430, 96, 26, 0, Math.PI * 2);
    ctx.fillStyle = eastPulled ? '#6cff52' : '#d9261c';
    ctx.fill();

    // Center pure-digit LED timer
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 104px monospace';
    if (countdownSec >= 0) {
      const s = Math.max(0, Math.ceil(countdownSec));
      ctx.fillStyle = s <= 8 ? '#72ff62' : '#ffaa33';
      ctx.fillText(String(s).padStart(2, '0'), 256, 102);
    } else {
      ctx.fillStyle = '#402018';
      ctx.fillText('--', 256, 102);
    }

    this.countdownTex.needsUpdate = true;
  }

  resetBreakers() {
    for (const b of this.breakers) {
      b.pulled = false;
      b.pivot.rotation.x = -0.55;
      b.bulbMat.emissive.setHex(0xff2814);
      b.light.color.setHex(0xff2c16);
      b.light.intensity = 2.4;
      b.glareSrc.color.setRGB(1.0, 0.18, 0.08);
    }
    this.atriumSpotLight.color.setHex(0x88a448);
    this.atriumSpotLight.intensity = 3.2;
    this.atriumFloorMat.emissive.setHex(0x6b7c2e);
    this.atriumFloorMat.emissiveIntensity = 0.35;
    this.updateAtriumDisplay(false, false, -1);
  }

  pullBreaker(breaker) {
    if (breaker.pulled) return false;
    breaker.pulled = true;
    breaker.pivot.rotation.x = 0.62; // Pulled DOWN!
    breaker.bulbMat.emissive.setHex(0x5eff48);
    breaker.light.color.setHex(0x6aff56);
    breaker.light.intensity = 4.2;
    breaker.glareSrc.color.setRGB(0.42, 1.0, 0.34);
    return true;
  }

  _buildWayfindingGuides() {
    // 1. Color-Coded Floor Guide Stripes (classic hospital / underground facility navigation!)
    //    - GREEN stripe: runs along the central cross axis straight to Extraction Atrium!
    //    - AMBER stripe: branches west to West Breaker (A)
    //    - CYAN stripe:  branches east to East Breaker (B)
    const addStripe = (c1, r1, c2, r2, hex, emissiveHex) => {
      const p1 = gridToWorld(c1, r1, 0.014);
      const p2 = gridToWorld(c2, r2, 0.014);
      const len = Math.hypot(p2.x - p1.x, p2.z - p1.z) + 0.16;
      const isHoriz = Math.abs(p2.x - p1.x) >= Math.abs(p2.z - p1.z);
      const geo = new THREE.BoxGeometry(isHoriz ? len : 0.15, 0.012, isHoriz ? 0.15 : len);
      const mat = new THREE.MeshStandardMaterial({
        color: hex,
        emissive: emissiveHex,
        emissiveIntensity: 0.45,
        roughness: 0.55,
      });
      const m = new THREE.Mesh(geo, mat);
      m.position.set((p1.x + p2.x) * 0.5, 0.01, (p1.z + p2.z) * 0.5);
      this.scene.add(m);
    };

    // Green lines leading directly into Central Extraction Atrium from all 4 cardinal directions
    addStripe(7, 3, 7, 6.2, 0x4ca83e, 0x2c6822);
    addStripe(7, 8.8, 7, 11, 0x4ca83e, 0x2c6822);
    addStripe(1, 7, 5.5, 7, 0x4ca83e, 0x2c6822);
    addStripe(8.5, 7, 13, 7, 0x4ca83e, 0x2c6822);

    // Amber/Orange line guiding to West Breaker (A at col 1, row 5)
    addStripe(1, 5, 1, 7, 0xd4842a, 0x7c4412);
    addStripe(1, 3, 3, 3, 0xd4842a, 0x7c4412);
    addStripe(1, 3, 1, 5, 0xd4842a, 0x7c4412);

    // Cyan line guiding to East Breaker (B at col 13, row 5)
    addStripe(13, 5, 13, 7, 0x2da8b8, 0x165e68);
    addStripe(11, 3, 13, 3, 0x2da8b8, 0x165e68);
    addStripe(13, 3, 13, 5, 0x2da8b8, 0x165e68);

    // 2. Crisp Painted Industrial Directional Wall Signs at Key Junctions
    const addWallSign = (col, row, offsetX, offsetZ, rotY, text, accent) => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 96;
      const ctx = c.getContext('2d');
      ctx.fillStyle = 'rgba(14, 18, 14, 0.85)';
      ctx.fillRect(0, 0, 256, 96);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 6;
      ctx.strokeRect(5, 5, 246, 86);
      ctx.fillStyle = accent;
      ctx.font = 'bold 42px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 128, 50);

      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        emissive: 0xffffff,
        emissiveMap: tex,
        emissiveIntensity: 0.28,
        roughness: 0.7,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 0.44), mat);
      const p = gridToWorld(col, row, 2.05);
      mesh.position.set(p.x + offsetX, 2.05, p.z + offsetZ);
      mesh.rotation.y = rotY;
      this.scene.add(mesh);
    };

    // Junction signs: instant orientation in flashlight beam or dark adaptation!
    addWallSign(3, 3, 0, -TILE_SIZE * 0.49, 0, '◀ A', '#e89638');
    addWallSign(11, 3, 0, -TILE_SIZE * 0.49, 0, 'B ▶', '#3ec4d4');
    addWallSign(3, 7, 0, -TILE_SIZE * 0.49, 0, '◀ A  |  EXIT ▶', '#72d85e');
    addWallSign(11, 7, 0, -TILE_SIZE * 0.49, 0, '◀ EXIT  |  B ▶', '#72d85e');

    // 3. Physical In-World Wall Evacuation Floorplan Posters at the 4 Main Intersections!
    //    New players can shine their flashlight on any junction poster to read the exact facility layout + "YOU ARE HERE" dot!
    const posters = [
      { col: 7, row: 2, wallFaceZ: TILE_SIZE * 0.51, rotY: 0, markC: 7, markR: 3 },        // North Main Corridor (on north wall of col 7, row 2 facing south)
      { col: 7, row: 12, wallFaceZ: -TILE_SIZE * 0.51, rotY: Math.PI, markC: 7, markR: 11 }, // South Main Corridor (facing north)
      { col: 3, row: 6, wallFaceZ: TILE_SIZE * 0.51, rotY: 0, markC: 3, markR: 7 },         // West Cross Hall (facing south)
      { col: 11, row: 6, wallFaceZ: TILE_SIZE * 0.51, rotY: 0, markC: 11, markR: 7 },       // East Cross Hall (facing south)
    ];

    for (const ps of posters) {
      const tex = this._createFloorplanPosterTexture(ps.markC, ps.markR);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        emissive: 0xffffff,
        emissiveMap: tex,
        emissiveIntensity: 0.22,
        roughness: 0.65,
      });
      const board = new THREE.Mesh(new THREE.PlaneGeometry(1.12, 1.12), mat);
      const p = gridToWorld(ps.col, ps.row, 1.56);
      board.position.set(p.x, 1.56, p.z + ps.wallFaceZ);
      board.rotation.y = ps.rotY;
      this.scene.add(board);
    }
  }

  _createFloorplanPosterTexture(hereCol, hereRow) {
    const size = 512;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');

    // Grungy blueprint/evacuation board background
    ctx.fillStyle = '#141914';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = '#627456';
    ctx.lineWidth = 8;
    ctx.strokeRect(10, 10, size - 20, size - 20);

    const pad = 42;
    const cell = (size - pad * 2) / MAP_COLS;

    for (let r = 0; r < MAP_ROWS; r++) {
      for (let col = 0; col < MAP_COLS; col++) {
        const ch = MAP_LAYOUT[r][col];
        const x = pad + col * cell;
        const y = pad + r * cell;
        if (ch === '#') {
          ctx.fillStyle = '#252e24';
        } else if (ch === 'W') {
          ctx.fillStyle = '#4c6654';
        } else if (ch === 'E') {
          ctx.fillStyle = '#2d6828';
        } else if (ch === 'A') {
          ctx.fillStyle = '#99581a';
        } else if (ch === 'B') {
          ctx.fillStyle = '#1b6d7c';
        } else {
          ctx.fillStyle = '#0c100c';
        }
        ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
      }
    }

    // Labels on the map: A, B, EXIT
    ctx.font = 'bold 26px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffb347';
    ctx.fillText('A', pad + 1.5 * cell, pad + 5.5 * cell);
    ctx.fillStyle = '#5ee8ff';
    ctx.fillText('B', pad + 13.5 * cell, pad + 5.5 * cell);
    ctx.fillStyle = '#7dff6b';
    ctx.font = 'bold 20px monospace';
    ctx.fillText('EXIT', pad + 7.5 * cell, pad + 7.9 * cell);

    // Bright red "YOU ARE HERE" dot!
    const hx = pad + (hereCol + 0.5) * cell;
    const hy = pad + (hereRow + 0.5) * cell;
    ctx.beginPath();
    ctx.arc(hx, hy, 11, 0, Math.PI * 2);
    ctx.fillStyle = '#ff3828';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.stroke();

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _buildFnaf3Lighting() {
    // Authentic FNAF-3 sickly olive-green / grime-amber sparse flickering corridor fluorescents
    // Intentionally sparse so ~65% of the building stays pitch-black!
    const lampSpots = [
      { col: 7, row: 3, color: 0xa6b858, intensity: 7.5, flicker: 0.75, glare: 26 },  // North Main Junction (sickly olive-yellow)
      { col: 7, row: 11, color: 0xb89e48, intensity: 7.0, flicker: 0.9, glare: 24 },  // South Main Junction (dirty sodium amber)
      { col: 3, row: 7, color: 0x8ca652, intensity: 5.2, flicker: 1.2, glare: 18 },   // West Cross Hall (flickering green)
      { col: 11, row: 7, color: 0x8ca652, intensity: 5.2, flicker: 0.6, glare: 18 },  // East Cross Hall
      { col: 7, row: 5, color: 0xc24822, intensity: 2.8, flicker: 1.4, glare: 14 },   // Inner North Security (dim red/amber)
      { col: 7, row: 9, color: 0x62804a, intensity: 3.4, flicker: 0.5, glare: 14 },   // Inner South Hall (dim sickly green)
    ];

    for (let i = 0; i < lampSpots.length; i++) {
      const s = lampSpots[i];
      const pos = gridToWorld(s.col, s.row, WALL_H - 0.32);

      // Place fluorescent tube housing model if loaded
      if (this.models.fluoro) {
        const housing = this.models.fluoro.clone(true);
        housing.position.set(pos.x, WALL_H - 0.04, pos.z);
        housing.scale.setScalar(0.95);
        this.scene.add(housing);
      }

      const bulbMat = new THREE.MeshStandardMaterial({
        color: 0xdfe8cc,
        emissive: s.color,
        emissiveIntensity: 18.0,
        roughness: 0.15,
      });
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.85, 8), bulbMat);
      tube.rotation.z = Math.PI / 2;
      tube.position.set(pos.x, WALL_H - 0.16, pos.z);
      this.scene.add(tube);

      const light = new THREE.PointLight(s.color, s.intensity, 12.5, 2.0);
      light.position.copy(pos);
      // Only cast shadows on the 2 primary cross-corridor lamps to keep 60+ FPS crisp
      if (i < 2) {
        light.castShadow = true;
        light.shadow.mapSize.set(512, 512);
        light.shadow.bias = -0.001;
      }
      this.scene.add(light);

      const colObj = new THREE.Color(s.color);
      const glareSrc = {
        id: `fnaf_lamp_${i}`,
        position: new THREE.Vector3(pos.x, WALL_H - 0.18, pos.z),
        color: colObj,
        glarePower: s.glare,
        evWeight: 2.2,
        spotDir: null,
        spotCos: -1,
        currentStrength: 1.0,
      };
      this.sceneLightSources.push(glareSrc);

      this.flickerLights.push({
        light,
        bulbMat,
        glareSrc,
        baseIntensity: s.intensity,
        flickerRate: s.flicker,
        phase: i * 1.93,
      });
    }
  }

  _placeProp(key, col, row, ox = 0, oz = 0, rotY = 0, scale = 1.0, y = 0, collideR = 0) {
    const src = this.models[key];
    if (!src) return null;
    const obj = src.clone(true);
    const p = gridToWorld(col, row, y);
    obj.position.set(p.x + ox, y, p.z + oz);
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
    if (collideR > 0) {
      this.colliders.push({
        minX: obj.position.x - collideR,
        maxX: obj.position.x + collideR,
        minZ: obj.position.z - collideR,
        maxZ: obj.position.z + collideR,
      });
    }
    return obj;
  }

  _decorateRooms() {
    // Rotating rusty ceiling fans (iconic FNAF-3 atmosphere!)
    for (const [c, r] of [[7, 3], [7, 11], [7, 5], [7, 9]]) {
      const fan = this._placeProp('fan', c, r, 0, 0, 0, 1.05, WALL_H - 0.02, 0);
      if (fan) this.ceilingFans.push(fan);
    }

    // Security Offices (behind FNAF-3 glass partitions!) — desks + glowing CRT TVs + chairs
    this._placeProp('desk', 6, 5, -0.5, -0.5, 0, 1.0, 0, 0.45);
    this._placeProp('tv', 6, 5, -0.5, -0.5, 0.3, 1.05, 0.76, 0);
    this._placeProp('chair', 6, 5, 0.4, 0.3, -2.5, 1.05, 0, 0);

    this._placeProp('desk', 8, 9, 0.5, 0.5, Math.PI, 1.0, 0, 0.45);
    this._placeProp('tv', 8, 9, 0.5, 0.5, Math.PI - 0.3, 1.05, 0.76, 0);
    this._placeProp('chair', 8, 9, -0.3, -0.3, 0.6, 1.05, 0, 0);

    // North Archive & Storage shelves
    this._placeProp('shelf', 5, 1, -0.8, -0.8, 0, 1.05, 0, 0.45);
    this._placeProp('shelf', 9, 1, 0.8, -0.8, 0, 1.05, 0, 0.45);
    this._placeProp('crate', 2, 1, 0.6, -0.9, 0.2, 0.95, 0, 0.4);
    this._placeProp('barrel', 12, 1, -0.6, -0.8, 0.5, 1.0, 0, 0.35);

    // Infirmary / Wheelchair / Barrels / Fire Extinguishers / Trash
    this._placeProp('wheelchair', 11, 3, 0.2, -0.6, 0.8, 1.08, 0, 0.42);
    this._placeProp('wheelchair', 3, 11, -0.3, 0.5, -0.6, 1.08, 0, 0.42);
    this._placeProp('barrel', 1, 9, -0.8, 0.7, 0.2, 1.0, 0, 0.35);
    this._placeProp('barrel', 13, 9, 0.8, 0.7, 1.2, 1.0, 0, 0.35);
    this._placeProp('shelf', 5, 13, -0.7, 0.8, Math.PI, 1.05, 0, 0.45);
    this._placeProp('crate', 9, 13, 0.7, 0.8, -0.2, 0.95, 0, 0.4);
    this._placeProp('trashcan', 3, 7, -0.9, -0.9, 0.1, 1.05, 0, 0.28);
    this._placeProp('trashbag', 11, 7, 0.9, 0.9, 0.7, 1.1, 0, 0);
    this._placeProp('extinguisher', 5, 7, -0.9, -0.9, 0.3, 1.15, 0, 0);
    this._placeProp('extinguisher', 9, 7, 0.9, 0.9, -0.4, 1.15, 0, 0);
  }

  _buildDustParticles() {
    const count = 950;
    const positions = new Float32Array(count * 3);
    const speeds = new Float32Array(count);
    const span = (MAP_COLS - 2) * TILE_SIZE;
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * span;
      positions[i * 3 + 1] = 0.25 + Math.random() * (WALL_H - 0.5);
      positions[i * 3 + 2] = (Math.random() - 0.5) * span;
      speeds[i] = 0.2 + Math.random() * 0.8;
    }

    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    dustGeo.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));

    this.dustMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uFlashPos: { value: new THREE.Vector3() },
        uFlashDir: { value: new THREE.Vector3(0, 0, -1) },
        uFlashPower: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        attribute float aSpeed;
        uniform vec3 uFlashPos;
        uniform vec3 uFlashDir;
        uniform float uFlashPower;
        varying float vAlpha;

        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vec4 mvPos = viewMatrix * worldPos;
          gl_Position = projectionMatrix * mvPos;

          vec3 toP = worldPos.xyz - uFlashPos;
          float dist = length(toP);
          vec3 dirP = toP / max(dist, 0.001);
          float cone = smoothstep(0.84, 0.98, dot(dirP, normalize(uFlashDir)));
          float atten = 1.0 / (1.0 + dist * dist * 0.35);
          float nearClip = smoothstep(0.85, 2.0, dist);

          vAlpha = clamp(cone * atten * nearClip * uFlashPower * 0.30, 0.0, 0.34);

          if (vAlpha < 0.008 || mvPos.z > -0.6) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            gl_PointSize = 0.0;
            return;
          }

          float pxSize = (12.0 + aSpeed * 8.0) / max(1.0, -mvPos.z);
          gl_PointSize = clamp(pxSize, 1.0, 3.6);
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
          gl_FragColor = vec4(vec3(0.80, 0.86, 0.78) * soft * vAlpha, soft * vAlpha);
        }
      `,
    });

    this.dustParticles = new THREE.Points(dustGeo, this.dustMat);
    this.scene.add(this.dustParticles);
  }

  // Computes 0..1 environmental light exposure on the player (with true wall & pillar shadow occlusion!)
  // Standing under a lit FNAF-3 lamp, armed Atrium light, or Bright Flare exposes you even with flashlight OFF;
  // ducking behind a concrete pillar or into dark shadows drops exposure cleanly to 0!
  getPlayerLightExposure(playerPos, activeFlares = null, extractionArmed = false) {
    this._tmpPlayerMid.set(playerPos.x, 1.05, playerPos.z);
    let exposure = 0;

    const testLight = (lightPos, maxRange, weight) => {
      this._tmpLightDir.subVectors(lightPos, this._tmpPlayerMid);
      const dist = this._tmpLightDir.length();
      if (dist >= maxRange || dist < 0.05) return;
      this._tmpLightDir.divideScalar(dist);

      this._lightRaycaster.set(this._tmpPlayerMid, this._tmpLightDir);
      this._lightRaycaster.far = Math.max(0.05, dist - 0.18);
      const hits = this._lightRaycaster.intersectObjects(this.opaqueTargets, false);
      if (hits.length > 0) return; // Safely shielded in shadow behind wall or concrete pillar!

      const falloff = Math.pow(1.0 - dist / maxRange, 1.35);
      exposure = Math.max(exposure, falloff * weight);
    };

    // 1. Flickering FNAF-3 corridor fluorescents (only expose when currently LIT!)
    for (const f of this.flickerLights) {
      if (f.isLit && f.light.intensity > 1.2) {
        testLight(f.light.position, 5.4, 1.0);
      }
    }

    // 2. Central Extraction Atrium overhead light (brighter & more exposing when countdown is armed!)
    if (this.atriumSpotLight && this.atriumSpotLight.intensity > 1.0) {
      testLight(this.atriumSpotLight.position, extractionArmed ? 7.2 : 5.2, extractionArmed ? 1.05 : 0.72);
    }

    // 3. Deployed Portable Bright Flares (expose you if you stand right in the bright white circle!
    //    Note: dim green Glowsticks are intentionally omitted so they remain stealth-safe!)
    if (activeFlares) {
      for (const fl of activeFlares) {
        testLight(fl.light.position, 6.8, 1.1);
      }
    }

    // 4. Breaker room status lights
    for (const b of this.breakers) {
      testLight(b.light.position, 3.2, 0.55);
    }

    return THREE.MathUtils.clamp(exposure, 0, 1);
  }

  isInsideExtraction(pos) {
    return (
      pos.x >= this.extractionBounds.minX &&
      pos.x <= this.extractionBounds.maxX &&
      pos.z >= this.extractionBounds.minZ &&
      pos.z <= this.extractionBounds.maxZ
    );
  }

  update(dt, elapsed, flashlight, extractionArmed = false, day = 1) {
    this.scene.fog.density = 0.044 * this.fogMultiplier;

    // Spin rusty ceiling fans slowly
    for (let i = 0; i < this.ceilingFans.length; i++) {
      this.ceilingFans[i].rotation.y += dt * (0.9 + (i % 2) * 0.35);
    }

    // FNAF-3 sickly flickering fluorescents (Day 4+ introduces rolling 5-second corridor blackout waves!)
    const sceneOn = this.enableSceneLights ? 1.0 : 0.0;
    for (let i = 0; i < this.flickerLights.length; i++) {
      const f = this.flickerLights[i];
      const wave =
        Math.sin(elapsed * 19.0 * f.flickerRate + f.phase) *
        Math.sin(elapsed * 43.0 * f.flickerRate + f.phase * 1.7);
      const isStutter = wave > (day >= 4 ? 0.62 : 0.78);
      const blackoutWave = day >= 4 && Math.sin(elapsed * 0.38 + i * 1.4) > 0.66;
      const mult = blackoutWave
        ? 0.0
        : sceneOn * (isStutter ? 0.12 : 0.92 + 0.08 * Math.sin(elapsed * 3.0 + f.phase));
      f.light.intensity = f.baseIntensity * mult;
      f.bulbMat.emissiveIntensity = 18.0 * mult;
      f.glareSrc.currentStrength = mult;
      f.isLit = mult > 0.35;
    }

    // Pulse extraction atrium when both breakers pulled!
    if (extractionArmed) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 6.5);
      this.atriumSpotLight.color.setHex(pulse > 0.5 ? 0x6cff54 : 0xffaa28);
      this.atriumSpotLight.intensity = 4.0 + pulse * 5.0;
      this.atriumFloorMat.emissive.setHex(0x6aff52);
      this.atriumFloorMat.emissiveIntensity = 0.7 + pulse * 1.8;
    }

    // Update lit-only dust particles
    if (this.dustMat && flashlight) {
      this.dustMat.uniforms.uFlashPos.value.copy(flashlight.origin);
      this.dustMat.uniforms.uFlashDir.value.copy(flashlight.direction);
      this.dustMat.uniforms.uFlashPower.value = flashlight.enableVolumetric
        ? flashlight.powerCurve * flashlight.intensityMultiplier
        : 0.0;
    }
  }
}
