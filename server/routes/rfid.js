import { Router } from 'express';

import { query } from '../db/pool.js';
import { normalizeCardNumber } from '../../shared/rfid.js';

const router = Router();

/**
 * The RFID bridge.
 *
 * The ESP32 + RC522 reader has two ways of reaching the site:
 *
 *   - the desktop game reads the card over USB serial;
 *   - this route lets the reader post the card over Wi-Fi instead, so the
 *     website can receive a scan even while the game owns the serial port.
 *
 * A scan is handled twice, on purpose:
 *
 *   1. It is written to the database. The page polls GET /api/rfid/latest,
 *      so a scan is still delivered when the reader and the browser reach
 *      different server instances. That is the normal case on the deployed
 *      site, where every request may run in its own process.
 *   2. It is forwarded at once to browsers holding GET /api/rfid/stream open.
 *      That is instant when both are served by the same process (local dev).
 */

// Connected browsers waiting for a scan (same-process fast path).
const clients = new Set();

// Optional shared secret. Set RFID_BRIDGE_TOKEN in server/.env and in the
// ESP32 sketch to stop anybody on the network from posting fake scans.
const BRIDGE_TOKEN = process.env.RFID_BRIDGE_TOKEN || '';

// A comment every 25 seconds keeps proxies and browsers from closing an idle
// event stream.
const HEARTBEAT_MS = 25_000;

// A scan is only useful for a short time. Older rows are removed so the
// table never grows without bound.
const KEEP_SCANS_MINUTES = 15;

function checkToken(req, res) {
  if (!BRIDGE_TOKEN) return true;
  const given = req.get('x-bridge-token') || '';
  if (given !== BRIDGE_TOKEN) {
    res.status(401).json({ ok: false, error: 'Bad bridge token.' });
    return false;
  }
  return true;
}

/** Sends an event to every browser listening on this process. */
function broadcast(event, payload) {
  const text = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients) {
    try {
      client.res.write(text);
    } catch {
      clients.delete(client);
    }
  }
}

/**
 * GET /api/rfid/stream
 * The browser keeps this open to receive scanned cards as Server-Sent Events.
 */
router.get('/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const client = { res };

  const heartbeat = setInterval(() => {
    try {
      res.write(': keep-alive\n\n');
    } catch {
      clearInterval(heartbeat);
      clients.delete(client);
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  clients.add(client);

  // Tell the browser the stream is ready.
  res.write(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`);

  const close = () => {
    clearInterval(heartbeat);
    clients.delete(client);
  };

  req.on('close', close);
  req.on('aborted', close);
  res.on('close', close);
});

/**
 * POST /api/rfid/scan
 * The ESP32 (or another bridge) posts a scanned UID here.
 */
router.post('/scan', async (req, res) => {
  if (!checkToken(req, res)) return;

  const raw =
    typeof req.body?.uid === 'string'
      ? req.body.uid
      : typeof req.body?.card === 'string'
        ? req.body.card
        : '';
  const card = normalizeCardNumber(raw);

  if (!card) {
    return res.status(400).json({ ok: false, error: 'That is not a card number.' });
  }

  const source =
    typeof req.body?.source === 'string' ? req.body.source.trim().slice(0, 32) : null;
  const payload = { uid: card, at: new Date().toISOString() };

  // Same-process browsers get the card without waiting for a poll.
  broadcast('scan', payload);

  try {
    const { rows } = await query(
      `INSERT INTO rfid_bridge_scans (uid, source)
       VALUES ($1, $2)
       RETURNING id, created_at`,
      [card, source],
    );

    // Housekeeping, now and then, so the table stays small.
    if (Math.random() < 0.05) {
      query(
        `DELETE FROM rfid_bridge_scans
          WHERE created_at < NOW() - ($1 || ' minutes')::interval`,
        [String(KEEP_SCANS_MINUTES)],
      ).catch(() => {});
    }

    return res.json({
      ok: true,
      uid: card,
      id: Number(rows[0].id),
      stored: true,
      listeners: clients.size,
    });
  } catch (err) {
    console.error('Could not store the scanned card:', err?.message ?? err);
    // The card still went to the browsers of this process, so the scan is
    // not a total failure. Say so instead of making the reader retry.
    return res.json({ ok: true, uid: card, stored: false, listeners: clients.size });
  }
});

/**
 * GET /api/rfid/latest
 *
 * Lets the page pick up scans without a long-lived stream. Pass `since` with
 * the last id that was seen; only newer scans are returned. Without `since`
 * the newest scan is returned so the page can start from "now".
 *
 * This is what makes the reader work on the deployed site, where the POST and
 * the browser may be handled by two different server instances.
 */
router.get('/latest', async (req, res) => {
  const rawSince = Number.parseInt(String(req.query.since ?? ''), 10);
  const since = Number.isFinite(rawSince) && rawSince >= 0 ? rawSince : null;

  try {
    if (since === null) {
      const { rows } = await query(
        `SELECT id, uid, created_at
           FROM rfid_bridge_scans
          ORDER BY id DESC
          LIMIT 1`,
      );
      return res.json({
        ok: true,
        scans: rows.map((row) => ({
          id: Number(row.id),
          uid: row.uid,
          at: row.created_at,
        })),
        latestId: rows.length ? Number(rows[0].id) : 0,
      });
    }

    const { rows } = await query(
      `SELECT id, uid, created_at
         FROM rfid_bridge_scans
        WHERE id > $1
        ORDER BY id ASC
        LIMIT 20`,
      [since],
    );

    return res.json({
      ok: true,
      scans: rows.map((row) => ({
        id: Number(row.id),
        uid: row.uid,
        at: row.created_at,
      })),
      latestId: rows.length ? Number(rows[rows.length - 1].id) : since,
    });
  } catch (err) {
    console.error('Could not read the scanned cards:', err?.message ?? err);
    return res.status(503).json({ ok: false, error: 'The scans could not be read.' });
  }
});

/**
 * POST /api/rfid/release
 * The desktop game asks the open browser tabs to let go of the serial port
 * when it wants to use the controller itself. A serial port can only belong
 * to one program at a time.
 */
router.post('/release', (req, res) => {
  if (!checkToken(req, res)) return;

  broadcast('release', { ok: true });
  res.json({ ok: true, listeners: clients.size });
});

export default router;
