# USB Serial Console (standalone) — plan

**Status: v1 BUILT — 2026-12-03 → `console/index.html` (single self-contained
page, verified in a headless Chromium run with a scripted fake Web Serial port:
connect, streaming decode, CR-terminated command write, port-loss detection,
gesture-less reconnect at 115200, manual close — all green, no console errors).**

v1.1 (2026-12-03): two Matter shortcuts in the command bar — **Get Matter
Pairing Code** sends the raw `F` command, **Start Matter Pairing** sends the
raw `E` command. The Matter build of the Hydraloop-Micro-Main firmware
handles single raw characters `D`/`E`/`F` directly, byte by byte (no CR
needed), in `CommandInputController::receiveThroughUsbSerial()` (`#if
HYDRALOOP_MATTER`, i.e. `[env:hydraloop]` only): `F` → "Matter pairing
code: …", `E` → opens the 5-minute basic commissioning window (DNS-SD) and
prints the code, `D` → Matter status dump.

Decisions taken on the open questions (defaults, 2026-12-03):
1. Scope: as specced — console + Reset button (firmware flash out of scope).
2. Single self-contained `index.html` (works from `file://`, no build step).
3. Port picker stays **generic** (no CP2102 pre-filter) — the user picks the port.
4. Documented in the top-level repo README (the "USB serial console" section
   at the bottom, added 2026-12-03).
5. Reset button included, gated off on Chrome-on-macOS, with an
   explanatory tooltip.

A standalone, self-contained website that opens the USB serial console of a
Hydraloop ECU directly in the browser — the local ("hub") half of what the
HDM **USB Connect** tab does, without HDM: no backend, no websocket, no
accounts. Intended for a laptop with the ECU plugged in via USB (service
engineer / developer scenario).

## 1. How it works — Web Serial API (research)

### 1.1 The API

The **Web Serial API** (`navigator.serial`) is a browser-native USB-serial
API — no drivers, no native helper, no local server. This is the same API
the HDM USB Connect tab uses (`device-manager/frontend/src/app/usb-connect/web-usb-serial.service.ts`
in the HydraloopServer repo).

Core surface (as used by the existing HDM implementation):

| Call | Purpose |
|---|---|
| `navigator.serial.requestPort()` | Port picker dialog. Requires a user gesture (button click). Throws `NotAllowedError` when the user cancels. |
| `navigator.serial.getPorts()` | Ports previously granted to this site (no gesture needed). |
| `navigator.serial.addEventListener('connect' / 'disconnect', cb)` | Hot-plug events; `event.target` is the port. Used for reconnect. |
| `port.getInfo()` | Identity: `usbVendorId`, `usbProductId`, `serialNumber` (for reconnect cross-check). |
| `port.open({baudRate, dataBits, stopBits, parity, flowControl})` | Open the port. Re-open requires closing first (no `setBaudRate` exists). |
| `port.readable` / `port.writable` | Readable/Writable streams. `getReader()`/`getWriter()` on them. |
| `port.close()` | Close the port and release it. |
| `port.forget()` | Drop the granted permission (Chrome 103+). |
| `port.setSignals({requestToSend, dataTerminalReady})` | Modem control lines. Renamed from `setControlSignals`; current Chromium only exposes `setSignals` — probe both names at runtime (the HDM code does this). |

Reading pattern (from `WebUsbSerialService.readLoop`): loop
`reader.read()` → decode chunks with `new TextDecoder().decode(bytes, {stream: true})`
→ split on `\n`, strip trailing `\r`, skip empty lines. Writing pattern:
`TextEncoder` + CR-terminated command (serial console convention:
`text + '\r'`).

### 1.2 Browser support (2026)

Per [MDN](https://developer.mozilla.org/en-US/docs/Web/API/Web_Serial_API)
(browser compat data, 2026):

- **Chrome 89+, Edge 89+, Opera 75+** (desktop) — full support. Primary targets.
- **Firefox 151+** — listed full by MDN (verify on the target browser before relying on it; some third-party sources still report it as absent in stable).
- **Chrome for Android 148+** (2026) — added on mobile.
- **Safari (desktop and iOS): no support. Firefox for Android: no support.**

The page must therefore be **Chromium-first**, with a clear "not supported"
banner (as the HDM tab does) for other browsers.

### 1.3 Secure context and how to run the page

Web Serial is only available in a **secure context**. Per
[MDN](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts),
all of these qualify:

- `https://...`
- `http://localhost` (and `127.0.0.1`)
- `file:///path/to/file.html` — a plain local file counts

Consequences for "standalone":

- A **single self-contained `index.html`** (inline CSS + JS) works by
  double-clicking the file in Chrome/Edge — no server, no install, no build
  step. This is the most robust distribution format.
- Multi-file layouts (separate `app.js`/`styles.css`) break the
  double-click use case: Chrome blocks `fetch()` of sibling files from
  `file://`. If separate files are wanted anyway, the page must be served
  (`python3 -m http.server`, `npx serve`, or any static host on
  `localhost`/`https`).
- The site keeps its granted ports per origin; a `file://` page granted a
  port keeps it for future `file://` uses of the same file origin.

## 2. Hydraloop ECU specifics (from the HDM implementation + project memory)

- **Console parameters: 115200 baud, 8N1, no flow control**
  (`BAUD_RATE = 115200` in `usb-serial.types.ts`, verified on the real ECU).
- **USB bridge on the ECU: CP2102** (Silicon Labs, USB-IF vendor id `0x10C4`).
  The bridge wires **RTS to the ESP chip's EN pin** through auto-reset
  circuitry, so pulsing RTS (hold ~100 ms, like esptool) resets the chip.
  - **Caveat:** DTR/RTS control signals via Web Serial do **not
    work in Chrome on macOS**. The HDM tab therefore gates the Reset/Firmware
    buttons behind a flag on that platform. A standalone Reset button must
    carry the same caveat (or be hidden there).
- **1.x ECUs** (ATmega + ESP dual side) have a **physical switch on the ECU
  itself** (possibly inside the housing) that must be set to the **ESP**
  position for the serial console. **2.x and PTU: single ESP32, no switch.**
  The standalone page should show a hint banner when nothing is coming in
  (the HDM tab has one: `usbConnect.hint1x`).
- **Only one client can hold the serial port.** If the HDM USB Connect tab
  (or any other serial tool) has the ECU open, this page cannot open it
  (and vice versa). Worth a line in the page footer / this README.
- **Reconnect behaviour:** after the first
  `requestPort()` the port stays *granted* to the site. Loss detection =
  the read stream ends (cable pulled, ECU reset). Recovery = no new user
  gesture: watch `connect`/`disconnect` events, poll `getPorts()` every
  ~2 s for the same port identity (vendor+product+serial match), then
  `port.open(115200)` again. `open()` does not require a gesture; only the
  initial `requestPort()` does.

## 3. What to build (proposed v1 spec)

A single self-contained static page, no framework, no build step:

- `console/index.html` — the whole site (inline `<style>` + `<script>`),
  so it works from `file://` and from any static host.

### Features

1. **Connect** button → `requestPort()` → open at 115200 8N1, no flow
   control. Cancelling the picker is a no-op (HDM:
   `PortPickerCancelledError`).
2. **Terminal** — monospace, one line per entry with `time · RX/TX · text`,
   auto-scroll that yields to manual scrolling (a "jump to bottom" button
   appears when scrolled up), and a hard cap of ~5000 kept entries
   (HDM constant `MAX_ENTRIES`).
3. **Command input** — Enter sends `text + '\r'` (CR-terminated, HDM
   convention), the sent command is echoed into the terminal as a TX line;
   cap ~4096 chars (`MAX_WRITE_CHARS`).
4. **Status line** — disconnected / connecting / connected (port
   vendor/product/serial + since) / reconnecting / port lost.
5. **Auto-reconnect** — as described in §2, no gesture, bounded retry loop
   (HDM polls every 2 s, no max attempts while the tab is open).
6. **Close** button — stop the read loop, close the port (idempotent,
   best-effort teardown like `WebUsbSerialPort.release`).
7. **"Reset ECU"** (RTS pulse via `setSignals`, 100 ms hold) — optional;
   hidden or disabled on macOS/Chrome where `setSignals` is
   unavailable, with a tooltip explaining why.
8. **Hint banner** — when connected but no data arrives, hint about the 1.x
   physical ESP switch (and the general "only one client may hold the port").

### Non-goals for v1 (deliberately out of scope)

- HDM hub/viewer streaming, sessions, history persistence (that is the HDM
  backend, not this page).
- Firmware flashing (ROM protocol: exclusive port ownership, esptool
  entry, MD5 validation, branch derivation) — much larger, and needs the
  main-server firmware source; revisit separately if ever wanted standalone.
- Auth/permissions (local page, local device).

## 4. Reference implementation (patterns to port, not copy)

From the HydraloopServer repo (the HDM USB Connect feature):

- `device-manager/frontend/src/app/usb-connect/web-usb-serial.service.ts`
  — port lifecycle, read loop, line extraction, reconnect helpers
  (`getInfo` / `findGrantedPort` / `connect`+`disconnect` events).
- `device-manager/frontend/src/app/usb-connect/usb-serial.types.ts`
  — `BAUD_RATE = 115200`, control-signal types, UI constants
  (`MAX_ENTRIES`, `MAX_WRITE_CHARS`, `USB_RECONNECT_POLL_MS`).
- `device-manager/frontend/src/app/usb-connect/usb-connect.component.html/.ts`
  — terminal/status/command UX (states, banners, jump-to-bottom, TX echo).

The standalone page is plain JavaScript (no Angular), so these become
small, dependency-free functions — expect a few hundred lines in one file.

## 5. Known limitations / risks

- Chromium-only in practice (Safari/iOS out; Firefox 151+ unverified in
  the field).
- macOS/Chrome: no DTR/RTS → no ECU reset from the page.
- Port exclusivity: one client at a time per ECU (HDM tab or another
  serial tool will block this page).
- `file://` origin port grants are per-file-origin; moving the file to a
  different path/origin loses the remembered port (the user re-selects it
  once).
- Baud rate is fixed at open time; a device that needs another rate would
  need a page reload or a new open.

## 6. Open questions (answer before implementing)

1. **Scope:** v1 = console + optional Reset button as specced above?
   (Firmware flash is assumed out of scope — confirm.)
2. **Single self-contained `index.html`** (recommended, supports
   double-click) or a small multi-file static site served via a local
   static server?
3. **Port picker:** keep it generic (any serial port the user picks) or
   pre-filter to the CP2102 bridge (`usbVendorId: 0x10C4`) so only Hydraloop
   adapters show?
4. **Distribution:** should `console/` be documented in the repo's top-level
   README (a short "USB serial console" section), or stay an internal
   tooling folder?
5. **Reset button:** include it (with the macOS gate) or drop it from v1?
