import * as THREE from 'three';

function createFlashlightCookieTexture() {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const cx = size / 2;
  const cy = size / 2;

  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);

  const spill = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.49);
  spill.addColorStop(0.0, 'rgba(255, 253, 246, 1.0)');
  spill.addColorStop(0.16, 'rgba(255, 249, 236, 0.94)');
  spill.addColorStop(0.28, 'rgba(242, 232, 212, 0.56)');
  spill.addColorStop(0.46, 'rgba(195, 206, 222, 0.25)');
  spill.addColorStop(0.74, 'rgba(145, 164, 192, 0.11)');
  spill.addColorStop(0.92, 'rgba(120, 140, 168, 0.03)');
  spill.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = spill;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

export class FlashlightRig {
  constructor(scene) {
    this.scene = scene;
    // Infinite ("nuclear") left-hand flashlight:
    // The real resource is ON vs OFF (visibility & freezing Light-Shy vs exposing yourself to Sound/Light Hunter!)
    this.isOn = false;
    this.powerCurve = 0;
    this.intensityMultiplier = 1.0;
    this.hitPoint = new THREE.Vector3();
    this.hasHitPoint = false;

    this.enableBounceGI = true;
    this.enableVolumetric = true;
    this.enableCookie = true;

    this.cookieTexture = createFlashlightCookieTexture();

    this.origin = new THREE.Vector3();
    this.direction = new THREE.Vector3(0, 0, -1);
    this.quat = new THREE.Quaternion();
    this.targetPos = new THREE.Vector3();

    // 1. Primary Hotspot SpotLight (left-hand tactical beam)
    this.hotspot = new THREE.SpotLight(0xfff5e4, 0, 44, 0.34, 0.48, 2.0);
    this.hotspot.castShadow = true;
    this.hotspot.shadow.mapSize.set(2048, 2048);
    this.hotspot.shadow.camera.near = 0.15;
    this.hotspot.shadow.camera.far = 42;
    this.hotspot.shadow.bias = -0.00035;
    this.hotspot.shadow.normalBias = 0.028;
    this.hotspot.map = this.cookieTexture;

    // 2. Wide Peripheral Spill SpotLight
    this.spill = new THREE.SpotLight(0xd8e6f4, 0, 20, 0.94, 0.86, 2.0);
    this.spill.castShadow = true;
    this.spill.shadow.mapSize.set(1024, 1024);
    this.spill.shadow.camera.near = 0.15;
    this.spill.shadow.camera.far = 20;
    this.spill.shadow.bias = -0.0006;
    this.spill.shadow.normalBias = 0.035;

    this.lightTarget = new THREE.Object3D();
    this.hotspot.target = this.lightTarget;
    this.spill.target = this.lightTarget;

    // 3. Dynamic Raycast Indirect Bounce GI
    this.bouncePrimary = new THREE.PointLight(0xe4ddd0, 0, 15, 2.0);
    this.bouncePrimary.castShadow = false;
    this.bounceSecondary = new THREE.PointLight(0xcfd8e2, 0, 10, 2.0);
    this.bounceSecondary.castShadow = false;

    this.scene.add(
      this.hotspot,
      this.spill,
      this.lightTarget,
      this.bouncePrimary,
      this.bounceSecondary
    );

    this._createVolumetricBeam();

    this.raycaster = new THREE.Raycaster();
    this.raycaster.far = 36;
    this.hitDistance = 36;
    this.smoothedHitDist = 10;
    this.bounceGlareFactor = 0;
    this.fogBackscatter = 0;

    this._tmpOffset = new THREE.Vector3();
    this._tmpNormal = new THREE.Vector3();
    this._tmpTargetQuat = new THREE.Quaternion();
    this._tmpColor = new THREE.Color();
    this._smoothedBouncePos = new THREE.Vector3();
    this._smoothedBounceColor = new THREE.Color(0xe4ddd0);
  }

  _createVolumetricBeam() {
    const length = 1.0;
    const geo = new THREE.ConeGeometry(0.55, length, 32, 1, false);
    geo.translate(0, -length / 2, 0);
    geo.rotateX(Math.PI / 2);

    this.volumetricMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 0 },
        uMaxDist: { value: 14.0 },
        uFogFactor: { value: 1.0 },
        uFlashPos: { value: new THREE.Vector3() },
        uFlashDir: { value: new THREE.Vector3(0, 0, -1) },
        uColor: { value: new THREE.Color(0xdce6e0) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 worldPosition = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPosition.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uIntensity;
        uniform float uMaxDist;
        uniform float uFogFactor;
        uniform vec3 uFlashPos;
        uniform vec3 uFlashDir;
        uniform vec3 uColor;

        varying vec3 vWorldPos;

        float hash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }

        float noise3(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
                mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
                mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
            f.z
          );
        }

        void main() {
          vec3 ro = cameraPosition;
          vec3 toBack = vWorldPos - ro;
          float backDist = length(toBack);
          vec3 rd = toBack / max(backDist, 0.0001);

          float tStart = 0.55;
          float tEnd = min(backDist, uMaxDist);
          if (tEnd <= tStart) discard;

          const int STEPS = 10;
          float stepLen = (tEnd - tStart) / float(STEPS);
          vec3 fDir = normalize(uFlashDir);

          float accum = 0.0;
          for (int i = 0; i < STEPS; i++) {
            float t = tStart + (float(i) + 0.5) * stepLen;
            vec3 p = ro + rd * t;
            vec3 fromFlash = p - uFlashPos;
            float d = length(fromFlash);
            vec3 dirF = fromFlash / max(d, 0.001);

            float cosA = dot(dirF, fDir);
            float spot = smoothstep(0.86, 0.992, cosA);
            spot = spot * spot;

            float n = noise3(p * 0.42 + vec3(uTime * 0.07, -uTime * 0.03, uTime * 0.05));
            float mist = 0.65 + 0.35 * n;

            float atten = smoothstep(0.55, 2.2, d) / (1.0 + d * d * 0.16);
            accum += spot * mist * atten * stepLen;
          }

          float alpha = accum * uIntensity * (0.0042 + 0.0085 * uFogFactor);
          alpha = min(alpha, 0.15);
          if (alpha <= 0.0005) discard;
          gl_FragColor = vec4(uColor * alpha, alpha);
        }
      `,
    });

    this.volumetricMesh = new THREE.Mesh(geo, this.volumetricMat);
    this.volumetricMesh.frustumCulled = false;
    this.volumetricMesh.renderOrder = 5;
    this.scene.add(this.volumetricMesh);
  }

  // Manual right-click toggle ('on' | 'off') — infinite battery, pure ON/OFF tactical tradeoff!
  toggle() {
    this.isOn = !this.isOn;
    return this.isOn ? 'on' : 'off';
  }

  setOn(state) {
    this.isOn = !!state;
  }

  resetState() {
    this.isOn = false;
    this.powerCurve = 0;
    this.hasHitPoint = false;
  }

  snapToCamera(camera) {
    // Held in the LEFT hand!
    this._tmpOffset.set(-0.19, -0.15, -0.12).applyQuaternion(camera.quaternion);
    this.origin.copy(camera.position).add(this._tmpOffset);
    this.quat.copy(camera.quaternion);
    this._smoothedBouncePos.copy(this.origin).addScaledVector(this.direction, 2.0);
  }

  update(dt, elapsed, camera, raycastTargets, zoneFogFactor, fogMultiplier, walkBob = 0) {
    const targetPower = this.isOn ? 1.0 : 0.0;
    const rampSpeed = this.isOn ? 46.0 : 58.0;
    this.powerCurve += (targetPower - this.powerCurve) * Math.min(1, dt * rampSpeed);

    const power = this.powerCurve * this.intensityMultiplier;
    this.hotspot.color.setHex(0xfff5e4);
    this.hotspot.map = this.enableCookie ? this.cookieTexture : null;

    // LEFT-HAND mount offset (-X) with subtle breathing & walking stride inertia!
    const swayX = Math.sin(elapsed * 1.45) * 0.008 + Math.sin(walkBob) * 0.015;
    const swayY = Math.cos(elapsed * 0.95) * 0.006 + Math.abs(Math.cos(walkBob)) * 0.014;
    this._tmpOffset.set(-0.19 + swayX, -0.15 + swayY, -0.11).applyQuaternion(camera.quaternion);
    const desiredOrigin = camera.position.clone().add(this._tmpOffset);
    this.origin.lerp(desiredOrigin, Math.min(1, dt * 22.0));

    this._tmpTargetQuat.copy(camera.quaternion);
    this.quat.slerp(this._tmpTargetQuat, Math.min(1, dt * 13.0));

    this.direction.set(0, 0, -1).applyQuaternion(this.quat).normalize();
    this.targetPos.copy(this.origin).addScaledVector(this.direction, 8.0);

    this.hotspot.position.copy(this.origin);
    this.spill.position.copy(this.origin);
    this.lightTarget.position.copy(this.targetPos);
    this.lightTarget.updateMatrixWorld();

    this.hotspot.intensity = power * 102.0;
    this.spill.intensity = power * 15.5;

    if (power > 0.01 && raycastTargets.length > 0) {
      this.raycaster.set(this.origin, this.direction);
      const hits = this.raycaster.intersectObjects(raycastTargets, false);

      if (hits.length > 0) {
        const hit = hits[0];
        this.hitDistance = hit.distance;
        this.hitPoint.copy(hit.point);
        this.hasHitPoint = true;

        if (this.enableBounceGI) {
          this._tmpNormal.set(0, 0, 1);
          if (hit.face) {
            this._tmpNormal.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).normalize();
          }
          const desiredBounce = hit.point.clone().addScaledVector(this._tmpNormal, 0.40);
          this._smoothedBouncePos.lerp(desiredBounce, Math.min(1, dt * 18.0));
          this.bouncePrimary.position.copy(this._smoothedBouncePos);

          if (hit.object.material && hit.object.material.color) {
            this._tmpColor.copy(hit.object.material.color).lerp(new THREE.Color(0xe6dfd2), 0.55);
          } else {
            this._tmpColor.setHex(0xe6dfd2);
          }
          this._smoothedBounceColor.lerp(this._tmpColor, Math.min(1, dt * 10.0));
          this.bouncePrimary.color.copy(this._smoothedBounceColor);

          const invSq = 1.0 / (hit.distance * hit.distance * 0.22 + 0.55);
          this.bouncePrimary.intensity = power * Math.min(26.0, 21.0 * invSq);

          const roomCloseness = THREE.MathUtils.clamp(1.0 - (hit.distance - 1.5) / 14.0, 0.08, 1.0);
          this.bounceSecondary.position.copy(camera.position).addScaledVector(this.direction, -0.35);
          this.bounceSecondary.intensity = power * 2.2 * roomCloseness;
        } else {
          this.bouncePrimary.intensity = 0;
          this.bounceSecondary.intensity = 0;
        }

        this.bounceGlareFactor = power * THREE.MathUtils.clamp(1.0 - (hit.distance - 0.5) / 2.8, 0.0, 1.0);
      } else {
        this.hitDistance = 36.0;
        this.hasHitPoint = false;
        this.bouncePrimary.intensity = 0;
        this.bounceSecondary.intensity = 0;
        this.bounceGlareFactor = 0;
      }
    } else {
      this.hitDistance = 36.0;
      this.hasHitPoint = false;
      this.bouncePrimary.intensity = 0;
      this.bounceSecondary.intensity = 0;
      this.bounceGlareFactor = 0;
    }

    const desiredBeamLen = Math.min(18.0, Math.max(0.7, this.hitDistance));
    this.smoothedHitDist += (desiredBeamLen - this.smoothedHitDist) * Math.min(1, dt * 16.0);

    const showVol = this.enableVolumetric && power > 0.01 && fogMultiplier > 0.02;
    this.volumetricMesh.visible = showVol;
    if (showVol) {
      this.volumetricMesh.position.copy(this.origin).addScaledVector(this.direction, -0.35);
      this.volumetricMesh.quaternion.copy(this.quat);
      const len = this.smoothedHitDist + 0.6;
      const beamScaleXY = len * 0.72;
      this.volumetricMesh.scale.set(beamScaleXY, beamScaleXY, len);
      this.volumetricMat.uniforms.uTime.value = elapsed;
      this.volumetricMat.uniforms.uIntensity.value = power;
      this.volumetricMat.uniforms.uMaxDist.value = this.smoothedHitDist;
      this.volumetricMat.uniforms.uFogFactor.value = zoneFogFactor * fogMultiplier;
      this.volumetricMat.uniforms.uFlashPos.value.copy(this.origin);
      this.volumetricMat.uniforms.uFlashDir.value.copy(this.direction);
    }

    const fogStrength = zoneFogFactor * fogMultiplier;
    const openSpaceFactor = THREE.MathUtils.clamp((this.hitDistance - 3.0) / 10.0, 0.0, 1.0);
    const targetBackscatter = this.enableVolumetric
      ? power * Math.max(0, fogStrength - 0.85) * openSpaceFactor * 0.045
      : 0;
    this.fogBackscatter += (targetBackscatter - this.fogBackscatter) * Math.min(1, dt * 6.0);
  }
}
