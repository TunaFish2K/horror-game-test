import * as THREE from 'three';

export class BodycamController {
  constructor(camera, domElement, colliders, soundEngine) {
    this.camera = camera;
    this.domElement = domElement;
    this.colliders = colliders;
    this.sound = soundEngine;

    this.position = new THREE.Vector3(0, 1.64, 0);
    this.baseEyeHeight = 1.64;
    this.crouchEyeHeight = 1.14;
    this.currentEyeHeight = 1.64;
    this.radius = 0.36;

    this.targetYaw = 0;
    this.targetPitch = 0;
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;

    // Toggle Sprint (Shift -> resets when player stops walking!) & Toggle Crouch (C)
    this.stamina = 100.0;
    this.exhausted = false;
    this.sprintToggled = false;
    this.crouchToggled = false;
    this.isSprinting = false;
    this.isCrouching = false;
    this.baseFov = 74;

    // 3D Jumpscare camera override
    this.jumpscareActive = false;
    this.jumpscareTimer = 0;
    this.jumpscareTarget = new THREE.Vector3();

    this.keys = new Set();
    this.isLocked = false;
    this.walkCycle = 0;
    this.lastStepHalf = 0;
    this.velocity = new THREE.Vector3();

    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._moveDir = new THREE.Vector3();

    this._bindEvents();
  }

  _bindEvents() {
    document.addEventListener('pointerlockchange', () => {
      this.isLocked = document.pointerLockElement === this.domElement;
    });

    document.addEventListener('mousemove', (e) => {
      if (!this.isLocked || this.jumpscareActive) return;
      const sensitivity = 0.0021;
      const dx = THREE.MathUtils.clamp(e.movementX, -120, 120);
      const dy = THREE.MathUtils.clamp(e.movementY, -120, 120);
      this.targetYaw -= dx * sensitivity;
      this.targetPitch = THREE.MathUtils.clamp(
        this.targetPitch - dy * sensitivity,
        -Math.PI * 0.42,
        Math.PI * 0.42
      );
      this.roll = THREE.MathUtils.clamp(this.roll - dx * 0.00009, -0.02, 0.02);
    });

    window.addEventListener('keydown', (e) => {
      if (!e.repeat && !this.jumpscareActive) {
        if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
          if (!this.exhausted && this.stamina > 5.0) {
            this.sprintToggled = !this.sprintToggled;
            if (this.sprintToggled) this.crouchToggled = false;
          }
        } else if (e.code === 'KeyC') {
          this.crouchToggled = !this.crouchToggled;
          if (this.crouchToggled) this.sprintToggled = false;
        }
      }
      this.keys.add(e.code);
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.sprintToggled = false;
    });
  }

  lock() {
    if (this.domElement.requestPointerLock) {
      try {
        const res = this.domElement.requestPointerLock();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch (_) {}
    }
  }

  unlock() {
    if (document.exitPointerLock && document.pointerLockElement) {
      document.exitPointerLock();
    }
  }

  teleport(pos, yaw = 0, pitch = 0) {
    this.position.copy(pos);
    this.targetYaw = yaw;
    this.yaw = yaw;
    this.targetPitch = pitch;
    this.pitch = pitch;
    this.roll = 0;
    this.stamina = 100.0;
    this.exhausted = false;
    this.sprintToggled = false;
    this.crouchToggled = false;
    this.isSprinting = false;
    this.isCrouching = false;
    this.currentEyeHeight = this.baseEyeHeight;
    this.jumpscareActive = false;
    this.jumpscareTimer = 0;
    this.camera.fov = this.baseFov;
    this.camera.updateProjectionMatrix();
    this.velocity.set(0, 0, 0);
    this._applyCamera(0);
  }

  startJumpscare(monsterHeadWorldPos) {
    this.jumpscareActive = true;
    this.jumpscareTimer = 0;
    this.jumpscareTarget.copy(monsterHeadWorldPos);
    this.velocity.set(0, 0, 0);
    this.sprintToggled = false;
    this.isSprinting = false;
  }

  _collides(x, z) {
    const r = this.radius;
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      if (x + r > c.minX && x - r < c.maxX && z + r > c.minZ && z - r < c.maxZ) {
        return true;
      }
    }
    return false;
  }

  _applyCamera(elapsed, bobY = 0, bobX = 0, bobRoll = 0) {
    const breathAmp = this.stamina < 35 ? 0.015 : 0.007;
    const breathFreq = this.stamina < 35 ? 3.2 : 1.5;
    const breathY = Math.sin(elapsed * breathFreq) * breathAmp;
    const breathRoll = Math.sin(elapsed * 0.85) * 0.005;

    this.camera.position.set(
      this.position.x + bobX,
      this.currentEyeHeight + bobY + breathY,
      this.position.z
    );
    this._euler.set(this.pitch, this.yaw, this.roll + breathRoll + bobRoll, 'YXZ');
    this.camera.quaternion.setFromEuler(this._euler);
  }

  update(dt, elapsed) {
    if (this.jumpscareActive) {
      this.jumpscareTimer += dt;
      const shake = (1.0 - Math.min(1, this.jumpscareTimer / 1.1)) * 0.09;
      this.camera.position.set(
        this.position.x + (Math.random() - 0.5) * shake,
        this.currentEyeHeight + (Math.random() - 0.5) * shake,
        this.position.z + (Math.random() - 0.5) * shake
      );
      this.camera.lookAt(
        this.jumpscareTarget.x + (Math.random() - 0.5) * shake * 1.4,
        this.jumpscareTarget.y + (Math.random() - 0.5) * shake * 1.4,
        this.jumpscareTarget.z + (Math.random() - 0.5) * shake * 1.4
      );
      this.camera.fov += (50 - this.camera.fov) * Math.min(1, dt * 16.0);
      this.camera.updateProjectionMatrix();
      return 0;
    }

    const rotSmooth = Math.min(1, dt * 20.0);
    this.yaw += (this.targetYaw - this.yaw) * rotSmooth;
    this.pitch += (this.targetPitch - this.pitch) * rotSmooth;
    this.roll += (0 - this.roll) * Math.min(1, dt * 7.5);

    const fwd = (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
                (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
    const strafe = (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
                   (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
    const isMovingInput = fwd !== 0 || strafe !== 0;

    // Stopping movement automatically resets sprint back to walk!
    if (!isMovingInput) {
      this.sprintToggled = false;
    }

    this.isCrouching = this.crouchToggled;
    if (this.sprintToggled && !this.exhausted && this.stamina > 0.5 && isMovingInput) {
      this.isSprinting = true;
      this.stamina = Math.max(0, this.stamina - 21.0 * dt);
      if (this.stamina <= 0.5) {
        this.exhausted = true;
        this.sprintToggled = false;
        this.isSprinting = false;
      }
    } else {
      this.isSprinting = false;
      const regen = isMovingInput ? (this.isCrouching ? 16.5 : 12.5) : 22.0;
      this.stamina = Math.min(100.0, this.stamina + regen * dt);
      if (this.exhausted && this.stamina >= 28.0) {
        this.exhausted = false;
      }
    }

    const targetEye = this.isCrouching ? this.crouchEyeHeight : this.baseEyeHeight;
    this.currentEyeHeight += (targetEye - this.currentEyeHeight) * Math.min(1, dt * 10.0);

    const targetFov = this.isSprinting ? 81 : this.isCrouching ? 71 : this.baseFov;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 8.0);
      this.camera.updateProjectionMatrix();
    }

    const maxSpeed = this.isSprinting ? 4.55 : this.isCrouching ? 1.50 : 2.75;

    this._forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this._moveDir.set(0, 0, 0);
    this._moveDir.addScaledVector(this._forward, fwd);
    this._moveDir.addScaledVector(this._right, strafe);
    if (this._moveDir.lengthSq() > 0.001) {
      this._moveDir.normalize().multiplyScalar(maxSpeed);
    }

    const accel = Math.min(1, dt * 12.0);
    this.velocity.lerp(this._moveDir, accel);

    const nextX = this.position.x + this.velocity.x * dt;
    if (!this._collides(nextX, this.position.z)) {
      this.position.x = nextX;
    } else {
      this.velocity.x = 0;
    }

    const nextZ = this.position.z + this.velocity.z * dt;
    if (!this._collides(this.position.x, nextZ)) {
      this.position.z = nextZ;
    } else {
      this.velocity.z = 0;
    }

    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    let bobY = 0;
    let bobX = 0;
    let bobRoll = 0;

    if (speed > 0.15) {
      const freq = this.isSprinting ? 12.6 : this.isCrouching ? 5.6 : 8.5;
      this.walkCycle += dt * freq;
      const amp = THREE.MathUtils.clamp(speed / 3.2, 0, 1.35) * (this.isCrouching ? 0.42 : 1.0);
      bobY = Math.sin(this.walkCycle * 2.0) * 0.038 * amp;
      bobX = Math.cos(this.walkCycle) * 0.018 * amp;
      bobRoll = Math.cos(this.walkCycle) * 0.012 * amp;

      const halfStep = Math.floor((this.walkCycle + Math.PI * 0.5) / Math.PI);
      if (halfStep !== this.lastStepHalf) {
        this.lastStepHalf = halfStep;
        if (this.sound) {
          this.sound.playFootstep(this.position, this.isCrouching, this.isSprinting);
        }
      }
    }

    this._applyCamera(elapsed, bobY, bobX, bobRoll);
    return this.walkCycle;
  }
}
