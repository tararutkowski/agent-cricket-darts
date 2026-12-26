/**
 * Agent Cricket Darts — Cloudflare Worker API & Static Assets Host
 *
 * Endpoints:
 *  POST /api/hit            <- ESP32 posts real dart hits { value, mult } or { action: "next" | "undo" }
 *  GET  /api/poll?since=N   <- TV & Phone clients poll recent live ESP32 hits
 *  GET  /api/records        <- Fetch persistent All-Time Hall of Fame records from KV
 *  POST /api/records        <- Save completed match record to KV
 *  POST /api/alexa-trigger  <- Server-side proxy for Alexa Routine webhooks (Voice Monkey / IFTTT)
 */

const LIVE_QUEUE_KEY = 'live_events_v1';
const LIVE_STATE_KEY = 'live_state_v1';
const RECORDS_KEY = 'all_time_records_v1';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Board-Secret',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: cors });
    }

    // 1. ESP32 or Phone Remote -> Worker: push a live dart hit or remote command
    if (url.pathname === '/api/hit' && request.method === 'POST') {
      try {
        const body = await request.json();
        const queue = (await env.DARTS_KV?.get(LIVE_QUEUE_KEY, 'json')) || { seq: 0, events: [] };
        queue.seq += 1;
        const event = {
          seq: queue.seq,
          ts: Date.now(),
          clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
          value: typeof body.value === 'number' ? body.value : undefined,
          mult: typeof body.mult === 'number' ? body.mult : undefined,
          action: typeof body.action === 'string' ? body.action : undefined,
          payload: body.payload !== undefined ? body.payload : undefined,
        };
        queue.events = [...queue.events.slice(-39), event];
        await env.DARTS_KV?.put(LIVE_QUEUE_KEY, JSON.stringify(queue), { expirationTtl: 7200 });
        return jsonResponse({ ok: true, seq: queue.seq }, 200, cors);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 400, cors);
      }
    }

    // 2. TV & Phone clients -> Worker: poll latest live ESP32 + Remote events
    if (url.pathname === '/api/poll' && request.method === 'GET') {
      const since = Number(url.searchParams.get('since') || '0');
      const queue = (await env.DARTS_KV?.get(LIVE_QUEUE_KEY, 'json')) || { seq: 0, events: [] };
      const fresh = queue.events.filter((e) => e.seq > since);
      return jsonResponse({ seq: queue.seq, events: fresh }, 200, cors);
    }

    // 2b. Shared Match Snapshot so newly opened Phone Remote or refreshed TV starts in sync
    if (url.pathname === '/api/state' && request.method === 'GET') {
      const state = (await env.DARTS_KV?.get(LIVE_STATE_KEY, 'json')) || null;
      return jsonResponse({ ok: true, state }, 200, cors);
    }

    if (url.pathname === '/api/state' && request.method === 'POST') {
      try {
        const state = await request.json();
        await env.DARTS_KV?.put(LIVE_STATE_KEY, JSON.stringify({ ...state, updatedAt: Date.now() }), { expirationTtl: 43200 });
        return jsonResponse({ ok: true }, 200, cors);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 400, cors);
      }
    }

    // 3. Persistent All-Time Records in Cloudflare KV
    if (url.pathname === '/api/records' && request.method === 'GET') {
      const records = (await env.DARTS_KV?.get(RECORDS_KEY, 'json')) || {};
      return jsonResponse({ ok: true, records }, 200, cors);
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
        return jsonResponse({ ok: true, top3: records[entry.gameId].slice(0, 3) }, 200, cors);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 400, cors);
      }
    }

    // 4. Alexa Outdoor Lights Webhook Proxy (avoids browser CORS issues!)
    if (url.pathname === '/api/alexa-trigger' && request.method === 'POST') {
      try {
        const { webhookUrl } = await request.json();
        if (!webhookUrl || !/^https:\/\//i.test(webhookUrl)) {
          return jsonResponse({ ok: false, error: 'HTTPS webhook URL required' }, 400, cors);
        }
        const upstream = await fetch(webhookUrl, { method: 'GET' });
        return jsonResponse({ ok: upstream.ok, status: upstream.status }, 200, cors);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 502, cors);
      }
    }

    // Serve static frontend files from /public
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Agent Cricket Darts Worker Ready', { status: 200, headers: cors });
  },
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}
