import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { assetUrl } from '../utils/assetUrl.js';

function stripRootMotion(clip) {
  for (const track of clip.tracks) {
    if (
      track.name.endsWith('.position') &&
      (track.name.includes('Root') || track.name.includes('Hips') || track.name.includes('mixamorigHips'))
    ) {
      for (let i = 0; i < track.values.length; i += 3) {
        track.values[i] = track.values[0];
        track.values[i + 2] = track.values[2];
      }
    }
  }
}

// =========================================================================
// MONSTER A: SOUND & LIGHT HUNTER (Day 1+, zombie_hazmat.glb)
// - Patrols with slow heavy dragging footsteps.
// - The instant it spots you OR your bright flashlight wall-spot (23m!),
//   it ROARS and bursts into frantic SPRINTING footsteps (3.70 m/s > walk!).
// - When losing target after searching last-known corner, lets out a distinct
//   low frustrated groan/exhale and returns to slow dragging patrol!
// =========================================================================
class SoundHunter {
  constructor(facilityMap, soundEngine) {
    this.map = facilityMap;
    this.sound = soundEngine;

    this.root = new THREE.Group();
    this.model = null;
    this.mixer = null;
    this.actions = {};
    this.currentAction = null;

    this.state = 'PATROL';
    this.position = new THREE.Vector3();
    this.yaw = 0;

    this.path = [];
    this.repathTimer = 0;
    this.investigateTarget = null;
    this.investigateTimer = 0;
    this.chaseMemoryTimer = 0;
    this.stepTimer = 0;
    this.breathTimer = 2.0;

    this.dayDifficulty = 1;
    this.caughtPlayer = false;

    this._toTarget = new THREE.Vector3();
    this._forward = new THREE.Vector3();

    this.sound.onNoise((evt) => this._onNoiseHeard(evt));
  }

  async load() {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.loadAsync(assetUrl('/assets/models/enemy/zombie_hazmat.glb'));
    this.model = gltf.scene;

    const box = new THREE.Box3().setFromObject(this.model);
    const height = Math.max(0.1, box.max.y - box.min.y);
    const scale = 1.92 / height;
    this.model.scale.setScalar(scale);
    this.model.position.y = -box.min.y * scale;

    this.model.traverse((c) => {
      if (c.isMesh) {
        c.castShadow = true;
        c.receiveShadow = true;
        if (c.material) c.material.envMapIntensity = 0.12;
      }
    });

    this.root.add(this.model);
    this.map.scene.add(this.root);

    this.mixer = new THREE.AnimationMixer(this.model);
    for (const clip of gltf.animations || []) {
      stripRootMotion(clip);
      this.actions[clip.name] = this.mixer.clipAction(clip);
    }
    this._playAnim('Zombie_Idle');
  }

  _playAnim(name, speed = 1.0) {
    const next = this.actions[name];
    if (!next) return;
    next.setEffectiveTimeScale(speed);
    if (this.currentAction === next) return;
    next.reset().fadeIn(0.20).play();
    if (this.currentAction) this.currentAction.fadeOut(0.20);
    this.currentAction = next;
  }

  reset(day, spawnPos) {
    this.dayDifficulty = day;
    this.caughtPlayer = false;
    this.state = 'PATROL';
    this.path = [];
    this.investigateTarget = null;
    this.investigateTimer = 0;
    this.chaseMemoryTimer = 0;
    this.position.set(spawnPos.x, 0, spawnPos.z);
    this.root.position.copy(this.position);
    this.root.rotation.set(0, 0, 0);
    this.root.visible = true;
    this._pickNextPatrol();
  }

  _onNoiseHeard(evt) {
    if (this.caughtPlayer || this.state === 'ATTACK' || !this.root.visible) return;
    const dist = Math.hypot(evt.position.x - this.position.x, evt.position.z - this.position.z);
    const walls = this.map.countWalls(this.position, evt.position);
    const wallFactor = walls === 0 ? 1.15 : walls === 1 ? 0.88 : 0.65;
    const effectiveRadius = evt.radius * wallFactor * (1 + (this.dayDifficulty - 1) * 0.05);
    if (dist > effectiveRadius) return;

    // Loud alarm decoy overrides active chase & pulls Hunter directly away!
    if (evt.source === 'decoy' && evt.priority >= 3.0) {
      this.investigateTarget = evt.position.clone();
      this.investigateTimer = 8.5;
      this.state = 'INVESTIGATE';
      this.chaseMemoryTimer = 0;
      this.path = this.map.findPath(this.position, this.investigateTarget);
      return;
    }

    // Monster B burning screech draws Hunter aggressively!
    if (evt.source === 'monster_b') {
      if (this.state !== 'CHASE') this.sound.playEnemySpot(this.position);
      this.state = 'CHASE';
      this.investigateTarget = evt.position.clone();
      this.chaseMemoryTimer = 4.5;
      this.path = this.map.findPath(this.position, this.investigateTarget);
      return;
    }

    if (this.state === 'CHASE' && evt.source === 'player') {
      // Only refresh chase target on loud noises (sprint/walk/flashlight ON), never silent crouch!
      this.investigateTarget = evt.position.clone();
      this.chaseMemoryTimer = Math.max(this.chaseMemoryTimer, 2.8);
      return;
    }

    this.investigateTarget = evt.position.clone();
    this.investigateTimer = evt.source === 'breaker' ? 12.0 : 7.0;
    this.state = 'INVESTIGATE';
    this.path = this.map.findPath(this.position, this.investigateTarget);
  }

  _pickNextPatrol() {
    if (this.map.patrolNodes.length === 0) return;
    const target = this.map.patrolNodes[Math.floor(Math.random() * this.map.patrolNodes.length)];
    this.path = this.map.findPath(this.position, target);
  }

  _senseLightAndPlayer(playerPos, flashlight, playerCrouching, lightExposure = 0) {
    const dist = Math.hypot(playerPos.x - this.position.x, playerPos.z - this.position.z);
    let seesPlayer = false;
    let seesLightSpot = false;

    if (dist < 24.0 && this.map.hasSightLine(this.position, playerPos)) {
      this._toTarget.set(playerPos.x - this.position.x, 0, playerPos.z - this.position.z).normalize();
      this._forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
      const inFront = this._forward.dot(this._toTarget) > 0.05 || dist < 1.3;
      if (inFront) {
        // 1. Flashlight ON -> spotted up to 22.5m!
        // 2. Standing under map lights / armed Atrium / Bright Flare -> exposed up to ~11.5m even if crouched!
        // 3. Flashlight OFF + hidden in dark shadow / behind pillar -> < 0.88m when crouched (lets it walk right past you!)
        let range;
        if (flashlight.isOn) {
          range = 22.5;
        } else if (lightExposure > 0.14) {
          range = THREE.MathUtils.lerp(playerCrouching ? 1.8 : 3.2, 11.8, lightExposure);
        } else {
          range = playerCrouching ? 0.88 : 2.15;
        }
        if (dist < range) seesPlayer = true;
      }
    }

    // Corner light-leak detection: sees bright flashlight reflection hitting walls up to 23m away!
    if (!seesPlayer && flashlight.isOn && flashlight.hasHitPoint) {
      const spotDist = Math.hypot(
        flashlight.hitPoint.x - this.position.x,
        flashlight.hitPoint.z - this.position.z
      );
      if (spotDist < 23.0 && this.map.hasSightLine(this.position, flashlight.hitPoint)) {
        seesLightSpot = true;
      }
    }

    return { seesPlayer, seesLightSpot, dist };
  }

  update(dt, playerPos, flashlight, extractionArmed, playerCrouching = false, lightExposure = 0) {
    if (this.mixer) this.mixer.update(dt);
    if (this.caughtPlayer || !this.root.visible) return false;

    this.repathTimer -= dt;
    this.breathTimer -= dt;

    const { seesPlayer, seesLightSpot, dist } = this._senseLightAndPlayer(
      playerPos,
      flashlight,
      playerCrouching,
      lightExposure
    );

    // Tightened true-contact catch radius (0.95m) so crouching against a dark wall lets Hunter pass safely!
    if (dist < 0.95) {
      this.caughtPlayer = true;
      this.state = 'ATTACK';
      this._playAnim('Zombie_Skill', 1.45);
      return true;
    }

    if (seesPlayer) {
      if (this.state !== 'CHASE') {
        this.sound.playEnemySpot(this.position);
      }
      this.state = 'CHASE';
      this.chaseMemoryTimer = 2.6;
      this.investigateTarget = playerPos.clone();
    } else if (seesLightSpot && this.state !== 'CHASE') {
      if (this.state === 'PATROL') this.sound.playEnemySpot(this.position);
      this.state = 'INVESTIGATE';
      this.investigateTarget = flashlight.hitPoint.clone();
      this.investigateTimer = 5.5;
    } else if (this.state === 'CHASE') {
      // Once sight is broken & player stays dark/quiet, Hunter only rushes last-known corner then searches!
      const loseRate = (!flashlight.isOn && playerCrouching && lightExposure < 0.15) ? 1.8 : 1.0;
      this.chaseMemoryTimer -= dt * loseRate;
      if (this.chaseMemoryTimer <= 0) {
        this.sound.playEnemyLoseTarget(this.position);
        this.state = 'INVESTIGATE';
        this.investigateTimer = 2.8;
      }
    }

    const dayBoost = 1 + (this.dayDifficulty - 1) * 0.05;
    const speed =
      this.state === 'CHASE'
        ? 3.70 * dayBoost
        : this.state === 'INVESTIGATE'
          ? 2.45 * dayBoost
          : 1.62 * dayBoost;

    if (this.repathTimer <= 0) {
      this.repathTimer = this.state === 'CHASE' ? 0.30 : 0.85;
      if ((this.state === 'CHASE' || this.state === 'INVESTIGATE') && this.investigateTarget) {
        this.path = this.map.findPath(this.position, this.investigateTarget);
      } else if (this.path.length === 0) {
        if (extractionArmed && Math.random() < 0.65) {
          this.path = this.map.findPath(this.position, this.map.extractionCenter);
        } else {
          this._pickNextPatrol();
        }
      }
    }

    let moving = false;
    if (this.path.length > 0) {
      const wp = this.path[0];
      const dx = wp.x - this.position.x;
      const dz = wp.z - this.position.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.35) {
        this.path.shift();
      } else {
        moving = true;
        const step = Math.min(d, speed * dt);
        this.position.x += (dx / d) * step;
        this.position.z += (dz / d) * step;
        const targetYaw = Math.atan2(dx, dz);
        let diff = targetYaw - this.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.yaw += diff * Math.min(1, dt * 9.0);
      }
    } else if (this.state === 'INVESTIGATE') {
      // Arrived at last-known corner: pause & look left/right before giving up with a frustrated groan!
      this.investigateTimer -= dt;
      this.yaw += Math.sin(this.investigateTimer * 2.6) * dt * 1.4;
      if (this.investigateTimer <= 0) {
        this.sound.playEnemyLoseTarget(this.position);
        this.state = 'PATROL';
        this._pickNextPatrol();
      }
    }

    this.root.position.copy(this.position);
    this.root.rotation.y = this.yaw;

    if (moving) {
      const isChase = this.state === 'CHASE';
      this._playAnim('Zombie_Walk_Root', isChase ? 1.85 : 0.95);
      this.stepTimer -= dt;
      if (this.stepTimer <= 0) {
        // Distinct audio cadence: frantic rapid heavy sprinting vs slow dragging patrol!
        this.stepTimer = isChase ? 0.27 : 0.68;
        this.sound.playEnemyStep(this.position, isChase);
      }
    } else {
      this._playAnim('Zombie_Idle', 1.0);
    }

    if (this.breathTimer <= 0 && dist < 16) {
      this.breathTimer = 3.5 + Math.random() * 3.0;
      this.sound.playEnemyBreath(this.position);
    }
    return false;
  }
}

// =========================================================================
// MONSTER B: B1 CORNER-LURKING LIGHT-BURN STALKER (Day 2+, weeping_stalker.glb)
// - Crouches silently in dark corners/alcoves when undetected (LURK).
// - When player enters sight/range without shining light on it: dry joint-click
//   telegraph -> Foxy-style extreme-speed sprint charge (4.75 m/s)!
// - Counter: hold flashlight steadily on it (or drop Bright Flare) for 1.6s!
//   While burning, it freezes, twitches violently, and emits a loud metallic
//   screech (28m noise drawing Monster A straight to you!).
// - At 1.6s, it snaps/vanishes and IMMEDIATELY teleports to another dark corner
//   elsewhere in the building to crouch & lurk again (zero cooldown!).
// =========================================================================
class LightBurnLurker {
  constructor(facilityMap, soundEngine) {
    this.map = facilityMap;
    this.sound = soundEngine;

    this.root = new THREE.Group();
    this.model = null;
    this.mixer = null;
    this.actions = {};
    this.currentAction = null;

    this.active = false;
    this.state = 'LURK'; // LURK | TELEGRAPH | CHARGE | BURNING
    this.caughtPlayer = false;

    this.position = new THREE.Vector3();
    this.yaw = 0;
    this.path = [];
    this.repathTimer = 0;
    this.telegraphTimer = 0;
    this.burnProgress = 0; // Needs 1.6s continuous light exposure to banish!
    this.screechTimer = 0;
    this.clickTimer = 0;
    this.dayDifficulty = 2;

    this._fromFlash = new THREE.Vector3();
  }

  async load() {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(assetUrl('/assets/models/enemy/weeping_stalker.glb'));
    this.model = gltf.scene;

    const box = new THREE.Box3().setFromObject(this.model);
    const height = Math.max(0.1, box.max.y - box.min.y);
    const scale = 2.02 / height;
    this.model.scale.setScalar(scale);
    this.model.position.y = -box.min.y * scale;

    const shellMat = new THREE.MeshStandardMaterial({
      color: 0x8e9184,
      map: this.map.materials.plaster?.map || null,
      normalMap: this.map.materials.plaster?.normalMap || null,
      roughness: 0.85,
      metalness: 0.15,
    });
    const jointMat = new THREE.MeshStandardMaterial({
      color: 0x161814,
      roughness: 0.45,
      metalness: 0.82,
    });

    this.model.traverse((c) => {
      if (c.isMesh) {
        c.castShadow = true;
        c.receiveShadow = true;
        c.material = c.name.includes('Joint') || c.name.includes('001') ? jointMat : shellMat;
      }
    });

    this.root.add(this.model);
    this.root.visible = false;
    this.map.scene.add(this.root);

    this.mixer = new THREE.AnimationMixer(this.model);
    for (const clip of gltf.animations || []) {
      stripRootMotion(clip);
      this.actions[clip.name] = this.mixer.clipAction(clip);
    }
    this._playAnim('sad_pose');
  }

  _playAnim(name, speed = 1.0) {
    const next = this.actions[name];
    if (!next) return;
    next.setEffectiveTimeScale(speed);
    if (this.currentAction === next) return;
    next.reset().fadeIn(0.14).play();
    if (this.currentAction) this.currentAction.fadeOut(0.14);
    this.currentAction = next;
  }

  _pickDarkCorner(avoidPos) {
    // Prefer dark loot/corner alcoves at least 12m away from player
    const candidates = [...this.map.lootSpawnCoords, ...this.map.patrolNodes].filter((p) => {
      const d = Math.hypot(p.x - avoidPos.x, p.z - avoidPos.z);
      return d > 12.0;
    });
    const pool = candidates.length > 0 ? candidates : this.map.patrolNodes;
    const pick = pool[Math.floor(Math.random() * pool.length)] || new THREE.Vector3();
    return pick.clone();
  }

  _relocateToLurk(playerPos) {
    const corner = this._pickDarkCorner(playerPos);
    this.position.set(corner.x, 0, corner.z);
    this.root.position.copy(this.position);
    this.root.rotation.set(0, Math.random() * Math.PI * 2, 0);
    this.model.position.y = -0.35; // Low crouched stalking silhouette in the corner!
    this.state = 'LURK';
    this.burnProgress = 0;
    this.path = [];
    this._playAnim('sad_pose', 0.25);
  }

  reset(day, playerSpawnPos, enabled) {
    this.dayDifficulty = day;
    this.active = enabled;
    this.caughtPlayer = false;
    this.root.visible = enabled;
    if (enabled) {
      this._relocateToLurk(playerSpawnPos);
    }
  }

  _isHitByStrongLight(flashlight, activeFlares) {
    // 1. Player's flashlight beam directly hitting it
    if (flashlight.isOn && flashlight.powerCurve > 0.25) {
      const targetPos = new THREE.Vector3(this.position.x, 1.25, this.position.z);
      this._fromFlash.subVectors(targetPos, flashlight.origin);
      const dist = this._fromFlash.length();
      if (dist < 21.0) {
        this._fromFlash.divideScalar(Math.max(dist, 0.001));
        if (this._fromFlash.dot(flashlight.direction) > 0.80 && this.map.hasSightLine(flashlight.origin, this.position)) {
          return true;
        }
      }
    }

    // 2. Dropped Portable Bright Flare (substitutes for player flashlight so you can flee dark!)
    if (activeFlares) {
      for (const fl of activeFlares) {
        const d = Math.hypot(fl.pos.x - this.position.x, fl.pos.z - this.position.z);
        if (d < 6.5 && this.map.hasSightLine(fl.pos, this.position)) {
          return true;
        }
      }
    }

    return false;
  }

  update(dt, playerPos, flashlight, activeFlares) {
    if (!this.active || this.caughtPlayer) return false;

    const dist = Math.hypot(playerPos.x - this.position.x, playerPos.z - this.position.z);
    const hasLOS = dist < 18.0 && this.map.hasSightLine(this.position, playerPos);
    const lit = this._isHitByStrongLight(flashlight, activeFlares);

    // Hit by flashlight or Bright Flare -> FREEZE + VIOLENT TWITCH + LOUD SCREECH (draws Monster A!) -> VANISH at 1.6s!
    if (lit) {
      if (this.state !== 'BURNING') {
        this.state = 'BURNING';
        this.screechTimer = 0;
        this.model.position.y = 0;
        this._playAnim('sad_pose', 0.0);
      }

      this.burnProgress += dt;
      this.screechTimer -= dt;
      // Violent metallic twitch while burning in the beam!
      this.root.rotation.z = (Math.random() - 0.5) * 0.24;
      this.root.position.set(
        this.position.x + (Math.random() - 0.5) * 0.08,
        0,
        this.position.z + (Math.random() - 0.5) * 0.08
      );

      if (this.screechTimer <= 0) {
        this.screechTimer = 0.65;
        this.sound.playLightBurnScreech(this.position);
      }

      // Banished! Twitch snap -> vanish -> immediately teleport to another dark corner to lurk!
      if (this.burnProgress >= 1.6) {
        this.sound.playMonsterBVanish(this.position);
        this._relocateToLurk(playerPos);
      }
      return false;
    }

    // Not lit: reset twitch offset & decay burn progress rapidly if player chickened out early!
    this.root.rotation.z = 0;
    this.burnProgress = Math.max(0, this.burnProgress - dt * 1.4);

    if (this.state === 'BURNING') {
      // Released before 1.6s finished -> immediately resumes aggressive charge!
      this.state = 'CHARGE';
      this.model.position.y = 0;
    }

    if (this.state === 'LURK') {
      if (this.mixer) this.mixer.update(dt * 0.25);
      // Crouching silently in the corner; occasionally emits a faint creepy joint click if player is nearby
      this.clickTimer -= dt;
      if (this.clickTimer <= 0 && dist < 11) {
        this.clickTimer = 2.8 + Math.random() * 2.5;
        this.sound.playJointClick(this.position, false);
      }
      // Trigger ambush when player enters corridor sightline (< 13m) or stumbles close (< 7m)
      if (hasLOS && dist < 13.0) {
        this.state = 'TELEGRAPH';
        this.telegraphTimer = 0.72;
        this.model.position.y = 0;
        this.yaw = Math.atan2(playerPos.x - this.position.x, playerPos.z - this.position.z);
        this.root.rotation.y = this.yaw;
        this.sound.playJointClick(this.position, true);
      }
      return false;
    }

    if (this.state === 'TELEGRAPH') {
      // Brief creepy rise & metallic twitch before Foxy-style sprint charge!
      this.telegraphTimer -= dt;
      this.root.rotation.z = Math.sin(this.telegraphTimer * 45) * 0.1;
      if (this.telegraphTimer <= 0) {
        this.root.rotation.z = 0;
        this.state = 'CHARGE';
        this.path = this.map.findPath(this.position, playerPos);
      }
      return false;
    }

    // STATE === 'CHARGE': Foxy-style extreme-speed sprint!
    if (this.mixer) this.mixer.update(dt);

    if (dist < 1.24) {
      this.caughtPlayer = true;
      this._playAnim('run', 1.6);
      return true;
    }

    this.repathTimer -= dt;
    if (this.repathTimer <= 0) {
      this.repathTimer = 0.28;
      this.path = this.map.findPath(this.position, playerPos);
    }

    const speed = 4.75 + (this.dayDifficulty - 2) * 0.15;
    if (this.path.length > 0) {
      const wp = this.path[0];
      const dx = wp.x - this.position.x;
      const dz = wp.z - this.position.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.35) {
        this.path.shift();
      } else {
        const step = Math.min(d, speed * dt);
        this.position.x += (dx / d) * step;
        this.position.z += (dz / d) * step;
        const targetYaw = Math.atan2(dx, dz);
        let diff = targetYaw - this.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.yaw += diff * Math.min(1, dt * 12.0);
      }
      this._playAnim('run', 1.55);
      this.clickTimer -= dt;
      if (this.clickTimer <= 0) {
        this.clickTimer = 0.24;
        this.sound.playJointClick(this.position, true);
      }
    } else if (dist > 18) {
      // If somehow lost far away, relocate to a new dark corner
      this._relocateToLurk(playerPos);
    }

    this.root.position.copy(this.position);
    this.root.rotation.y = this.yaw;
    return false;
  }
}

export class EnemyAI {
  constructor(facilityMap, soundEngine) {
    this.map = facilityMap;
    this.sound = soundEngine;
    this.hunter = new SoundHunter(facilityMap, soundEngine);
    this.stalker = new LightBurnLurker(facilityMap, soundEngine);
    this.caughtPlayer = false;
    this.caughtBy = null;
    this.jumpscareElapsed = 0;

    this.jumpscareLight = new THREE.PointLight(0xff4028, 0, 5.5, 1.5);
    this.map.scene.add(this.jumpscareLight);
  }

  async load() {
    await Promise.all([this.hunter.load(), this.stalker.load()]);
  }

  resetForDay(day, playerSpawnPos) {
    this.caughtPlayer = false;
    this.caughtBy = null;
    this.jumpscareElapsed = 0;
    this.jumpscareLight.intensity = 0;

    const sorted = [...this.map.patrolNodes].sort(
      (a, b) => b.distanceTo(playerSpawnPos) - a.distanceTo(playerSpawnPos)
    );
    const hunterPos = sorted[0] || new THREE.Vector3();

    this.hunter.reset(day, hunterPos);
    this.stalker.reset(day, playerSpawnPos, day >= 2);
  }

  triggerJumpscarePose(camera) {
    const monster = this.caughtBy === 'stalker' ? this.stalker : this.hunter;
    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 0.001) fwd.set(0, 0, -1);
    fwd.normalize();

    const pos = camera.position.clone().addScaledVector(fwd, 0.76);
    monster.position.set(pos.x, 0, pos.z);
    monster.root.position.set(pos.x, 0, pos.z);
    if (monster.model) monster.model.position.y = 0;
    monster.yaw = Math.atan2(camera.position.x - pos.x, camera.position.z - pos.z);
    monster.root.rotation.y = monster.yaw;

    const headWorld = new THREE.Vector3(pos.x, this.caughtBy === 'stalker' ? 1.72 : 1.56, pos.z);
    this.jumpscareLight.position.copy(camera.position).addScaledVector(fwd, 0.30);
    this.jumpscareLight.intensity = 22.0;
    this.sound.playJumpscare();
    return headWorld;
  }

  updateJumpscare(dt) {
    this.jumpscareElapsed += dt;
    const monster = this.caughtBy === 'stalker' ? this.stalker : this.hunter;
    if (monster.mixer) monster.mixer.update(dt * 1.45);
    const strobe = Math.sin(this.jumpscareElapsed * 58.0) > 0 ? 1.0 : 0.22;
    this.jumpscareLight.color.setHex(Math.sin(this.jumpscareElapsed * 35.0) > 0 ? 0xff3824 : 0xfff0d8);
    this.jumpscareLight.intensity = 24.0 * strobe;
    monster.root.rotation.z = (Math.random() - 0.5) * 0.18;
  }

  update(dt, playerPos, flashlight, extractionArmed = false, activeFlares = null, playerCrouching = false, lightExposure = 0) {
    if (this.caughtPlayer) return false;
    const c1 = this.hunter.update(dt, playerPos, flashlight, extractionArmed, playerCrouching, lightExposure);
    const c2 = this.stalker.update(dt, playerPos, flashlight, activeFlares);
    if (c1) {
      this.caughtPlayer = true;
      this.caughtBy = 'hunter';
      return true;
    }
    if (c2) {
      this.caughtPlayer = true;
      this.caughtBy = 'stalker';
      return true;
    }
    return false;
  }
}
