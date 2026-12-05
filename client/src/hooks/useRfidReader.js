import { useCallback, useEffect, useRef, useState } from 'react';

import { normalizeCardNumber } from '@shared/rfid.js';

/* ------------------------------------------------------------------
   The RFID reader
   ------------------------------------------------------------------

   Three kinds of reader are supported:

   1. THE WI-FI READER (the ESP32). The ESP32 posts each card to the server,
      and the server pushes it to this page over /api/rfid/stream. This needs
      nothing from the browser: no button, no COM port, no Chrome-only API.
      It works as soon as the page is open, and it cannot clash with the game
      or any other program that has the COM port.

   2. A reader that works like a keyboard. It types the card number and
      presses Enter. Works in every browser.

   3. A reader that shows up as a serial port. Only Chrome and Edge can open
      it, and only ONE program can hold a COM port at a time. The "Connect a
      reader" button asks the browser for it. Opening it automatically is OFF
      by default (see autoSerial) because it would take the port away from the
      desktop game that uses the ESP32 as its controller.

   When no reader is there, the number can still be typed by hand.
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

/* The ESP32 prints a lot more than cards on its serial line: "JOY,..." input
   lines, "Joystick centre: X=2048", "POST http://...:3001/... -> 200", Wi-Fi
   logs. Only these two shapes are real cards, everything else is ignored.
     "Card detected: 04A1B2C3"
     a line that is nothing but a card number (at least 8 characters) */
const CARD_LINE_RE = /^card detected:\s*(.+)$/i;
const BARE_CARD_RE = /^(?:0x)?[0-9a-f][0-9a-f :-]{7,}$/i;

/**
 * Watches for a card being read.
 *
 * onScan      is called with the card number every time a card is read.
 * autoSerial  when true, a serial reader the browser already knows is opened
 *             automatically (and re-opened when plugged in). Leave it false
 *             if the desktop game uses the same ESP32 on the same COM port.
 */
export function useRfidReader({ enabled = true, onScan, autoSerial = false } = {}) {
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
  // The phone's own NFC reader (Web NFC, Chrome on Android)
  const [canNfc, setCanNfc] = useState(false);
  const [nfcOn, setNfcOn] = useState(false);
  const nfcRef = useRef(null);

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

  useEffect(() => {
    // Web NFC is available in Chrome for Android when the page is served
    // over HTTPS (or localhost). iPhones do not offer it in the browser.
    setCanNfc(typeof window !== 'undefined' && 'NDEFReader' in window);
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
     The reader that posts the card to the server over Wi-Fi (the ESP32)
     ------------------------------------------------------------------ */
  useEffect(() => {
    if (!enabled) return undefined;
    if (typeof window === 'undefined' || typeof window.EventSource !== 'function') {
      return undefined;
    }

    // The Vite proxy and the API both serve this same-origin path.
    const stream = new EventSource('/api/rfid/stream');

    stream.addEventListener('ready', () => {
      setStreamOn(true);
      setMessage((current) => current || 'Ready. Tap your card on the reader.');
    });

    stream.addEventListener('scan', (event) => {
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

    stream.onerror = () => {
      // EventSource reconnects on its own; just say it is not ready yet.
      setStreamOn(false);
    };

    return () => {
      stream.close();
      setStreamOn(false);
    };
  }, [enabled, report]);

  /* ------------------------------------------------------------------
     The same Wi-Fi reader, picked up by polling
     ------------------------------------------------------------------ */

  /* A long-lived stream only reaches the browsers held by the server process
     that is running it. On the deployed site a scan posted by the reader may
     be handled by a different process, and then the stream never sees it.
     The scan is also written to the database, so a short poll catches those
     cards as well. When both paths deliver the same card, report() ignores
     the repeat. */
  useEffect(() => {
    if (!enabled) return undefined;
    if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
      return undefined;
    }

    let stopped = false;
    let timer = null;
    // The last scan id that was handled. null means "not started yet": the
    // first reply is used only as the starting point, so an old card is not
    // linked to the account just because the page was opened.
    let since = null;
    let failures = 0;

    const poll = async () => {
      if (stopped) return;

      try {
        const url = since === null ? '/api/rfid/latest' : `/api/rfid/latest?since=${since}`;
        const response = await fetch(url, {
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const data = await response.json();
        const scans = Array.isArray(data?.scans) ? data.scans : [];

        if (since === null) {
          // Remember where the table is now; do not replay older cards.
          since = Number(data?.latestId) || 0;
        } else {
          for (const scan of scans) {
            const id = Number(scan?.id) || 0;
            if (id <= since) continue;
            since = id;
            if (report(scan?.uid ?? scan?.card ?? '', 'wifi')) {
              setMessage('Card read.');
            }
          }
          const latestId = Number(data?.latestId);
          if (Number.isFinite(latestId) && latestId > since) since = latestId;
        }

        failures = 0;
        setStreamOn(true);
      } catch {
        failures += 1;
        if (failures >= 2) setStreamOn(false);
      }

      if (!stopped) {
        // Poll quickly while it works; slow down when the server is down so
        // a closed laptop does not keep hammering the API.
        timer = setTimeout(poll, failures > 3 ? 6000 : 2000);
      }
    };

    // A short delay lets the page settle before the first request.
    timer = setTimeout(poll, 1200);

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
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
      console.warn('[rfid] port.open failed:', err);
      openingRef.current = false;
      setConnecting(false);

      const busy =
        err?.name === 'InvalidStateError' ||
        /in use|access denied|failed to open|cannot open/i.test(err?.message ?? '');

      if (automatic && busy) {
        // The desktop game or the Arduino serial monitor may own the port.
        // The page can still receive scans that the ESP32 sends over Wi-Fi.
        setMessage('The reader is open in another program. The page is still listening for cards over Wi-Fi.');
      } else if (automatic) {
        // A remembered port can be gone while its device is unplugged. That is
        // not a problem: the auto-connect loop tries again when it is back.
        setMessage('Waiting for the reader to be plugged in.');
      } else {
        setFailed(true);
        setMessage(
          'The reader could not be opened. Check that it is plugged in, and close any other program using it (the game, the Arduino Serial Monitor).',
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
    const readLine = (raw) => {
      const line = raw.trim();
      if (!line) return;

      const labelled = line.match(CARD_LINE_RE);
      const candidate = labelled ? labelled[1] : BARE_CARD_RE.test(line) ? line : '';
      if (!candidate) return; // Wi-Fi log, "JOY,..." line, etc.

      if (report(candidate, 'serial')) setMessage('Card read.');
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
      // Show the REAL reason instead of a generic message. It is also in the
      // browser console (F12) as "[rfid] requestPort failed".
      console.warn('[rfid] requestPort failed:', err);
      setConnecting(false);
      setFailed(true);

      if (err?.name === 'NotFoundError') {
        setMessage('No reader was chosen.');
      } else if (err?.name === 'SecurityError' || err?.name === 'NotAllowedError') {
        setMessage(
          `The browser blocked access to serial ports (${err.name}). Use Chrome or Edge on localhost or https, and check the permission icon next to the address bar.`,
        );
      } else {
        setMessage(`The reader could not be opened (${err?.name || 'error'}: ${err?.message || 'unknown'}).`);
      }
      return;
    }

    await openSerialPort(port);
  }, [openSerialPort]);

  /* A reader that was allowed once is remembered by the browser. When
     autoSerial is on, open it again as soon as the page appears or it is
     plugged back in, without asking the player to press a button.
     The unplug listener always runs so a reader connected by the button is
     cleaned up properly. */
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
      if (!autoSerial) return;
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
      if (!autoSerial) return;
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
  }, [enabled, autoSerial, openSerialPort]);

  /* ------------------------------------------------------------------
     The phone's own NFC reader (Chrome on Android)
     ------------------------------------------------------------------ */

  /**
   * Starts reading NFC tags with the phone. The card UID is the tag's serial
   * number, which is the same kind of value the ESP32 reader sends.
   */
  const startNfc = useCallback(async () => {
    if (typeof window === 'undefined' || !('NDEFReader' in window)) {
      setFailed(true);
      setMessage(
        'This phone cannot scan NFC in the browser. Use Chrome on Android, or type the card number.',
      );
      return;
    }

    if (nfcRef.current) return;

    setFailed(false);
    setMessage('Hold the phone over the card...');

    try {
      const controller = new AbortController();
      const reader = new window.NDEFReader();
      nfcRef.current = { reader, controller };

      await reader.scan({ signal: controller.signal });

      reader.addEventListener('reading', (event) => {
        // The serial number is the tag UID (04:a1:b2:...). If the tag holds
        // an NDEF text or URL record, that is used as a fallback.
        let card = event?.serialNumber || '';

        if (!card && event?.message?.records) {
          for (const record of event.message.records) {
            try {
              if (record.recordType === 'text') {
                card = new TextDecoder(record.encoding || 'utf-8').decode(record.data);
              } else if (record.recordType === 'url') {
                const url = new TextDecoder().decode(record.data);
                card = url.split(/[/=]/).filter(Boolean).pop() || '';
              }
            } catch {
              card = '';
            }
            if (card) break;
          }
        }

        if (report(card, 'nfc')) {
          setMessage('Card read with NFC.');
        } else if (!card) {
          setMessage('That tag has no readable ID. Try the RFID reader or type the number.');
        }
      });

      reader.addEventListener('readingerror', () => {
        setMessage('That card could not be read over NFC. Try the RFID reader or type the number.');
      });

      setNfcOn(true);
      setMessage('NFC ready. Hold the phone over the card.');
    } catch (err) {
      nfcRef.current = null;
      setNfcOn(false);
      setFailed(true);

      if (err?.name === 'NotAllowedError') {
        setMessage('NFC permission was refused. Allow it and try again.');
      } else if (err?.name === 'NotSupportedError') {
        setMessage('This device does not support NFC scanning.');
      } else if (err?.name === 'NotReadableError') {
        setMessage('NFC is switched off. Turn it on in the phone settings and try again.');
      } else {
        setMessage('NFC could not start. Use Chrome on Android with NFC turned on.');
      }
    }
  }, [report]);

  /** Stops the phone's NFC reader. */
  const stopNfc = useCallback(() => {
    try {
      nfcRef.current?.controller?.abort();
    } catch {
      /* already stopped */
    }
    nfcRef.current = null;
    setNfcOn(false);
    setMessage('NFC stopped.');
  }, []);

  // Stop NFC when the field is disabled or the page is left.
  useEffect(() => {
    if (enabled) return undefined;
    try {
      nfcRef.current?.controller?.abort();
    } catch {
      /* already stopped */
    }
    nfcRef.current = null;
    setNfcOn(false);
    return undefined;
  }, [enabled]);

  useEffect(
    () => () => {
      try {
        nfcRef.current?.controller?.abort();
      } catch {
        /* already stopped */
      }
      nfcRef.current = null;
    },
    [],
  );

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

  // What the little sign next to the field says. A failed serial attempt is
  // not a "problem" while the Wi-Fi stream is working.
  const status =
    failed && !streamOn
      ? 'error'
      : connecting
        ? 'connecting'
        : serialOn || nfcOn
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
    canNfc,
    nfcOn,
    connected: serialOn,
    streamOn,
    connectSerial,
    disconnect,
    startNfc,
    stopNfc,
    clear,
  };
}

export default useRfidReader;
