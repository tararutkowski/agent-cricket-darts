/**
 * Agent Cricket Darts — Cloudflare Worker API, Durable Object Room & Static Assets Host
 *
 * Uses a single-instance SQLite-backed Durable Object (DartsRoom) for 100% strongly-consistent,
 * zero-lag live sync between Phone Remotes, ESP32 dartboard, and the TV scoreboard.
 *
 * Endpoints:
 *  POST /api/hit            <- ESP32 or Phone Remote posts dart hits / actions (strongly ordered seq)
 *  GET  /api/poll?since=N   <- TV & Phone clients poll fresh events + authoritative stateVersion
 *  GET  /api/state          <- Fetch latest authoritative live match snapshot
 *  POST /api/state          <- Save authoritative live match snapshot (with monotonic stateVersion)
 *  GET  /api/records        <- Fetch persistent All-Time Hall of Fame records from KV
 *  POST /api/records        <- Save completed match record to KV
 *  POST /api/alexa-trigger  <- Server-side proxy for Alexa Routine webhooks (Voice Monkey / IFTTT)
 */

const RECORDS_KEY = 'all_time_records_v1';

const NO_CACHE_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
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
    this.stateVersion = 0;
    this.liveState = null;
  }

  async ensureLoaded() {
    if (this.loaded) return;
    const saved = await this.ctx.storage.get(['seq', 'events', 'stateVersion', 'liveState']);
    this.seq = Number(saved.get('seq') || 0);
    this.events = Array.isArray(saved.get('events')) ? saved.get('events') : [];
    this.stateVersion = Number(saved.get('stateVersion') || 0);
    this.liveState = saved.get('liveState') || null;
    this.loaded = true;
  }

  async fetch(request) {
    await this.ensureLoaded();
    const url = new URL(request.url);

    if (url.pathname === '/api/hit' && request.method === 'POST') {
      try {
        const body = await request.json();
        this.seq += 1;
        const event = {
          seq: this.seq,
          ts: Date.now(),
          clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
          value: typeof body.value === 'number' ? body.value : undefined,
          mult: typeof body.mult === 'number' ? body.mult : undefined,
          action: typeof body.action === 'string' ? body.action : undefined,
          payload: body.payload !== undefined ? body.payload : undefined,
        };
        this.events = [...this.events.slice(-79), event];

        // If the client also bundled an authoritative state snapshot (e.g., on New Game / Restart),
        // atomically persist it alongside the event so every poller sees it immediately.
        if (body.stateSnapshot && typeof body.stateSnapshot === 'object') {
          this.stateVersion += 1;
          this.liveState = {
            ...body.stateSnapshot,
            stateVersion: this.stateVersion,
            updatedAt: Date.now(),
            clientId: event.clientId,
          };
          await this.ctx.storage.put({
            seq: this.seq,
            events: this.events,
            stateVersion: this.stateVersion,
            liveState: this.liveState,
          });
        } else {
          await this.ctx.storage.put({
            seq: this.seq,
            events: this.events,
          });
        }

        return jsonResponse({ ok: true, seq: this.seq, stateVersion: this.stateVersion }, 200);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 400);
      }
    }

    if (url.pathname === '/api/poll' && request.method === 'GET') {
      const since = Number(url.searchParams.get('since') || '0');
      const fresh = this.events.filter((e) => e.seq > since);
      return jsonResponse({
        seq: this.seq,
        stateVersion: this.stateVersion,
        events: fresh,
      }, 200);
    }

    if (url.pathname === '/api/state' && request.method === 'GET') {
      return jsonResponse({
        ok: true,
        stateVersion: this.stateVersion,
        state: this.liveState,
      }, 200);
    }

    if (url.pathname === '/api/state' && request.method === 'POST') {
      try {
        const state = await request.json();
        this.stateVersion += 1;
        this.liveState = {
          ...state,
          stateVersion: this.stateVersion,
          updatedAt: Date.now(),
        };
        await this.ctx.storage.put({
          stateVersion: this.stateVersion,
          liveState: this.liveState,
        });
        return jsonResponse({ ok: true, stateVersion: this.stateVersion }, 200);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 400);
      }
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

    // 1 & 2. Strongly-consistent live room endpoints via Durable Object
    if (
      url.pathname === '/api/hit' ||
      url.pathname === '/api/poll' ||
      url.pathname === '/api/state'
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

    // Serve static frontend files from /public (prevent stale cached index.html on TV/Phone)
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
