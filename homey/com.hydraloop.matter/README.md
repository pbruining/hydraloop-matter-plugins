# Hydraloop (Homey app)

Homey app that connects a **Hydraloop** to Homey over the network via **Matter**
and maps the Hydraloop's specific data points onto Homey capabilities.

## Why a plugin?

Homey Pro already pairs Matter devices natively, and the Hydraloop firmware
(branch `matter`, release 9.25.x) speaks standard Matter: it exposes a
WaterLeakSensor, a WaterTankLevelMonitoring cluster and a PowerSource on a
sensor endpoint, plus vendor clusters for the Hydraloop-specific data points.

However, Homey's native Matter support can only *add icons and pairing
instructions* for a device — it cannot add custom Driver/Device classes, and
Homey decides the capabilities itself. Since the data points that make the
Hydraloop useful (tank level, leak alarm, HDM connection state) are not (yet)
mapped by Homey's built-in Matter integration, this app runs its **own Matter
controller** inside Homey and maps the reported values onto Homey
capabilities.

The Hydraloop supports **multiple Matter fabrics**, so it can stay paired to
Homey's native Matter support at the same time as this app's own fabric.

## How the connection works

```
+-------------------+    UDP/mDNS on the LAN    +----------------------------------+
|  Hydraloop ECU    |<------------------------->|  Homey Pro (this app)            |
|  (Matter device)  |   commissioning + CASE    |  Matter controller (matter.js)  |
+-------------------+    attribute subscriptions +----------------------------------+
                                                        |
                                                        | capability updates
                                                        v
                                               Homey device: online /
                                               alarm / level
```

1. **Fabric**: the app starts a Matter controller (`@project-chip/matter.js`)
   with its own fabric, labeled `Hydraloop Homey`. The fabric state (root and
   node certificates, commissioned nodes) is persisted in a JSON file —
   `/userdata/com.hydraloop.matter/matter-fabric.json` on Homey Pro (the app
   folder / temp dir are used when `/userdata` is not writable, e.g. in the
   local Docker dev environment).

2. **Pairing** (the user-facing part):
   - Put the Hydraloop on the same LAN as the Homey (Ethernet or Wi-Fi),
     running Matter firmware (9.25.x or newer).
   - If the Hydraloop is **not** commissioned to any Matter fabric yet, it
     advertises itself permanently and can be discovered directly.
   - If it **is** already commissioned to another controller (for example
     Homey's built-in Matter support), open a **5-minute commissioning window**
     on the device: Hydraloop Device Manager → Matter → Commissioning window,
     or USB serial command `E` (HDM command `45`).
   - Get the **11-digit Matter manual pairing code**: HDM command `46`, or USB
     serial command `F` (the device logs `Matter pairing code: <code>`), or
     scan the QR code shown by the device (full `MatterSetupCode://...`
     payload).
   - In Homey: add device → Hydraloop (Matter) → enter the code. The app
     parses the code (`ManualPairingCodeCodec` / `QrPairingCodeCodec` from
     `@matter/types`), discovers the device over mDNS, runs the standard
     Matter commissioning flow (PASE with the passcode, then CASE) and
     creates the Homey device. This can take up to a couple of minutes.

3. **Live data**: after commissioning the app keeps a CASE session open and
   subscribes to the device's attributes (matter.js `autoSubscribe`). Values
   flow in as attribute reports and are mapped:

   | Matter (endpoint 1)                                | Homey                                   |
   |----------------------------------------------------|-----------------------------------------|
   | node connection state                              | device available/unavailable (online/offline) |
   | WaterLeakSensor `Leak` (0/1/2)                     | `alarm_water` (0 = ok, 1/2 = alarm)     |
   | WaterTankLevelMonitoring `Condition` (0-100 % of usable T3 volume) | `measure_content_volume` in liters (capacity from the "T3 tank capacity" device setting, default 117 L) |
   | vendor `0xFFF1FC00` T3 fill (nullable %)           | `measure_content_volume` (fallback)     |
   | vendor `0xFFF1FC01` connection diagnostics         | logged (mapping deferred)               |

   Homey has no generic `online` or `level` capability, so availability is
   managed via `setAvailable()`/`setUnavailable()` and the tank level is
   exposed as a volume in liters.

   As a safety net the app polls the leak and tank-level attributes every
   60 seconds.

4. **Device removal**: removing the device in Homey also decommissions the
   node from this app's fabric (the Hydraloop remains paired to any other
   fabrics, e.g. Homey's native Matter).

## Repository layout

```
app.json                     generated from .homeycompose/ (do not edit)
.homeycompose/               Homey Compose source
  app.json
  drivers/templates/         driver template
  locales/{en,nl}.json
drivers/hydraloop-matter/
  driver.compose.json        extends the template
  driver.pair.compose.json   pincode pair view
  driver.js                  starts the Matter controller, handles pairing
  device.js                  connects to the commissioned node, maps capabilities
lib/
  matter-controller.js       Matter server + commissioning controller (singleton per driver)
  storage.js                 matter.js Storage backend on a JSON file
  hydraloop-data.js          endpoint/cluster/attribute constants (from the firmware)
assets/images/               app icons (placeholder — replace before publishing)
```

## Development

```bash
npm install            # installs @project-chip/matter.js 0.12.6 + platform packages
homey app validate     # manifest + code validation
homey app run          # run locally (Docker) for a boot test
```

Commissioning a real Hydraloop needs a Matter-capable network path between the
device and the controller (mDNS discovery + direct UDP), so the controller
must be on the same L2 segment as the Hydraloop. Two options:

- `homey app run -r` - run on the Homey Pro itself (the recommended path;
  the Pro is on the Hydraloop's LAN), or
- `homey app run -n host` - run in Docker on a Linux machine that is itself
  on the Hydraloop's LAN, so the container shares that network stack.
  (On macOS with Docker Desktop the containers run in a Linux VM, so
  `host` networking does NOT reach the Mac's LAN - use `-r` there.)

A plain `homey app run` (bridge network) still boots the full Matter stack -
fabric creation, storage, mDNS advertisement - and is enough to verify the
app starts cleanly; it just cannot discover the Hydraloop on your LAN.

### Matter stack

- `@project-chip/matter.js` 0.12.6 (the deprecated bootstrap package
  `@project-chip/matter-node.js` re-exports it).
- `@matter/nodejs` 0.12.6 - the Node.js platform (UDP network stack, crypto
  backend). matter.js 0.12 requires this platform to be registered before a
  `MatterServer` starts; `MatterController.registerNodeJsPlatform()` does that
  (the register modules are not in the package's public exports map, so they
  are loaded relative to the package entry point).
- Matter's minimum Node requirement is 18; the Homey app runner is Node 22.

## Roadmap (next iteration)

The mapping above is deliberately minimal. Planned:

- T4 tank level (and per-tank detail) once the firmware exposes it,
- PowerSource battery mapping,
- HDM connection state / diagnostics as dedicated capabilities (Flow triggers
  for "HDM connected / disconnected"),
- EP2 `OnOff` ("server logging" switch) exposed as a control capability with
  a clear warning that it toggles the ECU's main-server connection,
- device settings (poll interval, per-tank selection).
