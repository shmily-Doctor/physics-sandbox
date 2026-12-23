'use strict';

const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const GRID_W = 240;
const GRID_H = 150;
const MAX_RADIUS = 16;
const MAX_ELEMENT = 10;
const MAX_SYNC_LEN = 200000;
const KEEPALIVE_MS = 25000;

const COLORS = [
  '#ff6b6b',
  '#ffa94d',
  '#ffd43b',
  '#69db7c',
  '#38d9a9',
  '#4dabf7',
  '#748ffc',
  '#da77f2',
  '#f783ac',
  '#ff8787',
  '#66d9e8',
  '#a9e34b',
];

function sanitizeRoom(raw) {
  const cleaned = String(raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 24);
  return cleaned || 'lobby';
}

function makeClientId() {
  return crypto.randomBytes(4).toString('hex');
}

function pickColor(index) {
  return COLORS[index % COLORS.length];
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function inRange(v, min, max, inclusiveMax = false) {
  if (!isFiniteNumber(v)) return false;
  return inclusiveMax ? v >= min && v <= max : v >= min && v < max;
}

function safeSend(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.status(200).json({ ok: true });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// Map<roomName, Map<clientId, { id, color, ws }>>
const rooms = new Map();
let colorSeq = 0;

function getRoom(roomName) {
  let room = rooms.get(roomName);
  if (!room) {
    room = new Map();
    rooms.set(roomName, room);
  }
  return room;
}

function broadcastPresence(room) {
  const clients = Array.from(room.values(), ({ id, color }) => ({ id, color }));
  const msg = JSON.stringify({
    type: 'presence',
    count: clients.length,
    clients,
  });
  for (const client of room.values()) {
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(msg);
    }
  }
}

function broadcastOthers(room, senderId, payload) {
  const msg = JSON.stringify(payload);
  for (const client of room.values()) {
    if (client.id !== senderId && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(msg);
    }
  }
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const roomName = sanitizeRoom(url.searchParams.get('room'));
  const room = getRoom(roomName);

  const id = makeClientId();
  const color = pickColor(colorSeq++);
  const existingClients = Array.from(room.values()).filter(
    (c) => c.ws.readyState === WebSocket.OPEN
  );

  const client = { id, color, ws };
  room.set(id, client);
  ws.isAlive = true;

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  safeSend(ws, {
    type: 'welcome',
    id,
    color,
    room: roomName,
    count: room.size,
  });

  broadcastPresence(room);

  if (existingClients.length >= 1) {
    safeSend(existingClients[0].ws, {
      type: 'req_sync',
      targetId: id,
    });
  }

  ws.on('message', (raw) => {
    let data;
    try {
      data = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!data || typeof data !== 'object') return;

    switch (data.type) {
      case 'sync_data': {
        const { targetId, grid } = data;
        if (
          typeof targetId === 'string' &&
          typeof grid === 'string' &&
          grid.length < MAX_SYNC_LEN
        ) {
          const target = room.get(targetId);
          if (target) {
            safeSend(target.ws, { type: 'sync', grid });
          }
        }
        break;
      }

      case 'draw': {
        const { x, y, x0, y0, radius, element } = data;
        if (
          !inRange(x, 0, GRID_W, false) ||
          !inRange(x0, 0, GRID_W, false) ||
          !inRange(y, 0, GRID_H, false) ||
          !inRange(y0, 0, GRID_H, false) ||
          !inRange(radius, 1, MAX_RADIUS, true) ||
          !inRange(element, 0, MAX_ELEMENT, true)
        ) {
          return;
        }
        broadcastOthers(room, id, {
          type: 'draw',
          id,
          x,
          y,
          x0,
          y0,
          radius,
          element,
        });
        break;
      }

      case 'cursor': {
        const { x, y } = data;
        if (!isFiniteNumber(x) || !isFiniteNumber(y)) return;
        broadcastOthers(room, id, {
          type: 'cursor',
          id,
          color,
          x,
          y,
        });
        break;
      }

      case 'clear': {
        broadcastOthers(room, id, {
          type: 'clear',
          id,
        });
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    room.delete(id);
    if (room.size === 0) {
      rooms.delete(roomName);
    } else {
      broadcastPresence(room);
    }
  });

  ws.on('error', () => {
    // Error is followed by close; no-op prevents unhandled error crash.
  });
});

const keepalive = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, KEEPALIVE_MS);

wss.on('close', () => {
  clearInterval(keepalive);
});

server.listen(PORT, () => {
  console.log(`Physics Sandbox server listening on http://localhost:${PORT}`);
});
