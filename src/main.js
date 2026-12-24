import * as THREE from 'three';
import { FacilityMap, LOOT_CATALOG } from './scene/FacilityMap.js';
import { FlashlightRig } from './lighting/FlashlightRig.js';
import { BodycamPipeline } from './post/BodycamPipeline.js';
import { BodycamController } from './controls/BodycamController.js';
import { SoundEngine } from './audio/SoundEngine.js';
import { EnemyAI } from './game/EnemyAI.js';
import { GameSystems, DAY_QUOTAS, SHOP_EQUIPMENT, SVG_ICONS } from './game/GameSystems.js';
import { generateModelThumbnails } from './ui/ModelThumbnailer.js';

const canvas = document.getElementById('gl-canvas');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: false,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;

const camera = new THREE.PerspectiveCamera(74, window.innerWidth / window.innerHeight, 0.08, 90);

const sound = new SoundEngine();
const facilityMap = new FacilityMap(renderer);
const flashlight = new FlashlightRig(facilityMap.scene);
const pipeline = new BodycamPipeline(renderer, window.innerWidth, window.innerHeight);
const controller = new BodycamController(camera, canvas, facilityMap.colliders, sound);
const enemy = new EnemyAI(facilityMap, sound);
const game = new GameSystems(facilityMap, flashlight, sound, enemy);

// UI Refs
const startOverlay = document.getElementById('start-overlay');
const startBtn = document.getElementById('start-btn');
const loadingBox = document.getElementById('loading-box');
const loadingFill = document.getElementById('loading-fill');
const shopOverlay = document.getElementById('shop-overlay');
const endOverlay = document.getElementById('end-overlay');
const hudEl = document.getElementById('hud');
const iconHint = document.getElementById('icon-hint');
const reticleEl = document.getElementById('reticle');
const floatTag = document.getElementById('float-tag');
const floatMain = document.getElementById('float-main');
const floatSub = document.getElementById('float-sub');
const labPanel = document.getElementById('lab-panel');

const elDayDots = document.getElementById('hud-day-dots');
const elCarry = document.getElementById('hud-carry');
const elQuota = document.getElementById('hud-quota');
const elLampWest = document.getElementById('lamp-west');
const elLampEast = document.getElementById('lamp-east');
const elTimer = document.getElementById('hud-timer');
const elNoiseDot = document.getElementById('noise-dot');
const elStaminaTrack = document.getElementById('stamina-track');
const elStaminaFill = document.getElementById('stamina-fill');
const elPingArrow = document.getElementById('ping-arrow');
const elEquipSlots = [
  document.getElementById('equip-slot-0'),
  document.getElementById('equip-slot-1'),
];
const elEquipCaption = document.getElementById('equip-caption');
const elPassiveBoots = document.getElementById('passive-boots');
const hotbarSlots = [...document.querySelectorAll('#hotbar .slot')];

let sceneReady = false;
let hasMoved = false;
let hasToggledTorch = false;
let hintDismissTimer = 0;
let modelThumbs = {};

function renderItemVisual(iconKey) {
  const url = modelThumbs[iconKey];
  if (url) return `<img class="item-3d-thumb" src="${url}" alt="" />`;
  return SVG_ICONS[iconKey] || '';
}

function renderDayDots(container, currentDay, clearedAll = false) {
  container.innerHTML = '';
  for (let i = 1; i <= DAY_QUOTAS.length; i++) {
    const dot = document.createElement('span');
    dot.className = 'day-dot';
    if (clearedAll || i < currentDay) dot.classList.add('done');
    else if (i === currentDay) dot.classList.add('current');
    container.appendChild(dot);
  }
}

function renderHotbarAndEquip() {
  // 4-Slot Pure Loot Bag
  let carriedLoot = 0;
  for (let i = 0; i < 4; i++) {
    const slotEl = hotbarSlots[i];
    slotEl.classList.toggle('active', i === game.selectedLootSlot);
    const body = slotEl.querySelector('.slot-body');
    const item = game.lootSlots[i];
    if (!item) {
      body.innerHTML = '';
    } else {
      body.innerHTML = `${renderItemVisual(item.icon)}<span class="slot-val">$${item.value}</span>`;
      carriedLoot += item.value;
    }
  }
  const totalAvail = game.cash + carriedLoot;
  const quota = game.getQuota();
  elCarry.textContent = `$${totalAvail}`;
  elCarry.classList.toggle('met', totalAvail >= quota);
  elQuota.textContent = `$${quota}`;

  // Separated 2-Slot Active Equipment Dock
  for (let i = 0; i < 2; i++) {
    const eq = game.equipSlots[i];
    elEquipSlots[i].classList.toggle('active', i === game.selectedEquipSlot);
    elEquipSlots[i].querySelector('.slot-body').innerHTML = eq ? renderItemVisual(eq.icon) : '';
  }
  const activeEq = game.equipSlots[game.selectedEquipSlot];
  elEquipCaption.textContent = activeEq ? `${activeEq.name}  ${activeEq.hint}` : '';

  elPassiveBoots.classList.toggle('hidden', !game.hasSoftBoots);
  if (game.hasSoftBoots) {
    elPassiveBoots.innerHTML = renderItemVisual('boots');
  }
}

function renderShopScreen(settlement) {
  controller.unlock();
  renderDayDots(document.getElementById('shop-day-dots'), game.day, false);
  document.getElementById('led-loot').textContent = `+$${settlement.lootSum}`;
  document.getElementById('led-quota').textContent = `-$${settlement.quota}`;
  document.getElementById('led-cash').textContent = `$${game.cash}`;

  const grid = document.getElementById('shop-grid');
  grid.innerHTML = '';
  const hasEqSpace = game.findEmptyEquipSlot() !== -1;

  for (const eq of SHOP_EQUIPMENT) {
    const btn = document.createElement('button');
    const ownedPassive = eq.kind === 'passive' && eq.id === 'boots' && game.hasSoftBoots;
    const canBuy = !ownedPassive && game.cash >= eq.price && (eq.kind === 'passive' || hasEqSpace);
    btn.className = `shop-item ${canBuy ? '' : 'disabled'}`;
    btn.innerHTML = `
      ${renderItemVisual(eq.icon)}
      <span class="shop-name">${eq.name}</span>
      <span class="shop-hint">${ownedPassive ? '已有' : eq.hint}</span>
      <span class="shop-price">$${eq.price}</span>
    `;
    btn.addEventListener('click', () => {
      if (game.buyEquipment(eq.id)) {
        sound.playPickup(null);
        renderShopScreen(settlement);
      }
    });
    grid.appendChild(btn);
  }

  const strip = document.getElementById('shop-equip-strip');
  strip.innerHTML = '';
  for (let i = 0; i < 2; i++) {
    const d = document.createElement('div');
    d.className = 'equip-slot';
    const eq = game.equipSlots[i];
    d.innerHTML = `<div class="slot-body">${eq ? renderItemVisual(eq.icon) : ''}</div>`;
    strip.appendChild(d);
  }
  if (game.hasSoftBoots) {
    const b = document.createElement('div');
    b.className = 'passive-badge';
    b.innerHTML = renderItemVisual('boots');
    strip.appendChild(b);
  }

  shopOverlay.classList.remove('hidden');
}

function renderEndScreen(isVictory, amount, reason = '') {
  controller.unlock();
  const sym = document.getElementById('end-symbol');
  sym.textContent = isVictory ? '✓' : '✕';
  sym.className = `end-symbol ${isVictory ? 'win' : ''}`;
  renderDayDots(document.getElementById('end-day-dots'), game.day, isVictory);
  document.getElementById('end-amount').textContent = `$${amount}`;
  document.getElementById('end-note').textContent = '';
  endOverlay.classList.remove('hidden');
}

function beginPlayDay() {
  shopOverlay.classList.add('hidden');
  endOverlay.classList.add('hidden');
  startOverlay.classList.add('hidden');
  game.startDay(controller, camera);
  renderDayDots(elDayDots, game.day, false);
  renderHotbarAndEquip();
  if (!hasMoved || !hasToggledTorch) {
    iconHint.classList.add('visible');
  }
  controller.lock();
}

function toggleFlashlight() {
  if (game.phase !== 'PLAYING') return;
  sound.init();
  const res = flashlight.toggle();
  sound.playFlashlightClick(res, controller.position);
  hasToggledTorch = true;
}

window.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('mousedown', (e) => {
  if (!sceneReady || game.phase !== 'PLAYING') return;
  if (e.target.closest('#lab-panel')) return;

  if (e.button === 2) {
    // RIGHT-CLICK -> Infinite Left-Hand Flashlight ON/OFF
    e.preventDefault();
    toggleFlashlight();
  } else if (e.button === 0) {
    if (!controller.isLocked) {
      sound.init();
      controller.lock();
    } else {
      // LEFT-CLICK -> Use Active Equipment
      if (game.useActiveEquip(camera, controller.position)) {
        renderHotbarAndEquip();
      }
    }
  }
});

window.addEventListener('wheel', (e) => {
  if (game.phase !== 'PLAYING') return;
  game.selectLootSlot(game.selectedLootSlot + (e.deltaY > 0 ? 1 : -1));
  renderHotbarAndEquip();
});

window.addEventListener('keydown', (e) => {
  if (!sceneReady) return;
  if (e.code === 'KeyH') {
    const show = labPanel.classList.contains('hidden');
    labPanel.classList.toggle('hidden', !show);
    if (show) controller.unlock();
    return;
  }
  if (e.code === 'Tab') {
    e.preventDefault();
    hudEl.classList.toggle('hud-hidden');
    return;
  }
  if (game.phase !== 'PLAYING') return;

  if (e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD') {
    hasMoved = true;
  } else if (e.code === 'KeyF') {
    if (game.interact(camera, controller.position)) {
      renderHotbarAndEquip();
    }
  } else if (e.code === 'KeyR') {
    game.cycleEquipSlot();
    renderHotbarAndEquip();
  } else if (e.code === 'KeyQ') {
    game.dropSelectedLoot(camera, controller.position);
    renderHotbarAndEquip();
  } else if (e.code === 'Digit1') {
    game.selectLootSlot(0); renderHotbarAndEquip();
  } else if (e.code === 'Digit2') {
    game.selectLootSlot(1); renderHotbarAndEquip();
  } else if (e.code === 'Digit3') {
    game.selectLootSlot(2); renderHotbarAndEquip();
  } else if (e.code === 'Digit4') {
    game.selectLootSlot(3); renderHotbarAndEquip();
  }
});

startBtn.addEventListener('click', async () => {
  if (!sceneReady) return;
  await sound.init();
  game.resetFullGame();
  beginPlayDay();
});

document.getElementById('next-day-btn').addEventListener('click', async () => {
  await sound.init();
  beginPlayDay();
});

document.getElementById('retry-btn').addEventListener('click', async () => {
  await sound.init();
  game.resetFullGame();
  beginPlayDay();
});

// Hidden Dev Optics Controls (H)
document.getElementById('lab-close').addEventListener('click', () => labPanel.classList.add('hidden'));
document.getElementById('opt-auto-exposure').addEventListener('change', (e) => { pipeline.enableAutoExposure = e.target.checked; });
document.getElementById('opt-bounce-gi').addEventListener('change', (e) => { flashlight.enableBounceGI = e.target.checked; });
document.getElementById('opt-volumetric').addEventListener('change', (e) => { flashlight.enableVolumetric = e.target.checked; });
document.getElementById('opt-purkinje').addEventListener('change', (e) => { pipeline.enablePurkinje = e.target.checked; });
document.getElementById('opt-scene-lights').addEventListener('change', (e) => { facilityMap.enableSceneLights = e.target.checked; });
document.getElementById('rng-torch').addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  flashlight.intensityMultiplier = v;
  document.getElementById('val-torch').textContent = `${v.toFixed(2)}x`;
});
document.getElementById('rng-fog').addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  facilityMap.fogMultiplier = v;
  document.getElementById('val-fog').textContent = `${v.toFixed(2)}x`;
});
document.getElementById('rng-minev').addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  pipeline.minEV = v;
  document.getElementById('val-minev').textContent = v.toFixed(2);
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  pipeline.resize(window.innerWidth, window.innerHeight);
});

window.__GAME__ = {
  facilityMap,
  flashlight,
  pipeline,
  controller,
  enemy,
  game,
  sound,
  beginPlayDay,
  renderHotbarAndEquip,
  renderShopScreen,
};

function updateHudWidgets() {
  // Subtle acoustic pulse ripple
  const n = sound.lastNoiseDisplay;
  elNoiseDot.style.transform = `scale(${(1 + n * 0.9).toFixed(2)})`;
  elNoiseDot.style.borderColor = n > 0.25 ? `rgba(255, 195, 110, ${0.4 + n * 0.6})` : 'rgba(215, 224, 200, 0.3)';
  elNoiseDot.style.boxShadow = n > 0.25 ? `0 0 ${Math.round(n * 10)}px rgba(255, 185, 95, 0.65)` : 'none';

  // Minimal stamina bar (hidden when full, visible only when sprinting/recovering!)
  elStaminaTrack.classList.toggle('hidden', controller.stamina >= 99.5);
  elStaminaTrack.classList.toggle('exhausted', controller.exhausted);
  elStaminaFill.style.width = `${controller.stamina.toFixed(1)}%`;

  // Breaker & strict 00 extraction timer
  const west = facilityMap.breakers[0]?.pulled;
  const east = facilityMap.breakers[1]?.pulled;
  elLampWest.classList.toggle('on', !!west);
  elLampEast.classList.toggle('on', !!east);

  if (game.extractionArmed) {
    elTimer.textContent = String(Math.ceil(game.extractionTimer)).padStart(2, '0');
    const inZone = facilityMap.isInsideExtraction(controller.position);
    elTimer.className = `ext-timer ${inZone ? 'in-zone' : 'armed'}`;
  } else {
    elTimer.textContent = '--';
    elTimer.className = 'ext-timer';
  }

  // Reticle + Floating World Tag
  const inter = game.currentInteract;
  reticleEl.classList.toggle('interact', !!inter);
  if (inter) {
    floatTag.classList.remove('hidden');
    floatMain.textContent = inter.label;
    floatSub.textContent = inter.sub || '';
  } else {
    floatTag.classList.add('hidden');
  }

  // Directional ping arrow
  if (game.pingTimer > 0 && game.pingTarget) {
    elPingArrow.classList.remove('hidden');
    const dx = game.pingTarget.x - controller.position.x;
    const dz = game.pingTarget.z - controller.position.z;
    const worldAngle = Math.atan2(dx, dz);
    const forwardAngle = controller.yaw + Math.PI;
    const rel = forwardAngle - worldAngle;
    elPingArrow.style.transform = `rotate(${rel}rad)`;
    elPingArrow.style.opacity = String(Math.min(1, game.pingTimer));
  } else {
    elPingArrow.classList.add('hidden');
  }
}

async function init() {
  await Promise.all([
    facilityMap.load((pct) => {
      loadingFill.style.width = `${Math.round(pct * 82)}%`;
    }),
    enemy.load(),
  ]);
  // Render real 3D PBR model thumbnails for all loot & equipment items (zero cheap SVG icons!)
  modelThumbs = generateModelThumbnails(renderer, facilityMap.models, LOOT_CATALOG, SHOP_EQUIPMENT);
  loadingFill.style.width = '100%';

  // Wire multi-wall 3D audio occlusion & spatialized indoor emitters (buzzing fluorescents + ceiling fans!)
  sound.setWallCounter((listenerPos, soundPos) => facilityMap.countWalls(listenerPos, soundPos));
  const worldEmitters = [];
  for (let i = 0; i < Math.min(4, facilityMap.flickerLights.length); i++) {
    worldEmitters.push({
      key: 'amb_em',
      position: facilityMap.flickerLights[i].light.position,
      volume: 0.24,
      rate: 0.9 + (i % 3) * 0.08,
      baseFreq: 1800,
      refDist: 1.8,
      maxDist: 14,
    });
  }
  for (let i = 0; i < Math.min(2, facilityMap.ceilingFans.length); i++) {
    worldEmitters.push({
      key: 'amb_vent',
      position: facilityMap.ceilingFans[i].position,
      volume: 0.32,
      rate: 0.78 + i * 0.1,
      baseFreq: 1100,
      refDist: 2.0,
      maxDist: 15,
    });
  }
  sound.attachWorldEmitters(worldEmitters);

  // Render static pre-game facility map on entry screen
  const mapImg = document.getElementById('briefing-map-img');
  if (mapImg) mapImg.src = facilityMap.createBriefingMapDataUrl();

  game.resetFullGame();
  const fixedSpawn = facilityMap.getFixedSpawn();
  controller.teleport(fixedSpawn.position, fixedSpawn.yaw, 0);
  flashlight.snapToCamera(camera);

  sceneReady = true;
  loadingBox.classList.add('done');
  startBtn.disabled = false;

  let lastTime = performance.now();
  const startTime = lastTime;
  let lightExpTimer = 0;
  let playerLightExposure = 0;

  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    const elapsed = (now - startTime) / 1000;

    let walkCycle = 0;
    if (game.phase === 'PLAYING') {
      walkCycle = controller.update(dt, elapsed);
      sound.updateListener(camera, dt);

      lightExpTimer += dt;
      if (lightExpTimer > 0.08) {
        lightExpTimer = 0;
        playerLightExposure = facilityMap.getPlayerLightExposure(
          controller.position,
          game.activeFlares,
          game.extractionArmed
        );
      }

      enemy.update(
        dt,
        controller.position,
        flashlight,
        game.extractionArmed,
        game.activeFlares,
        controller.isCrouching,
        playerLightExposure
      );

      const result = game.update(dt, elapsed, camera, controller.position);
      if (result) {
        if (result.outcome === 'JUMPSCARE') {
          hudEl.classList.add('hud-hidden');
          const headPos = enemy.triggerJumpscarePose(camera);
          controller.startJumpscare(headPos);
        } else if (result.outcome === 'SHOP') {
          renderShopScreen(result);
        } else if (result.outcome === 'VICTORY') {
          renderEndScreen(true, game.totalEarned);
        } else if (result.outcome === 'QUOTA_FAILED') {
          renderEndScreen(false, game.totalEarned, game.failReason);
        }
      }

      if (hasMoved && hasToggledTorch && iconHint.classList.contains('visible')) {
        hintDismissTimer += dt;
        if (hintDismissTimer > 2.2) iconHint.classList.remove('visible');
      }
      updateHudWidgets();
    } else if (game.phase === 'JUMPSCARE') {
      controller.update(dt, elapsed);
      enemy.updateJumpscare(dt);
      if (enemy.jumpscareElapsed >= 1.05) {
        game.phase = 'GAMEOVER';
        hudEl.classList.remove('hud-hidden');
        renderEndScreen(false, game.totalEarned, 'CAUGHT');
      }
    }

    facilityMap.update(dt, elapsed, flashlight, game.extractionArmed, game.day);
    flashlight.update(
      dt,
      elapsed,
      camera,
      facilityMap.raycastTargets,
      0.7,
      facilityMap.fogMultiplier,
      walkCycle
    );

    pipeline.render(
      facilityMap.scene,
      camera,
      dt,
      elapsed,
      flashlight.bounceGlareFactor,
      flashlight.fogBackscatter,
      facilityMap.sceneLightSources,
      facilityMap.opaqueTargets,
      0
    );
  }

  requestAnimationFrame(animate);
}

init().catch((err) => console.error(err));
