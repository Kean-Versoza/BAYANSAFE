"""Pretend to be the ESP32 RFID reader (and the browser that receives it).

The ESP32 posts a scanned card to ``POST /api/rfid/scan``. The website picks
it up from ``GET /api/rfid/latest``. This script does both, so the whole
scan -> website path can be tested without the hardware.

    py tools/simulate_esp32_scan.py
    py tools/simulate_esp32_scan.py --uid 5A2B3C4D
    py tools/simulate_esp32_scan.py --url http://localhost:3001 --count 3
    py tools/simulate_esp32_scan.py --watch

``--watch`` keeps polling and prints every new card, which is exactly what
the browser does while the account or registration page is open.
"""
from __future__ import annotations

import argparse
import json
import random
import string
import time
import urllib.error
import urllib.request


def request_json(method, url, body=None, token=None, timeout=15):
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if token:
        headers["x-bridge-token"] = token

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as response:
        raw = response.read().decode("utf-8", errors="replace")
    return json.loads(raw) if raw else {}


def make_uid():
    return "".join(random.choice("0123456789ABCDEF") for _ in range(8))


def main():
    parser = argparse.ArgumentParser(description="Simulate an ESP32 RFID scan.")
    parser.add_argument("--url", default="https://bayansafe.vercel.app",
                        help="BayanSafe site (default: the deployed site)")
    parser.add_argument("--uid", default="", help="card number to send (default: random)")
    parser.add_argument("--token", default="", help="x-bridge-token, if the server asks for one")
    parser.add_argument("--count", type=int, default=1, help="how many cards to send")
    parser.add_argument("--interval", type=float, default=1.5,
                        help="seconds between cards")
    parser.add_argument("--watch", action="store_true",
                        help="keep polling /api/rfid/latest like the browser")
    args = parser.parse_args()

    base = args.url.rstrip("/")

    # Start where the browser starts, so only cards sent now are reported.
    try:
        start = request_json("GET", f"{base}/api/rfid/latest")
        since = int(start.get("latestId") or 0)
    except Exception as exc:  # noqa: BLE001 - a readable message is enough
        print(f"Cannot reach {base}: {exc}")
        return 1

    print(f"Reader: {base}")
    print(f"Starting at scan id {since}\n")

    for index in range(max(1, args.count)):
        uid = (args.uid or make_uid()).strip().upper()
        try:
            reply = request_json(
                "POST",
                f"{base}/api/rfid/scan",
                {"uid": uid, "source": "simulator"},
                token=args.token,
            )
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            print(f"  POST failed ({exc.code}): {detail}")
            return 1
        except Exception as exc:  # noqa: BLE001
            print(f"  POST failed: {exc}")
            return 1

        print(f"  sent card {uid} -> id {reply.get('id')} stored={reply.get('stored')}")

        # What the browser's poll would pick up.
        try:
            latest = request_json("GET", f"{base}/api/rfid/latest?since={since}")
            for scan in latest.get("scans", []):
                if int(scan.get("id") or 0) > since:
                    since = int(scan["id"])
                    print(f"  browser sees card {scan['uid']} (id {since})")
        except Exception as exc:  # noqa: BLE001
            print(f"  poll failed: {exc}")

        if index + 1 < args.count:
            time.sleep(max(0.0, args.interval))

    if args.watch:
        print("\nWatching for cards (Ctrl+C to stop)...")
        try:
            while True:
                latest = request_json("GET", f"{base}/api/rfid/latest?since={since}")
                for scan in latest.get("scans", []):
                    if int(scan.get("id") or 0) > since:
                        since = int(scan["id"])
                        print(f"  browser sees card {scan['uid']} (id {since})")
                time.sleep(2)
        except KeyboardInterrupt:
            print("\nStopped.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
