"""Live diagnostic for the BayanSafe ESP32 controller.

Use this when the game does not react to the joystick/buttons. Close the game
first: a serial port can only be opened by one program at a time.

    python tools/controller_diagnostic.py
    python tools/controller_diagnostic.py --port COM3
    python tools/controller_diagnostic.py --seconds 20

It prints every line the board sends. A working controller prints a line like

    JOY,0,0,0,0,0,0

at least once a second (heartbeat) and immediately whenever the stick or a
button changes. If you only see Wi-Fi/RFID text and never ``JOY,``, the board
is running a sketch without the joystick reporting code and needs reflashing.
"""
from __future__ import annotations

import argparse
import sys
import time

try:
    import serial
    import serial.tools.list_ports
except Exception:  # pragma: no cover - optional dependency
    print("pyserial is not installed. Run: py -m pip install pyserial")
    sys.exit(1)


def list_ports():
    ports = list(serial.tools.list_ports.comports())
    if not ports:
        print("No serial ports found. Is the ESP32 plugged in?")
        return []
    print("Serial ports:")
    for info in ports:
        print(f"  {info.device}  {info.description}")
    return ports


def detect_port():
    hints = (
        "esp32", "cp210", "ch340", "ch34", "silicon labs", "usb-serial",
        "usb serial", "uart", "wch",
    )
    ports = list(serial.tools.list_ports.comports())
    for info in ports:
        text = f"{info.device} {info.description}"
        if any(hint in text.lower() for hint in hints):
            return info.device
    return ports[0].device if len(ports) == 1 else ""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default="", help="serial port (default: auto)")
    parser.add_argument("--baud", type=int, default=115200)
    parser.add_argument("--seconds", type=float, default=0,
                        help="stop after N seconds (default: run until Ctrl+C)")
    args = parser.parse_args()

    list_ports()
    port = args.port or detect_port()
    if not port:
        print("\nCould not choose a port. Pass one with --port COM3.")
        return 1

    print(f"\nOpening {port} at {args.baud} baud (Ctrl+C to stop)...")
    try:
        handle = serial.Serial(port, args.baud, timeout=0.5)
    except Exception as exc:
        print(f"Could not open {port}: {exc}")
        print("Close the game / Arduino Serial Monitor and try again.")
        return 1

    # Do not hold the ESP32 in reset/download mode.
    try:
        handle.dtr = False
        handle.rts = False
    except Exception:
        pass

    started = time.monotonic()
    seen_joy = False
    try:
        while True:
            if args.seconds and time.monotonic() - started >= args.seconds:
                break
            raw = handle.readline()
            if not raw:
                continue
            line = raw.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            stamp = time.strftime("%H:%M:%S")
            print(f"[{stamp}] {line}")
            if line.upper().startswith("JOY,"):
                seen_joy = True
                parts = line.split(",")
                if len(parts) >= 7:
                    try:
                        x, y = int(parts[1]), int(parts[2])
                        buttons = parts[3:7]
                        print(f"          stick x={x:4d} y={y:4d}  buttons={buttons}")
                    except ValueError:
                        pass
    except KeyboardInterrupt:
        pass
    finally:
        try:
            handle.close()
        except Exception:
            pass

    print()
    if seen_joy:
        print("OK: the board is sending JOY lines, so the Python reader can use it.")
        return 0
    print("No JOY lines were seen. The board is probably running a sketch "
          "without the controller code; reflash hardware/esp32_rfid_bridge.txt.")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
