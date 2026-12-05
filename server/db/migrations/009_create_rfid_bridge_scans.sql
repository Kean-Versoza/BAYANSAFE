-- Cards that the ESP32 (or the desktop game) posted over the network.
--
-- The website used to receive a scan only from a Server-Sent Events stream
-- held open in the same server process. On a deployed site every request may
-- be served by a different process, so a scan posted by the reader could land
-- somewhere the browser was not listening. Storing each scan here lets the
-- page pick it up with a short poll instead, which works everywhere.

CREATE TABLE IF NOT EXISTS rfid_bridge_scans (
    id         BIGSERIAL PRIMARY KEY,
    uid        TEXT NOT NULL,
    source     TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS rfid_bridge_scans_created_at_idx
    ON rfid_bridge_scans (created_at DESC);
