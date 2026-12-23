(() => {
  'use strict';

  const GRID_W = 240;
  const GRID_H = 150;
  const CELL_COUNT = GRID_W * GRID_H;

  // Element IDs (0..10)
  const EMPTY = 0;
  const SAND = 1;
  const WATER = 2;
  const STONE = 3;
  const WOOD = 4;
  const FIRE = 5;
  const LAVA = 6;
  const ACID = 7;
  const PLANT = 8;
  const GUNPOWDER = 9;
  const STEAM = 10;

  const ELEMENTS = [
    { id: SAND, name: '沙子', swatch: '#e2c16b' },
    { id: WATER, name: '水', swatch: '#3b8df6' },
    { id: STONE, name: '石头', swatch: '#7e8794' },
    { id: WOOD, name: '木头', swatch: '#8b5a2b' },
    { id: FIRE, name: '火焰', swatch: '#ff6a1a' },
    { id: LAVA, name: '熔岩', swatch: '#ff3b0a' },
    { id: ACID, name: '酸液', swatch: '#78e83c' },
    { id: PLANT, name: '植物', swatch: '#2eab52' },
    { id: GUNPOWDER, name: '火药', swatch: '#4a4e57' },
    { id: STEAM, name: '蒸汽', swatch: '#c5d2e3' },
    { id: EMPTY, name: '橡皮擦', swatch: '#141925' },
  ];

  // Base RGB colors for each element ID
  const BASE_COLORS = [
    [10, 13, 20],     // 0 EMPTY (dark background)
    [226, 193, 107],  // 1 SAND
    [46, 132, 240],   // 2 WATER
    [122, 130, 142],  // 3 STONE
    [134, 86, 44],    // 4 WOOD
    [255, 118, 28],   // 5 FIRE
    [238, 66, 16],    // 6 LAVA
    [108, 226, 52],   // 7 ACID
    [44, 168, 78],    // 8 PLANT
    [76, 80, 88],     // 9 GUNPOWDER
    [194, 208, 224],  // 10 STEAM
  ];

  // Simulation buffers
  const grid = new Uint8Array(CELL_COUNT);
  const tint = new Uint8Array(CELL_COUNT);
  const life = new Uint8Array(CELL_COUNT);
  const updated = new Uint8Array(CELL_COUNT);

  // Pre-seed per-cell visual variation
  for (let i = 0; i < CELL_COUNT; i++) {
    tint[i] = (Math.random() * 255) | 0;
  }

  // DOM elements
  const simCanvas = document.getElementById('simCanvas');
  const simCtx = simCanvas.getContext('2d', { alpha: false });
  const cursorCanvas = document.getElementById('cursorCanvas');
  const cursorCtx = cursorCanvas.getContext('2d');
  const canvasShell = document.getElementById('canvasShell');

  const statusDot = document.getElementById('statusDot');
  const roomInput = document.getElementById('roomInput');
  const switchRoomBtn = document.getElementById('switchRoomBtn');
  const copyLinkBtn = document.getElementById('copyLinkBtn');
  const onlineCountEl = document.getElementById('onlineCount');
  const elementBar = document.getElementById('elementBar');
  const brushSizeInput = document.getElementById('brushSize');
  const brushValueEl = document.getElementById('brushValue');
  const pauseBtn = document.getElementById('pauseBtn');
  const clearBtn = document.getElementById('clearBtn');
  const toastEl = document.getElementById('toast');

  const imageData = simCtx.createImageData(GRID_W, GRID_H);
  const pixels = imageData.data;

  // App state
  let currentElement = SAND;
  let brushRadius = Number(brushSizeInput.value) || 4;
  let paused = false;
  let currentRoom = sanitizeRoom(new URLSearchParams(location.search).get('room') || 'lobby');

  const RELAY_COLORS = [
    '#ff6b6b', '#4ecdc4', '#ffe66d', '#54a0ff',
    '#ff9ff3', '#1dd1a1', '#feca57', '#a29bfe',
    '#00d2d3', '#ff9f43',
  ];
  const RELAY_BROKER_URL = 'wss://broker.emqx.io:8084/mqtt';
  const RELAY_TOPIC_PREFIX = 'shmily-physics-sandbox/v1/room/';

  function generateLocalId() {
    return Math.random().toString(36).slice(2, 8);
  }

  function pickRandomColor() {
    return RELAY_COLORS[(Math.random() * RELAY_COLORS.length) | 0];
  }

  function shouldForceRelay() {
    return (
      location.hostname.endsWith('github.io') ||
      location.protocol === 'file:' ||
      new URLSearchParams(location.search).get('mode') === 'relay'
    );
  }

  let myId = generateLocalId();
  let myColor = pickRandomColor();
  let frameTick = 0;

  // Pointer state
  let isDrawing = false;
  let lastGridX = 0;
  let lastGridY = 0;
  let localPointer = null; // { x, y }
  let lastCursorSend = 0;

  // Remote cursors: id -> { color, x, y, updatedAt }
  const remoteCursors = new Map();

  // Transport state ('ws' or 'relay')
  let transportMode = shouldForceRelay() ? 'relay' : 'ws';
  let ws = null;
  let wsEverConnected = false;
  let reconnectTimer = null;
  let reconnectDelay = 600;
  let manualClose = false;

  // MQTT relay state
  let mqttClient = null;
  let relayTopic = null;
  let relayHelloTimer = null;
  let relayPruneTimer = null;
  const relayPeers = new Map(); // id -> { color, lastSeen }
  const seenSyncTargets = new Map(); // targetId -> timestamp

  // Toast helper
  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('show');
    }, 1800);
  }

  function sanitizeRoom(raw) {
    const cleaned = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
    return cleaned || 'lobby';
  }

  function inBounds(x, y) {
    return x >= 0 && x < GRID_W && y >= 0 && y < GRID_H;
  }

  function idx(x, y) {
    return y * GRID_W + x;
  }

  function setCell(x, y, elem, newLife = 0) {
    if (!inBounds(x, y)) return;
    const i = idx(x, y);
    grid[i] = elem;
    life[i] = newLife;
    tint[i] = (Math.random() * 255) | 0;
  }

  function swapCells(i, j) {
    const g = grid[i];
    grid[i] = grid[j];
    grid[j] = g;

    const l = life[i];
    life[i] = life[j];
    life[j] = l;

    const t = tint[i];
    tint[i] = tint[j];
    tint[j] = t;

    updated[i] = 1;
    updated[j] = 1;
  }

  // Build element toolbar
  function buildElementButtons() {
    elementBar.innerHTML = '';
    for (const el of ELEMENTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'elem-btn' + (el.id === currentElement ? ' active' : '');
      btn.dataset.id = String(el.id);

      const swatch = document.createElement('span');
      swatch.className = 'swatch';
      swatch.style.background = el.swatch;

      const label = document.createElement('span');
      label.textContent = el.name;

      btn.appendChild(swatch);
      btn.appendChild(label);
      btn.addEventListener('click', () => {
        currentElement = el.id;
        for (const child of elementBar.querySelectorAll('.elem-btn')) {
          child.classList.toggle('active', Number(child.dataset.id) === currentElement);
        }
      });
      elementBar.appendChild(btn);
    }
  }

  // Base64 helpers for Uint8Array grid sync
  function uint8ToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToUint8(b64) {
    const binary = atob(b64);
    const len = binary.length;
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }

  // Drawing stroke interpolation
  function applyBrush(cx, cy, radius, element) {
    const r = Math.max(1, Math.min(16, radius | 0));
    const rSq = r * r;
    const drawRadius = r - 0.35;
    const isSolidReplace = element === EMPTY || element === STONE || element === WOOD || element === PLANT;

    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > drawRadius * drawRadius && r > 1) continue;
        if (r === 1 && (dx !== 0 || dy !== 0)) continue;

        const px = cx + dx;
        const py = cy + dy;
        if (!inBounds(px, py)) continue;

        const i = idx(px, py);
        if (!isSolidReplace && element !== LAVA && element !== WATER && element !== ACID) {
          if (grid[i] !== EMPTY && Math.random() < 0.15) continue;
        }
        if (element === EMPTY || grid[i] === EMPTY || element !== grid[i]) {
          // Avoid overwriting immovable walls with liquids/sand accidentally? Allow eraser or explicit paint
          if (element === SAND || element === GUNPOWDER) {
            if (dx * dx + dy * dy > rSq * 0.85 && Math.random() < 0.3) continue;
          }
          let initialLife = 0;
          if (element === FIRE) initialLife = 18 + ((Math.random() * 24) | 0);
          else if (element === STEAM) initialLife = 50 + ((Math.random() * 70) | 0);
          setCell(px, py, element, initialLife);
        }
      }
    }
  }

  function applyStroke(x0, y0, x1, y1, radius, element) {
    const ix0 = Math.max(0, Math.min(GRID_W - 1, Math.round(x0)));
    const iy0 = Math.max(0, Math.min(GRID_H - 1, Math.round(y0)));
    const ix1 = Math.max(0, Math.min(GRID_W - 1, Math.round(x1)));
    const iy1 = Math.max(0, Math.min(GRID_H - 1, Math.round(y1)));

    const dx = ix1 - ix0;
    const dy = iy1 - iy0;
    const steps = Math.max(Math.abs(dx), Math.abs(dy), 1);

    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = Math.round(ix0 + dx * t);
      const y = Math.round(iy0 + dy * t);
      applyBrush(x, y, radius, element);
    }
  }

  function explodeAt(cx, cy, radius) {
    const r = radius;
    const rSq = r * r;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const d2 = dx * dx + dy * dy;
        if (d2 > rSq) continue;
        const px = cx + dx;
        const py = cy + dy;
        if (!inBounds(px, py)) continue;
        const i = idx(px, py);
        const target = grid[i];
        if (target === STONE && d2 > rSq * 0.4) continue;
        if (target === GUNPOWDER && d2 > 2 && Math.random() < 0.7) {
          setCell(px, py, FIRE, 28 + ((Math.random() * 18) | 0));
          updated[i] = 1;
        } else if (Math.random() < 0.65) {
          setCell(px, py, FIRE, 16 + ((Math.random() * 24) | 0));
          updated[i] = 1;
        } else if (Math.random() < 0.5) {
          setCell(px, py, STEAM, 40 + ((Math.random() * 40) | 0));
          updated[i] = 1;
        } else {
          setCell(px, py, EMPTY, 0);
          updated[i] = 1;
        }
      }
    }
  }

  function isFlammable(elem) {
    return elem === WOOD || elem === PLANT || elem === GUNPOWDER;
  }

  function isLiquid(elem) {
    return elem === WATER || elem === ACID || elem === LAVA;
  }

  function isDissolvable(elem) {
    return elem === STONE || elem === WOOD || elem === SAND || elem === PLANT || elem === GUNPOWDER;
  }

  const NEIGHBORS_4 = [
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
  ];

  // Physics simulation step
  function stepSimulation() {
    updated.fill(0);
    frameTick++;

    // Scan bottom-to-top for falling elements, alternating left-to-right to avoid bias
    const scanLeftToRight = (frameTick & 1) === 0;

    for (let y = GRID_H - 1; y >= 0; y--) {
      for (let stepX = 0; stepX < GRID_W; stepX++) {
        const x = scanLeftToRight ? stepX : GRID_W - 1 - stepX;
        const i = idx(x, y);
        if (updated[i]) continue;
        const elem = grid[i];
        if (elem === EMPTY || elem === STONE || elem === WOOD) continue;

        if (elem === SAND) {
          updateSand(x, y, i);
        } else if (elem === GUNPOWDER) {
          updateGunpowder(x, y, i);
        } else if (elem === WATER) {
          updateWater(x, y, i);
        } else if (elem === LAVA) {
          updateLava(x, y, i);
        } else if (elem === ACID) {
          updateAcid(x, y, i);
        } else if (elem === FIRE) {
          updateFire(x, y, i);
        } else if (elem === PLANT) {
          updatePlant(x, y, i);
        } else if (elem === STEAM) {
          updateSteam(x, y, i);
        }
      }
    }
  }

  function updateSand(x, y, i) {
    if (y + 1 >= GRID_H) return;
    const belowIdx = idx(x, y + 1);
    const below = grid[belowIdx];
    if (below === EMPTY || below === WATER || below === ACID || below === STEAM) {
      swapCells(i, belowIdx);
      return;
    }

    const dir = Math.random() < 0.5 ? -1 : 1;
    const d1x = x + dir;
    const d2x = x - dir;
    if (inBounds(d1x, y + 1)) {
      const di = idx(d1x, y + 1);
      const de = grid[di];
      if (de === EMPTY || de === WATER || de === ACID || de === STEAM) {
        swapCells(i, di);
        return;
      }
    }
    if (inBounds(d2x, y + 1)) {
      const di = idx(d2x, y + 1);
      const de = grid[di];
      if (de === EMPTY || de === WATER || de === ACID || de === STEAM) {
        swapCells(i, di);
      }
    }
  }

  function updateGunpowder(x, y, i) {
    // Check ignition from adjacent fire/lava
    for (let n = 0; n < 4; n++) {
      const nx = x + NEIGHBORS_4[n][0];
      const ny = y + NEIGHBORS_4[n][1];
      if (!inBounds(nx, ny)) continue;
      const ne = grid[idx(nx, ny)];
      if (ne === FIRE || ne === LAVA) {
        explodeAt(x, y, 5);
        return;
      }
    }
    updateSand(x, y, i);
  }

  function updateWater(x, y, i) {
    // Interact with neighbors: extinguish fire -> steam, cool lava -> stone + steam
    for (let n = 0; n < 4; n++) {
      const nx = x + NEIGHBORS_4[n][0];
      const ny = y + NEIGHBORS_4[n][1];
      if (!inBounds(nx, ny)) continue;
      const ni = idx(nx, ny);
      const ne = grid[ni];
      if (ne === FIRE) {
        setCell(nx, ny, STEAM, 45 + ((Math.random() * 45) | 0));
        setCell(x, y, EMPTY, 0);
        updated[ni] = 1;
        updated[i] = 1;
        return;
      } else if (ne === LAVA) {
        setCell(nx, ny, STONE, 0);
        setCell(x, y, STEAM, 55 + ((Math.random() * 55) | 0));
        updated[ni] = 1;
        updated[i] = 1;
        return;
      }
    }

    if (y + 1 < GRID_H) {
      const belowIdx = idx(x, y + 1);
      if (grid[belowIdx] === EMPTY || grid[belowIdx] === STEAM) {
        swapCells(i, belowIdx);
        return;
      }
      const dir = Math.random() < 0.5 ? -1 : 1;
      if (inBounds(x + dir, y + 1) && grid[idx(x + dir, y + 1)] === EMPTY) {
        swapCells(i, idx(x + dir, y + 1));
        return;
      }
      if (inBounds(x - dir, y + 1) && grid[idx(x - dir, y + 1)] === EMPTY) {
        swapCells(i, idx(x - dir, y + 1));
        return;
      }
    }

    const dir = Math.random() < 0.5 ? -1 : 1;
    const spread = 1 + ((Math.random() * 3) | 0);
    for (let s = 1; s <= spread; s++) {
      const nx = x + dir * s;
      if (!inBounds(nx, y)) break;
      const ni = idx(nx, y);
      if (grid[ni] === EMPTY) {
        swapCells(i, ni);
        return;
      }
      if (grid[ni] !== WATER) break;
    }
    const nx2 = x - dir;
    if (inBounds(nx2, y) && grid[idx(nx2, y)] === EMPTY) {
      swapCells(i, idx(nx2, y));
    }
  }

  function updateLava(x, y, i) {
    // Interactions: ignite flammables, solidify on water
    for (let n = 0; n < 4; n++) {
      const nx = x + NEIGHBORS_4[n][0];
      const ny = y + NEIGHBORS_4[n][1];
      if (!inBounds(nx, ny)) continue;
      const ni = idx(nx, ny);
      const ne = grid[ni];
      if (ne === WATER) {
        setCell(x, y, STONE, 0);
        setCell(nx, ny, STEAM, 55 + ((Math.random() * 55) | 0));
        updated[i] = 1;
        updated[ni] = 1;
        return;
      }
      if (ne === GUNPOWDER) {
        explodeAt(nx, ny, 5);
        return;
      }
      if (isFlammable(ne) && Math.random() < 0.14) {
        setCell(nx, ny, FIRE, 22 + ((Math.random() * 22) | 0));
        updated[ni] = 1;
      }
    }

    // Occasional spark above
    if (y - 1 >= 0 && grid[idx(x, y - 1)] === EMPTY && Math.random() < 0.008) {
      setCell(x, y - 1, FIRE, 14 + ((Math.random() * 14) | 0));
    }

    // Lava moves slower than water
    if (Math.random() > 0.38) return;

    if (y + 1 < GRID_H) {
      const belowIdx = idx(x, y + 1);
      if (grid[belowIdx] === EMPTY || grid[belowIdx] === FIRE || grid[belowIdx] === STEAM) {
        swapCells(i, belowIdx);
        return;
      }
      const dir = Math.random() < 0.5 ? -1 : 1;
      if (inBounds(x + dir, y + 1) && grid[idx(x + dir, y + 1)] === EMPTY) {
        swapCells(i, idx(x + dir, y + 1));
        return;
      }
      if (inBounds(x - dir, y + 1) && grid[idx(x - dir, y + 1)] === EMPTY) {
        swapCells(i, idx(x - dir, y + 1));
        return;
      }
    }

    const dir = Math.random() < 0.5 ? -1 : 1;
    if (inBounds(x + dir, y) && grid[idx(x + dir, y)] === EMPTY) {
      swapCells(i, idx(x + dir, y));
    } else if (inBounds(x - dir, y) && grid[idx(x - dir, y)] === EMPTY) {
      swapCells(i, idx(x - dir, y));
    }
  }

  function updateAcid(x, y, i) {
    // Dissolve adjacent stone/wood/sand/plant/gunpowder
    for (let n = 0; n < 4; n++) {
      const nx = x + NEIGHBORS_4[n][0];
      const ny = y + NEIGHBORS_4[n][1];
      if (!inBounds(nx, ny)) continue;
      const ni = idx(nx, ny);
      const ne = grid[ni];
      if (isDissolvable(ne) && Math.random() < 0.08) {
        setCell(nx, ny, EMPTY, 0);
        if (Math.random() < 0.45) {
          setCell(x, y, Math.random() < 0.35 ? STEAM : EMPTY, 30 + ((Math.random() * 25) | 0));
        }
        updated[ni] = 1;
        updated[i] = 1;
        return;
      }
    }

    if (y + 1 < GRID_H) {
      const belowIdx = idx(x, y + 1);
      if (grid[belowIdx] === EMPTY || grid[belowIdx] === STEAM) {
        swapCells(i, belowIdx);
        return;
      }
      const dir = Math.random() < 0.5 ? -1 : 1;
      if (inBounds(x + dir, y + 1) && grid[idx(x + dir, y + 1)] === EMPTY) {
        swapCells(i, idx(x + dir, y + 1));
        return;
      }
      if (inBounds(x - dir, y + 1) && grid[idx(x - dir, y + 1)] === EMPTY) {
        swapCells(i, idx(x - dir, y + 1));
        return;
      }
    }

    const dir = Math.random() < 0.5 ? -1 : 1;
    if (inBounds(x + dir, y) && grid[idx(x + dir, y)] === EMPTY) {
      swapCells(i, idx(x + dir, y));
    } else if (inBounds(x - dir, y) && grid[idx(x - dir, y)] === EMPTY) {
      swapCells(i, idx(x - dir, y));
    }
  }

  function updateFire(x, y, i) {
    let l = life[i];
    if (l <= 1) {
      if (Math.random() < 0.28) {
        setCell(x, y, STEAM, 30 + ((Math.random() * 35) | 0));
      } else {
        setCell(x, y, EMPTY, 0);
      }
      updated[i] = 1;
      return;
    }
    life[i] = l - (Math.random() < 0.65 ? 1 : 2);
    if (life[i] > 200) life[i] = 0;

    // Ignite adjacent flammables or evaporate water
    for (let n = 0; n < 4; n++) {
      const nx = x + NEIGHBORS_4[n][0];
      const ny = y + NEIGHBORS_4[n][1];
      if (!inBounds(nx, ny)) continue;
      const ni = idx(nx, ny);
      const ne = grid[ni];
      if (ne === WATER) {
        setCell(x, y, STEAM, 40 + ((Math.random() * 35) | 0));
        setCell(nx, ny, EMPTY, 0);
        updated[i] = 1;
        updated[ni] = 1;
        return;
      }
      if (ne === GUNPOWDER) {
        explodeAt(nx, ny, 5);
        return;
      }
      if (ne === PLANT && Math.random() < 0.14) {
        setCell(nx, ny, FIRE, 22 + ((Math.random() * 20) | 0));
        updated[ni] = 1;
      } else if (ne === WOOD && Math.random() < 0.045) {
        setCell(nx, ny, FIRE, 28 + ((Math.random() * 24) | 0));
        updated[ni] = 1;
      }
    }

    // Rise & flicker
    if (y - 1 >= 0) {
      const drift = (Math.random() * 3 | 0) - 1;
      const nx = x + drift;
      const ny = y - 1;
      if (inBounds(nx, ny)) {
        const ni = idx(nx, ny);
        if (grid[ni] === EMPTY) {
          swapCells(i, ni);
          return;
        }
      }
      if (grid[idx(x, y - 1)] === EMPTY) {
        swapCells(i, idx(x, y - 1));
      }
    }
  }

  function updatePlant(x, y, i) {
    // Check if touching fire/lava
    for (let n = 0; n < 4; n++) {
      const nx = x + NEIGHBORS_4[n][0];
      const ny = y + NEIGHBORS_4[n][1];
      if (!inBounds(nx, ny)) continue;
      const ne = grid[idx(nx, ny)];
      if (ne === FIRE || ne === LAVA) {
        if (Math.random() < 0.18) {
          setCell(x, y, FIRE, 20 + ((Math.random() * 18) | 0));
          updated[i] = 1;
          return;
        }
      }
      if (ne === WATER && Math.random() < 0.025) {
        // Grow into an adjacent empty or water cell
        const dir = NEIGHBORS_4[(Math.random() * 4) | 0];
        const gx = x + dir[0];
        const gy = y + dir[1];
        if (inBounds(gx, gy)) {
          const gi = idx(gx, gy);
          if (grid[gi] === WATER || (grid[gi] === EMPTY && Math.random() < 0.4)) {
            setCell(gx, gy, PLANT, 0);
            updated[gi] = 1;
          }
        }
        return;
      }
    }
  }

  function updateSteam(x, y, i) {
    if (life[i] <= 1) {
      setCell(x, y, EMPTY, 0);
      updated[i] = 1;
      return;
    }
    life[i] -= Math.random() < 0.55 ? 1 : 0;

    if (y - 1 >= 0) {
      const drift = (Math.random() * 3 | 0) - 1;
      const nx = x + drift;
      const ny = y - 1;
      if (inBounds(nx, ny)) {
        const ni = idx(nx, ny);
        const ne = grid[ni];
        if (ne === EMPTY || (isLiquid(ne) && Math.random() < 0.25)) {
          swapCells(i, ni);
          return;
        }
      }
      if (grid[idx(x, y - 1)] === EMPTY) {
        swapCells(i, idx(x, y - 1));
        return;
      }
    }

    const dir = Math.random() < 0.5 ? -1 : 1;
    if (inBounds(x + dir, y) && grid[idx(x + dir, y)] === EMPTY) {
      swapCells(i, idx(x + dir, y));
    }
  }

  // Render simulation grid via ImageData
  function renderGrid() {
    for (let i = 0; i < CELL_COUNT; i++) {
      const elem = grid[i];
      const base = BASE_COLORS[elem];
      let r = base[0];
      let g = base[1];
      let b = base[2];

      if (elem !== EMPTY) {
        const t = tint[i];
        const delta = ((t & 31) - 16);

        if (elem === SAND) {
          r += delta;
          g += (delta * 0.85) | 0;
          b += (delta * 0.5) | 0;
        } else if (elem === WATER) {
          const wave = (((frameTick + t) & 31) - 16) * 0.5;
          r += wave | 0;
          g += (delta * 0.6 + wave) | 0;
          b += (delta * 0.7) | 0;
        } else if (elem === STONE) {
          r += delta;
          g += delta;
          b += delta;
        } else if (elem === WOOD) {
          const grain = (delta * 0.8) | 0;
          r += grain;
          g += (grain * 0.6) | 0;
          b += (grain * 0.35) | 0;
        } else if (elem === FIRE) {
          const l = life[i];
          const flicker = ((Math.random() * 40) | 0) - 20;
          if (l > 24) {
            r = 255;
            g = Math.min(255, 225 + flicker);
            b = Math.max(0, 75 + flicker);
          } else if (l > 12) {
            r = 255;
            g = Math.max(40, 140 + flicker);
            b = Math.max(0, 20 + (flicker >> 1));
          } else {
            r = Math.max(120, 210 + flicker);
            g = Math.max(20, 62 + flicker);
            b = 12;
          }
        } else if (elem === LAVA) {
          const pulse = (Math.sin((frameTick + t) * 0.1) * 28) | 0;
          r = Math.min(255, Math.max(170, r + pulse));
          g = Math.min(200, Math.max(25, g + pulse + (delta >> 1)));
          b = Math.max(0, b + (pulse >> 2));
        } else if (elem === ACID) {
          const bubble = (((frameTick * 2 + t) & 15) - 8) * 1.2;
          r += bubble | 0;
          g += (delta * 0.7 + bubble) | 0;
          b += (delta * 0.4) | 0;
        } else if (elem === PLANT) {
          r += (delta * 0.6) | 0;
          g += delta;
          b += (delta * 0.5) | 0;
        } else if (elem === GUNPOWDER) {
          r += delta * 0.7 | 0;
          g += delta * 0.7 | 0;
          b += delta * 0.7 | 0;
        } else if (elem === STEAM) {
          const fade = Math.min(1, life[i] / 55);
          r = (BASE_COLORS[0][0] + (r + (delta >> 1) - BASE_COLORS[0][0]) * fade) | 0;
          g = (BASE_COLORS[0][1] + (g + (delta >> 1) - BASE_COLORS[0][1]) * fade) | 0;
          b = (BASE_COLORS[0][2] + (b + (delta >> 1) - BASE_COLORS[0][2]) * fade) | 0;
        }
      }

      const p = i << 2;
      pixels[p] = r < 0 ? 0 : r > 255 ? 255 : r;
      pixels[p + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      pixels[p + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      pixels[p + 3] = 255;
    }

    simCtx.putImageData(imageData, 0, 0);
  }

  // Resize cursor overlay canvas to match CSS display size cleanly
  function syncCursorCanvasSize() {
    const rect = canvasShell.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (cursorCanvas.width !== w || cursorCanvas.height !== h) {
      cursorCanvas.width = w;
      cursorCanvas.height = h;
    }
  }

  function renderCursors() {
    syncCursorCanvasSize();
    const w = cursorCanvas.width;
    const h = cursorCanvas.height;
    cursorCtx.clearRect(0, 0, w, h);

    const scaleX = w / GRID_W;
    const scaleY = h / GRID_H;
    const now = Date.now();

    // Draw remote players' cursors
    for (const [id, c] of remoteCursors.entries()) {
      if (now - c.updatedAt > 12000) {
        remoteCursors.delete(id);
        continue;
      }
      const px = c.x * scaleX;
      const py = c.y * scaleY;
      const color = c.color || '#ffffff';

      cursorCtx.save();
      cursorCtx.beginPath();
      cursorCtx.arc(px, py, Math.max(5, scaleX * 1.4), 0, Math.PI * 2);
      cursorCtx.fillStyle = color;
      cursorCtx.globalAlpha = 0.25;
      cursorCtx.fill();
      cursorCtx.globalAlpha = 0.95;
      cursorCtx.lineWidth = Math.max(1.5, scaleX * 0.45);
      cursorCtx.strokeStyle = color;
      cursorCtx.stroke();

      // Tiny player tag dot
      cursorCtx.font = `${Math.max(10, Math.round(scaleY * 2.2))}px sans-serif`;
      cursorCtx.fillStyle = '#ffffff';
      cursorCtx.shadowColor = 'rgba(0,0,0,0.85)';
      cursorCtx.shadowBlur = 4;
      cursorCtx.fillText(String(id).slice(0, 4), px + Math.max(7, scaleX * 1.9), py + 4);
      cursorCtx.restore();
    }

    // Draw local brush preview ring
    if (localPointer) {
      const px = localPointer.x * scaleX;
      const py = localPointer.y * scaleY;
      const pr = Math.max(2, brushRadius * scaleX);

      cursorCtx.save();
      cursorCtx.beginPath();
      cursorCtx.arc(px, py, pr, 0, Math.PI * 2);
      cursorCtx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
      cursorCtx.lineWidth = Math.max(1, scaleX * 0.3);
      cursorCtx.stroke();
      cursorCtx.restore();
    }
  }

  // Convert client pointer event to grid coordinates
  function clientToGrid(clientX, clientY) {
    const rect = simCanvas.getBoundingClientRect();
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    const gx = Math.max(0, Math.min(GRID_W - 1, Math.floor(nx * GRID_W)));
    const gy = Math.max(0, Math.min(GRID_H - 1, Math.floor(ny * GRID_H)));
    return { x: gx, y: gy };
  }

  function encodeGrid() {
    return uint8ToBase64(grid);
  }

  function decodeGrid(b64) {
    if (typeof b64 !== 'string') return;
    try {
      const incoming = base64ToUint8(b64);
      if (incoming.length === CELL_COUNT) {
        grid.set(incoming);
        for (let i = 0; i < CELL_COUNT; i++) {
          if (grid[i] === FIRE) life[i] = 20 + ((Math.random() * 18) | 0);
          else if (grid[i] === STEAM) life[i] = 45 + ((Math.random() * 45) | 0);
          else life[i] = 0;
        }
      }
    } catch (_) {
      // ignore malformed sync payload
    }
  }

  function hasGridContent() {
    for (let i = 0; i < CELL_COUNT; i++) {
      if (grid[i] !== EMPTY) return true;
    }
    return false;
  }

  function sendJson(obj) {
    if (transportMode === 'relay') {
      if (mqttClient && mqttClient.connected && relayTopic) {
        const payload = Object.assign({}, obj, { id: myId });
        if (obj.type === 'cursor') payload.color = myColor;
        mqttClient.publish(relayTopic, JSON.stringify(payload));
      }
      return;
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }

  function handlePointerDown(e) {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    simCanvas.setPointerCapture(e.pointerId);
    const p = clientToGrid(e.clientX, e.clientY);
    isDrawing = true;
    lastGridX = p.x;
    lastGridY = p.y;
    localPointer = p;

    applyStroke(p.x, p.y, p.x, p.y, brushRadius, currentElement);
    sendJson({
      type: 'draw',
      x: p.x,
      y: p.y,
      x0: p.x,
      y0: p.y,
      radius: brushRadius,
      element: currentElement,
    });
  }

  function handlePointerMove(e) {
    const p = clientToGrid(e.clientX, e.clientY);
    localPointer = p;

    const now = performance.now();
    if (now - lastCursorSend >= 50) {
      lastCursorSend = now;
      sendJson({ type: 'cursor', x: p.x, y: p.y });
    }

    if (!isDrawing) return;
    applyStroke(lastGridX, lastGridY, p.x, p.y, brushRadius, currentElement);
    sendJson({
      type: 'draw',
      x: p.x,
      y: p.y,
      x0: lastGridX,
      y0: lastGridY,
      radius: brushRadius,
      element: currentElement,
    });
    lastGridX = p.x;
    lastGridY = p.y;
  }

  function handlePointerUp(e) {
    isDrawing = false;
    try {
      simCanvas.releasePointerCapture(e.pointerId);
    } catch (_) {
      // ignore
    }
  }

  function handlePointerLeave() {
    localPointer = null;
  }

  // Connection status helper
  function setConnectionStatus(state, customTitle) {
    statusDot.classList.remove('connected', 'disconnected');
    if (state === 'connected') {
      statusDot.classList.add('connected');
      statusDot.title = customTitle || '已连接';
    } else if (state === 'disconnected') {
      statusDot.classList.add('disconnected');
      statusDot.title = customTitle || '连接断开，正在重连...';
    } else {
      statusDot.title = customTitle || '正在连接...';
    }
  }

  function updateRelayOnlineCount() {
    onlineCountEl.textContent = String(Math.max(1, relayPeers.size));
  }

  function pruneRelayPeers() {
    const now = Date.now();
    relayPeers.set(myId, { color: myColor, lastSeen: now });
    let changed = false;
    for (const [id, peer] of relayPeers.entries()) {
      if (id !== myId && now - peer.lastSeen > 15000) {
        relayPeers.delete(id);
        remoteCursors.delete(id);
        changed = true;
      }
    }
    if (changed) updateRelayOnlineCount();
  }

  function stopRelayTimers() {
    if (relayHelloTimer) {
      clearInterval(relayHelloTimer);
      relayHelloTimer = null;
    }
    if (relayPruneTimer) {
      clearInterval(relayPruneTimer);
      relayPruneTimer = null;
    }
  }

  function publishRelay(obj) {
    if (mqttClient && mqttClient.connected && relayTopic) {
      mqttClient.publish(relayTopic, JSON.stringify(obj));
    }
  }

  function joinRelayTopic(room) {
    const nextTopic = RELAY_TOPIC_PREFIX + room;
    if (relayTopic && relayTopic !== nextTopic && mqttClient && mqttClient.connected) {
      publishRelay({ type: 'leave', id: myId });
      mqttClient.unsubscribe(relayTopic);
    }
    relayTopic = nextTopic;
    relayPeers.clear();
    remoteCursors.clear();
    seenSyncTargets.clear();
    relayPeers.set(myId, { color: myColor, lastSeen: Date.now() });
    updateRelayOnlineCount();

    if (mqttClient && mqttClient.connected) {
      mqttClient.subscribe(relayTopic, () => {
        publishRelay({ type: 'hello', id: myId, color: myColor });
        publishRelay({ type: 'req_sync', id: myId });
      });
    }
  }

  function connectRelay() {
    if (typeof window.mqtt === 'undefined') {
      setConnectionStatus('disconnected', '无法加载云端联机组件');
      return;
    }
    transportMode = 'relay';
    clearTimeout(reconnectTimer);
    if (ws) {
      manualClose = true;
      try {
        ws.close();
      } catch (_) {
        // ignore
      }
      ws = null;
    }

    stopRelayTimers();
    if (!myId) myId = generateLocalId();
    if (!myColor) myColor = pickRandomColor();

    if (mqttClient) {
      try {
        mqttClient.end(true);
      } catch (_) {
        // ignore
      }
      mqttClient = null;
    }

    setConnectionStatus('connecting', '正在连接云端联机...');
    const clientId = 'psb_' + myId + '_' + Math.random().toString(16).slice(2, 6);
    const client = window.mqtt.connect(RELAY_BROKER_URL, {
      clientId,
      clean: true,
      reconnectPeriod: 3000,
    });
    mqttClient = client;

    client.on('connect', () => {
      if (mqttClient !== client) return;
      setConnectionStatus('connected', '已连接 (云端联机)');
      joinRelayTopic(currentRoom);

      stopRelayTimers();
      relayHelloTimer = setInterval(() => {
        if (mqttClient && mqttClient.connected && relayTopic) {
          publishRelay({ type: 'hello', id: myId, color: myColor });
        }
      }, 5000);
      relayPruneTimer = setInterval(pruneRelayPeers, 5000);
    });

    client.on('message', (topic, messageBuf) => {
      if (mqttClient !== client || topic !== relayTopic) return;
      let msg;
      try {
        msg = JSON.parse(messageBuf.toString());
      } catch (_) {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.id === myId) return;

      const now = Date.now();
      switch (msg.type) {
        case 'hello':
          if (msg.id) {
            relayPeers.set(msg.id, { color: msg.color || '#ffffff', lastSeen: now });
            updateRelayOnlineCount();
          }
          break;

        case 'leave':
          if (msg.id) {
            relayPeers.delete(msg.id);
            remoteCursors.delete(msg.id);
            updateRelayOnlineCount();
          }
          break;

        case 'draw':
          applyStroke(
            Number(msg.x0),
            Number(msg.y0),
            Number(msg.x),
            Number(msg.y),
            Number(msg.radius) || 3,
            Number(msg.element) || EMPTY
          );
          break;

        case 'cursor':
          if (msg.id) {
            const color = msg.color || (relayPeers.get(msg.id) && relayPeers.get(msg.id).color) || '#ffffff';
            relayPeers.set(msg.id, { color, lastSeen: now });
            remoteCursors.set(msg.id, {
              color,
              x: Number(msg.x) || 0,
              y: Number(msg.y) || 0,
              updatedAt: now,
            });
            updateRelayOnlineCount();
          }
          break;

        case 'clear':
          clearLocalGrid();
          break;

        case 'req_sync':
          if (msg.id && hasGridContent()) {
            const targetId = msg.id;
            const requestTime = Date.now();
            const delay = 50 + Math.floor(Math.random() * 200);
            setTimeout(() => {
              if (!mqttClient || !mqttClient.connected || !relayTopic) return;
              const lastSync = seenSyncTargets.get(targetId) || 0;
              if (lastSync >= requestTime) return;
              seenSyncTargets.set(targetId, Date.now());
              publishRelay({
                type: 'sync',
                id: myId,
                targetId,
                grid: encodeGrid(),
              });
            }, delay);
          }
          break;

        case 'sync':
          if (msg.targetId) {
            seenSyncTargets.set(msg.targetId, Date.now());
            if (msg.targetId === myId) {
              decodeGrid(msg.grid);
            }
          }
          break;
      }
    });

    client.on('reconnect', () => {
      if (mqttClient !== client) return;
      setConnectionStatus('connecting', '云端联机重连中...');
    });

    client.on('offline', () => {
      if (mqttClient !== client) return;
      setConnectionStatus('disconnected', '云端联机已断开，正在重连...');
    });

    client.on('error', () => {
      // mqtt.js handles reconnect automatically
    });
  }

  function connectWS() {
    transportMode = 'ws';
    clearTimeout(reconnectTimer);
    if (ws) {
      manualClose = true;
      try {
        ws.close();
      } catch (_) {
        // ignore
      }
      ws = null;
    }

    manualClose = false;
    setConnectionStatus('connecting', '正在连接...');
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    const url = `${proto}${location.host}/?room=${encodeURIComponent(currentRoom)}`;

    let socket;
    try {
      socket = new WebSocket(url);
    } catch (_) {
      connectRelay();
      return;
    }
    ws = socket;

    socket.addEventListener('open', () => {
      if (ws !== socket) return;
      wsEverConnected = true;
      reconnectDelay = 600;
      setConnectionStatus('connected', '已连接');
    });

    socket.addEventListener('message', (event) => {
      if (ws !== socket) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (_) {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      switch (msg.type) {
        case 'welcome':
          myId = msg.id;
          myColor = msg.color || myColor;
          if (typeof msg.count === 'number') {
            onlineCountEl.textContent = String(msg.count);
          }
          if (typeof msg.room === 'string') {
            currentRoom = sanitizeRoom(msg.room);
            roomInput.value = currentRoom;
          }
          break;

        case 'presence': {
          if (typeof msg.count === 'number') {
            onlineCountEl.textContent = String(msg.count);
          }
          if (Array.isArray(msg.clients)) {
            const activeIds = new Set(msg.clients.map((c) => c.id));
            for (const id of remoteCursors.keys()) {
              if (!activeIds.has(id)) {
                remoteCursors.delete(id);
              }
            }
          }
          break;
        }

        case 'req_sync':
          if (msg.targetId) {
            sendJson({
              type: 'sync_data',
              targetId: msg.targetId,
              grid: encodeGrid(),
            });
          }
          break;

        case 'sync':
          decodeGrid(msg.grid);
          break;

        case 'draw':
          applyStroke(
            Number(msg.x0),
            Number(msg.y0),
            Number(msg.x),
            Number(msg.y),
            Number(msg.radius) || 3,
            Number(msg.element) || EMPTY
          );
          break;

        case 'cursor':
          if (msg.id && msg.id !== myId) {
            remoteCursors.set(msg.id, {
              color: msg.color || '#ffffff',
              x: Number(msg.x) || 0,
              y: Number(msg.y) || 0,
              updatedAt: Date.now(),
            });
          }
          break;

        case 'clear':
          clearLocalGrid();
          break;
      }
    });

    socket.addEventListener('close', () => {
      if (ws !== socket) return;
      ws = null;
      if (manualClose) return;
      if (!wsEverConnected && typeof window.mqtt !== 'undefined') {
        showToast('已切换至云端联机模式');
        connectRelay();
        return;
      }
      setConnectionStatus('disconnected', '连接断开，正在重连...');
      reconnectTimer = setTimeout(() => {
        reconnectDelay = Math.min(reconnectDelay * 1.6, 8000);
        connectWS();
      }, reconnectDelay);
    });

    socket.addEventListener('error', () => {
      // close event handles fallback/reconnect
    });
  }

  function clearLocalGrid() {
    grid.fill(EMPTY);
    life.fill(0);
  }

  function switchRoom(nextRoomRaw) {
    const nextRoom = sanitizeRoom(nextRoomRaw);
    roomInput.value = nextRoom;
    const isConnected = transportMode === 'relay'
      ? (mqttClient && mqttClient.connected)
      : (ws && ws.readyState === WebSocket.OPEN);
    if (nextRoom === currentRoom && isConnected) {
      showToast(`已在房间 ${nextRoom}`);
      return;
    }
    currentRoom = nextRoom;
    remoteCursors.clear();
    clearLocalGrid();

    const newUrl = new URL(location.href);
    newUrl.searchParams.set('room', currentRoom);
    history.replaceState(null, '', newUrl.toString());

    showToast(`已切换到房间 ${currentRoom}`);
    if (transportMode === 'relay') {
      if (mqttClient && mqttClient.connected) {
        joinRelayTopic(currentRoom);
      } else {
        connectRelay();
      }
    } else {
      connectWS();
    }
  }

  window.addEventListener('beforeunload', () => {
    if (transportMode === 'relay' && mqttClient && mqttClient.connected && relayTopic) {
      publishRelay({ type: 'leave', id: myId });
    }
  });

  // Event bindings
  simCanvas.addEventListener('pointerdown', handlePointerDown);
  simCanvas.addEventListener('pointermove', handlePointerMove);
  simCanvas.addEventListener('pointerup', handlePointerUp);
  simCanvas.addEventListener('pointercancel', handlePointerUp);
  simCanvas.addEventListener('pointerleave', handlePointerLeave);
  window.addEventListener('resize', syncCursorCanvasSize);

  brushSizeInput.addEventListener('input', () => {
    brushRadius = Number(brushSizeInput.value) || 4;
    brushValueEl.textContent = String(brushRadius);
  });

  pauseBtn.addEventListener('click', () => {
    paused = !paused;
    pauseBtn.textContent = paused ? '继续' : '暂停';
    pauseBtn.classList.toggle('active', paused);
  });

  clearBtn.addEventListener('click', () => {
    clearLocalGrid();
    sendJson({ type: 'clear' });
  });

  switchRoomBtn.addEventListener('click', () => {
    switchRoom(roomInput.value);
  });

  roomInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      switchRoom(roomInput.value);
    }
  });

  copyLinkBtn.addEventListener('click', async () => {
    const url = new URL(location.href);
    url.searchParams.set('room', currentRoom);
    const shareUrl = url.toString();
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('已复制房间链接');
    } catch (_) {
      // Fallback
      const input = document.createElement('input');
      input.value = shareUrl;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
      showToast('已复制房间链接');
    }
  });

  // Main animation loop
  function loop() {
    if (!paused) {
      stepSimulation();
    }
    renderGrid();
    renderCursors();
    requestAnimationFrame(loop);
  }

  // Boot
  roomInput.value = currentRoom;
  buildElementButtons();
  if (transportMode === 'relay') {
    connectRelay();
  } else {
    connectWS();
  }
  requestAnimationFrame(loop);
})();
