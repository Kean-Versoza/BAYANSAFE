# BayanSafe hardware helpers

## ESP32 joystick/button controller

The desktop game reads the ESP32 joystick and four buttons automatically.
Plug the board in before launching the game (hot-plugging also works) and run:

```bash
py main.py
```

On startup the game prints the port it uses, for example:

```text
[esp32] reading joystick from COM3 @ 115200
[esp32] connected to COM3 @ 115200
```

If it says *"no controller port yet"*, the board was not found. You can force a
port (e.g. when several serial devices are connected):

```bash
set BAYANSAFE_ESP32_PORT=COM3
py main.py
```

### Checking the controller without starting the game

Close the game first (a serial port can only be opened by one program), then:

```bash
py tools/controller_diagnostic.py
```

It prints the raw serial lines. A working board sends `JOY,x,y,b1,b2,b3,b4`
at least once a second. If no `JOY,` line ever appears, the board is running a
sketch without the controller code — reflash
`hardware/esp32_rfid_bridge/esp32_rfid_bridge.ino` (open that folder in the
Arduino IDE; the `.txt` copy is only documentation).

### "Access is denied" / controller not detected

A serial port can only be open in one program at a time. Close anything else
that may be using it before launching the game:

- the Arduino IDE Serial Monitor,
- a browser tab using **Web Serial** (ESP32 web flasher / serial monitor),
- `hardware/esp32_rfid_handler.py` running on the same port.

The game keeps retrying, so simply closing the other program is enough — it
connects within a couple of seconds without a restart. Set
`BAYANSAFE_ESP32_DEBUG=1` to print every raw line the board sends.

## RFID card scanning on the website

The registration form and the account page can receive a card in two ways:

- **ESP32 over Wi-Fi:** the board posts the UID to the Node server. The page
  listens on a Server-Sent Events stream *and* polls a small database table,
  so the scan still arrives on the deployed site where each request may be
  handled by a different server instance.
- **USB fallback through the game:** the game already reads `COM3`. Every card
  it sees is also posted to the server, so the website works even when the
  board cannot join Wi-Fi.

The USB fallback needs no extra program. Start the game with the server it
should use:

```powershell
$env:BAYANSAFE_SERVER_URL="http://localhost:3001"
py main.py
```

```bat
set BAYANSAFE_SERVER_URL=http://localhost:3001
py main.py
```

Leave `BAYANSAFE_SERVER_URL` unset to use the deployed site
`https://bayansafe.vercel.app`. Set `BAYANSAFE_RFID_FORWARD=0` to stop the game
from forwarding cards.

The browser also tries the reader directly. The first time, press **Connect a
reader** and allow the port (Chrome or Edge only). After that the page opens
that same reader again by itself whenever it is plugged in. A serial port can
only belong to one program: if the game already has it, the page leaves it
alone and listens for the cards the game forwards.

### Wi-Fi setup

1. Keep the server running if you develop locally (`npm run dev` listens on
   port **3001**). For the deployed site no local server is needed.
2. Put the ESP32 on any **2.4 GHz network** with internet access. The ESP32
   cannot join a 5 GHz-only network.
3. Power the board. If it cannot join the saved network it creates the access
   point **`BayanSafe-Setup`** (password `bayansafe` — check the sketch).
4. Connect to that access point and open the setup page. Choose the Wi-Fi
   network and set **Server URL** to the site:

   ```text
   https://bayansafe.vercel.app
   ```

   For local development use the computer's LAN address instead, for example
   `http://192.168.254.138:3001` (find it with `ipconfig`). Do not use
   `localhost`: that would point the ESP32 at itself.
5. Save. The serial monitor should print `WiFi connected.`, the board's IP and
   the `Server URL`.
6. If you develop locally, allow Node.js through the Windows firewall on
   **private** networks. The ESP32 must be able to reach TCP port 3001.
7. Open the register page or the account page. Scan a card: the page says
   `READY TO SCAN`, then fills in the UID.

If the available network is 5 GHz only, use the USB fallback above (or a
2.4 GHz phone hotspot) instead of step 2.

To reset the saved Wi-Fi settings, hold the BOOT button (GPIO 0) for three
seconds while the board starts, or send `R` over the serial monitor.

The endpoints involved are:

| Method | Path | Purpose |
| ------ | ---- | ------- |
| `GET`  | `/api/rfid/stream`      | Browser keeps this open and receives `scan` events |
| `GET`  | `/api/rfid/latest`      | Browser polls for scans (works across server instances) |
| `POST` | `/api/rfid/scan`        | ESP32 posts `{ "uid": "A1B2C3D4" }` |

Set `RFID_BRIDGE_TOKEN` in `server/.env` and enter the same text in the setup
page to require a shared secret on the POST.

## Python handler for ESP32 RFID data

`esp32_rfid_handler.py` receives card UIDs from an ESP32 (over USB serial
or over Wi-Fi) and:

* appends them to a CSV log (`rfid_log.csv` by default),
* inserts them into the PostgreSQL `rfid_scans` table, and
* optionally forwards them to the BayanSafe Node server (`/api/rfid/scan`).

### Install

```bash
py -m pip install -r hardware/requirements.txt
```

### Run

List serial ports:

```bash
py hardware/esp32_rfid_handler.py --list-ports
```

Serial mode (ESP32 plugged in by USB):

```bash
py hardware/esp32_rfid_handler.py --port COM3
```

HTTP mode (ESP32 posts over Wi-Fi to this machine):

```bash
py hardware/esp32_rfid_handler.py --http 8090
```

Both at once:

```bash
py hardware/esp32_rfid_handler.py --port COM3 --http 8090
```

### Configuration

Settings are read from environment variables (or `server/.env`):

| Variable            | Default                                            |
| ------------------- | -------------------------------------------------- |
| `DATABASE_URL`      | `postgresql://bayansafe:bayansafe@localhost:5432/bayansafe` |
| `SERVER_URL`        | `http://localhost:3001`                            |
| `RFID_BRIDGE_TOKEN` | (empty)                                            |
| `LOG_FILE`          | `hardware/rfid_log.csv`                            |

Use `--no-db` or `--no-forward` to disable those parts.