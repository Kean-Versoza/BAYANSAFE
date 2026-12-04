import { useCallback, useEffect, useRef, useState } from 'react';

import { normalizeCardNumber, extractCardNumber } from '@shared/rfid.js';

/* ------------------------------------------------------------------
   The RFID reader
   ------------------------------------------------------------------

   Two kinds of reader are supported, and both of them are common:

   1. A reader that works like a keyboard. It is plugged in with USB and the
      computer sees a keyboard, so the reader simply types the card number
      and presses Enter. This one needs nothing at all: it works in every
      browser, on every computer.

   2. A reader that shows up as a serial port (the little USB ones that say
      "USB Serial" on the sticker). The browser has to be allowed to open
      that port, which only Chrome and Edge can do. The "Connect a reader"
      button asks the browser for it.

   When the reader is not there, the number can still be typed by hand.
   ------------------------------------------------------------------ */

/* A reader types very fast. Anything slower than this is a person typing,
   so those keys are left alone. */
const FAST_TYPING_MS = 70;

/* The shortest thing that can be a card number. */
const MIN_CARD_LENGTH = 4;

/* How long a serial reader may stay quiet before its line is taken as done. */
const SERIAL_IDLE_MS = 160;

/* A reader repeats a card while it stays on the antenna. The same card is
   ignored for a moment so it is not linked or submitted again and again. */
const CARD_REPEAT_MS = 1200;

/**
 * Watches for a card being read.
 *
 * onScan is called with the card number every time a card is read.
 */
export function useRfidReader({ enabled = true, onScan } = {}) {
  const [uid, setUid] = useState('');
  const [source, setSource] = useState(null);
  const [message, setMessage] = useState('');
  const [canSerial, setCanSerial] = useState(false);
  // Bumped every time a card is read, so the same card twice still counts
  const [scans, setScans] = useState(0);
  // The state of the serial reader
  const [serialOn, setSerialOn] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [failed, setFailed] = useState(false);
  // True while the server-side scan stream is connected
  const [streamOn, setStreamOn] = useState(false);

  // The keys that were typed since the last card, and when they came
  const bufferRef = useRef({ text: '', at: 0 });
  // The way to let go of the serial port
  const releaseRef = useRef(null);
  // The serial port that is open now, and a guard against two open attempts
  const activePortRef = useRef(null);
  const openingRef = useRef(false);
  // The last card that was read, so repeats are ignored
  const lastReportRef = useRef({ uid: '', at: 0 });
  // The call that is made when a card is read
  const onScanRef = useRef(onScan);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    setCanSerial(typeof navigator !== 'undefined' && 'serial' in navigator);
  }, []);

  /** A card was read. */
  const report = useCallback((card, from) => {
    const clean = normalizeCardNumber(card);
    if (clean.length < MIN_CARD_LENGTH) return false;

    // The reader repeats the same card while it stays on the antenna.
    const now = Date.now();
    const last = lastReportRef.current;
    if (last.uid === clean && now - last.at < CARD_REPEAT_MS) return false;
    lastReportRef.current = { uid: clean, at: now };

    setUid(clean);
    setSource(from);
    setScans((count) => count + 1);
    setFailed(false);
    onScanRef.current?.(clean);
    return true;
  }, []);

  /* ------------------------------------------------------------------
     The reader that works like a keyboard
     ------------------------------------------------------------------ */
  useEffect(() => {
    if (!enabled) return undefined;

    const onKeyDown = (event) => {
      // A shortcut is not a card
      if (event.ctrlKey || event.altKey || event.metaKey) return;

      const target = event.target;

      // The keys of the other fields are left alone, so a name is never
      // mistaken for a card. The card field itself is watched, because a
      // number that is typed there by hand should be tidied up as well.
      if (target && (target.isContentEditable || target.tagName === 'TEXTAREA')) return;
      if (
        target &&
        target.tagName === 'INPUT' &&
        target.type !== 'button' &&
        target.type !== 'submit' &&
        !target.dataset?.rfidInput
      ) {
        return;
      }

      const buffer = bufferRef.current;
      const now = Date.now();

      if (event.key === 'Enter') {
        const typed = buffer.text;
        buffer.text = '';
        if (typed.length >= MIN_CARD_LENGTH) {
          // The scan must not send the form
          event.preventDefault();
          if (report(typed, 'keyboard')) setMessage('Card read.');
        }
        return;
      }

      // Only the keys that print something
      if (event.key.length !== 1) return;

      // A slow typist is a person, not a reader
      if (now - buffer.at > FAST_TYPING_MS) buffer.text = '';
      buffer.at = now;
      buffer.text += event.key;
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [enabled, report]);

  /* ------------------------------------------------------------------
     The reader that posts the card to the server over Wi-Fi
     ------------------------------------------------------------------ */
  useEffect(() => {
    if (!enabled) return undefined;
    if (typeof window === 'undefined' || typeof window.EventSource !== 'function') {
      return undefined;
    }

    // The Vite proxy and the API both serve this same-origin path.
    const source = new EventSource('/api/rfid/stream');

    source.addEventListener('ready', () => {
      setStreamOn(true);
    });

    source.addEventListener('scan', (event) => {
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }

      if (report(payload?.uid ?? payload?.card ?? '', 'wifi')) {
        setMessage('Card read.');
      }
    });

    source.onerror = () => {
      // EventSource reconnects on its own; just say it is not ready yet.
      setStreamOn(false);
    };

    return () => {
      source.close();
      setStreamOn(false);
    };
  }, [enabled, report]);

  /* ------------------------------------------------------------------
     The reader that is plugged in as a serial port
     ------------------------------------------------------------------ */

  /**
   * Opens a serial port that the browser already knows about and starts
   * reading cards from it. The same code is used by the "Connect a reader"
   * button and by automatic reconnect, so both behave the same way.
   */
  const openSerialPort = useCallback(async (port, { automatic = false } = {}) => {
    if (!port || activePortRef.current || openingRef.current) return false;

    openingRef.current = true;
    setConnecting(true);
    setFailed(false);
    setMessage(automatic ? 'Looking for the reader...' : 'Waiting for the reader...');

    try {
      // The ESP32 bridge prints its card lines at 115200 baud. Other serial
      // readers that use 9600 can still type the number by hand.
      await port.open({ baudRate: 115200 });
    } catch (err) {
      openingRef.current = false;
      setConnecting(false);

      const busy =
        err?.name === 'InvalidStateError' ||
        /in use|access denied|failed to open|cannot open/i.test(err?.message ?? '');

      if (automatic && busy) {
        // The desktop game or the Arduino serial monitor may own the port.
        // The page can still receive scans that the game forwards.
        setMessage('The reader is open in another program. The page is still listening for cards from the game.');
      } else if (automatic) {
        // A remembered port can be gone while its device is unplugged. That is
        // not a problem: the auto-connect loop tries again when it is back.
        setMessage('Waiting for the reader to be plugged in.');
      } else {
        setFailed(true);
        setMessage(
          err?.name === 'NotFoundError'
            ? 'No reader was chosen.'
            : 'The reader could not be opened. Check that it is plugged in, and close any other program using it.',
        );
      }
      return false;
    }

    openingRef.current = false;
    activePortRef.current = port;

    const decoder = new TextDecoder();
    let leftover = '';
    let idleTimer = null;
    let stopped = false;

    /** Takes the card number out of one line the reader sent. */
    const readLine = (line) => {
      const card = extractCardNumber(line);
      if (!card) return;
      report(card, 'serial');
      setMessage('Card read.');
    };

    const readLoop = async () => {
      const reader = port.readable.getReader();

      releaseRef.current = () => {
        stopped = true;
        if (idleTimer) clearTimeout(idleTimer);
        if (activePortRef.current === port) activePortRef.current = null;
        reader.cancel().catch(() => {});
        port.close().catch(() => {});
      };

      try {
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;

          leftover += decoder.decode(value, { stream: true });

          // The reader ends its lines with a newline
          const lines = leftover.split(/[\r\n]+/);
          leftover = lines.pop() ?? '';
          lines.forEach(readLine);

          // Some readers do not use a newline, so a line that stays quiet
          // for a moment is taken as finished
          if (idleTimer) clearTimeout(idleTimer);
          if (leftover) {
            idleTimer = setTimeout(() => {
              const line = leftover;
              leftover = '';
              readLine(line);
            }, SERIAL_IDLE_MS);
          }
        }
      } catch {
        if (!stopped) {
          activePortRef.current = null;
          setSerialOn(false);
          setFailed(true);
          setMessage('The reader stopped working. Plug it in again.');
        }
      }
    };

    setConnecting(false);
    setSerialOn(true);
    setMessage('Reader connected. Scan a card.');
    readLoop();
    return true;
  }, [report]);

  const connectSerial = useCallback(async () => {
    if (!('serial' in navigator)) {
      setFailed(true);
      setMessage('This browser cannot open a serial port. Use Chrome or Edge, or a reader that works like a keyboard.');
      return;
    }

    if (activePortRef.current || openingRef.current) return;

    setConnecting(true);
    setFailed(false);
    setMessage('Waiting for the reader...');

    let port;
    try {
      port = await navigator.serial.requestPort();
    } catch (err) {
      setConnecting(false);
      setFailed(true);
      setMessage(
        err?.name === 'NotFoundError'
          ? 'No reader was chosen.'
          : 'The reader could not be opened. Check that it is plugged in.',
      );
      return;
    }

    await openSerialPort(port);
  }, [openSerialPort]);

  /* A reader that was allowed once is remembered by the browser. Open it
     again as soon as the page appears or it is plugged back in, without
     asking the player to press a button every time. */
  useEffect(() => {
    if (!enabled) return undefined;
    if (typeof navigator === 'undefined' || !('serial' in navigator)) return undefined;

    let cancelled = false;

    const readerLike = (port) => {
      const vendor = port.getInfo?.()?.usbVendorId;
      // CH340, CP210x, FTDI and Espressif boards
      return vendor === 0x1a86 || vendor === 0x10c4 || vendor === 0x0403 || vendor === 0x303a;
    };

    const autoConnect = async () => {
      if (cancelled || activePortRef.current || openingRef.current) return;

      let ports = [];
      try {
        ports = await navigator.serial.getPorts();
      } catch {
        return;
      }
      if (!ports.length) return;

      // A known reader is tried first, then any other port the player has
      // allowed this site to use.
      const candidates = [
        ...ports.filter(readerLike),
        ...ports.filter((port) => !readerLike(port)),
      ];

      for (const port of candidates) {
        if (cancelled || activePortRef.current) return;
        const opened = await openSerialPort(port, { automatic: true });
        if (opened) return;
      }
    };

    autoConnect();

    const onConnect = (event) => {
      if (event?.target) {
        openSerialPort(event.target, { automatic: true });
      } else {
        autoConnect();
      }
    };

    const onDisconnect = (event) => {
      if (event?.target && event.target !== activePortRef.current) return;
      releaseRef.current?.();
      releaseRef.current = null;
      activePortRef.current = null;
      setSerialOn(false);
      setFailed(false);
      setMessage('Reader unplugged. Plug it back in to reconnect.');
    };

    // The reader may have been busy when the page opened (the desktop game
    // had it, for example). Try again when the player comes back to the tab,
    // which is what happens after the other program is closed.
    const onVisible = () => {
      if (document.visibilityState === 'visible') autoConnect();
    };

    navigator.serial.addEventListener('connect', onConnect);
    navigator.serial.addEventListener('disconnect', onDisconnect);
    window.addEventListener('focus', autoConnect);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      navigator.serial.removeEventListener('connect', onConnect);
      navigator.serial.removeEventListener('disconnect', onDisconnect);
      window.removeEventListener('focus', autoConnect);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, openSerialPort]);

  /** Lets go of the reader. */
  const disconnect = useCallback(() => {
    releaseRef.current?.();
    releaseRef.current = null;
    setSerialOn(false);
    setFailed(false);
    setMessage('Reader disconnected. You can still type the number.');
  }, []);

  /** Forgets the card that was read. */
  const clear = useCallback(() => {
    setUid('');
    setSource(null);
  }, []);

  // Let go of the reader when the form goes away
  useEffect(() => () => releaseRef.current?.(), []);

  // What the little sign next to the field says
  const status = failed
    ? 'error'
    : connecting
      ? 'connecting'
      : serialOn
        ? 'connected'
        : enabled
          ? 'listening'
          : 'idle';

  return {
    uid,
    scans,
    source,
    status,
    message,
    canSerial,
    connected: serialOn,
    streamOn,
    connectSerial,
    disconnect,
    clear,
  };
}

export default useRfidReader;
