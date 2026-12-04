# ---------------------------------------------------------------------------
# PATCH for hardware/esp32_rfid_handler.py
#
# 1) Replace the whole "Serial mode" section (serial_loop + list_ports) with
#    everything in this block.
# 2) Apply the two small edits to parse_args() / main() listed at the bottom.
# ---------------------------------------------------------------------------

# USB-serial chips commonly found on ESP32 boards:
#   0x10C4 = Silicon Labs CP210x, 0x1A86 = WCH CH340 / CH9102,
#   0x0403 = FTDI, 0x303A = Espressif native USB
ESP32_VIDS = {0x10C4, 0x1A86, 0x0403, 0x303A}


def list_ports():
    if not SERIAL_AVAILABLE:
        return []
    return [p.device for p in serial.tools.list_ports.comports()]


def find_esp32_port(preferred=None):
    """Return the serial device to use, or None if the reader isn't plugged in.

    preferred = "COM3" -> use exactly that port (only if it currently exists)
    preferred = "auto" / None -> pick the first port that looks like an ESP32
    """
    if not SERIAL_AVAILABLE:
        return None
    ports = list(serial.tools.list_ports.comports())
    if preferred and preferred.lower() != "auto":
        return preferred if any(p.device == preferred for p in ports) else None
    for p in ports:
        if p.vid in ESP32_VIDS:
            return p.device
    return None


def serial_loop(port, baud, handler, stop_event):
    """Connect automatically, and reconnect whenever the reader is
    unplugged / replugged or the port was busy."""
    if not SERIAL_AVAILABLE:
        print("pyserial is not installed; run: py -m pip install pyserial", file=sys.stderr)
        return

    waiting_announced = False
    while not stop_event.is_set():
        device = find_esp32_port(port)
        if not device:
            if not waiting_announced:
                print("[serial] waiting for the reader to be plugged in...")
                waiting_announced = True
            stop_event.wait(2)
            continue
        waiting_announced = False

        try:
            ser = serial.Serial(device, baud, timeout=1)
        except Exception as exc:
            print(
                f"[serial] could not open {device}: {exc}\n"
                "         Close the Arduino Serial Monitor / other programs using it. Retrying...",
                file=sys.stderr,
            )
            stop_event.wait(3)
            continue

        print(f"[serial] connected to {device} @ {baud}")
        try:
            while not stop_event.is_set():
                line = ser.readline().decode("utf-8", errors="replace").strip()
                if line:
                    handler.handle(line, source=f"esp32-serial:{device}")
        except (serial.SerialException, OSError) as exc:
            print(f"[serial] connection lost ({exc}); will reconnect", file=sys.stderr)
        finally:
            try:
                ser.close()
            except Exception:
                pass
        stop_event.wait(2)
    print("[serial] stopped")


# ---------------------------------------------------------------------------
# Edit A - in parse_args(), replace the --port line with:
#
#   parser.add_argument("--port", default="auto",
#                       help='Serial port (e.g. COM3). Default "auto" detects the ESP32.')
#   parser.add_argument("--no-serial", action="store_true",
#                       help="Do not use serial (HTTP receiver only)")
#
# Edit B - in main(), replace the two places that check args.port:
#
#   if args.no_serial and not args.http:
#       print("Nothing to do.", file=sys.stderr); sys.exit(1)
#   ...
#   if not args.no_serial:
#       t = threading.Thread(
#           target=serial_loop, args=(args.port, args.baud, handler, stop_event), daemon=True)
#       threads.append(t); t.start()
#
# Then start it with just:   py hardware/esp32_rfid_handler.py
# ---------------------------------------------------------------------------
