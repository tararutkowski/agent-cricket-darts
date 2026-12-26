/**
 * Agent Cricket Darts — Cloudflare Worker API, Durable Object Room & Static Assets Host
 *
 * Uses a single-instance SQLite-backed Durable Object (DartsRoom) for 100% strongly-consistent,
 * single-sequence live sync + shared Saved Games across iPad/TV displays, Phone Remotes, and ESP32.
 *
 * Endpoints:
 *  POST /api/hit            <- ESP32, TV/iPad, or Phone Remote posts dart hit/action + optional stateSnapshot
 *  GET  /api/poll?since=N   <- TV/iPad & Phone poll fresh events + appVersion (auto-returns resync+state if behind)
 *  GET  /api/state          <- Fetch latest authoritative live match snapshot
 *  POST /api/state          <- Save authoritative live match snapshot
 *  GET  /api/saves          <- Fetch shared auto-saved & manually saved games for instant recovery
 *  POST /api/saves          <- Save a match recovery snapshot (rolling last 15)
 *  DELETE /api/saves?id=ID  <- Remove a saved game snapshot
 *  GET  /api/records        <- Fetch persistent All-Time Hall of Fame records from KV
 *  POST /api/records        <- Save completed match record to KV
 *  GET  /api/history        <- Fetch persistent Player Match History from KV
 *  POST /api/history        <- Append completed match to Player Match History in KV
 *  POST /api/alexa-trigger  <- Server-side proxy for Alexa Routine webhooks (Voice Monkey / IFTTT)
 */

const APP_VERSION = '2026.12.26.10';
const RECORDS_KEY = 'all_time_records_v1';
const HISTORY_KEY = 'player_history_v1';

const NO_CACHE_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Board-Secret',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Pragma': 'no-cache',
};

export class DartsRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.loaded = false;
    this.seq = 0;
    this.events = [];
    this.liveState = null;
    this.savedGames = [];
  }

  async ensureLoaded() {
    if (this.loaded) return;
    const saved = await this.ctx.storage.get(['seq', 'events', 'liveState', 'savedGames']);
    this.seq = Number(saved.get('seq') || 0);
    this.events = Array.isArray(saved.get('events')) ? saved.get('events') : [];
    this.liveState = saved.get('liveState') || null;
    this.savedGames = Array.isArray(saved.get('savedGames')) ? saved.get('savedGames') : [];
    this.loaded = true;
  }

  async fetch(request) {
    await this.ensureLoaded();
    const url = new URL(request.url);

    if (url.pathname === '/api/hit' && request.method === 'POST') {
      try {
        const body = await request.json();
        this.seq += 1;
        const now = Date.now();
        const snap = body.stateSnapshot && typeof body.stateSnapshot === 'object'
          ? { ...body.stateSnapshot, seq: this.seq, updatedAt: now, clientId: body.clientId }
          : undefined;

        const event = {
          seq: this.seq,
          ts: now,
          clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
          value: typeof body.value === 'number' ? body.value : undefined,
          mult: typeof body.mult === 'number' ? body.mult : undefined,
          tapX: typeof body.tapX === 'number' ? body.tapX : undefined,
          tapY: typeof body.tapY === 'number' ? body.tapY : undefined,
          action: typeof body.action === 'string' ? body.action : undefined,
          payload: body.payload !== undefined ? body.payload : undefined,
          stateSnapshot: snap,
        };
        this.events = [...this.events.slice(-49), event];

        if (snap) {
          this.liveState = snap;
        }

        await this.ctx.storage.put({
          seq: this.seq,
          events: this.events,
          liveState: this.liveState,
        });

        return jsonResponse({ ok: true, seq: this.seq, appVersion: APP_VERSION }, 200);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 400);
      }
    }

    if (url.pathname === '/api/poll' && request.method === 'GET') {
      const sinceRaw = url.searchParams.get('since');
      const since = sinceRaw === null ? 0 : Number(sinceRaw);
      const oldestSeq = this.events.length ? this.events[0].seq : this.seq + 1;

      const needsResync =
        (since > this.seq) ||
        (since > 0 && this.events.length > 0 && since < oldestSeq - 1);

      if (needsResync) {
        return jsonResponse({
          seq: this.seq,
          appVersion: APP_VERSION,
          resync: true,
          state: this.liveState,
          events: [],
        }, 200);
      }

      const fresh = this.events.filter((e) => e.seq > since);
      return jsonResponse({
        seq: this.seq,
        appVersion: APP_VERSION,
        resync: false,
        events: fresh,
      }, 200);
    }

    if (url.pathname === '/api/state' && request.method === 'GET') {
      return jsonResponse({
        ok: true,
        seq: this.seq,
        appVersion: APP_VERSION,
        state: this.liveState,
      }, 200);
    }

    if (url.pathname === '/api/state' && request.method === 'POST') {
      try {
        const state = await request.json();
        this.liveState = {
          ...state,
          seq: this.seq,
          updatedAt: Date.now(),
        };
        await this.ctx.storage.put('liveState', this.liveState);
        return jsonResponse({ ok: true, seq: this.seq, appVersion: APP_VERSION }, 200);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 400);
      }
    }

    // Shared Saved / Auto-Recovery Games
    if (url.pathname === '/api/saves' && request.method === 'GET') {
      return jsonResponse({ ok: true, saves: this.savedGames }, 200);
    }

    if (url.pathname === '/api/saves' && request.method === 'POST') {
      try {
        const entry = await request.json();
        if (!entry || !entry.state || !entry.state.match) {
          return jsonResponse({ ok: false, error: 'Invalid save snapshot' }, 400);
        }
        const saveObj = {
          id: entry.id || ('sv_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
          savedAt: entry.savedAt || Date.now(),
          reason: String(entry.reason || 'Saved Game').slice(0, 80),
          gameName: String(entry.gameName || entry.state.match.gameId || 'Darts').slice(0, 60),
          summary: String(entry.summary || '').slice(0, 140),
          round: Number(entry.state.match.round || 1),
          state: entry.state,
        };
        // Deduplicate by id if same save is sent twice
        this.savedGames = [saveObj, ...this.savedGames.filter((s) => s.id !== saveObj.id)].slice(0, 15);
        await this.ctx.storage.put('savedGames', this.savedGames);
        return jsonResponse({ ok: true, save: saveObj, saves: this.savedGames }, 200);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 400);
      }
    }

    if (url.pathname === '/api/saves' && request.method === 'DELETE') {
      const id = url.searchParams.get('id');
      if (id) {
        this.savedGames = this.savedGames.filter((s) => s.id !== id);
        await this.ctx.storage.put('savedGames', this.savedGames);
      }
      return jsonResponse({ ok: true, saves: this.savedGames }, 200);
    }

    return jsonResponse({ ok: false, error: 'Not found' }, 404);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: NO_CACHE_CORS });
    }

    // 1 & 2. Strongly-consistent live room & saved games via Durable Object
    if (
      url.pathname === '/api/hit' ||
      url.pathname === '/api/poll' ||
      url.pathname === '/api/state' ||
      url.pathname === '/api/saves'
    ) {
      if (env.DARTS_ROOM) {
        const roomId = env.DARTS_ROOM.idFromName('main-board-room');
        const stub = env.DARTS_ROOM.get(roomId);
        return stub.fetch(request);
      }
      return jsonResponse({ ok: false, error: 'DARTS_ROOM binding missing' }, 500);
    }

    // 3. Persistent All-Time Records in Cloudflare KV
    if (url.pathname === '/api/records' && request.method === 'GET') {
      const records = (await env.DARTS_KV?.get(RECORDS_KEY, 'json')) || {};
      return jsonResponse({ ok: true, records }, 200);
    }

    if (url.pathname === '/api/records' && request.method === 'POST') {
      try {
        const entry = await request.json();
        const records = (await env.DARTS_KV?.get(RECORDS_KEY, 'json')) || {};
        const list = records[entry.gameId] || [];
        list.push(entry);
        list.sort((a, b) => (entry.higherIsBetter ? b.metricValue - a.metricValue : a.metricValue - b.metricValue));
        records[entry.gameId] = list.slice(0, 10);
        await env.DARTS_KV?.put(RECORDS_KEY, JSON.stringify(records));
        return jsonResponse({ ok: true, top3: records[entry.gameId].slice(0, 3) }, 200);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 400);
      }
    }

    // 3b. Persistent Player Match History in Cloudflare KV
    if (url.pathname === '/api/history' && request.method === 'GET') {
      const history = (await env.DARTS_KV?.get(HISTORY_KEY, 'json')) || [];
      return jsonResponse({ ok: true, history: Array.isArray(history) ? history : [] }, 200);
    }

    if (url.pathname === '/api/history' && request.method === 'POST') {
      try {
        const entry = await request.json();
        if (!entry || !Array.isArray(entry.players)) {
          return jsonResponse({ ok: false, error: 'Invalid history entry' }, 400);
        }
        const existing = (await env.DARTS_KV?.get(HISTORY_KEY, 'json')) || [];
        const list = Array.isArray(existing) ? existing : [];
        const id = entry.id || ('mh_' + Date.now());
        if (!list.some((x) => x.id === id)) {
          list.unshift({ ...entry, id, date: entry.date || new Date().toISOString() });
        }
        const trimmed = list.slice(0, 120);
        await env.DARTS_KV?.put(HISTORY_KEY, JSON.stringify(trimmed));
        return jsonResponse({ ok: true, history: trimmed }, 200);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 400);
      }
    }

    // 4. Alexa Outdoor Lights Webhook Proxy (avoids browser CORS issues!)
    if (url.pathname === '/api/alexa-trigger' && request.method === 'POST') {
      try {
        const { webhookUrl } = await request.json();
        if (!webhookUrl || !/^https:\/\//i.test(webhookUrl)) {
          return jsonResponse({ ok: false, error: 'HTTPS webhook URL required' }, 400);
        }
        const upstream = await fetch(webhookUrl, { method: 'GET' });
        return jsonResponse({ ok: upstream.ok, status: upstream.status }, 200);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 502);
      }
    }

    // Serve static frontend files from /public (prevent stale cached index.html on TV/iPad/Phone)
    if (env.ASSETS) {
      const resp = await env.ASSETS.fetch(request);
      const ct = resp.headers.get('content-type') || '';
      if (ct.includes('text/html')) {
        const headers = new Headers(resp.headers);
        headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers });
      }
      return resp;
    }
    return new Response('Agent Cricket Darts Worker Ready', { status: 200, headers: NO_CACHE_CORS });
  },
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...NO_CACHE_CORS, ...extraHeaders },
  });
}
