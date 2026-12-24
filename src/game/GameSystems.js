import * as THREE from 'three';
import { LOOT_CATALOG } from '../scene/FacilityMap.js';

export const DAY_QUOTAS = [120, 220, 340, 480, 650];
export const EXTRACTION_SECONDS = 35.0;

// Separated Equipment Catalog (Shop-only, cryptic minimal hints — never spells out exact mechanics!)
export const SHOP_EQUIPMENT = [
  { id: 'decoy', name: '发条闹钟', hint: '延时响铃 · 声响刺耳', price: 50, icon: 'decoy', kind: 'active' },
  { id: 'flare', name: '强光照明棒', hint: '持续灼目白光', price: 55, icon: 'flare', kind: 'active' },
  { id: 'glowstick', name: '冷光棒', hint: '微光静默 · 留作记号', price: 25, icon: 'glowstick', kind: 'active' },
  { id: 'ping', name: '电网感应器', hint: '脉动指向未合闸处', price: 65, icon: 'ping', kind: 'active' },
  { id: 'boots', name: '软底靴', hint: '步履轻悄 · 持久穿戴', price: 95, icon: 'boots', kind: 'passive' },
];

export const SVG_ICONS = {
  flare: `<svg viewBox="0 0 28 28" fill="none"><rect x="11" y="9" width="6" height="14" rx="1.5" stroke="#fff2c2" stroke-width="1.6" fill="rgba(255,242,194,0.22)"/><path d="M14 3 V7 M8 6 L11 8 M20 6 L17 8 M6 11 H9 M22 11 H19" stroke="#fff2c2" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  glowstick: `<svg viewBox="0 0 28 28" fill="none"><rect x="11" y="4" width="6" height="20" rx="3" stroke="#6fff70" stroke-width="1.6" fill="rgba(111,255,112,0.22)"/><line x1="11" y1="9" x2="17" y2="9" stroke="#6fff70" stroke-width="1.4"/></svg>`,
  decoy: `<svg viewBox="0 0 28 28" fill="none"><circle cx="14" cy="15" r="7.5" stroke="#f0c878" stroke-width="1.6"/><path d="M14 11 V15 L17 17" stroke="#f0c878" stroke-width="1.5" stroke-linecap="round"/><path d="M5 7 L9 5 M23 7 L19 5" stroke="#f0c878" stroke-width="1.7" stroke-linecap="round"/></svg>`,
  ping: `<svg viewBox="0 0 28 28" fill="none"><circle cx="14" cy="14" r="2.2" fill="#88d8ff"/><circle cx="14" cy="14" r="6.5" stroke="#88d8ff" stroke-width="1.4" stroke-dasharray="3 2"/><circle cx="14" cy="14" r="10.5" stroke="#88d8ff" stroke-width="1.2" opacity="0.55"/></svg>`,
  boots: `<svg viewBox="0 0 28 28" fill="none"><path d="M8 7 H14 V16 L21 18 V22 H7 V16 L8 7 Z" stroke="#b8d0c4" stroke-width="1.6" stroke-linejoin="round"/><line x1="7" y1="22" x2="21" y2="22" stroke="#74ff62" stroke-width="1.8"/></svg>`,
  bust: `<svg viewBox="0 0 28 28" fill="none"><circle cx="14" cy="10" r="4.2" stroke="currentColor" stroke-width="1.5"/><path d="M8 22 C8 17 20 17 20 22 Z" stroke="currentColor" stroke-width="1.5"/></svg>`,
  clock: `<svg viewBox="0 0 28 28" fill="none"><rect x="6" y="7" width="16" height="15" rx="3" stroke="currentColor" stroke-width="1.5"/><circle cx="14" cy="14.5" r="4.5" stroke="currentColor" stroke-width="1.3"/><path d="M14 12 V14.5 L16 15.5" stroke="currentColor" stroke-width="1.3"/></svg>`,
  torch: `<svg viewBox="0 0 28 28" fill="none"><rect x="10" y="11" width="8" height="12" rx="1.5" stroke="currentColor" stroke-width="1.5"/><path d="M14 11 V7 L18 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  vase: `<svg viewBox="0 0 28 28" fill="none"><path d="M11 6 H17 L16 10 C19 13 19 19 16 22 H12 C9 19 9 13 12 10 Z" stroke="currentColor" stroke-width="1.5"/></svg>`,
  camera: `<svg viewBox="0 0 28 28" fill="none"><rect x="5" y="9" width="18" height="12" rx="2" stroke="currentColor" stroke-width="1.5"/><circle cx="14" cy="15" r="3.5" stroke="currentColor" stroke-width="1.4"/><rect x="9" y="6.5" width="5" height="2.5" stroke="currentColor" stroke-width="1.3"/></svg>`,
  medbox: `<svg viewBox="0 0 28 28" fill="none"><rect x="5" y="8" width="18" height="14" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M14 11.5 V18.5 M10.5 15 H17.5" stroke="#ff6b5a" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  toolbox: `<svg viewBox="0 0 28 28" fill="none"><rect x="5" y="10" width="18" height="11" rx="1.5" stroke="currentColor" stroke-width="1.5"/><path d="M10 10 V7.5 H18 V10" stroke="currentColor" stroke-width="1.5"/><line x1="5" y1="14.5" x2="23" y2="14.5" stroke="currentColor" stroke-width="1.3"/></svg>`,
  case: `<svg viewBox="0 0 28 28" fill="none"><rect x="7" y="7" width="14" height="15" rx="1.5" stroke="currentColor" stroke-width="1.5"/><line x1="7" y1="12" x2="21" y2="12" stroke="currentColor" stroke-width="1.3"/></svg>`,
};

export class GameSystems {
  constructor(facilityMap, flashlight, soundEngine, enemy) {
    this.map = facilityMap;
    this.flashlight = flashlight;
    this.sound = soundEngine;
    this.enemy = enemy;

    this.day = 1;
    this.cash = 0;
    this.totalEarned = 0;

    // SEPARATED:
    // 4-slot Loot Bag (ONLY recovered valuables found inside the building!)
    this.lootSlots = [null, null, null, null];
    this.selectedLootSlot = 0;

    // 2 Active Equipment Slots (Shop tactical tools, used via Left-Click, switched via E/R)
    this.equipSlots = [null, null];
    this.selectedEquipSlot = 0;

    // Passive worn gear (persists across survived days, lost on death!)
    this.hasSoftBoots = false;

    this.phase = 'TITLE'; // TITLE | PLAYING | SHOP | VICTORY | GAMEOVER
    this.failReason = '';

    this.worldLoot = [];
    this.activeGlowsticks = [];
    this.activeFlares = [];    // Bright white floor flares that freeze LightFreezeStalker!
    this.activeDecoys = [];

    this.extractionArmed = false;
    this.extractionTimer = -1;
    this.klaxonTimer = 0;

    this.pingTimer = 0;
    this.pingTarget = null;
    this.currentInteract = null; // { type: 'loot'|'breaker', label, sub, target }

    this._camDir = new THREE.Vector3();
  }

  getQuota() {
    return DAY_QUOTAS[Math.min(this.day - 1, DAY_QUOTAS.length - 1)];
  }

  selectLootSlot(idx) {
    this.selectedLootSlot = ((idx % 4) + 4) % 4;
  }

  cycleEquipSlot() {
    this.selectedEquipSlot = this.selectedEquipSlot === 0 ? 1 : 0;
  }

  findEmptyLootSlot() {
    if (this.lootSlots[this.selectedLootSlot] === null) return this.selectedLootSlot;
    for (let i = 0; i < 4; i++) {
      if (this.lootSlots[i] === null) return i;
    }
    return -1;
  }

  findEmptyEquipSlot() {
    for (let i = 0; i < 2; i++) {
      if (this.equipSlots[i] === null) return i;
    }
    return -1;
  }

  resetFullGame() {
    this.day = 1;
    this.cash = 0;
    this.totalEarned = 0;
    this.lootSlots = [null, null, null, null];
    this.selectedLootSlot = 0;
    // Start Day 1 with 1 free Glowstick in Equipment Slot 1 so player immediately feels separated gear!
    this.equipSlots = [{ ...SHOP_EQUIPMENT[2] }, null];
    this.selectedEquipSlot = 0;
    this.hasSoftBoots = false;
    this.sound.footstepNoiseMult = 1.0;
    this.failReason = '';
  }

  _clearWorldDynamicObjects() {
    for (const item of this.worldLoot) this.map.scene.remove(item.mesh);
    this.worldLoot = [];

    for (const g of this.activeGlowsticks) this.map.scene.remove(g.mesh, g.light);
    this.activeGlowsticks = [];

    for (const f of this.activeFlares) this.map.scene.remove(f.mesh, f.light);
    this.activeFlares = [];

    for (const d of this.activeDecoys) this.map.scene.remove(d.mesh);
    this.activeDecoys = [];
  }

  startDay(controller, camera) {
    this._clearWorldDynamicObjects();
    this.map.resetBreakers();
    this.sound.footstepNoiseMult = this.hasSoftBoots ? 0.52 : 1.0;

    this.extractionArmed = false;
    this.extractionTimer = -1;
    this.klaxonTimer = 0;
    this.pingTimer = 0;
    this.pingTarget = null;
    this.currentInteract = null;

    this.flashlight.resetState();

    // Fixed South Entrance Spawn (faces straight North along the green guide stripe toward Extraction!)
    const fixed = this.map.getFixedSpawn();
    const spawn = fixed.position;
    controller.teleport(spawn, fixed.yaw, 0);
    this.flashlight.snapToCamera(camera);

    this.enemy.resetForDay(this.day, spawn);

    // Spawn 13–17 valuable loot items (all pure money!)
    const spots = [...this.map.lootSpawnCoords].sort(() => Math.random() - 0.5);
    const lootCount = Math.min(spots.length, 13 + this.day);
    for (let i = 0; i < lootCount; i++) {
      const sp = spots[i];
      const poolIdx = Math.min(
        LOOT_CATALOG.length - 1,
        Math.floor(Math.pow(Math.random(), this.day >= 3 ? 1.45 : 1.0) * LOOT_CATALOG.length)
      );
      const spec = LOOT_CATALOG[poolIdx];
      this._spawnLootItem(spec, sp.x + (Math.random() - 0.5) * 0.7, sp.z + (Math.random() - 0.5) * 0.7);
    }

    this.phase = 'PLAYING';
  }

  _spawnLootItem(spec, x, z) {
    const group = new THREE.Group();
    const src = this.map.models[spec.model];
    if (src) {
      const m = src.clone(true);
      m.scale.setScalar(spec.scale);
      const box = new THREE.Box3().setFromObject(m);
      m.position.y = -box.min.y;
      m.traverse((c) => {
        if (c.isMesh) {
          c.castShadow = true;
          c.receiveShadow = true;
        }
      });
      group.add(m);
    } else {
      const fb = new THREE.Mesh(
        new THREE.BoxGeometry(0.26, 0.2, 0.26),
        new THREE.MeshStandardMaterial({ color: 0xaa9955, roughness: 0.3, metalness: 0.8 })
      );
      fb.position.y = 0.1;
      group.add(fb);
    }

    const glint = new THREE.Mesh(
      new THREE.SphereGeometry(0.022, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xe6d48a })
    );
    glint.position.y = 0.22;
    group.add(glint);

    group.position.set(x, 0.01, z);
    group.rotation.y = Math.random() * Math.PI * 2;
    this.map.scene.add(group);

    this.worldLoot.push({
      mesh: group,
      glint,
      data: { ...spec, type: 'loot' },
      position: group.position,
      picked: false,
    });
  }

  _findLookInteractable(camera) {
    camera.getWorldDirection(this._camDir);
    let best = null;
    let bestScore = -1;

    for (const b of this.map.breakers) {
      if (b.pulled) continue;
      const toB = b.position.clone().sub(camera.position);
      const dist = toB.length();
      if (dist > 2.55) continue;
      const dot = toB.divideScalar(dist).dot(this._camDir);
      if (dot > 0.78 && dot > bestScore) {
        bestScore = dot;
        best = {
          type: 'breaker',
          label: b.id === 'west' ? '西侧电闸' : '东侧电闸',
          sub: '未合闸',
          target: b,
        };
      }
    }

    for (const item of this.worldLoot) {
      if (item.picked) continue;
      const itemPos = item.position.clone();
      itemPos.y += 0.22;
      const toI = itemPos.sub(camera.position);
      const dist = toI.length();
      if (dist > 2.6) continue;
      const dot = toI.divideScalar(dist).dot(this._camDir);
      if (dot > 0.84 && dot > bestScore) {
        bestScore = dot;
        const full = this.findEmptyLootSlot() === -1;
        best = {
          type: 'loot',
          label: `${item.data.name}  $${item.data.value}`,
          sub: full ? '已满 · Q 丢弃' : '',
          target: item,
        };
      }
    }

    return best;
  }

  interact(camera, playerPos) {
    if (this.phase !== 'PLAYING') return false;
    const target = this._findLookInteractable(camera);
    if (!target) return false;

    if (target.type === 'breaker') {
      const b = target.target;
      if (this.map.pullBreaker(b)) {
        this.sound.playBreakerPull(b.position);
        const west = this.map.breakers[0].pulled;
        const east = this.map.breakers[1].pulled;
        if (west && east && !this.extractionArmed) {
          this.extractionArmed = true;
          this.extractionTimer = EXTRACTION_SECONDS;
          this.klaxonTimer = 0.2;
        }
        this.map.updateAtriumDisplay(west, east, this.extractionTimer);
        return true;
      }
    } else if (target.type === 'loot') {
      const slotIdx = this.findEmptyLootSlot();
      if (slotIdx === -1) {
        this.sound.playFlashlightClick('dead', null);
        return false;
      }
      const item = target.target;
      item.picked = true;
      item.mesh.visible = false;
      this.lootSlots[slotIdx] = { ...item.data };
      this.sound.playPickup(playerPos);
      return true;
    }
    return false;
  }

  dropSelectedLoot(camera, playerPos) {
    if (this.phase !== 'PLAYING') return;
    const item = this.lootSlots[this.selectedLootSlot];
    if (!item) return;

    camera.getWorldDirection(this._camDir);
    const dropX = playerPos.x + this._camDir.x * 0.7;
    const dropZ = playerPos.z + this._camDir.z * 0.7;
    this._spawnLootItem(item, dropX, dropZ);
    this.lootSlots[this.selectedLootSlot] = null;
    this.sound.playThrow(new THREE.Vector3(dropX, 0.2, dropZ));
  }

  // Use active equipment [Left Click]
  useActiveEquip(camera, playerPos) {
    if (this.phase !== 'PLAYING') return false;
    let slotIdx = this.selectedEquipSlot;
    if (!this.equipSlots[slotIdx]) {
      // Auto-fallback to other equipment slot if selected is empty
      slotIdx = slotIdx === 0 ? 1 : 0;
      if (!this.equipSlots[slotIdx]) return false;
      this.selectedEquipSlot = slotIdx;
    }
    const item = this.equipSlots[slotIdx];

    camera.getWorldDirection(this._camDir);
    const throwPos = new THREE.Vector3(
      playerPos.x + this._camDir.x * 1.15,
      0.08,
      playerPos.z + this._camDir.z * 1.15
    );
    const walkable = this.map.isWalkable(
      Math.round(throwPos.x / 3.2 + 7),
      Math.round(throwPos.z / 3.2 + 7)
    );
    if (!walkable) throwPos.set(playerPos.x, 0.08, playerPos.z);

    if (item.id === 'glowstick') {
      const stick = new THREE.Mesh(
        new THREE.CylinderGeometry(0.018, 0.018, 0.22, 8),
        new THREE.MeshStandardMaterial({
          color: 0x30ff48,
          emissive: 0x3cff58,
          emissiveIntensity: 8.0,
          roughness: 0.2,
        })
      );
      stick.rotation.z = Math.PI / 2;
      stick.rotation.y = Math.random() * Math.PI;
      stick.position.set(throwPos.x, 0.025, throwPos.z);

      const light = new THREE.PointLight(0x4dff68, 2.2, 7.8, 2.0);
      light.position.set(throwPos.x, 0.22, throwPos.z);
      this.map.scene.add(stick, light);
      this.activeGlowsticks.push({ mesh: stick, light, life: 160.0 });
      this.sound.playThrow(throwPos);
      this.equipSlots[slotIdx] = null;
      return true;
    }

    if (item.id === 'flare') {
      // Blazing high-intensity white flare — freezes LightFreezeStalker in a 6.2m radius for 18 seconds!
      const tube = new THREE.Mesh(
        new THREE.CylinderGeometry(0.022, 0.022, 0.24, 8),
        new THREE.MeshStandardMaterial({
          color: 0xfff8e6,
          emissive: 0xfff2cc,
          emissiveIntensity: 26.0,
          roughness: 0.1,
        })
      );
      tube.rotation.z = Math.PI / 2;
      tube.rotation.y = Math.random() * Math.PI;
      tube.position.set(throwPos.x, 0.03, throwPos.z);

      const light = new THREE.PointLight(0xfff4dc, 22.0, 14.0, 2.0);
      light.position.set(throwPos.x, 0.32, throwPos.z);
      this.map.scene.add(tube, light);
      this.activeFlares.push({ mesh: tube, light, pos: throwPos.clone(), life: 18.0 });
      this.sound.playFlareIgnite(throwPos);
      this.equipSlots[slotIdx] = null;
      return true;
    }

    if (item.id === 'decoy') {
      const group = new THREE.Group();
      const src = this.map.models.alarm_clock;
      if (src) {
        const m = src.clone(true);
        m.scale.setScalar(1.25);
        group.add(m);
      } else {
        group.add(
          new THREE.Mesh(
            new THREE.CylinderGeometry(0.09, 0.09, 0.14, 10),
            new THREE.MeshStandardMaterial({ color: 0xcc4433, roughness: 0.4 })
          )
        );
      }
      group.position.set(throwPos.x, 0.02, throwPos.z);
      this.map.scene.add(group);
      this.activeDecoys.push({
        mesh: group,
        pos: group.position.clone(),
        armTimer: 2.0,
        ringTimer: 9.5,
        tickAcc: 0,
      });
      this.sound.playThrow(throwPos);
      this.equipSlots[slotIdx] = null;
      return true;
    }

    if (item.id === 'ping') {
      let target = this.map.extractionCenter.clone();
      let bestDist = Infinity;
      for (const b of this.map.breakers) {
        if (!b.pulled) {
          const d = b.position.distanceTo(playerPos);
          if (d < bestDist) {
            bestDist = d;
            target = b.position.clone();
          }
        }
      }
      this.pingTarget = target;
      this.pingTimer = 4.8;
      this.sound.playSensorPing();
      this.equipSlots[slotIdx] = null;
      return true;
    }

    return false;
  }

  buyEquipment(eqId) {
    const eq = SHOP_EQUIPMENT.find((e) => e.id === eqId);
    if (!eq || this.cash < eq.price) return false;
    if (eq.kind === 'passive') {
      if (eq.id === 'boots' && this.hasSoftBoots) return false;
      this.cash -= eq.price;
      if (eq.id === 'boots') this.hasSoftBoots = true;
      return true;
    }
    const slotIdx = this.findEmptyEquipSlot();
    if (slotIdx === -1) return false;
    this.cash -= eq.price;
    this.equipSlots[slotIdx] = { ...eq };
    return true;
  }

  _completeExtraction() {
    this.sound.playExtractSuccess();
    let lootSum = 0;
    for (let i = 0; i < 4; i++) {
      if (this.lootSlots[i]) {
        lootSum += this.lootSlots[i].value;
        this.lootSlots[i] = null;
      }
    }

    const quota = this.getQuota();
    this.totalEarned += lootSum;
    const available = this.cash + lootSum;

    if (available < quota) {
      this.phase = 'GAMEOVER';
      this.failReason = 'QUOTA';
      return { outcome: 'QUOTA_FAILED', lootSum, quota, available };
    }

    this.cash = available - quota;

    if (this.day >= DAY_QUOTAS.length) {
      this.phase = 'VICTORY';
      return { outcome: 'VICTORY', lootSum, quota, cash: this.cash };
    }

    this.day++;
    this.phase = 'SHOP';
    return { outcome: 'SHOP', lootSum, quota, cash: this.cash };
  }

  update(dt, elapsed, camera, playerPos) {
    if (this.phase !== 'PLAYING') return null;

    for (const item of this.worldLoot) {
      if (!item.picked && item.glint) {
        const s = 0.75 + 0.35 * Math.sin(elapsed * 3.2 + item.position.x);
        item.glint.scale.setScalar(s);
      }
    }

    for (let i = this.activeGlowsticks.length - 1; i >= 0; i--) {
      const g = this.activeGlowsticks[i];
      g.life -= dt;
      if (g.life < 12.0) g.light.intensity = Math.max(0, (g.life / 12.0) * 2.2);
      if (g.life <= 0) {
        this.map.scene.remove(g.mesh, g.light);
        this.activeGlowsticks.splice(i, 1);
      }
    }

    for (let i = this.activeFlares.length - 1; i >= 0; i--) {
      const f = this.activeFlares[i];
      f.life -= dt;
      const sputter = 0.88 + 0.24 * Math.sin(elapsed * 42 + i);
      const fade = f.life < 3.0 ? Math.max(0, f.life / 3.0) : 1.0;
      f.light.intensity = 22.0 * sputter * fade;
      if (f.life <= 0) {
        this.map.scene.remove(f.mesh, f.light);
        this.activeFlares.splice(i, 1);
      }
    }

    for (let i = this.activeDecoys.length - 1; i >= 0; i--) {
      const d = this.activeDecoys[i];
      if (d.armTimer > 0) {
        d.armTimer -= dt;
      } else {
        d.ringTimer -= dt;
        d.tickAcc -= dt;
        d.mesh.rotation.z = Math.sin(elapsed * 45) * 0.14;
        if (d.tickAcc <= 0) {
          d.tickAcc = 0.55;
          this.sound.playAlarmTick(d.pos);
        }
        if (d.ringTimer <= 0) {
          this.map.scene.remove(d.mesh);
          this.activeDecoys.splice(i, 1);
        }
      }
    }

    if (this.pingTimer > 0) this.pingTimer = Math.max(0, this.pingTimer - dt);

    this.currentInteract = this._findLookInteractable(camera);

    if (this.enemy.caughtPlayer) {
      this.phase = 'JUMPSCARE';
      this.failReason = 'CAUGHT';
      return { outcome: 'JUMPSCARE' };
    }

    // Strict "00" extraction deadline: MUST stand inside Atrium at 00!
    if (this.extractionArmed) {
      this.extractionTimer = Math.max(0, this.extractionTimer - dt);
      this.map.updateAtriumDisplay(true, true, this.extractionTimer);

      this.klaxonTimer -= dt;
      if (this.klaxonTimer <= 0 && this.extractionTimer > 0.5) {
        this.klaxonTimer = this.extractionTimer <= 8 ? 1.5 : 4.5;
        this.sound.playKlaxon(this.map.extractionCenter);
        this.sound.emitNoise(this.map.extractionCenter, 36.0, 2.5, 'breaker');
      }

      if (this.extractionTimer <= 0) {
        if (this.map.isInsideExtraction(playerPos)) {
          return this._completeExtraction();
        } else {
          this.extractionArmed = false;
          this.extractionTimer = -1;
          this.map.resetBreakers();
        }
      }
    }

    return null;
  }
}
