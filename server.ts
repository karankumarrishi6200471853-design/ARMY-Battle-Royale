import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket, WebSocketServer } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type GameMode = 'solo' | 'duo' | 'squad';
type VehicleType = 'jeep' | 'buggy' | 'motorcycle';
type HealingType = 'medkit' | 'first_aid' | 'bandage' | 'energy_drink';

interface WeaponLimit {
  damage: number;
  headshotMult: number;
  fireRate: number;
  range: number;
  pellets: number;
  isMelee: boolean;
}

const SERVER_WEAPON_LIMITS: Record<string, WeaponLimit> = {
  vanguard_ar47: { damage: 34, headshotMult: 1.85, fireRate: 8.5, range: 195, pellets: 1, isMelee: false },
  kestrel_m4c: { damage: 29, headshotMult: 1.8, fireRate: 10.5, range: 205, pellets: 1, isMelee: false },
  viper9_smg: { damage: 21, headshotMult: 1.6, fireRate: 13.5, range: 115, pellets: 1, isMelee: false },
  wasp45_pdw: { damage: 25, headshotMult: 1.65, fireRate: 11.2, range: 125, pellets: 1, isMelee: false },
  longbow_338: { damage: 98, headshotMult: 2.4, fireRate: 0.75, range: 390, pellets: 1, isMelee: false },
  sentinel_m24: { damage: 78, headshotMult: 2.25, fireRate: 0.9, range: 350, pellets: 1, isMelee: false },
  breacher_s12: { damage: 18, headshotMult: 1.4, fireRate: 2.4, range: 60, pellets: 8, isMelee: false },
  double_o_trench: { damage: 22, headshotMult: 1.45, fireRate: 1.8, range: 52, pellets: 8, isMelee: false },
  bastion_saw: { damage: 31, headshotMult: 1.75, fireRate: 9.8, range: 225, pellets: 1, isMelee: false },
  dmr14_falcon: { damage: 48, headshotMult: 2.0, fireRate: 3.8, range: 295, pellets: 1, isMelee: false },
  sidekick_p9: { damage: 24, headshotMult: 1.8, fireRate: 5.5, range: 90, pellets: 1, isMelee: false },
  marshal_45: { damage: 33, headshotMult: 1.9, fireRate: 3.6, range: 95, pellets: 1, isMelee: false },
  tactical_kukri: { damage: 55, headshotMult: 1.5, fireRate: 1.8, range: 4.5, pellets: 1, isMelee: true },
  combat_crowbar: { damage: 62, headshotMult: 1.6, fireRate: 1.55, range: 4.8, pellets: 1, isMelee: true },
};

const HEALING_LIMITS: Record<HealingType, { heal: number; boost: number }> = {
  medkit: { heal: 100, boost: 25 },
  first_aid: { heal: 75, boost: 10 },
  bandage: { heal: 18, boost: 0 },
  energy_drink: { heal: 0, boost: 45 },
};

const ZONE_PHASES = [
  { wait: 24, shrink: 24, radius: 160, dmg: 1.5, label: 'Phase 1' },
  { wait: 20, shrink: 22, radius: 105, dmg: 3.0, label: 'Phase 2' },
  { wait: 16, shrink: 18, radius: 55, dmg: 5.5, label: 'Phase 3' },
  { wait: 14, shrink: 16, radius: 18, dmg: 9.0, label: 'Final Zone' },
];

interface ServerSafeZone {
  phase: number;
  phaseLabel: string;
  state: 'waiting' | 'shrinking' | 'final';
  timeRemaining: number;
  currentX: number;
  currentZ: number;
  currentRadius: number;
  targetX: number;
  targetZ: number;
  targetRadius: number;
  damagePerSecond: number;
  startX: number;
  startZ: number;
  startRadius: number;
}

interface ServerVehicle {
  id: string;
  type: VehicleType;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  maxSpeed: number;
  driverId: string | null;
}

interface ServerDroppedLoot {
  id: string;
  kind: 'weapon' | 'ammo' | 'attachment' | 'gear' | 'healing';
  x: number;
  y: number;
  z: number;
  label: string;
  tier: 1 | 2 | 3;
  weaponSpecId?: string;
  ammoInMag?: number;
  ammoType?: string;
  ammoAmount?: number;
  attachmentId?: string;
  gearType?: 'helmet' | 'armor' | 'backpack';
  gearLevel?: 1 | 2 | 3;
  healingType?: HealingType;
  amount?: number;
}

interface PlayerConn {
  id: string;
  name: string;
  skinId: string;
  ws: WebSocket;
  roomCode: string | null;
  ready: boolean;
  teamId: number;
  // Authoritative match state
  x: number;
  y: number;
  z: number;
  yaw: number;
  crouching: boolean;
  hp: number;
  boost: number;
  helmetLevel: 0 | 1 | 2 | 3;
  helmetDurability: number;
  armorLevel: 0 | 1 | 2 | 3;
  armorDurability: number;
  alive: boolean;
  weaponSpecId: string;
  vehicleId: string | null;
  lastMoveAt: number;
  lastShotAt: number;
  lastHealAt: number;
  kills: number;
  damageDealt: number;
  eliminatedAt: number;
  violations: number;
}

interface RoomState {
  code: string;
  name: string;
  mode: GameMode;
  hostId: string;
  status: 'lobby' | 'countdown' | 'playing' | 'finished';
  maxPlayers: number;
  players: Map<string, PlayerConn>;
  initialTeamCount: number;
  matchStartAt: number;
  countdownRemain: number;
  lastCountdownSent: number;
  zone: ServerSafeZone;
  vehicles: ServerVehicle[];
  takenLootIds: Set<string>;
  droppedLoot: Map<string, ServerDroppedLoot>;
}

const VALID_SKINS = new Set(['ranger', 'desert', 'specops', 'arctic']);
const rooms = new Map<string, RoomState>();
const clients = new Map<string, PlayerConn>();

function makeCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function send(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function createInitialZone(): ServerSafeZone {
  const p0 = ZONE_PHASES[0];
  return {
    phase: 0,
    phaseLabel: p0.label,
    state: 'waiting',
    timeRemaining: p0.wait,
    currentX: 0,
    currentZ: 0,
    currentRadius: 235,
    targetX: (Math.random() - 0.5) * 36,
    targetZ: (Math.random() - 0.5) * 36,
    targetRadius: p0.radius,
    damagePerSecond: p0.dmg,
    startX: 0,
    startZ: 0,
    startRadius: 235,
  };
}

function createInitialVehicles(): ServerVehicle[] {
  return [
    { id: 'veh_jeep_1', type: 'jeep', x: -75, y: 1.5, z: -35, yaw: 0, speed: 0, maxSpeed: 26, driverId: null },
    { id: 'veh_buggy_1', type: 'buggy', x: 78, y: 1.5, z: -55, yaw: Math.PI * 0.8, speed: 0, maxSpeed: 30, driverId: null },
    { id: 'veh_moto_1', type: 'motorcycle', x: -68, y: 1.5, z: 72, yaw: 0.5, speed: 0, maxSpeed: 35, driverId: null },
    { id: 'veh_jeep_2', type: 'jeep', x: 42, y: 1.5, z: 65, yaw: -Math.PI * 0.5, speed: 0, maxSpeed: 26, driverId: null },
  ];
}

function assignTeamIds(room: RoomState): void {
  const teamSize = room.mode === 'solo' ? 1 : room.mode === 'duo' ? 2 : 4;
  let idx = 0;
  room.players.forEach((p) => {
    p.teamId = Math.floor(idx / teamSize) + 1;
    idx++;
  });
}

function serializeRoom(room: RoomState) {
  return {
    code: room.code,
    name: room.name,
    mode: room.mode,
    status: room.status,
    maxPlayers: room.maxPlayers,
    players: Array.from(room.players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      skinId: p.skinId,
      ready: p.ready,
      isHost: p.id === room.hostId,
      teamId: p.teamId,
    })),
  };
}

function broadcastRoom(room: RoomState, payload: unknown): void {
  room.players.forEach((p) => send(p.ws, payload));
}

function broadcastRoomList(): void {
  const list = Array.from(rooms.values())
    .filter((r) => r.status === 'lobby')
    .map(serializeRoom);
  clients.forEach((c) => {
    if (!c.roomCode) {
      send(c.ws, { type: 'room_list', rooms: list });
    }
  });
}

function safeSpawnCoord(idx: number, total: number): { x: number; z: number } {
  const angle = (idx / Math.max(1, total)) * Math.PI * 2;
  const rad = 82 + (idx % 3) * 32;
  let x = Math.cos(angle) * rad;
  let z = Math.sin(angle) * rad;
  // Avoid spawning inside Emerald River channel or Highland Lake
  const riverZ = Math.sin(x * 0.014) * 18;
  if (Math.abs(z - riverZ) < 20) {
    z += z >= riverZ ? 22 : -22;
  }
  if (Math.hypot(x - 18, z + 148) < 30) {
    z += 34;
  }
  return { x, z };
}

function releasePlayerVehicle(room: RoomState, player: PlayerConn): void {
  if (!player.vehicleId) return;
  const veh = room.vehicles.find((v) => v.id === player.vehicleId);
  if (veh && veh.driverId === player.id) {
    veh.driverId = null;
    veh.speed = 0;
  }
  player.vehicleId = null;
}

function spawnDeathLootOnServer(room: RoomState, player: PlayerConn): void {
  const id = `death_loot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const loot: ServerDroppedLoot = {
    id,
    kind: 'healing',
    x: player.x,
    y: player.y,
    z: player.z,
    label: 'First Aid Kit',
    tier: 2,
    healingType: 'first_aid',
    amount: 1,
  };
  room.droppedLoot.set(id, loot);
  broadcastRoom(room, { type: 'loot_spawned', loot });
}

function checkRoomMatchEnd(room: RoomState): void {
  if (room.status !== 'playing') return;
  if (room.initialTeamCount < 2) return; // Solo server test mode stays open until player leaves

  const aliveTeams = new Set<number>();
  room.players.forEach((p) => {
    if (p.alive) aliveTeams.add(p.teamId);
  });

  if (aliveTeams.size > 1) return;

  room.status = 'finished';
  const winnerTeamId = aliveTeams.size === 1 ? Array.from(aliveTeams)[0] : 0;
  const playersArr = Array.from(room.players.values());

  // Sort standings: alive first, then later elimination time, then kills/damage
  playersArr.sort((a, b) => {
    if (a.alive !== b.alive) return a.alive ? -1 : 1;
    if (a.eliminatedAt !== b.eliminatedAt) return b.eliminatedAt - a.eliminatedAt;
    if (a.kills !== b.kills) return b.kills - a.kills;
    return b.damageDealt - a.damageDealt;
  });

  const standings = playersArr.map((p, index) => ({
    id: p.id,
    name: p.name,
    teamId: p.teamId,
    kills: p.kills,
    damageDealt: Math.round(p.damageDealt),
    alive: p.alive,
    placement: p.teamId === winnerTeamId && winnerTeamId !== 0 ? 1 : index + 1,
  }));

  const winnerNames = playersArr
    .filter((p) => p.teamId === winnerTeamId)
    .map((p) => p.name);

  broadcastRoom(room, {
    type: 'match_ended',
    winnerTeamId,
    winnerNames,
    standings,
  });
  broadcastRoom(room, { type: 'room_update', room: serializeRoom(room) });
}

function leaveCurrentRoom(player: PlayerConn): void {
  if (!player.roomCode) return;
  const room = rooms.get(player.roomCode);
  player.roomCode = null;
  player.ready = false;
  if (!room) return;

  releasePlayerVehicle(room, player);
  const wasPlaying = room.status === 'playing' && player.alive;
  room.players.delete(player.id);

  if (room.players.size === 0) {
    rooms.delete(room.code);
  } else {
    if (room.hostId === player.id) {
      const nextHost = room.players.values().next().value;
      if (nextHost) room.hostId = nextHost.id;
    }
    if (room.status === 'lobby') {
      assignTeamIds(room);
    }
    if (wasPlaying) {
      broadcastRoom(room, {
        type: 'player_eliminated',
        killerId: 'disconnect',
        killerName: 'Network',
        victimId: player.id,
        victimName: player.name,
        weapon: 'Disconnected',
        headshot: false,
      });
      checkRoomMatchEnd(room);
    }
    broadcastRoom(room, { type: 'room_update', room: serializeRoom(room) });
  }
  broadcastRoomList();
}

function tickRoomSafeZone(room: RoomState, dt: number): void {
  const z = room.zone;
  const cfg = ZONE_PHASES[Math.min(z.phase, ZONE_PHASES.length - 1)];

  if (z.state === 'waiting') {
    z.timeRemaining = Math.max(0, z.timeRemaining - dt);
    if (z.timeRemaining <= 0) {
      z.state = 'shrinking';
      z.timeRemaining = cfg.shrink;
      z.startRadius = z.currentRadius;
      z.startX = z.currentX;
      z.startZ = z.currentZ;
    }
  } else if (z.state === 'shrinking') {
    z.timeRemaining = Math.max(0, z.timeRemaining - dt);
    const t = 1 - Math.max(0, z.timeRemaining) / Math.max(0.1, cfg.shrink);
    z.currentRadius = z.startRadius + (z.targetRadius - z.startRadius) * t;
    z.currentX = z.startX + (z.targetX - z.startX) * t;
    z.currentZ = z.startZ + (z.targetZ - z.startZ) * t;

    if (z.timeRemaining <= 0) {
      if (z.phase < ZONE_PHASES.length - 1) {
        z.phase += 1;
        const nextCfg = ZONE_PHASES[z.phase];
        z.phaseLabel = nextCfg.label;
        z.state = 'waiting';
        z.timeRemaining = nextCfg.wait;
        z.targetRadius = nextCfg.radius;
        z.targetX = z.currentX + (Math.random() - 0.5) * 28;
        z.targetZ = z.currentZ + (Math.random() - 0.5) * 28;
        z.damagePerSecond = nextCfg.dmg;
      } else {
        z.state = 'final';
        z.timeRemaining = 0;
      }
    }
  }

  // Server-authoritative Safe Zone & Boost tick
  room.players.forEach((p) => {
    if (!p.alive) return;

    if (p.boost > 0) {
      p.boost = Math.max(0, p.boost - dt * 2.2);
      if (p.hp < 100) {
        p.hp = Math.min(100, p.hp + dt * 2.6);
      }
    }

    const d = Math.hypot(p.x - z.currentX, p.z - z.currentZ);
    if (d > z.currentRadius) {
      p.hp = Math.max(0, p.hp - z.damagePerSecond * dt);
      if (p.hp <= 0) {
        p.alive = false;
        p.eliminatedAt = Date.now();
        releasePlayerVehicle(room, p);
        spawnDeathLootOnServer(room, p);
        broadcastRoom(room, {
          type: 'player_eliminated',
          killerId: 'zone',
          killerName: 'Blue Zone',
          victimId: p.id,
          victimName: p.name,
          weapon: 'Safe Zone',
          headshot: false,
        });
        checkRoomMatchEnd(room);
      }
    }
  });
}

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 64 * 1024,
  });

  app.use(express.json({ limit: '32kb' }));

  // Public CORS headers for Android Capacitor / standalone WebSocket health discovery
  app.use('/api', (_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'army-battle-royale-ws',
      mode: 'human-only-authoritative',
      activeRooms: rooms.size,
      connectedPlayers: clients.size,
      tickRateHz: 20,
      uptimeSec: Math.round(process.uptime()),
    });
  });

  const zipFilePath = path.resolve(__dirname, 'public', 'downloads', 'ARMY-Full-Source-Code.zip');
  app.get('/api/downloads', (_req, res) => {
    const zipExists = fs.existsSync(zipFilePath);
    res.json({
      zip: {
        filename: 'ARMY-Full-Source-Code.zip',
        available: zipExists,
        sizeBytes: zipExists ? fs.statSync(zipFilePath).size : 0,
        url: '/downloads/ARMY-Full-Source-Code.zip',
      },
      apk: {
        filename: 'ARMY-Battle-Royale.apk',
        available: false,
        reason: 'Android SDK / JDK 17 / Gradle are not installed in this cloud runtime.',
      },
    });
  });

  app.get('/downloads/ARMY-Full-Source-Code.zip', (_req, res) => {
    if (!fs.existsSync(zipFilePath)) {
      res.status(404).send('ARMY-Full-Source-Code.zip not generated yet.');
      return;
    }
    res.download(zipFilePath, 'ARMY-Full-Source-Code.zip');
  });

  wss.on('connection', (ws) => {
    const playerId = `p_${Math.random().toString(36).slice(2, 10)}`;
    const player: PlayerConn = {
      id: playerId,
      name: `Operator-${playerId.slice(2, 6).toUpperCase()}`,
      skinId: 'ranger',
      ws,
      roomCode: null,
      ready: false,
      teamId: 1,
      x: 0,
      y: 2,
      z: 0,
      yaw: 0,
      crouching: false,
      hp: 100,
      boost: 0,
      helmetLevel: 1,
      helmetDurability: 80,
      armorLevel: 1,
      armorDurability: 100,
      alive: true,
      weaponSpecId: 'kestrel_m4c',
      vehicleId: null,
      lastMoveAt: Date.now(),
      lastShotAt: 0,
      lastHealAt: 0,
      kills: 0,
      damageDealt: 0,
      eliminatedAt: 0,
      violations: 0,
    };
    clients.set(playerId, player);

    send(ws, {
      type: 'welcome',
      playerId,
      rooms: Array.from(rooms.values())
        .filter((r) => r.status === 'lobby')
        .map(serializeRoom),
    });

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      const type = String(msg.type || '');

      if (type === 'ping') {
        send(ws, { type: 'pong', ts: Number(msg.ts) || Date.now() });
        return;
      }

      if (type === 'set_profile') {
        if (typeof msg.name === 'string' && msg.name.trim()) {
          player.name = msg.name.trim().slice(0, 18);
        }
        if (typeof msg.skinId === 'string' && VALID_SKINS.has(msg.skinId)) {
          player.skinId = msg.skinId;
        }
        if (player.roomCode) {
          const room = rooms.get(player.roomCode);
          if (room && room.status === 'lobby') {
            broadcastRoom(room, { type: 'room_update', room: serializeRoom(room) });
          }
        }
        return;
      }

      if (type === 'list_rooms') {
        send(ws, {
          type: 'room_list',
          rooms: Array.from(rooms.values())
            .filter((r) => r.status === 'lobby')
            .map(serializeRoom),
        });
        return;
      }

      if (type === 'create_room') {
        leaveCurrentRoom(player);
        let code = makeCode();
        while (rooms.has(code)) code = makeCode();

        const mode: GameMode = msg.mode === 'duo' || msg.mode === 'squad' ? msg.mode : 'solo';
        const roomName =
          typeof msg.roomName === 'string' && msg.roomName.trim()
            ? msg.roomName.trim().slice(0, 24)
            : `${player.name}'s Match`;

        player.roomCode = code;
        player.ready = true;
        player.teamId = 1;

        const room: RoomState = {
          code,
          name: roomName,
          mode,
          hostId: player.id,
          status: 'lobby',
          maxPlayers: 16,
          players: new Map([[player.id, player]]),
          initialTeamCount: 1,
          matchStartAt: 0,
          countdownRemain: 3,
          lastCountdownSent: 3,
          zone: createInitialZone(),
          vehicles: createInitialVehicles(),
          takenLootIds: new Set(),
          droppedLoot: new Map(),
        };
        rooms.set(code, room);
        send(ws, { type: 'room_joined', room: serializeRoom(room) });
        broadcastRoomList();
        return;
      }

      if (type === 'join_room') {
        const code = String(msg.code || '').toUpperCase().trim().slice(0, 6);
        const room = rooms.get(code);
        if (!room) {
          send(ws, { type: 'error', message: `Room ${code} not found.` });
          return;
        }
        if (room.status !== 'lobby') {
          send(ws, { type: 'error', message: 'Match already in progress in that room.' });
          return;
        }
        if (room.players.size >= room.maxPlayers) {
          send(ws, { type: 'error', message: 'Room is full.' });
          return;
        }
        leaveCurrentRoom(player);
        player.roomCode = code;
        player.ready = false;
        room.players.set(player.id, player);
        assignTeamIds(room);
        send(ws, { type: 'room_joined', room: serializeRoom(room) });
        broadcastRoom(room, { type: 'room_update', room: serializeRoom(room) });
        broadcastRoomList();
        return;
      }

      if (type === 'leave_room') {
        leaveCurrentRoom(player);
        return;
      }

      if (type === 'set_ready') {
        if (!player.roomCode) return;
        const room = rooms.get(player.roomCode);
        if (!room || room.status !== 'lobby') return;
        player.ready = Boolean(msg.ready);
        broadcastRoom(room, { type: 'room_update', room: serializeRoom(room) });
        return;
      }

      if (type === 'return_to_lobby') {
        if (!player.roomCode) return;
        const room = rooms.get(player.roomCode);
        if (!room) return;
        if (room.status === 'finished') {
          room.status = 'lobby';
          room.takenLootIds.clear();
          room.droppedLoot.clear();
          room.vehicles = createInitialVehicles();
          room.zone = createInitialZone();
          room.players.forEach((p) => {
            p.ready = p.id === room.hostId;
            p.alive = true;
            p.hp = 100;
            p.boost = 0;
            p.vehicleId = null;
          });
          assignTeamIds(room);
          broadcastRoom(room, { type: 'room_update', room: serializeRoom(room) });
          broadcastRoomList();
        }
        return;
      }

      if (type === 'start_match') {
        if (!player.roomCode) return;
        const room = rooms.get(player.roomCode);
        if (!room || room.hostId !== player.id || room.status !== 'lobby') return;

        // Require all non-host players to be ready if there are multiple players
        const unready = Array.from(room.players.values()).some((p) => p.id !== room.hostId && !p.ready);
        if (unready) {
          send(ws, { type: 'error', message: 'All joined players must click Ready before starting.' });
          return;
        }

        assignTeamIds(room);
        const teams = new Set<number>();
        room.players.forEach((p) => teams.add(p.teamId));
        room.initialTeamCount = teams.size;

        room.status = 'countdown';
        room.countdownRemain = 3.0;
        room.lastCountdownSent = 3;
        room.zone = createInitialZone();
        room.vehicles = createInitialVehicles();
        room.takenLootIds.clear();
        room.droppedLoot.clear();

        let idx = 0;
        const spawns: { id: string; x: number; z: number; teamId: number }[] = [];
        room.players.forEach((p) => {
          const sp = safeSpawnCoord(idx, room.players.size);
          p.x = sp.x;
          p.y = 2;
          p.z = sp.z;
          p.hp = 100;
          p.boost = 0;
          p.helmetLevel = 1;
          p.helmetDurability = 80;
          p.armorLevel = 1;
          p.armorDurability = 100;
          p.alive = true;
          p.weaponSpecId = 'kestrel_m4c';
          p.vehicleId = null;
          p.kills = 0;
          p.damageDealt = 0;
          p.eliminatedAt = 0;
          p.violations = 0;
          p.lastMoveAt = Date.now();
          spawns.push({ id: p.id, x: p.x, z: p.z, teamId: p.teamId });
          idx++;
        });

        broadcastRoom(room, {
          type: 'match_countdown',
          room: serializeRoom(room),
          seconds: 3,
          spawns,
        });
        broadcastRoomList();
        return;
      }

      // Active Match Authoritative Messages
      if (!player.roomCode) return;
      const room = rooms.get(player.roomCode);
      if (!room || room.status !== 'playing') return;

      if (type === 'player_move' && player.alive) {
        const nx = Number(msg.x);
        const ny = Number(msg.y);
        const nz = Number(msg.z);
        const nyaw = Number(msg.yaw);
        if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) return;

        const now = Date.now();
        const dt = Math.max(0.016, (now - player.lastMoveAt) / 1000);
        const dist = Math.hypot(nx - player.x, nz - player.z);
        const maxSpeed = player.vehicleId ? 42 : 14;
        if (dist > maxSpeed * dt + 6.5) {
          player.violations++;
          send(ws, { type: 'position_correction', x: player.x, y: player.y, z: player.z });
          return;
        }

        player.x = Math.max(-238, Math.min(238, nx));
        player.y = Math.max(-5, Math.min(55, ny));
        player.z = Math.max(-238, Math.min(238, nz));
        player.yaw = Number.isFinite(nyaw) ? nyaw : player.yaw;
        player.crouching = Boolean(msg.crouching);
        if (typeof msg.weaponSpecId === 'string' && SERVER_WEAPON_LIMITS[msg.weaponSpecId]) {
          player.weaponSpecId = msg.weaponSpecId;
        }
        player.lastMoveAt = now;
        return;
      }

      if (type === 'vehicle_enter' && player.alive) {
        const vehId = String(msg.vehicleId || '');
        const veh = room.vehicles.find((v) => v.id === vehId);
        if (!veh) return;
        if (veh.driverId && veh.driverId !== player.id) {
          send(ws, { type: 'error', message: 'Vehicle already occupied by another operator.' });
          return;
        }
        if (Math.hypot(veh.x - player.x, veh.z - player.z) > 7.5) return;
        releasePlayerVehicle(room, player);
        veh.driverId = player.id;
        player.vehicleId = veh.id;
        return;
      }

      if (type === 'vehicle_exit') {
        releasePlayerVehicle(room, player);
        return;
      }

      if (type === 'vehicle_update' && player.alive && player.vehicleId) {
        const veh = room.vehicles.find((v) => v.id === player.vehicleId && v.driverId === player.id);
        if (!veh) return;
        const vx = Number(msg.x);
        const vy = Number(msg.y);
        const vz = Number(msg.z);
        const vyaw = Number(msg.yaw);
        const vspeed = Number(msg.speed);
        if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) return;

        veh.x = Math.max(-238, Math.min(238, vx));
        veh.y = Math.max(-2, Math.min(45, vy));
        veh.z = Math.max(-238, Math.min(238, vz));
        if (Number.isFinite(vyaw)) veh.yaw = vyaw;
        if (Number.isFinite(vspeed)) {
          veh.speed = Math.max(-veh.maxSpeed * 0.5, Math.min(veh.maxSpeed * 1.15, vspeed));
        }

        // Check high-speed vehicle ram against alive enemy players
        if (Math.abs(veh.speed) > 9) {
          room.players.forEach((target) => {
            if (!target.alive || target.id === player.id || target.teamId === player.teamId || target.vehicleId) return;
            if (Math.hypot(target.x - veh.x, target.z - veh.z) < 2.6) {
              const dmg = Math.min(110, Math.round(Math.abs(veh.speed) * 4.5));
              target.hp = Math.max(0, target.hp - dmg);
              player.damageDealt += dmg;
              send(target.ws, {
                type: 'damage_taken',
                amount: dmg,
                fromId: player.id,
                hp: target.hp,
                armorLevel: target.armorLevel,
                armorDurability: target.armorDurability,
                helmetLevel: target.helmetLevel,
                helmetDurability: target.helmetDurability,
              });
              if (target.hp <= 0) {
                target.alive = false;
                target.eliminatedAt = Date.now();
                player.kills++;
                spawnDeathLootOnServer(room, target);
                broadcastRoom(room, {
                  type: 'player_eliminated',
                  killerId: player.id,
                  killerName: player.name,
                  victimId: target.id,
                  victimName: target.name,
                  weapon: veh.type.toUpperCase(),
                  headshot: false,
                });
                checkRoomMatchEnd(room);
              }
            }
          });
        }
        return;
      }

      if (type === 'loot_pickup' && player.alive) {
        const lootId = String(msg.lootId || '').slice(0, 64);
        if (!lootId || room.takenLootIds.has(lootId)) return;
        room.takenLootIds.add(lootId);
        room.droppedLoot.delete(lootId);
        broadcastRoom(room, { type: 'loot_taken', lootId, byId: player.id });
        return;
      }

      if (type === 'loot_drop' && player.alive) {
        const loot = msg.loot as Record<string, unknown> | undefined;
        if (!loot || typeof loot.id !== 'string' || typeof loot.kind !== 'string') return;
        const kind = loot.kind;
        if (
          kind !== 'weapon' &&
          kind !== 'ammo' &&
          kind !== 'attachment' &&
          kind !== 'gear' &&
          kind !== 'healing'
        ) {
          return;
        }
        const safeLoot: ServerDroppedLoot = {
          id: loot.id.slice(0, 64),
          kind,
          x: player.x + (Math.random() - 0.5) * 1.2,
          y: player.y,
          z: player.z + (Math.random() - 0.5) * 1.2,
          label: String(loot.label || 'Supply').slice(0, 32),
          tier: loot.tier === 3 ? 3 : loot.tier === 2 ? 2 : 1,
          weaponSpecId: typeof loot.weaponSpecId === 'string' ? loot.weaponSpecId : undefined,
          ammoInMag: typeof loot.ammoInMag === 'number' ? Math.max(0, Math.min(150, loot.ammoInMag)) : undefined,
          ammoType: typeof loot.ammoType === 'string' ? loot.ammoType : undefined,
          ammoAmount: typeof loot.ammoAmount === 'number' ? Math.max(1, Math.min(120, loot.ammoAmount)) : undefined,
          attachmentId: typeof loot.attachmentId === 'string' ? loot.attachmentId : undefined,
          healingType: typeof loot.healingType === 'string' && loot.healingType in HEALING_LIMITS ? (loot.healingType as HealingType) : undefined,
          amount: typeof loot.amount === 'number' ? Math.max(1, Math.min(10, loot.amount)) : undefined,
        };
        room.droppedLoot.set(safeLoot.id, safeLoot);
        broadcastRoom(room, { type: 'loot_spawned', loot: safeLoot });
        return;
      }

      if (type === 'player_gear_update' && player.alive) {
        const gearType = String(msg.gearType || '');
        const lvl = Number(msg.gearLevel);
        if (lvl !== 1 && lvl !== 2 && lvl !== 3) return;
        if (gearType === 'helmet' && lvl >= player.helmetLevel) {
          player.helmetLevel = lvl;
          player.helmetDurability = lvl * 75;
        } else if (gearType === 'armor' && lvl >= player.armorLevel) {
          player.armorLevel = lvl;
          player.armorDurability = lvl * 95;
        }
        return;
      }

      if (type === 'player_use_heal' && player.alive) {
        const healingType = String(msg.healingType || '') as HealingType;
        const spec = HEALING_LIMITS[healingType];
        if (!spec) return;
        const now = Date.now();
        if (now - player.lastHealAt < 1500) return;
        player.lastHealAt = now;
        player.hp = Math.min(100, player.hp + spec.heal);
        player.boost = Math.min(100, player.boost + spec.boost);
        send(ws, { type: 'vital_sync', hp: player.hp, boost: player.boost });
        return;
      }

      if (type === 'player_fire' && player.alive && !player.vehicleId) {
        const now = Date.now();
        const weaponId = String(msg.weaponSpecId || player.weaponSpecId);
        const limit = SERVER_WEAPON_LIMITS[weaponId] ?? SERVER_WEAPON_LIMITS.kestrel_m4c;
        const minIntervalMs = (1000 / limit.fireRate) * 0.72;
        if (now - player.lastShotAt < minIntervalMs) {
          player.violations++;
          return;
        }
        player.lastShotAt = now;
        player.weaponSpecId = weaponId;

        const dirX = Number(msg.dirX);
        const dirY = Number(msg.dirY);
        const dirZ = Number(msg.dirZ);
        const endX = Number(msg.endX);
        const endY = Number(msg.endY);
        const endZ = Number(msg.endZ);

        broadcastRoom(room, {
          type: 'remote_shot',
          shooterId: player.id,
          weaponSpecId: weaponId,
          suppressed: Boolean(msg.suppressed),
          x: player.x,
          y: player.y + (player.crouching ? 1.05 : 1.42),
          z: player.z,
          endX: Number.isFinite(endX) ? endX : player.x,
          endY: Number.isFinite(endY) ? endY : player.y + 1.4,
          endZ: Number.isFinite(endZ) ? endZ : player.z,
        });

        // Authoritative hit validation & armor/helmet damage calculation
        if (typeof msg.targetId === 'string') {
          const target = room.players.get(msg.targetId);
          if (target && target.alive && target.id !== player.id && target.teamId !== player.teamId) {
            const dx = target.x - player.x;
            const dz = target.z - player.z;
            const dist = Math.hypot(dx, dz);

            // Range + directional alignment check against aim ray
            let dirValid = true;
            if (Number.isFinite(dirX) && Number.isFinite(dirY) && Number.isFinite(dirZ) && dist > 3) {
              const dLen = Math.hypot(dirX, dirZ) || 1;
              const dot = (dx / dist) * (dirX / dLen) + (dz / dist) * (dirZ / dLen);
              if (dot < 0.78) {
                dirValid = false;
                player.violations++;
              }
            }

            if (dirValid && dist <= limit.range + 8) {
              const headshot = Boolean(msg.headshot);
              const pelletsHit = Math.max(1, Math.min(limit.pellets, Number(msg.pelletsHit) || 1));
              let dmg = limit.damage * pelletsHit * (headshot ? limit.headshotMult : 1);

              // Armor / Helmet mitigation
              if (headshot && target.helmetLevel > 0 && target.helmetDurability > 0) {
                const red = target.helmetLevel === 3 ? 0.52 : target.helmetLevel === 2 ? 0.38 : 0.25;
                const absorbed = dmg * red;
                dmg -= absorbed;
                target.helmetDurability = Math.max(0, target.helmetDurability - absorbed * 0.75);
                if (target.helmetDurability <= 0) target.helmetLevel = 0;
              } else if (!headshot && target.armorLevel > 0 && target.armorDurability > 0) {
                const red = target.armorLevel === 3 ? 0.45 : target.armorLevel === 2 ? 0.32 : 0.2;
                const absorbed = dmg * red;
                dmg -= absorbed;
                target.armorDurability = Math.max(0, target.armorDurability - absorbed * 0.8);
                if (target.armorDurability <= 0) target.armorLevel = 0;
              }

              const finalDmg = Math.max(1, Math.round(dmg));
              target.hp = Math.max(0, target.hp - finalDmg);
              player.damageDealt += finalDmg;

              send(target.ws, {
                type: 'damage_taken',
                amount: finalDmg,
                fromId: player.id,
                hp: target.hp,
                armorLevel: target.armorLevel,
                armorDurability: target.armorDurability,
                helmetLevel: target.helmetLevel,
                helmetDurability: target.helmetDurability,
              });

              if (target.hp <= 0) {
                target.alive = false;
                target.eliminatedAt = Date.now();
                player.kills++;
                releasePlayerVehicle(room, target);
                spawnDeathLootOnServer(room, target);
                broadcastRoom(room, {
                  type: 'player_eliminated',
                  killerId: player.id,
                  killerName: player.name,
                  victimId: target.id,
                  victimName: target.name,
                  weapon: weaponId,
                  headshot,
                });
                checkRoomMatchEnd(room);
              }
            }
          }
        }
        return;
      }
    });

    ws.on('close', () => {
      leaveCurrentRoom(player);
      clients.delete(playerId);
    });
  });

  // 20Hz Authoritative Match Tick & Snapshot Broadcast Loop
  let lastTick = Date.now();
  setInterval(() => {
    const now = Date.now();
    const dt = Math.min(0.15, (now - lastTick) / 1000);
    lastTick = now;

    rooms.forEach((room) => {
      if (room.status === 'countdown') {
        room.countdownRemain -= dt;
        const sec = Math.max(0, Math.ceil(room.countdownRemain));
        if (sec !== room.lastCountdownSent && sec > 0) {
          room.lastCountdownSent = sec;
          broadcastRoom(room, { type: 'match_countdown_tick', seconds: sec });
        }
        if (room.countdownRemain <= 0) {
          room.status = 'playing';
          room.matchStartAt = now;
          const spawns: { id: string; x: number; z: number; teamId: number }[] = [];
          room.players.forEach((p) => {
            p.lastMoveAt = now;
            spawns.push({ id: p.id, x: p.x, z: p.z, teamId: p.teamId });
          });
          broadcastRoom(room, {
            type: 'match_started',
            room: serializeRoom(room),
            spawns,
            zone: room.zone,
            vehicles: room.vehicles,
          });
        }
        return;
      }

      if (room.status !== 'playing') return;

      tickRoomSafeZone(room, dt);
      if (room.status !== 'playing') return;

      const actors = Array.from(room.players.values()).map((p) => ({
        id: p.id,
        name: p.name,
        skinId: p.skinId,
        teamId: p.teamId,
        x: p.x,
        y: p.y,
        z: p.z,
        yaw: p.yaw,
        crouching: p.crouching,
        hp: p.hp,
        boost: p.boost,
        alive: p.alive,
        weaponSpecId: p.weaponSpecId,
        vehicleId: p.vehicleId,
      }));

      broadcastRoom(room, {
        type: 'state_snapshot',
        matchTimeSec: (now - room.matchStartAt) / 1000,
        zone: {
          phase: room.zone.phase,
          phaseLabel: room.zone.phaseLabel,
          state: room.zone.state,
          timeRemaining: room.zone.timeRemaining,
          currentX: room.zone.currentX,
          currentZ: room.zone.currentZ,
          currentRadius: room.zone.currentRadius,
          targetX: room.zone.targetX,
          targetZ: room.zone.targetZ,
          targetRadius: room.zone.targetRadius,
          damagePerSecond: room.zone.damagePerSecond,
        },
        actors,
        vehicles: room.vehicles,
      });
    });
  }, 50);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`ARMY Battle Royale authoritative server listening on http://0.0.0.0:${PORT} (WS: /ws)`);
  });
}

startServer();
