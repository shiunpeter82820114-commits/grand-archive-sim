import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { cardCatalog } from './services/cardCatalog.js';
import { translator } from './services/translator.js';
import { tcgtwData } from './services/tcgtwData.js';
import { roomManager } from './services/roomManager.js';
import { STARTER_DECKS } from './data/starterDecks.js';
import type { DeckList } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIST = path.resolve(__dirname, '../../client/dist');

const PORT = Number(process.env.PORT || 3001);

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    cardsCount: cardCatalog.getAll().length,
  });
});

// Card Search & Filter
app.get('/api/cards', (req, res) => {
  const result = cardCatalog.search({
    q: req.query.q as string | undefined,
    element: req.query.element as string | undefined,
    cardClass: req.query.class as string | undefined,
    type: req.query.type as string | undefined,
    speed: req.query.speed as string | undefined,
    costMax: req.query.costMax !== undefined ? Number(req.query.costMax) : undefined,
    scriptedOnly: req.query.scriptedOnly === 'true',
    page: req.query.page ? Number(req.query.page) : 1,
    limit: req.query.limit ? Number(req.query.limit) : 30,
  });
  res.json(result);
});

// Sync full card database from tcgtw.com + zh.json translations
app.post('/api/cards/sync', async (_req, res) => {
  await translator.syncTcgtw();
  const count = await cardCatalog.syncFromApi();
  res.json({ ok: true, count });
});

// Batch lookup cards by slugs (for Top Decks viewer)
app.post('/api/cards/by-slugs', async (req, res) => {
  const { slugs } = req.body as { slugs?: string[] };
  if (!Array.isArray(slugs)) {
    res.status(400).json({ error: 'slugs array required' });
    return;
  }
  const map: Record<string, unknown> = {};
  for (const slug of slugs) {
    const card = await cardCatalog.fetchSingleCardIfMissing(slug);
    if (card) map[slug] = card;
  }
  res.json(map);
});

// Transform bi-directional face map (MUST be registered BEFORE /api/cards/:slug!)
app.get('/api/cards/transforms', (_req, res) => {
  const p = path.resolve(process.cwd(), 'data/transform-cards.json');
  const fallback = path.resolve(process.cwd(), 'server/data/transform-cards.json');
  const target = fs.existsSync(p) ? p : fallback;
  if (!fs.existsSync(target)) {
    res.json({});
    return;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(target, 'utf8')) as Record<string, Record<string, unknown>>;
    const biMap: Record<string, Record<string, unknown>> = {};
    for (const [frontSlug, back] of Object.entries(raw)) {
      biMap[frontSlug] = { ...back, faceSide: 'BACK', partnerSlug: frontSlug };
      const backSlug = typeof back.slug === 'string' ? back.slug : '';
      const frontCard = cardCatalog.getBySlug(frontSlug);
      if (backSlug && frontCard) {
        biMap[backSlug] = {
          slug: frontCard.slug,
          name: frontCard.name,
          nameZh: frontCard.translation?.nameZh || frontCard.name,
          types: frontCard.types,
          subtypes: frontCard.subtypes,
          classes: frontCard.classes,
          elements: frontCard.elements,
          costMemory: frontCard.costMemory,
          costReserve: frontCard.costReserve,
          power: frontCard.power,
          life: frontCard.life,
          level: frontCard.level,
          durability: frontCard.durability,
          effect: frontCard.effectRaw || frontCard.effect,
          effectZh: frontCard.translation?.effectZh || frontCard.effect || '',
          imageUrl: frontCard.imageUrl,
          faceSide: 'FRONT',
          partnerSlug: backSlug,
        };
      }
    }
    res.json(biMap);
  } catch {
    res.sendFile(target);
  }
});

// Get single card (auto-fetch if missing, optionally with all editions)
app.get('/api/cards/:slug', async (req, res) => {
  const withEditions = req.query.withEditions === 'true';
  const card = await cardCatalog.fetchSingleCardIfMissing(req.params.slug, withEditions);
  if (!card) {
    res.status(404).json({ error: 'Card not found' });
    return;
  }
  res.json(card);
});

// tcgtw.com Top Decks, Keywords, Banlist
app.get('/api/tcgtw/decks', async (_req, res) => {
  res.json(await tcgtwData.getTopDecks());
});

app.get('/api/decks/top8', async (_req, res) => {
  res.json(await tcgtwData.getTop8Decks());
});

app.get('/api/tcgtw/keywords', async (_req, res) => {
  res.json(await tcgtwData.getKeywords());
});

app.get('/api/tcgtw/banlist', async (_req, res) => {
  res.json(await tcgtwData.getBanlist());
});

// Starter Decks
app.get('/api/decks/starters', async (_req, res) => {
  for (const deck of STARTER_DECKS) {
    for (const entry of [...deck.mainDeck, ...deck.materialDeck]) {
      const card = await cardCatalog.fetchSingleCardIfMissing(entry.slug);
      if (card && !card.translation) {
        await translator.translateCard(card);
      }
    }
  }
  res.json(STARTER_DECKS);
});

// Rooms / Plaza API
app.get('/api/rooms', (_req, res) => {
  res.json(roomManager.listRooms());
});

app.post('/api/rooms', (req, res) => {
  const { name, hostId, hostName, password } = req.body as {
    name?: string;
    hostId?: string;
    hostName?: string;
    password?: string;
  };
  if (!hostId || !hostName) {
    res.status(400).json({ error: 'hostId and hostName are required' });
    return;
  }
  const room = roomManager.createRoom(name || `${hostName} 的對戰房`, hostId, hostName, password);
  res.json({ id: room.id, name: room.name });
});

app.post('/api/rooms/:roomId/join', (req, res) => {
  const { playerId, playerName, password } = req.body as {
    playerId?: string;
    playerName?: string;
    password?: string;
  };
  if (!playerId || !playerName) {
    res.status(400).json({ error: 'playerId and playerName are required' });
    return;
  }
  const result = roomManager.joinRoom(req.params.roomId, playerId, playerName, password);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, roomId: result.room!.id });
});

app.post('/api/rooms/:roomId/spectate', (req, res) => {
  const { playerId, password } = req.body as {
    playerId?: string;
    password?: string;
  };
  if (!playerId) {
    res.status(400).json({ error: 'playerId is required' });
    return;
  }
  const result = roomManager.spectateRoom(req.params.roomId, playerId, password);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, roomId: result.room!.id });
});

app.post('/api/rooms/:roomId/bot', async (req, res) => {
  const { deck } = (req.body || {}) as { deck?: DeckList };
  const result = await roomManager.addPracticeBot(req.params.roomId, deck);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

// Serve built React frontend in production (single-port deployment)
if (fs.existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('error', () => {
  // Prevent unhandled WS server errors on transient disconnects
});

wss.on('connection', (ws, req) => {
  ws.on('error', () => {
    // Prevent ECONNRESET / socket errors from crashing or spamming logs
  });

  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const mode = url.searchParams.get('mode');
  const roomId = url.searchParams.get('roomId');
  const playerId = url.searchParams.get('playerId');

  if (mode === 'lobby') {
    roomManager.registerLobbySocket(ws);
    ws.send(JSON.stringify({ type: 'LOBBY_UPDATE', rooms: roomManager.listRooms() }));
    return;
  }

  if (roomId && playerId) {
    roomManager.attachSocket(roomId, playerId, ws);

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type: string; [key: string]: unknown };
        if (msg.type === 'SET_DECK') {
          const res = roomManager.setDeck(roomId, playerId, msg.deck as DeckList);
          if (!res.ok) ws.send(JSON.stringify({ type: 'ERROR', error: res.error }));
        } else if (msg.type === 'SET_BOT_DECK') {
          const res = roomManager.setBotDeck(roomId, msg.deck as DeckList);
          if (!res.ok) ws.send(JSON.stringify({ type: 'ERROR', error: res.error }));
        } else if (msg.type === 'TOGGLE_READY') {
          const res = await roomManager.toggleReady(roomId, playerId);
          if (!res.ok) ws.send(JSON.stringify({ type: 'ERROR', error: res.error }));
        } else if (msg.type === 'GAME_ACTION') {
          const res = roomManager.handleGameAction(roomId, playerId, msg.action as Record<string, unknown>);
          if (!res.ok) ws.send(JSON.stringify({ type: 'ERROR', error: res.error }));
        }
      } catch (err) {
        ws.send(JSON.stringify({ type: 'ERROR', error: String(err) }));
      }
    });
  }
});

async function bootstrap() {
  // Start listening immediately so Vite WS proxy doesn't hit ECONNRESET while data loads
  server.listen(PORT, () => {
    console.log(`[Server] Grand Archive TCG Simulator running on http://localhost:${PORT}`);
  });
  await cardCatalog.init();
  await translator.init();
  await translator.autoTranslateCatalog(cardCatalog.getAll());
}

bootstrap();
