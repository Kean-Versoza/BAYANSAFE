import { Router } from 'express';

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
 * A browser keeps `GET /api/rfid/stream` open (Server-Sent Events) and the
 * reader posts the UID to `POST /api/rfid/scan`. Every open browser then gets
 * a `scan` event.
 */

// Connected browsers waiting for a scan.
const clients = new Set();

// Optional shared secret. Set RFID_BRIDGE_TOKEN in server/.env and in the
// ESP32 sketch to stop anybody on the network from posting fake scans.
const BRIDGE_TOKEN = process.env.RFID_BRIDGE_TOKEN || '';

// A comment every 25 seconds keeps proxies and browsers from closing an idle
// event stream.
const HEARTBEAT_MS = 25_000;

function checkToken(req, res) {
  if (!BRIDGE_TOKEN) return true;
  const given = req.get('x-bridge-token') || '';
  if (given !== BRIDGE_TOKEN) {
    res.status(401).json({ ok: false, error: 'Bad bridge token.' });
    return false;
  }
  return true;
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
 * The ESP32 (or another bridge) posts a scanned UID here. It is forwarded to
 * every browser listening on /api/rfid/stream.
 */
router.post('/scan', (req, res) => {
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

  const payload = JSON.stringify({ uid: card, at: new Date().toISOString() });
  for (const client of clients) {
    try {
      client.res.write(`event: scan\ndata: ${payload}\n\n`);
    } catch {
      clients.delete(client);
    }
  }

  res.json({ ok: true, uid: card, listeners: clients.size });
});

/**
 * POST /api/rfid/release
 * The desktop game asks the open browser tabs to let go of the serial port
 * when it wants to use the controller itself. A serial port can only belong
 * to one program at a time.
 */
router.post('/release', (req, res) => {
  if (!checkToken(req, res)) return;

  const payload = JSON.stringify({ ok: true });
  for (const client of clients) {
    try {
      client.res.write(`event: release\ndata: ${payload}\n\n`);
    } catch {
      clients.delete(client);
    }
  }

  res.json({ ok: true, listeners: clients.size });
});

export default router;
