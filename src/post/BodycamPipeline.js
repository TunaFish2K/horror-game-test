import * as THREE from 'three';

function createLensDirtTexture() {
  // Subtle procedural bodycam lens smudges & micro dust specs (only visible under intense flash/glare!)
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);

  // Soft broad smudge patches (subtle glass haze)
  for (let i = 0; i < 36; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 14 + Math.random() * 34;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const a = 0.04 + Math.random() * 0.09;
    g.addColorStop(0, `rgba(255,255,255,${a})`);
    g.addColorStop(0.55, `rgba(210,220,235,${a * 0.4})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Tiny faint micro dust specs
  for (let i = 0; i < 50; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    ctx.fillStyle = `rgba(255,255,255,${0.05 + Math.random() * 0.12})`;
    ctx.beginPath();
    ctx.arc(x, y, 0.6 + Math.random() * 1.1, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

export class BodycamPipeline {
  constructor(renderer, width, height) {
    this.renderer = renderer;
    this.width = width;
    this.height = height;

    // Configurable physics & visual switches (pure human-eye night vision, no camera gimmicks)
    this.enableAutoExposure = true;
    this.enablePurkinje = true;
    this.enableBodycamLens = false;
    this.minEV = -2.68; // Allows dark-adapted eyes (after 4-5s) to discern corridor outlines while keeping lit shadows pitch black!
    this.maxEV = 9.5;
    this.adaptDelayMultiplier = 1.0;

    // Real-time Eye Adaptation state
    this.currentEV = -2.5;
    this.targetEV = -2.5;
    this.overexposureShock = 0.0;
    this.pupilLatencyTimer = 0.0;
    this.frameCount = 0;

    // Telemetry snapshot
    this.telemetry = {
      currentEV: -2.1,
      targetEV: -2.1,
      iso: 12800,
      state: 'DARK ADAPTED',
      stateClass: '',
      exposure: 1.0,
    };

    this.orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.fsQuadGeo = new THREE.PlaneGeometry(2, 2);
    this.lensDirtTex = createLensDirtTexture();

    // Direct scene-light retinal/lens glare & occlusion raycaster
    this.lightRaycaster = new THREE.Raycaster();
    this._camDir = new THREE.Vector3();
    this._toLight = new THREE.Vector3();
    this._projPos = new THREE.Vector3();
    this._sceneGlareUV = new THREE.Vector2(0.5, 0.5);
    this._sceneGlareColor = new THREE.Color(1, 1, 1);
    this._sceneGlareIntensity = 0.0;
    this._sceneLightEVBoost = 0.0;
    this._occlusionCache = new Map();

    this._initTargets(width, height);
    this._initPasses();
  }

  _initTargets(w, h) {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const pw = Math.max(2, Math.floor(w * dpr));
    const ph = Math.max(2, Math.floor(h * dpr));

    // Main Linear HDR RenderTarget (RGBA16F HalfFloat!)
    this.hdrTarget = new THREE.WebGLRenderTarget(pw, ph, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      samples: 4,
    });

    // 16x16 Luminance Metering Target (RGBA8 log2-encoded for 100% GPU compatibility + zero stall!)
    this.meterSize = 16;
    this.meterTarget = new THREE.WebGLRenderTarget(this.meterSize, this.meterSize, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    });
    this.meterPixels = new Uint8Array(this.meterSize * this.meterSize * 4);

    // Bloom / Veiling Glare targets (1/4 res + 1/8 res)
    const bw1 = Math.max(2, Math.floor(pw / 4));
    const bh1 = Math.max(2, Math.floor(ph / 4));
    const bw2 = Math.max(2, Math.floor(pw / 8));
    const bh2 = Math.max(2, Math.floor(ph / 8));

    const bloomOpts = {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    };
    this.bloomA = new THREE.WebGLRenderTarget(bw1, bh1, bloomOpts);
    this.bloomB = new THREE.WebGLRenderTarget(bw1, bh1, bloomOpts);
    this.glareA = new THREE.WebGLRenderTarget(bw2, bh2, bloomOpts);
    this.glareB = new THREE.WebGLRenderTarget(bw2, bh2, bloomOpts);
  }

  _initPasses() {
    const basicVert = /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `;

    // 1. Log-Luminance Metering Pass (reads linear HDR, outputs log2(lum) mapped to [0,1])
    this.meterMat = new THREE.ShaderMaterial({
      uniforms: {
        tHdr: { value: this.hdrTarget.texture },
      },
      vertexShader: basicVert,
      fragmentShader: /* glsl */ `
        uniform sampler2D tHdr;
        varying vec2 vUv;
        void main() {
          // 5-tap center+corner sample preserving both average luminance and tiny intense light bulbs!
          vec2 e = vec2(0.018);
          vec3 c0 = texture2D(tHdr, vUv).rgb;
          vec3 c1 = texture2D(tHdr, vUv + vec2(-e.x, -e.y)).rgb;
          vec3 c2 = texture2D(tHdr, vUv + vec2( e.x, -e.y)).rgb;
          vec3 c3 = texture2D(tHdr, vUv + vec2(-e.x,  e.y)).rgb;
          vec3 c4 = texture2D(tHdr, vUv + vec2( e.x,  e.y)).rgb;
          vec3 avgC = (c0 + c1 + c2 + c3 + c4) * 0.2;
          float avgLum = max(1e-5, dot(avgC, vec3(0.2126, 0.7152, 0.0722)));
          float maxLum = max(
            dot(c0, vec3(0.2126, 0.7152, 0.0722)),
            max(
              max(dot(c1, vec3(0.2126, 0.7152, 0.0722)), dot(c2, vec3(0.2126, 0.7152, 0.0722))),
              max(dot(c3, vec3(0.2126, 0.7152, 0.0722)), dot(c4, vec3(0.2126, 0.7152, 0.0722)))
            )
          );
          // Blend avg with peak so small blazing HDR bulbs register in eye adaptation!
          float lum = max(1e-5, mix(avgLum, maxLum, 0.35));
          // Encode log2(lum) from [-11.0, +11.0] -> [0.0, 1.0]
          float logNorm = clamp((log2(lum) + 11.0) / 22.0, 0.0, 1.0);
          float peak = clamp(maxLum / 10.0, 0.0, 1.0);
          gl_FragColor = vec4(logNorm, peak, 0.0, 1.0);
        }
      `,
    });
    this.meterScene = new THREE.Scene();
    this.meterScene.add(new THREE.Mesh(this.fsQuadGeo, this.meterMat));

    // 2. Exposed Highlight & Veiling Glare Extraction Pass
    this.bloomExtractMat = new THREE.ShaderMaterial({
      uniforms: {
        tHdr: { value: this.hdrTarget.texture },
        uExposure: { value: 1.0 },
        uThreshold: { value: 0.78 },
        uGlareBoost: { value: 1.0 },
      },
      vertexShader: basicVert,
      fragmentShader: /* glsl */ `
        uniform sampler2D tHdr;
        uniform float uExposure;
        uniform float uThreshold;
        uniform float uGlareBoost;
        varying vec2 vUv;
        void main() {
          vec3 col = texture2D(tHdr, vUv).rgb * uExposure;
          // Soft-knee physical highlight extraction (only true overexposed pixels > threshold bloom!)
          float br = max(col.r, max(col.g, col.b));
          float knee = 0.35;
          float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
          soft = (soft * soft) / (4.0 * knee + 1e-5);
          float contrib = max(soft, br - uThreshold) / max(br, 1e-5);
          // Cap steady-state bloom energy so adapted highlights never wash the whole screen white,
          // while allowing huge glare burst during transient flash shock!
          float maxCap = 3.5 + uGlareBoost * 4.5;
          vec3 bloom = min(col * contrib * uGlareBoost, vec3(maxCap));
          gl_FragColor = vec4(bloom, 1.0);
        }
      `,
    });
    this.bloomExtractScene = new THREE.Scene();
    this.bloomExtractScene.add(new THREE.Mesh(this.fsQuadGeo, this.bloomExtractMat));

    // 3. Separable 9-tap Gaussian Blur Pass
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: {
        tInput: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / 256, 1 / 256) },
        uDirection: { value: new THREE.Vector2(1, 0) },
      },
      vertexShader: basicVert,
      fragmentShader: /* glsl */ `
        uniform sampler2D tInput;
        uniform vec2 uTexelSize;
        uniform vec2 uDirection;
        varying vec2 vUv;
        void main() {
          vec2 stepUv = uTexelSize * uDirection;
          vec3 sum = texture2D(tInput, vUv).rgb * 0.227027;
          sum += texture2D(tInput, vUv + stepUv * 1.384615).rgb * 0.316216;
          sum += texture2D(tInput, vUv - stepUv * 1.384615).rgb * 0.316216;
          sum += texture2D(tInput, vUv + stepUv * 3.230769).rgb * 0.070270;
          sum += texture2D(tInput, vUv - stepUv * 3.230769).rgb * 0.070270;
          gl_FragColor = vec4(sum, 1.0);
        }
      `,
    });
    this.blurScene = new THREE.Scene();
    this.blurScene.add(new THREE.Mesh(this.fsQuadGeo, this.blurMat));

    // 4. Final Bodycam Composite Shader:
    // Fisheye Barrel Distortion + Chromatic Aberration + Exposure + Bloom/Veiling Glare + Lens Dirt +
    // Fog High-Beam Backscatter + Purkinje Scotopic Vision + AgX/ACES Tone Mapping + High-ISO CMOS Grain!
    this.compositeMat = new THREE.ShaderMaterial({
      uniforms: {
        tHdr: { value: this.hdrTarget.texture },
        tBloom: { value: this.bloomA.texture },
        tGlare: { value: this.glareA.texture },
        tLensDirt: { value: this.lensDirtTex },
        uTime: { value: 0 },
        uResolution: { value: new THREE.Vector2(this.width, this.height) },
        uExposure: { value: 1.0 },
        uDarkAdapt: { value: 1.0 },
        uGlareShock: { value: 0.0 },
        uFogBackscatter: { value: 0.0 },
        uSceneGlareUV: { value: new THREE.Vector2(0.5, 0.5) },
        uSceneGlareColor: { value: new THREE.Color(1, 1, 1) },
        uSceneGlareIntensity: { value: 0.0 },
        uEnablePurkinje: { value: 1.0 },
        uEnableLens: { value: 1.0 },
      },
      vertexShader: basicVert,
      fragmentShader: /* glsl */ `
        uniform sampler2D tHdr;
        uniform sampler2D tBloom;
        uniform sampler2D tGlare;
        uniform sampler2D tLensDirt;
        uniform float uTime;
        uniform vec2 uResolution;
        uniform float uExposure;
        uniform float uDarkAdapt;
        uniform float uGlareShock;
        uniform float uFogBackscatter;
        uniform vec2 uSceneGlareUV;
        uniform vec3 uSceneGlareColor;
        uniform float uSceneGlareIntensity;
        uniform float uEnablePurkinje;
        uniform float uEnableLens;

        varying vec2 vUv;

        // Fast high-frequency film/CMOS sensor noise
        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        // Bodycam wide-angle barrel distortion
        vec2 barrelDistort(vec2 uv, float strength) {
          vec2 p = uv * 2.0 - 1.0;
          float aspect = uResolution.x / max(1.0, uResolution.y);
          p.x *= aspect;
          float r2 = dot(p, p);
          float factor = 1.0 + strength * (0.115 * r2 + 0.022 * r2 * r2);
          p *= factor * (1.0 - strength * 0.075);
          p.x /= aspect;
          return p * 0.5 + 0.5;
        }

        // ACES Filmic fitted curve (natural highlight desaturation toward white!)
        vec3 acesFilm(vec3 x) {
          const float a = 2.51;
          const float b = 0.03;
          const float c = 2.43;
          const float d = 0.59;
          const float e = 0.14;
          return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
        }

        void main() {
          // Pure human-eye retinal & corneal optics (no camera lens dirt or artificial distortion)
          vec2 uv = vUv;
          vec2 centered = uv - 0.5;
          float r2 = dot(centered, centered);

          vec3 hdr = texture2D(tHdr, uv).rgb;

          // Apply real-time Eye Adaptation exposure!
          vec3 col = hdr * uExposure;

          // Sample multi-scale Bloom & Wide Corneal Veiling Glare
          vec3 bloom = texture2D(tBloom, uv).rgb;
          vec3 glare = texture2D(tGlare, uv).rgb;

          // During sudden dark->bright flash (turning on flashlight or close wall bounce),
          // corneal veiling glare floods the retina before pupil constriction catches up,
          // then clears cleanly once adapted so vision stays crisp and contrasty!
          float shock = clamp(uGlareShock, 0.0, 1.5);
          float bloomStrength = 0.13 + shock * 0.34;
          float glareStrength = 0.045 + shock * 0.44;
          col += bloom * bloomStrength;
          col += glare * glareStrength;

          // Subtle Fog High-Beam Backscatter Veil (delicate mist scatter in dense courtyard fog, never milky!)
          if (uFogBackscatter > 0.001) {
            float beamRadial = exp(-r2 * 5.0);
            float clampedVeil = min(uFogBackscatter, 0.042);
            vec3 fogVeil = vec3(0.45, 0.56, 0.70) * clampedVeil * (0.12 + 0.88 * beamRadial);
            col += fogVeil;
          }

          // Direct Scene Light Human-Eye Corneal Glare (soft veiling halo + subtle ciliary corona
          // when staring directly into bright bulbs/floodlights — no camera streaks or glass ghosts!)
          if (uSceneGlareIntensity > 0.005) {
            float aspect = uResolution.x / max(1.0, uResolution.y);
            vec2 delta = uv - uSceneGlareUV;
            vec2 deltaAspect = vec2(delta.x * aspect, delta.y);
            float d = length(deltaAspect);

            // Soft physiological corneal veiling halo + gentle radial ciliary corona
            float halo = exp(-d * 3.6) * 0.55 + exp(-d * 13.0) * 0.85;
            float angle = atan(deltaAspect.y, deltaAspect.x);
            float corona = (0.5 + 0.5 * cos(angle * 12.0 + 0.4)) * exp(-d * 10.5) * 0.18;

            float gInt = uSceneGlareIntensity;
            vec3 sceneGlare = uSceneGlareColor * (halo + corona) * gInt;
            col += sceneGlare;
          }

          // Purkinje Effect (Scotopic Rod Vision in low light):
          // Ultra-dim areas lose color saturation and shift subtly toward cool blue-cyan rod sensitivity,
          // while flashlight-lit areas keep natural warm color!
          if (uEnablePurkinje > 0.5) {
            float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
            float scotopicMask = 1.0 - smoothstep(0.012, 0.16, lum);
            float purkinjeWeight = scotopicMask * (0.45 + 0.50 * uDarkAdapt);
            // Rod sensitivity peaks near 507nm (blue-green), red drops off sharply
            float rodLum = dot(col, vec3(0.06, 0.54, 0.40));
            vec3 scotopicCol = vec3(rodLum * 0.78, rodLum * 0.90, rodLum * 1.12);
            col = mix(col, scotopicCol, purkinjeWeight);
          }

          // Filmic Tone Mapping (ACES)
          col = acesFilm(col);

          // Linear -> sRGB gamma encoding
          col = pow(col, vec3(1.0 / 2.2));

          // Subtle organic human dark-vision retinal noise (Eigenlicht — fine & monochrome, NOT coarse CMOS video grain)
          if (uEnablePurkinje > 0.5) {
            float n = hash12(gl_FragCoord.xy + fract(uTime * 17.3) * 211.7) - 0.5;
            float pixelLum = dot(col, vec3(0.299, 0.587, 0.114));
            float shadowWeight = mix(1.0, 0.10, smoothstep(0.0, 0.35, pixelLum));
            float darkNoise = (0.004 + 0.024 * uDarkAdapt) * shadowWeight;
            col = clamp(col + vec3(n * darkNoise), 0.0, 1.0);
          }

          // Gentle natural human peripheral falloff (subtle, no camera housing cutout)
          float vig = 1.0 - r2 * 0.38;
          col *= clamp(vig, 0.55, 1.0);

          // Subtle black-floor polish so unlit shadows stay deep
          col = smoothstep(0.006, 1.0, col);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.compositeScene = new THREE.Scene();
    this.compositeScene.add(new THREE.Mesh(this.fsQuadGeo, this.compositeMat));
  }

  resize(width, height) {
    this.width = width;
    this.height = height;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const pw = Math.max(2, Math.floor(width * dpr));
    const ph = Math.max(2, Math.floor(height * dpr));

    this.hdrTarget.setSize(pw, ph);
    this.bloomA.setSize(Math.max(2, Math.floor(pw / 4)), Math.max(2, Math.floor(ph / 4)));
    this.bloomB.setSize(Math.max(2, Math.floor(pw / 4)), Math.max(2, Math.floor(ph / 4)));
    this.glareA.setSize(Math.max(2, Math.floor(pw / 8)), Math.max(2, Math.floor(ph / 8)));
    this.glareB.setSize(Math.max(2, Math.floor(pw / 8)), Math.max(2, Math.floor(ph / 8)));
    this.compositeMat.uniforms.uResolution.value.set(pw, ph);
  }

  _runBlur(srcTarget, dstTarget, passes = 2) {
    const texelX = 1.0 / srcTarget.width;
    const texelY = 1.0 / srcTarget.height;
    this.blurMat.uniforms.uTexelSize.value.set(texelX, texelY);

    for (let i = 0; i < passes; i++) {
      // Horizontal
      this.blurMat.uniforms.tInput.value = srcTarget.texture;
      this.blurMat.uniforms.uDirection.value.set(1.0 + i * 0.7, 0.0);
      this.renderer.setRenderTarget(dstTarget);
      this.renderer.render(this.blurScene, this.orthoCamera);

      // Vertical
      this.blurMat.uniforms.tInput.value = dstTarget.texture;
      this.blurMat.uniforms.uDirection.value.set(0.0, 1.0 + i * 0.7);
      this.renderer.setRenderTarget(srcTarget);
      this.renderer.render(this.blurScene, this.orthoCamera);
    }
  }

  _evaluateSceneLightSources(camera, sceneLightSources, raycastTargets, dt, lightningPulse) {
    if (!sceneLightSources || sceneLightSources.length === 0) {
      this._sceneGlareIntensity *= Math.max(0, 1 - dt * 10);
      this._sceneLightEVBoost *= Math.max(0, 1 - dt * 8);
      return;
    }

    camera.getWorldDirection(this._camDir);
    const checkOcclusion = this.frameCount % 3 === 0;

    let bestGlare = 0;
    let bestUVx = 0.5;
    let bestUVy = 0.5;
    let bestColor = null;
    let totalEVBoost = lightningPulse * 4.2;

    for (let i = 0; i < sceneLightSources.length; i++) {
      const src = sceneLightSources[i];
      if (src.currentStrength <= 0.02) continue;

      this._toLight.subVectors(src.position, camera.position);
      const dist = this._toLight.length();
      if (dist > 40.0 || dist < 0.15) continue;
      this._toLight.divideScalar(dist);

      // Must be roughly in front of the eye/lens
      const viewDot = this._camDir.dot(this._toLight);
      if (viewDot < 0.25) continue;

      // For directional spotlights (e.g., watchtower security floodlight), check if camera is inside beam!
      let dirFactor = 1.0;
      if (src.spotDir) {
        // Vector from light -> camera is -_toLight
        const lightToCamDot = -(src.spotDir.dot(this._toLight));
        dirFactor = THREE.MathUtils.smoothstep(lightToCamDot, src.spotCos - 0.25, src.spotCos + 0.35);
        dirFactor = 0.12 + 0.88 * dirFactor; // Side view still shows bare housing bulb slightly
      }

      // Line-of-sight occlusion raycast (stepping behind a wall/pillar instantly shields your eyes!)
      let visible = this._occlusionCache.get(src.id);
      if (visible === undefined || checkOcclusion) {
        this.lightRaycaster.set(camera.position, this._toLight);
        this.lightRaycaster.far = Math.max(0.1, dist - 0.32);
        const hits = raycastTargets ? this.lightRaycaster.intersectObjects(raycastTargets, false) : [];
        visible = hits.length === 0;
        this._occlusionCache.set(src.id, visible);
      }
      if (!visible) continue;

      // Project light position to screen UV
      this._projPos.copy(src.position).project(camera);
      const uvX = this._projPos.x * 0.5 + 0.5;
      const uvY = this._projPos.y * 0.5 + 0.5;
      if (uvX < -0.25 || uvX > 1.25 || uvY < -0.25 || uvY > 1.25) continue;

      // Physical inverse-square retinal irradiance + foveal angle falloff
      const fovea = Math.pow(THREE.MathUtils.clamp((viewDot - 0.25) / 0.75, 0, 1), 2.2);
      const irradiance = (src.glarePower * src.currentStrength * dirFactor) / (dist * dist + 1.6);
      const glare = THREE.MathUtils.clamp(irradiance * (0.28 + 0.72 * fovea) * 0.24, 0.0, 1.85);

      // Contribute to Eye Adaptation EV! Staring into a bright scene light contracts your pupils
      // and plunges the dark shadows beside/behind the lamp into pitch black!
      const evContrib = Math.log2(1.0 + irradiance * 1.45) * (0.35 + 0.65 * fovea) * (src.evWeight * 0.36);
      totalEVBoost += evContrib;

      if (glare > bestGlare) {
        bestGlare = glare;
        bestUVx = uvX;
        bestUVy = uvY;
        bestColor = src.color;
      }
    }

    // Smooth glare transitions (fast dazzle-in when turning toward a bulb, crisp drop behind cover)
    const glareLerp = bestGlare > this._sceneGlareIntensity ? 14.0 : 9.0;
    this._sceneGlareIntensity += (bestGlare - this._sceneGlareIntensity) * Math.min(1, dt * glareLerp);
    if (bestColor) {
      this._sceneGlareUV.set(bestUVx, bestUVy);
      this._sceneGlareColor.lerp(bestColor, Math.min(1, dt * 16.0));
    }

    // Scale optical glare higher when dark-adapted (pupil wide open -> scene bulbs dazzle MUCH harder!)
    const darkOpenPupil = THREE.MathUtils.clamp(1.0 + (-this.currentEV * 0.22), 0.55, 1.55);
    this._effectiveSceneGlare = this._sceneGlareIntensity * darkOpenPupil;

    this._sceneLightEVBoost += (Math.min(6.2, totalEVBoost) - this._sceneLightEVBoost) * Math.min(1, dt * 10.0);
  }

  _updateAutoExposure(dt, closeBounceGlare) {
    // 1. Render 16x16 log-luminance map & read back (every 4th frame -> smooth 15Hz metering, minimal stall)
    this.frameCount++;
    if (this.frameCount % 4 === 1) {
      this.renderer.setRenderTarget(this.meterTarget);
      this.renderer.render(this.meterScene, this.orthoCamera);
      this.renderer.readRenderTargetPixels(
        this.meterTarget,
        0,
        0,
        this.meterSize,
        this.meterSize,
        this.meterPixels
      );

      // Center-weighted foveal luminance histogram (prevents pitch-black edges from dragging down
      // bright flashlight hotspot metering, while still keeping dark rooms genuinely dark!)
      let weightedLogSum = 0;
      let weightTotal = 0;
      let peakWeight = 0;
      const samples = [];
      const half = (this.meterSize - 1) * 0.5;

      for (let y = 0; y < this.meterSize; y++) {
        for (let x = 0; x < this.meterSize; x++) {
          const idx = (y * this.meterSize + x) * 4;
          const logNorm = this.meterPixels[idx] / 255.0;
          const peak = this.meterPixels[idx + 1] / 255.0;
          // Floor pixel logLum at -6.0 so pure black borders don't pull average to -infinity
          const logLum = Math.max(-6.0, logNorm * 22.0 - 11.0);

          const dx = (x - half) / half;
          const dy = (y - half) / half;
          const r2 = dx * dx + dy * dy;
          const w = Math.exp(-r2 * 1.9) + 0.08;

          weightedLogSum += logLum * w;
          weightTotal += w;
          if (peak > 0.25) peakWeight += w;
          samples.push({ logLum, w });
        }
      }

      // Compute weighted 85th and 96th percentiles (foveal subject + intense flashlight hotspot!)
      samples.sort((a, b) => a.logLum - b.logLum);
      let acc = 0;
      let p85 = samples[samples.length - 1].logLum;
      let p96 = p85;
      let got85 = false;
      const targetW85 = weightTotal * 0.85;
      const targetW96 = weightTotal * 0.96;
      for (let i = 0; i < samples.length; i++) {
        acc += samples[i].w;
        if (!got85 && acc >= targetW85) {
          p85 = samples[i].logLum;
          got85 = true;
        }
        if (acc >= targetW96) {
          p96 = samples[i].logLum;
          break;
        }
      }

      const avgLogLum = weightedLogSum / Math.max(0.001, weightTotal);
      const peakRatio = peakWeight / Math.max(0.001, weightTotal);

      // Highlight-protected foveal metering:
      // p96 guarantees even a small close hotspot (pillar, barrel, close wall) adapts cleanly down
      // instead of staying permanently overexposed white!
      const effectiveLog = p96 * 0.46 + p85 * 0.34 + avgLogLum * 0.20;
      const rawTargetEV =
        effectiveLog +
        2.55 +
        peakRatio * 1.65 +
        closeBounceGlare * 1.1 +
        this._sceneLightEVBoost;

      this.targetEV = THREE.MathUtils.clamp(rawTargetEV, this.minEV, this.maxEV);
    }

    if (!this.enableAutoExposure) {
      // Fixed neutral exposure when disabled (shows why dark/bright breaks without AE!)
      this.currentEV = 0.6;
      this.overexposureShock = 0.0;
    } else {
      const diff = this.targetEV - this.currentEV;
      const slowMult = Math.max(0.2, this.adaptDelayMultiplier);

      if (diff > 0.01) {
        // DARK -> BRIGHT (e.g., turning flashlight ON or hitting a close wall!)
        // Short initial pupil/retina latency (~0.10s) so the sudden flash genuinely DAZZLES you,
        // then crisp recovery (~3.1 EV/s) so vision clears reliably without lingering white-out!
        if (diff > 2.0) {
          this.pupilLatencyTimer = Math.min(0.14, this.pupilLatencyTimer + dt);
        }
        const latencyFactor = diff > 2.0 && this.pupilLatencyTimer < 0.085 ? 0.16 : 1.0;
        const speedUp = (3.1 / slowMult) * latencyFactor;
        const step = Math.min(diff, speedUp * dt + diff * Math.min(1, dt * (2.4 / slowMult) * latencyFactor));
        this.currentEV += step;
      } else {
        this.pupilLatencyTimer = Math.max(0, this.pupilLatencyTimer - dt * 2.5);
        // BRIGHT -> DARK (e.g., turning flashlight OFF!)
        // Much slower dark adaptation (~0.46 EV/s) -> temporary pitch blindness then gradual silhouette reveal!
        const speedDown = 0.46 / slowMult;
        const step = Math.max(diff, -(speedDown * dt + Math.abs(diff) * Math.min(1, dt * (0.30 / slowMult))));
        this.currentEV += step;
      }

      // Compute instantaneous overexposure shock (STRICTLY transient! Decays cleanly to 0 once adapted!)
      const rawShock = THREE.MathUtils.clamp((this.targetEV - this.currentEV - 0.75) / 3.2, 0.0, 1.5);
      const shockLerp = rawShock > this.overexposureShock ? 18.0 : 5.2;
      this.overexposureShock += (rawShock - this.overexposureShock) * Math.min(1, dt * shockLerp);
    }

    // Physical EV100 -> linear exposure multiplier
    const exposure = 1.0 / (Math.pow(2.0, this.currentEV) * 0.95);
    const darkAdapt = THREE.MathUtils.smoothstep(-this.currentEV, -1.2, 2.2);

    // Update Telemetry
    const approxISO = Math.round(
      THREE.MathUtils.clamp(100 * Math.pow(2, Math.max(0, 5.2 - this.currentEV)), 100, 25600)
    );
    const diffEV = this.targetEV - this.currentEV;
    let state = 'LIGHT ADAPTED';
    let stateClass = 'light';
    if (!this.enableAutoExposure) {
      state = 'FIXED EXPOSURE';
      stateClass = '';
    } else if (diffEV > 1.35) {
      state = 'FLASH BLINDING!';
      stateClass = 'blinding';
    } else if (diffEV < -1.1) {
      state = 'DARK BLINDNESS...';
      stateClass = 'blind-dark';
    } else if (this.currentEV < -1.1) {
      state = 'DARK ADAPTED';
      stateClass = '';
    }

    this.telemetry.currentEV = this.currentEV;
    this.telemetry.targetEV = this.targetEV;
    this.telemetry.iso = approxISO;
    this.telemetry.state = state;
    this.telemetry.stateClass = stateClass;
    this.telemetry.exposure = exposure;

    return { exposure, darkAdapt };
  }

  render(
    scene,
    camera,
    dt,
    elapsed,
    closeBounceGlare = 0,
    fogBackscatter = 0,
    sceneLightSources = null,
    raycastTargets = null,
    lightningPulse = 0
  ) {
    // 1. Render main scene into linear HDR Float buffer
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setRenderTarget(this.hdrTarget);
    this.renderer.clear();
    this.renderer.render(scene, camera);

    // 1.5 Evaluate direct line-of-sight environmental light sources (worklights, floodlight, emergency lamp, lightning)
    this._evaluateSceneLightSources(camera, sceneLightSources, raycastTargets, dt, lightningPulse);

    // 2. Real-time Eye Adaptation metering & curve
    const { exposure, darkAdapt } = this._updateAutoExposure(dt, closeBounceGlare);

    // 3. Extract exposed highlights & veiling glare
    this.bloomExtractMat.uniforms.tHdr.value = this.hdrTarget.texture;
    this.bloomExtractMat.uniforms.uExposure.value = exposure;
    this.bloomExtractMat.uniforms.uThreshold.value = Math.max(0.42, 1.08 - this.overexposureShock * 0.45);
    this.bloomExtractMat.uniforms.uGlareBoost.value = 0.72 + this.overexposureShock * 1.25;

    this.renderer.setRenderTarget(this.bloomA);
    this.renderer.render(this.bloomExtractScene, this.orthoCamera);

    // Tight Bloom blur
    this._runBlur(this.bloomA, this.bloomB, 2);

    // Downsample bloomA -> glareA for wide retina veiling halo
    this.blurMat.uniforms.tInput.value = this.bloomA.texture;
    this.blurMat.uniforms.uTexelSize.value.set(1.0 / this.glareA.width, 1.0 / this.glareA.height);
    this.blurMat.uniforms.uDirection.value.set(1.5, 0.0);
    this.renderer.setRenderTarget(this.glareA);
    this.renderer.render(this.blurScene, this.orthoCamera);
    this._runBlur(this.glareA, this.glareB, 3);

    // 4. Final Bodycam Composite to Screen
    this.compositeMat.uniforms.tHdr.value = this.hdrTarget.texture;
    this.compositeMat.uniforms.tBloom.value = this.bloomA.texture;
    this.compositeMat.uniforms.tGlare.value = this.glareA.texture;
    this.compositeMat.uniforms.uTime.value = elapsed;
    this.compositeMat.uniforms.uExposure.value = exposure;
    this.compositeMat.uniforms.uDarkAdapt.value = darkAdapt;
    this.compositeMat.uniforms.uGlareShock.value = this.overexposureShock;
    this.compositeMat.uniforms.uFogBackscatter.value = fogBackscatter;
    this.compositeMat.uniforms.uSceneGlareUV.value.copy(this._sceneGlareUV);
    this.compositeMat.uniforms.uSceneGlareColor.value.copy(this._sceneGlareColor);
    this.compositeMat.uniforms.uSceneGlareIntensity.value = this._effectiveSceneGlare || 0.0;
    this.compositeMat.uniforms.uEnablePurkinje.value = this.enablePurkinje ? 1.0 : 0.0;
    this.compositeMat.uniforms.uEnableLens.value = this.enableBodycamLens ? 1.0 : 0.0;

    this.renderer.setRenderTarget(null);
    this.renderer.render(this.compositeScene, this.orthoCamera);
  }
}
