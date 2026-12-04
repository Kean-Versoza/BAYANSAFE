"""Serial controller for the BayanSafe ESP32 joystick/button bridge.

The ESP32 sketch prints lines like::

    JOY,x,y,b1,b2,b3,b4       x/y in -100..100, buttons 0/1

This reader turns that stream into the same keyboard events the desktop game
already understands, and exposes the analog vector for omnidirectional
movement.  Set ``BAYANSAFE_ESP32_PORT`` (e.g. ``COM3``) before launching the
game, or leave it unset to auto-detect an ESP32/USB-serial port.

Do not run ``hardware/esp32_rfid_handler.py`` on the same COM port at the same
time -- a serial port can only be opened by one program.
"""
from __future__ import annotations

import json
import os
import queue
import threading
import time
import urllib.request

import pygame

try:
    import serial  # type: ignore
    import serial.tools.list_ports  # type: ignore

    SERIAL_AVAILABLE = True
except Exception:  # pragma: no cover - optional dependency
    serial = None  # type: ignore
    SERIAL_AVAILABLE = False


ENV_PORT = "BAYANSAFE_ESP32_PORT"
ENV_BAUD = "BAYANSAFE_ESP32_BAUD"

# The game already reads the card from the serial port. The website listens on
# the same server, so a tap is also posted there. That way a card can be linked
# on the registration/account page even when the ESP32 cannot join Wi-Fi (for
# example on a 5 GHz-only network). Set BAYANSAFE_RFID_FORWARD=0 to turn it off.
ENV_SERVER_URL = "BAYANSAFE_SERVER_URL"
ENV_BRIDGE_TOKEN = "RFID_BRIDGE_TOKEN"
ENV_RFID_FORWARD = "BAYANSAFE_RFID_FORWARD"
DEFAULT_SERVER_URL = "https://bayansafe.vercel.app"

# Keep in sync with PygameController.BUTTON_ACTIONS.
BUTTON_KEYS = (
    pygame.K_RETURN,    # button 1: next / confirm / pick up / equip
    pygame.K_BACKSPACE, # button 2: back / cancel / throw / unequip
    pygame.K_TAB,       # button 3: select / objective
    pygame.K_p,         # button 4: start / pause
)

AXIS_KEYS = (
    pygame.K_LEFT,
    pygame.K_RIGHT,
    pygame.K_UP,
    pygame.K_DOWN,
)

# Shared analog vector, read by Player.get_direction() without needing a
# reference to the controller instance.
_SERIAL_ANALOG = [0.0, 0.0]
_ANALOG_LOCK = threading.Lock()

# Card UIDs printed by the sketch ("Card detected: AABBCCDD"). The login screen
# drains this queue; other game states simply ignore it.
_CARD_QUEUE = queue.Queue()
_LAST_CARD = ("", 0.0)
_CARD_DEDUPE_S = 3.0


def get_serial_analog():
    """Return ``(x, y)`` in -1..1 from the ESP32 stick (0,0 when inactive)."""
    with _ANALOG_LOCK:
        return (_SERIAL_ANALOG[0], _SERIAL_ANALOG[1])


def _set_serial_analog(x: float, y: float):
    with _ANALOG_LOCK:
        _SERIAL_ANALOG[0] = x
        _SERIAL_ANALOG[1] = y


def get_pending_cards():
    """Return (and clear) card UIDs scanned since the last call."""
    cards = []
    while True:
        try:
            cards.append(_CARD_QUEUE.get_nowait())
        except queue.Empty:
            break
    return cards


def _forward_card_to_website(uid: str):
    """Tell the website about a card read by the game over USB serial.

    The ESP32 can also post a scan itself when it is on Wi-Fi. This path is
    the fallback for a board that is plugged into the PC but cannot reach the
    network. It runs in a background thread so a slow server never stops the
    game's serial reader.
    """
    if os.environ.get(ENV_RFID_FORWARD, "1").strip().lower() in (
        "0", "false", "no", "off",
    ):
        return

    base = (os.environ.get(ENV_SERVER_URL) or DEFAULT_SERVER_URL).strip().rstrip("/")
    if not base:
        return

    payload = json.dumps({"uid": uid}).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    token = os.environ.get(ENV_BRIDGE_TOKEN, "").strip()
    if token:
        headers["x-bridge-token"] = token

    request = urllib.request.Request(
        f"{base}/api/rfid/scan", data=payload, headers=headers, method="POST"
    )
    try:
        with urllib.request.urlopen(request, timeout=3) as response:
            response.read(200)
    except Exception as exc:  # pragma: no cover - depends on the network
        print(f"[esp32] could not send card to website: {exc}", flush=True)


def _note_card(uid: str):
    """Queue a card unless it is the same tap repeated a moment ago."""
    global _LAST_CARD
    uid = uid.strip().upper()
    if not uid or any(char not in "0123456789ABCDEF" for char in uid):
        return
    now = time.monotonic()
    last_uid, last_at = _LAST_CARD
    if uid == last_uid and now - last_at < _CARD_DEDUPE_S:
        return
    _LAST_CARD = (uid, now)
    print(f"[esp32] card detected: {uid}", flush=True)
    _CARD_QUEUE.put(uid)
    threading.Thread(
        target=_forward_card_to_website,
        args=(uid,),
        name="esp32-card-forward",
        daemon=True,
    ).start()


def list_ports():
    if not SERIAL_AVAILABLE:
        return []
    return list(serial.tools.list_ports.comports())


def detect_port():
    """Best-effort guess of the ESP32 port; returns '' when unsure.

    Matching is deliberately forgiving: the controller can show up as an
    ESP32, a CP210x/CH340 USB-serial bridge, or a generic USB serial device.
    If there is only one serial port on the machine we use it even when its
    description is unfamiliar, which covers clone boards.
    """
    hints = (
        "esp32", "cp210", "ch340", "ch34", "silicon labs", "usb-serial",
        "usb serial", "uart", "wch",
    )
    ports = list_ports()
    for info in ports:
        text = f"{info.device} {info.description} {getattr(info, 'manufacturer', '')}"
        if any(h in text.lower() for h in hints):
            return info.device
    if len(ports) == 1:
        return ports[0].device
    return ""


def describe_ports():
    """Human-readable list of serial ports, for startup diagnostics."""
    ports = list_ports()
    if not ports:
        return "(no serial ports found)"
    return ", ".join(
        f"{info.device} ({info.description})" for info in ports
    )


class Esp32SerialController:
    """Background serial reader that produces pygame key events.

    Parameters
    ----------
    port:
        Serial port name. When ``None``, ``BAYANSAFE_ESP32_PORT`` is used,
        falling back to auto-detection.
    baud:
        Serial speed (default 115200, matching the sketch).
    deadzone:
        Fraction of the stick ignored around centre (default 0.10). The
        firmware already removes its own deadzone and sends -100..100, so
        this only filters jitter; a large value here would make the stick
        feel dead over much of its travel.
    """

    def __init__(self, port=None, baud=None, deadzone=0.10,
                 repeat_delay=0.36, repeat_rate=0.16):
        if port is None:
            port = os.environ.get(ENV_PORT, "").strip() or detect_port()
        if baud is None:
            try:
                baud = int(os.environ.get(ENV_BAUD, "115200"))
            except ValueError:
                baud = 115200

        self.port = str(port or "")
        self.baud = int(baud)
        self.deadzone = float(deadzone)
        self.repeat_delay = float(repeat_delay)
        self.repeat_rate = float(repeat_rate)

        # ``enabled`` only means the serial backend is available. The port is
        # (re)discovered by the worker so a controller plugged in after the
        # game starts is still picked up.
        self.enabled = SERIAL_AVAILABLE
        self.connected = False
        self._stop = threading.Event()
        self._thread = None
        self._state_lock = threading.Lock()

        self.buttons = [False] * 4
        self._prev_buttons = [False] * 4
        self.axis = {key: False for key in AXIS_KEYS}
        self._prev_axis = {key: False for key in AXIS_KEYS}
        self._repeat_timers = {key: 0.0 for key in AXIS_KEYS}

        self.last_error = ""
        self._last_error_log = 0.0

        if not SERIAL_AVAILABLE:
            print("[esp32] pyserial is not installed; controller disabled.", flush=True)
            return

        self._thread = threading.Thread(
            target=self._read_loop, name="esp32-serial", daemon=True
        )
        self._thread.start()
        if self.port:
            print(f"[esp32] reading joystick from {self.port} @ {self.baud}", flush=True)
        else:
            print(
                f"[esp32] no controller port yet (available: {describe_ports()}); "
                "waiting for one to be plugged in.",
                flush=True,
            )


    # ------------------------------------------------------------------
    # Serial worker
    # ------------------------------------------------------------------
    def _log_error_once(self, message):
        self.last_error = str(message)
        now = time.monotonic()
        if now - self._last_error_log >= 10.0:
            print(f"[esp32] {message}", flush=True)
            self._last_error_log = now

    def _read_loop(self):
        debug = os.environ.get("BAYANSAFE_ESP32_DEBUG", "").strip().lower() in (
            "1", "true", "yes", "on"
        )
        explicit_port = bool(os.environ.get(ENV_PORT, "").strip())

        while not self._stop.is_set():
            # Re-detect on every attempt so hot-plugging works and a new COM
            # number is picked up after the board re-enumerates.
            port = self.port if explicit_port else (detect_port() or self.port)
            if not port:
                self._stop.wait(1.5)
                continue
            if port != self.port:
                self.port = port
                print(f"[esp32] controller found on {port}", flush=True)

            try:
                handle = serial.Serial(port, self.baud, timeout=0.5)
            except Exception as exc:
                self._log_error_once(f"could not open {port}: {exc}")
                self.connected = False
                self._stop.wait(1.5)
                continue

            # Opening a CH340/CP210x board toggles DTR/RTS, which on many
            # ESP32 boards pulses EN/IO0 and can leave the board in download
            # mode. Releasing both lines lets the sketch keep running.
            try:
                handle.dtr = False
                handle.rts = False
            except Exception:
                pass
            try:
                handle.reset_input_buffer()
            except Exception:
                pass

            self.connected = True
            self.last_error = ""
            print(f"[esp32] connected to {port} @ {self.baud}", flush=True)
            try:
                while not self._stop.is_set():
                    try:
                        raw = handle.readline()
                    except Exception as exc:
                        self._log_error_once(f"read error: {exc}")
                        break
                    if not raw:
                        continue
                    try:
                        line = raw.decode("utf-8", errors="replace").strip()
                    except Exception:
                        continue
                    if not line:
                        continue
                    if debug:
                        print(f"[esp32] raw: {line}", flush=True)
                    upper = line.upper()
                    joy_at = upper.find("JOY,")
                    if joy_at >= 0:
                        self._parse(line[joy_at:])
                    elif upper.startswith("CARD DETECTED:"):
                        _note_card(line.split(":", 1)[1])
            finally:
                self.connected = False
                try:
                    handle.close()
                except Exception:
                    pass
                self._reset_state()
                _set_serial_analog(0.0, 0.0)
                if not self._stop.is_set():
                    self._log_error_once("disconnected; retrying...")
                    self._stop.wait(1.5)

    def _reset_state(self):
        with self._state_lock:
            self.buttons = [False] * 4
            self.axis = {key: False for key in AXIS_KEYS}

    def _parse(self, line: str):
        parts = [part.strip() for part in line.split(",")]
        if len(parts) < 7:
            return
        try:
            x = float(parts[1])
            y = float(parts[2])
            buttons = [1 if float(v) != 0 else 0 for v in parts[3:7]]
        except (ValueError, IndexError):
            return

        with self._state_lock:
            for i in range(4):
                self.buttons[i] = bool(buttons[i])

            # Normalise -100..100 -> -1..1 and apply deadzone.
            fx = x / 100.0
            fy = y / 100.0
            if abs(fx) < self.deadzone:
                fx = 0.0
            if abs(fy) < self.deadzone:
                fy = 0.0
            _set_serial_analog(fx, fy)

            self.axis[pygame.K_LEFT] = fx < 0
            self.axis[pygame.K_RIGHT] = fx > 0
            self.axis[pygame.K_UP] = fy < 0
            self.axis[pygame.K_DOWN] = fy > 0

    # ------------------------------------------------------------------
    # Event generation (same contract as PygameController)
    # ------------------------------------------------------------------
    @staticmethod
    def _post_key(key):
        return pygame.event.Event(pygame.KEYDOWN, key=key, repeat=False)

    def poll_events(self, dt):
        """Return key-down events for new button presses and stick directions."""
        if not self.enabled:
            return []
        events = []

        with self._state_lock:
            buttons = list(self.buttons)
            axis = dict(self.axis)

        for i, key in enumerate(BUTTON_KEYS):
            if buttons[i] and not self._prev_buttons[i]:
                events.append(self._post_key(key))
            self._prev_buttons[i] = buttons[i]

        for key in AXIS_KEYS:
            active = axis.get(key, False)
            was_active = self._prev_axis[key]
            if active:
                self._repeat_timers[key] -= dt
                if not was_active or self._repeat_timers[key] <= 0:
                    events.append(self._post_key(key))
                    self._repeat_timers[key] = (
                        self.repeat_delay if not was_active else self.repeat_rate
                    )
            else:
                self._repeat_timers[key] = 0.0
            self._prev_axis[key] = active

        return events

    def close(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=2)
        _set_serial_analog(0.0, 0.0)
