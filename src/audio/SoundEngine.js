import * as THREE from 'three';
import { assetUrl } from '../utils/assetUrl.js';

const SFX_FILES = {
  amb_vent: '/assets/audio/amb_vent.wav',
  amb_em: '/assets/audio/amb_em.wav',
  torch_on: '/assets/audio/torch_on.wav',
  torch_off: '/assets/audio/torch_off.wav',
  torch_dead: '/assets/audio/torch_dead.wav',
  breaker: '/assets/audio/breaker.wav',
  pickup: '/assets/audio/pickup.wav',
  thump: '/assets/audio/thump.wav',
  step_0: '/assets/audio/step_0.ogg',
  step_1: '/assets/audio/step_1.ogg',
  step_2: '/assets/audio/step_2.ogg',
  step_3: '/assets/audio/step_3.ogg',
  step_4: '/assets/audio/step_4.ogg',
  enemy_breath: '/assets/audio/enemy_breath.ogg',
  enemy_grunt_1: '/assets/audio/enemy_grunt_1.ogg',
  enemy_grunt_2: '/assets/audio/enemy_grunt_2.ogg',
  enemy_howl: '/assets/audio/enemy_howl.ogg',
  creak: '/assets/audio/creak.ogg',
  door_open: '/assets/audio/door_open.ogg',
  freeze_screech: '/assets/audio/freeze_screech.wav',
  joint_click: '/assets/audio/joint_click.wav',
};

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.reverbSend = null;
    this.convolver = null;
    this.buffers = new Map();
    this.monoBuffers = new Map();
    this.worldEmitters = [];
    this.pendingEmitterSpecs = [];

    this.started = false;
    this.loaded = false;
    this.noiseListeners = [];
    this.lastNoiseDisplay = 0;
    this.footstepNoiseMult = 1.0;

    // Wall-counting occlusion function: (listenerPos, soundPos) => integer count of opaque walls crossed!
    this.wallCounter = null;
    this.listenerPos = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._occTimer = 0;
  }

  setWallCounter(fn) {
    this.wallCounter = fn;
  }

  onNoise(fn) {
    this.noiseListeners.push(fn);
  }

  emitNoise(worldPos, radius, priority = 1.0, source = 'player') {
    const evt = {
      position: worldPos.clone(),
      radius,
      priority,
      source,
      time: performance.now() / 1000,
    };
    if (source === 'player') {
      this.lastNoiseDisplay = Math.max(this.lastNoiseDisplay, Math.min(1, radius / 18));
    }
    for (let i = 0; i < this.noiseListeners.length; i++) {
      this.noiseListeners[i](evt);
    }
  }

  attachWorldEmitters(specs) {
    this.pendingEmitterSpecs = specs || [];
    if (this.started) this._spawnWorldEmitters();
  }

  async init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.80;
      this.master.connect(this.ctx.destination);

      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = this._createHallwayIR(0.85, 2.8);
      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.22;
      this.reverbSend.connect(this.convolver).connect(this.master);
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {});
    }
    if (!this.loaded) {
      await this.preloadAll();
    }
    if (!this.started) {
      this._startAmbience();
      this._spawnWorldEmitters();
      this.started = true;
    }
  }

  _createHallwayIR(seconds = 0.85, decay = 2.8) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const ir = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = Math.pow(1 - t, decay);
        const early = (i === Math.floor(sr * 0.018) || i === Math.floor(sr * 0.037)) ? 0.55 : 0.0;
        d[i] = ((Math.random() * 2 - 1) * 0.55 + early) * env;
      }
    }
    return ir;
  }

  _toMonoBuffer(buf) {
    if (!buf || buf.numberOfChannels <= 1) return buf;
    const mono = this.ctx.createBuffer(1, buf.length, buf.sampleRate);
    const out = mono.getChannelData(0);
    const nCh = buf.numberOfChannels;
    for (let ch = 0; ch < nCh; ch++) {
      const chData = buf.getChannelData(ch);
      for (let i = 0; i < buf.length; i++) {
        out[i] += chData[i] / nCh;
      }
    }
    return mono;
  }

  async preloadAll() {
    if (!this.ctx || this.loaded) return;
    this.loaded = true;
    await Promise.all(
      Object.entries(SFX_FILES).map(async ([key, url]) => {
        try {
          const res = await fetch(assetUrl(url));
          if (!res.ok) return;
          const arr = await res.arrayBuffer();
          const buf = await this.ctx.decodeAudioData(arr);
          this.buffers.set(key, buf);
          this.monoBuffers.set(key, this._toMonoBuffer(buf));
        } catch (_) {}
      })
    );
  }

  _startAmbience() {
    if (!this.ctx) return;
    const buf = this.buffers.get('amb_vent');
    if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.value = 0.62;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 160;
    const g = this.ctx.createGain();
    g.gain.value = 0.045;
    src.connect(lp).connect(g).connect(this.master);
    src.start();
  }

  // Explicit physical distance + multi-wall attenuation (fixes Web Audio inverse-model ignoring maxDistance!)
  // Returns { gainMult, cutoffHz } — smoothly hits 0.0 at maxDist so far sounds truly vanish!
  _computeSpatialAttenuation(soundPos, refDist = 2.0, maxDist = 22.0) {
    const dist = Math.hypot(
      soundPos.x - this.listenerPos.x,
      soundPos.z - this.listenerPos.z
    );
    if (dist >= maxDist) return { gainMult: 0.0, cutoffHz: 260 };

    // Steep, realistic inverse-square falloff with smooth window to 0 at maxDist:
    // 2m -> ~1.0 | 6m -> ~0.28 | 12m -> ~0.07 | 22m -> 0.0
    const dNorm = Math.max(0, dist - refDist) / Math.max(0.5, refDist * 1.45);
    const invSq = 1.0 / (1.0 + dNorm * dNorm);
    const edgeWindow = Math.pow(Math.max(0, 1.0 - dist / maxDist), 1.35);
    let gainMult = invSq * edgeWindow;

    // Multi-wall concrete occlusion: 0 walls = crisp, 1 wall = muffled, 2+ walls = deep distant thud!
    const walls = this.wallCounter ? this.wallCounter(this.listenerPos, soundPos) : 0;
    let cutoffHz = 14000;
    if (walls === 1) {
      gainMult *= 0.48;
      cutoffHz = 560;
    } else if (walls === 2) {
      gainMult *= 0.22;
      cutoffHz = 310;
    } else if (walls >= 3) {
      gainMult *= 0.08;
      cutoffHz = 210;
    }

    return { gainMult, cutoffHz };
  }

  _createHRTFPanner(position) {
    const panner = this.ctx.createPanner();
    panner.panningModel = 'HRTF';
    // Let our explicit physical curve handle distance gain; PannerNode provides pure binaural 3D HRTF direction!
    panner.distanceModel = 'linear';
    panner.refDistance = 1.0;
    panner.maxDistance = 1000.0;
    panner.rolloffFactor = 0.0;
    panner.channelCount = 1;
    panner.channelCountMode = 'explicit';
    const y = position.y < 0.2 ? 1.35 : position.y;
    panner.positionX.setValueAtTime(position.x, this.ctx.currentTime);
    panner.positionY.setValueAtTime(y, this.ctx.currentTime);
    panner.positionZ.setValueAtTime(position.z, this.ctx.currentTime);
    return panner;
  }

  _spawnWorldEmitters() {
    if (!this.ctx || this.worldEmitters.length > 0) return;
    for (const spec of this.pendingEmitterSpecs) {
      const buf = this.monoBuffers.get(spec.key);
      if (!buf) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.playbackRate.value = spec.rate || 1.0;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = spec.baseFreq || 1800;

      const gain = this.ctx.createGain();
      gain.gain.value = 0.0;

      const panner = this._createHRTFPanner(spec.position);
      src.connect(filter).connect(gain).connect(panner).connect(this.master);
      src.start(0, Math.random() * Math.max(0.1, buf.duration - 0.1));

      this.worldEmitters.push({
        panner,
        filter,
        gain,
        position: spec.position.clone(),
        baseVol: spec.volume || 0.25,
        baseFreq: spec.baseFreq || 1800,
        refDist: spec.refDist || 1.8,
        maxDist: spec.maxDist || 16.0,
      });
    }
  }

  updateListener(camera, dt) {
    this.lastNoiseDisplay = Math.max(0, this.lastNoiseDisplay - dt * 1.8);
    this.listenerPos.copy(camera.position);
    if (!this.ctx || !this.ctx.listener) return;

    const now = this.ctx.currentTime;
    const l = this.ctx.listener;
    camera.getWorldDirection(this._fwd);
    this._up.set(0, 1, 0).applyQuaternion(camera.quaternion);

    if (l.positionX) {
      l.positionX.setTargetAtTime(camera.position.x, now, 0.012);
      l.positionY.setTargetAtTime(camera.position.y, now, 0.012);
      l.positionZ.setTargetAtTime(camera.position.z, now, 0.012);
      l.forwardX.setTargetAtTime(this._fwd.x, now, 0.012);
      l.forwardY.setTargetAtTime(this._fwd.y, now, 0.012);
      l.forwardZ.setTargetAtTime(this._fwd.z, now, 0.012);
      l.upX.setTargetAtTime(this._up.x, now, 0.012);
      l.upY.setTargetAtTime(this._up.y, now, 0.012);
      l.upZ.setTargetAtTime(this._up.z, now, 0.012);
    } else {
      l.setPosition(camera.position.x, camera.position.y, camera.position.z);
      l.setOrientation(this._fwd.x, this._fwd.y, this._fwd.z, this._up.x, this._up.y, this._up.z);
    }

    // Continuously update distance & multi-wall occlusion on 3D looping fans/lamps!
    this._occTimer += dt;
    if (this._occTimer > 0.08 && this.worldEmitters.length > 0) {
      this._occTimer = 0;
      for (const em of this.worldEmitters) {
        const { gainMult, cutoffHz } = this._computeSpatialAttenuation(em.position, em.refDist, em.maxDist);
        em.gain.gain.setTargetAtTime(em.baseVol * gainMult, now, 0.06);
        em.filter.frequency.setTargetAtTime(Math.min(em.baseFreq, cutoffHz), now, 0.06);
      }
    }
  }

  playBuffer(
    key,
    { volume = 0.5, rate = 1.0, rateJitter = 0.06, position = null, refDist = 2.0, maxDist = 24, reverb = true } = {}
  ) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const buf = position ? (this.monoBuffers.get(key) || this.buffers.get(key)) : this.buffers.get(key);
    if (!buf) return;

    if (position) {
      const { gainMult, cutoffHz } = this._computeSpatialAttenuation(position, refDist, maxDist);
      const finalGain = volume * gainMult;
      if (finalGain <= 0.004) return; // Truly silent beyond audible range!

      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * rateJitter);

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = cutoffHz;

      const g = this.ctx.createGain();
      g.gain.value = finalGain;

      const panner = this._createHRTFPanner(position);
      src.connect(filter).connect(g).connect(panner);
      panner.connect(this.master);
      if (reverb && this.reverbSend) panner.connect(this.reverbSend);
      src.start();
    } else {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * rateJitter);
      const g = this.ctx.createGain();
      g.gain.value = volume;
      src.connect(g).connect(this.master);
      src.start();
    }
  }

  playFlashlightClick(state, playerPos) {
    if (state === 'dead') {
      this.playBuffer('torch_dead', { volume: 0.45, rate: 1.05 });
      return;
    }
    this.playBuffer(state === 'on' ? 'torch_on' : 'torch_off', { volume: state === 'on' ? 0.52 : 0.32, rate: 1.0 });
    // Turning ON clicks loudly (risk!); turning OFF is silent to enemies so hiding never betrays you!
    if (playerPos && state === 'on') {
      this.emitNoise(playerPos, 11.5, 1.0, 'player');
    }
  }

  playFootstep(playerPos, stealth = false, sprinting = false) {
    const idx = Math.floor(Math.random() * 5);
    const mult = this.footstepNoiseMult;
    const vol = (stealth ? 0.08 : sprinting ? 0.52 : 0.27) * (0.55 + 0.45 * mult);
    const rate = stealth ? 0.85 : sprinting ? 1.15 : 0.98;
    this.playBuffer(`step_${idx}`, { volume: vol, rate, rateJitter: 0.1 });
    // Crouching (C) is genuinely silent (0m noise) so stealth positioning works reliably!
    if (playerPos && !stealth) {
      const baseRadius = sprinting ? 19.0 : 10.5;
      this.emitNoise(playerPos, baseRadius * mult, 1.0, 'player');
    }
  }

  playPickup(playerPos) {
    this.playBuffer('pickup', { volume: 0.5, rate: 1.08 });
    if (playerPos) this.emitNoise(playerPos, 7.5, 0.8, 'player');
  }

  playThrow(pos) {
    this.playBuffer('thump', { volume: 0.6, rate: 1.1, position: pos, refDist: 2.0, maxDist: 20 });
    this.emitNoise(pos, 14.0, 1.1, 'decoy');
  }

  playBreakerPull(pos) {
    this.playBuffer('breaker', { volume: 0.95, rate: 0.88, position: pos, refDist: 3.5, maxDist: 34 });
    this.playBuffer('thump', { volume: 0.85, rate: 0.7, position: pos, refDist: 3.5, maxDist: 34 });
    this.emitNoise(pos, 28.0, 2.2, 'breaker');
  }

  // Distinct Enemy A walk vs sprint footsteps!
  playEnemyStep(pos, chasing = false) {
    const idx = Math.floor(Math.random() * 5);
    if (chasing) {
      // Loud, frantic, heavy pounding sprint steps + low thud!
      this.playBuffer(`step_${idx}`, {
        volume: 1.25,
        rate: 0.96,
        rateJitter: 0.08,
        position: pos,
        refDist: 2.8,
        maxDist: 28,
      });
      this.playBuffer('thump', {
        volume: 0.45,
        rate: 0.85,
        rateJitter: 0.1,
        position: pos,
        refDist: 2.5,
        maxDist: 24,
      });
    } else {
      // Slow, dragging, heavy patrol steps
      this.playBuffer(`step_${idx}`, {
        volume: 0.75,
        rate: 0.58,
        rateJitter: 0.06,
        position: pos,
        refDist: 2.0,
        maxDist: 19,
      });
    }
  }

  playEnemyBreath(pos) {
    this.playBuffer('enemy_breath', {
      volume: 0.85,
      rate: 0.82,
      rateJitter: 0.1,
      position: pos,
      refDist: 2.0,
      maxDist: 16,
    });
  }

  playEnemySpot(pos) {
    this.playBuffer(Math.random() > 0.4 ? 'enemy_grunt_1' : 'enemy_grunt_2', {
      volume: 1.25,
      rate: 0.84,
      position: pos,
      refDist: 3.6,
      maxDist: 30,
    });
  }

  // Distinct frustrated low exhale/groan when Monster A loses the player and returns to patrol!
  playEnemyLoseTarget(pos) {
    this.playBuffer('enemy_breath', {
      volume: 1.0,
      rate: 0.56,
      rateJitter: 0.04,
      position: pos,
      refDist: 3.0,
      maxDist: 24,
    });
  }

  // Monster B: loud metallic burning screech while held in flashlight beam (draws Monster A!)
  playLightBurnScreech(pos) {
    this.playBuffer('freeze_screech', {
      volume: 1.0,
      rate: 1.38,
      rateJitter: 0.12,
      position: pos,
      refDist: 3.2,
      maxDist: 28,
    });
    // High-volume screech alerts Monster A across the facility!
    this.emitNoise(pos, 28.0, 2.4, 'monster_b');
  }

  // Monster B: sharp metallic warp snap when vanishing to a new dark corner
  playMonsterBVanish(pos) {
    this.playBuffer('metal_swing1' in this.buffers ? 'metal_swing1' : 'freeze_screech', {
      volume: 0.85,
      rate: 1.85,
      position: pos,
      refDist: 2.6,
      maxDist: 22,
    });
  }

  playJointClick(pos, charging = false) {
    this.playBuffer('joint_click', {
      volume: charging ? 1.05 : 0.72,
      rate: charging ? 1.12 : 0.82,
      rateJitter: 0.15,
      position: pos,
      refDist: 2.4,
      maxDist: charging ? 24 : 16,
    });
  }

  playFlareIgnite(pos) {
    this.playBuffer('creak', { volume: 0.75, rate: 1.65, position: pos, refDist: 2.5, maxDist: 22 });
  }

  playAlarmTick(pos) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const { gainMult, cutoffHz } = this._computeSpatialAttenuation(pos, 3.2, 32);
    const vol = 0.38 * gainMult;
    if (vol > 0.003) {
      const now = this.ctx.currentTime;
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      osc1.type = 'triangle';
      osc2.type = 'square';
      osc1.frequency.setValueAtTime(1480, now);
      osc2.frequency.setValueAtTime(2210, now);

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = cutoffHz;

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(vol, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

      const panner = this._createHRTFPanner(pos);
      osc1.connect(filter);
      osc2.connect(filter);
      filter.connect(g).connect(panner).connect(this.master);
      if (this.reverbSend) panner.connect(this.reverbSend);
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 0.16);
      osc2.stop(now + 0.16);
    }
    this.emitNoise(pos, 34.0, 3.5, 'decoy');
  }

  playKlaxon(pos) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const { gainMult, cutoffHz } = this._computeSpatialAttenuation(pos, 6.5, 44);
    const vol = 0.34 * gainMult;
    if (vol <= 0.003) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(195, now);
    osc.frequency.linearRampToValueAtTime(155, now + 0.7);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(620, cutoffHz);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(vol, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.85);

    const panner = this._createHRTFPanner(pos);
    osc.connect(lp).connect(g).connect(panner).connect(this.master);
    if (this.reverbSend) panner.connect(this.reverbSend);
    osc.start(now);
    osc.stop(now + 0.9);
  }

  playSensorPing() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(980, now);
    osc.frequency.exponentialRampToValueAtTime(640, now + 0.25);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.2, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  playJumpscare() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    this.playBuffer('enemy_howl', { volume: 1.25, rate: 0.76 });
    this.playBuffer('freeze_screech', { volume: 1.15, rate: 0.92 });
    this.playBuffer('thump', { volume: 1.2, rate: 0.52 });

    for (const freq of [145, 298, 612, 1280]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.18, now + 0.25);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.55, now + 0.95);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.22, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 1.0);
      osc.connect(g).connect(this.master);
      osc.start(now);
      osc.stop(now + 1.02);
    }
  }

  playExtractSuccess() {
    this.playBuffer('door_open', { volume: 0.8, rate: 0.85 });
  }
}
