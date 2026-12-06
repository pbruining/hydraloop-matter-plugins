# Hydraloop Matter plugins

## Prerequisites

### Supported Hydraloop

Use a **Hydraloop V2.0 or V2.1** with a serial number of `HA2221XXXX` or higher. Older Hydraloop versions are unsupported. Look for **S/N** on the label at the top-right corner of the device.

<details>
<summary>Show where to find the serial number</summary>

<img src="docs/hydraloop-serial-label.jpeg" width="420" alt="Hydraloop identification label with the serial number marked S/N above the barcode.">

</details>

### Home automation system

Have **Home Assistant OS** or **Homey Pro** set up at home. If you still need to set up a system, follow the official guide for your platform.

- [Install Home Assistant OS](https://www.home-assistant.io/installation/)
- [Set up Homey Pro](https://support.homey.app/hc/en-us/articles/9256599631388-Set-up-your-Homey-Pro)

## Prepare the Hydraloop for Matter pairing

1. Get your Matter pairing code from one of these sources.

   - **Email.** Find the code in the email you received from Hydraloop.
   - **Captive portal.** When the Hydraloop has no connection to your router, it starts its own Wi-Fi network. On a phone or computer, join the network named `Hydraloop-…` or `Hydraloop`. Open the captive portal and copy the code shown under **Matter pairing code**. If the portal does not open automatically, open `http://192.168.4.1` in your browser while connected to the Hydraloop Wi-Fi network.

     **Note.** If your Hydraloop is already connected to your router, temporarily turn off the router. Unplug the Hydraloop for one minute, then plug it back in while the router is still off. The captive portal should show up within 2 minutes. Turn the router back on after copying the code from the captive portal.
   - **USB serial console.** Connect the Hydraloop to a computer over USB and open the console in Chrome or Edge. Select **Connect** — the pairing code appears in the **Matter** panel (as text and as a QR code). See [USB serial console](#usb-serial-console).

2. Connect the Hydraloop to the same local network as Home Assistant or Homey. Matter discovery needs IPv6 and multicast DNS on that network. If you used the captive portal, reconnect your phone or computer to your local network before continuing.

   **Note.** After a reboot, an uncommissioned Hydraloop (one that has never been paired, or that was factory-reset) automatically opens a Matter commissioning window that stays open for 15 minutes. If you miss that window, restart the Hydraloop — or open a commissioning window on demand, for example via the [USB serial console](#usb-serial-console).

Continue with [Home Assistant](#home-assistant) or [Homey](#homey).

## Home Assistant

### Pair the Hydraloop

1. In Home Assistant OS, go to **Settings → Devices & services → Add integration**, select **Matter**, and accept the default connection option to install the official Matter Server app. If Matter is already configured, continue to step 2.

   <details>
   <summary>Show Add integration and the Matter search result</summary>

   ![Arrow pointing to Add integration](home_assistant/docs/setup/add-integration.png)

   ![Arrow pointing to Matter in the integration picker](home_assistant/docs/setup/select-matter.png)

   </details>

2. Before pairing, open **Settings → Apps → Matter Server → Configuration**, turn on **Enable test-net DCL usage**, and select **Save**. Then open the **Info** tab and select **Restart**.

   <details>
   <summary>Show the test-net DCL setting and Matter Server restart</summary>

   ![Arrow pointing to the Matter Server Configuration tab](home_assistant/docs/setup/matter-server-configuration.png)

   ![Arrow pointing to the enabled test-net DCL toggle](home_assistant/docs/setup/enable-test-net-dcl.png)

   ![Arrow pointing to Restart in the Matter Server app](home_assistant/docs/setup/restart-matter-server.png)

   </details>

3. In the Matter Server app's **Info** tab, select **Open Web UI**. In the dashboard, select **Commission node → Commission existing device**. This option pairs a device that's already on the local network, including an unpaired ECU. Enter the setup code in **Share code**, select **Commission**, and confirm that the Hydraloop appears under **Settings → Connectivity → Matter → Devices** in Home Assistant.

   <details>
   <summary>Show the commissioning screens and paired device</summary>

   ![Arrow pointing to Open Web UI in the Matter Server app](home_assistant/docs/setup/open-matter-server-web-ui.png)

   ![Arrow pointing to Commission node on the Matter Server dashboard](home_assistant/docs/setup/commission-node.png)

   ![Arrow pointing to Commission existing device](home_assistant/docs/setup/commission-existing-device.png)

   ![Numbered arrows pointing to the empty Share code field and Commission button](home_assistant/docs/setup/enter-share-code.png)

   ![Arrow pointing to the paired Hydraloop in the Matter Server node list](home_assistant/docs/setup/paired-hydraloop.png)

   </details>

If the ECU is paired to another Matter controller, you can open a sharing window there and use its sharing code. Skip pairing if the ECU already appears under Home Assistant's **Matter → Devices**. [Home Assistant Matter guide](https://www.home-assistant.io/integrations/matter/)

### Install and connect the Hydraloop Matter plugin

1. Copy the [hydraloop_matter integration folder](home_assistant/custom_components/hydraloop_matter) to `/config/custom_components/hydraloop_matter` on Home Assistant OS. Create `custom_components` if needed.
2. Copy [hydraloop-faults.mjs](home_assistant/matter_server/hydraloop-faults.mjs) to the Matter Server app's configuration folder, `addon_configs/core_matter_server/`. Inside that app the file is `/config/hydraloop-faults.mjs`.

   <details>
   <summary>Show where to copy the plugin files</summary>

   ![Arrows mapping the integration folder and Matter Server model from this repository to their destinations on Home Assistant OS](home_assistant/docs/setup/copy-plugin-files.png)

   </details>

3. In the Matter Server app's **Configuration** tab, add the entry shown below under **Matter Server environment variables**, then select **Save**. Preserve other environment variables. If `NODE_OPTIONS` already exists, edit it to append the two flags.

   ```yaml
   matter_server_env_vars:
     - NODE_OPTIONS=--experimental-import-meta-resolve --import=/config/hydraloop-faults.mjs
   ```

   <details>
   <summary>Show the Matter Server environment variables</summary>

   ![Arrow pointing to the NODE_OPTIONS entry in Matter Server environment variables](home_assistant/docs/setup/matter-server-environment-variables.png)

   </details>

4. Restart the Matter Server app from its **Info** tab. In Home Assistant, go to **Settings → System**, select the restart icon, and choose **Restart Home Assistant**. If the Hydraloop was paired before the server model was installed, open its native Matter device page and choose **Re-interview device** from the device menu.

   <details>
   <summary>Show the Home Assistant restart and Matter device re-interview controls</summary>

   ![Arrow pointing to the restart icon at the top of System settings](home_assistant/docs/setup/home-assistant-restart-icon.png)

   ![Arrow pointing to Restart Home Assistant in the restart dialog](home_assistant/docs/setup/restart-home-assistant.png)

   ![Arrow pointing to Re-interview device in the Matter device menu](home_assistant/docs/setup/reinterview-device.png)

   </details>

5. In **Settings → Devices & services → Add integration**, select **Hydraloop Matter**. Choose the paired ECU by serial number under **Commissioned ECU**, then select **Submit**. Open the serial-numbered Hydraloop device page and confirm that tank readings and active faults appear.

   <details>
   <summary>Show integration setup and the live sensor readings</summary>

   ![Arrow pointing to Hydraloop Matter in the integration picker](home_assistant/docs/setup/select-hydraloop-matter.png)

   ![Numbered arrows pointing to the ECU choice with the serial number masked and the Submit button](home_assistant/docs/setup/select-hydraloop-ecu.png)

   ![Arrows pointing to Active faults and T3 tank level on the Hydraloop device page](home_assistant/docs/setup/hydraloop-sensors.png)

   </details>

### Create the Hydraloop dashboard

1. In Home Assistant, go to **Settings → Dashboards**. Select **Add dashboard → New dashboard from scratch**. Enter **Hydraloop** as the title, leave **Add to sidebar** switched on, and select **Create**.

   <details>
   <summary>Show how to create the dashboard and add it to the sidebar</summary>

   ![Arrow pointing to Add dashboard in Home Assistant dashboard settings](home_assistant/docs/setup/dashboard-add.png)

   ![Arrow pointing to New dashboard from scratch](home_assistant/docs/setup/dashboard-from-scratch.png)

   ![Numbered arrows pointing to the Hydraloop title, Add to sidebar switch, and Create button](home_assistant/docs/setup/dashboard-name-and-sidebar.png)

   </details>

2. Open **Hydraloop** from the sidebar and select **Edit dashboard** (the pencil icon). Select **Add card** (the plus sign) in the new section. Switch to **By card**, search for **Hydraloop Matter**, and select the card. Select **Save** to keep the default card settings, then select **Done** to exit edit mode.

   <details>
   <summary>Show how to add and save the Hydraloop Matter card</summary>

   ![Numbered arrows pointing to Hydraloop in the sidebar and the Edit dashboard pencil](home_assistant/docs/setup/dashboard-open-and-edit.png)

   ![Arrow pointing to the plus sign for Add card in the new dashboard section](home_assistant/docs/setup/dashboard-add-card.png)

   ![Numbered arrows pointing to the By card tab and the Hydraloop Matter card search result](home_assistant/docs/setup/dashboard-choose-card.png)

   ![Arrow pointing to Save in the Hydraloop Matter card configuration](home_assistant/docs/setup/dashboard-save-card.png)

   ![Arrow pointing to Done in the dashboard edit toolbar](home_assistant/docs/setup/dashboard-done.png)

   </details>

3. If an existing **Hydraloop** dashboard is missing from the sidebar, go to **Settings → Dashboards**. On the **Hydraloop** row, open the **Overflow menu** (⋮) and select **Edit**. Turn on **Add to sidebar**, then select **Update**. Open **Hydraloop** from the sidebar to see the tank gauges and system health.

   <details>
   <summary>Show how to restore the sidebar tab for an existing dashboard</summary>

   ![Numbered arrows pointing to the Hydraloop row's Overflow menu and Edit option](home_assistant/docs/setup/dashboard-sidebar-menu.png)

   ![Numbered arrows pointing to Add to sidebar and Update in the Hydraloop dashboard settings](home_assistant/docs/setup/dashboard-sidebar-setting.png)

   </details>

The screenshots show Home Assistant OS with Matter Server app 9.3.0.

See the [Home Assistant guide](home_assistant/README.md) for dashboard options and supported entities.

## Homey

The Homey plugin is the [`com.hydraloop.matter` app](homey/com.hydraloop.matter).
Unlike the Home Assistant integration, it does not rely on Homey's native Matter
support: the app runs its own Matter controller inside the Homey, so it can expose
the Hydraloop data points that Homey's built-in Matter integration does not map
yet.

### Install the app

The app is not in the Homey app store yet. Install it on your Homey Pro with the
[Homey CLI](https://developers.homey.app/docs/Homey-CLI-Setup) on a computer on
the same network:

1. From the `homey/com.hydraloop.matter` folder of this repository, run
   `homey app run -r`. The `-r` flag runs the app on the Homey Pro itself, which
   is required because Matter discovery needs the controller and the Hydraloop on
   the same network segment.
2. Wait until the output shows `Homey App com.hydraloop.matter successfully installed`.

### Pair the Hydraloop

1. Make sure the Hydraloop is connected to the same local network as the Homey
   Pro. Matter discovery needs IPv6 and multicast DNS on that network.
2. If the Hydraloop is already commissioned to another Matter controller (for
   example Homey's built-in Matter support), open a commissioning window on it
   first: in the Hydraloop Device Manager, open **Matter → Commissioning
   window**, or send USB serial command `E` (HDM command `45`). The window stays
   open for 5 minutes.
3. Get the 11-digit Matter pairing code. See [Prepare the Hydraloop for Matter
   pairing](#prepare-the-hydraloop-for-matter-pairing).
4. In Homey, go to **Devices → Add device**, select **Hydraloop (Matter)**, and
   enter the pairing code. Commissioning can take up to a couple of minutes; when
   it finishes, the Hydraloop appears under **Devices**.

### What the device shows

| Capability | Shows |
|---|---|
| Problem alert | Any active fault (water leak on older firmware, UV lamp, transfer, …) |
| Upper tank volume | T1 + T2 process water in liters (calibrated per hardware profile) |
| Upper tank level | T1 + T2 level in percent |
| Lower tank level | T3 level in percent |
| Lower tank volume | T3 water in liters |
| Water meter | Total recycled water in m³ |
| Cloud logging | The device's cloud logging switch |

The device also goes **online/offline** with the Matter connection state, and the
**A Hydraloop fault changed** flow trigger fires for every fault that is raised or
cleared.

### Hardware profile

The tank volumes are calibrated per hardware profile. The device setting
**Hydraloop hardware profile** defaults to `V2_0` (2.x hardware); select `V1_5`
for 1.4/1.5 hardware.

### Troubleshooting

- **Device not found, or pairing times out.** The Homey Pro must be on the same
  local network segment as the Hydraloop, and the commissioning window must still
  be open (5 minutes). Open a new window and try again.
- **No readings after pairing.** The initial state read and the 30-second poll
  fill in the capabilities; give it a minute.

For the technical details (Matter internals, the full capability mapping,
development), see the [Homey app guide](homey/com.hydraloop.matter/README.md).

## USB serial console

The folder `console` contains **`index.html`** — a standalone web page that
opens the ECU's USB serial console directly in the browser via the
[Web Serial API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Serial_API).
There is no backend: the page talks to the ECU over USB. Use it to read the
ECU's console output, send serial commands, get the Matter pairing code, put
the ECU in Matter pairing mode, and change the WiFi credentials.

You can open the console from the hosted page at
<https://pbruining.github.io/hydraloop-matter-plugins/> or from the local
`console/index.html` file — both are the same self-contained page.

### Supported browsers

| Browser | Supported |
|---|---|
| Chrome, Edge, Opera (desktop) | Yes (Chromium-based, Chrome 89+) |
| Chrome for Android | Yes (148+) |
| Firefox | Reported from 151+ — verify on your browser before relying on it |
| Safari (macOS/iOS) | No |
| Firefox for Android | No |

The page is fully self-contained and runs from disk: open
`console/index.html` in your browser (for example by double-clicking the
file). No server, installation, or build step is required.

### Connect the ECU to your computer

- **2.x Hydraloop (V2.0/V2.1):** the USB-C connector is on the outside of the
  housing. Connect a USB cable directly — no need to open the housing.
- **1.x Hydraloop (1.4, 1.5, …):** the USB connector is inside the housing.
  Open the housing and connect the USB cable, then move the physical
  **A/B switch** on the ECU to the **ESP** side. The serial console (and USB
  firmware flashing) only works in that position; move the switch back to the
  ATmega side when you are done. 2.x ECUs have a single ESP32 and no switch.

The ECU's USB-serial bridge needs the [Silicon Labs USB-to-UART Bridge VCP
driver](https://www.silabs.com/software-and-tools/usb-to-uart-bridge-vcp-drivers)
on macOS and Windows.

### Use the console

1. Open the console in Chrome or Edge — the hosted page or the local
   `console/index.html` file — and select **Connect**.
2. Choose the ECU's serial port in the port picker (usually a CP2102
   USB-serial bridge) and confirm. The page opens the port at 115200 baud
   (8N1).
3. The panels above the terminal fill in automatically: the **Matter** panel
   shows the 11-digit pairing code with a QR code, and the **Network** panel
   shows the ECU's address and the WiFi network it is connected to. The
   terminal shows the ECU's console output.
4. Type commands in the command bar; **Enter** (or **Send**) sends the
   command. **ESC** sends the raw 0x1B control character, which cancels a
   running WiFi setup.
5. **Close** disconnects the port. If the ECU reboots or the cable is
   unplugged, the page reconnects automatically — no new permission is
   needed.

Notes:

- Only one program can hold the ECU's serial port at a time. If the HDM
  Device Manager's **USB Connect** tab (or another serial tool) has the port
  open, this page cannot connect, and vice versa.

### Matter: pairing code and pairing mode

The **Matter** panel shows the ECU's 11-digit Matter pairing code and a QR
code of it. The code is fetched automatically after connecting (and is also
printed in the terminal), and the **refresh** button fetches it again. Use
the **copy** button to paste the code into Home Assistant or Homey.

- **activate pairing** — puts the ECU in Matter pairing mode: opens a
  5-minute Matter commissioning window and fetches the pairing code again.
  The panel shows how long the window stays open. Commission the device
  within those 5 minutes (see [Home Assistant](#home-assistant) or
  [Homey](#homey)).

The panel and buttons work on Matter-enabled ECUs; the ECU prints its
response in the terminal.

### WiFi settings

The **WiFi settings** panel changes the WiFi credentials of the ECU: enter
the new network name (SSID) and password (blank for an open network), then
select **Set WiFi**. The ECU saves the credentials and connects to verify
(up to 30 seconds); the status line reports success or failure. **Force set
WiFi** saves the credentials first and connects afterwards — use it when the
network is not reachable yet: if the connection fails, the ECU keeps the new
credentials and keeps trying to reconnect.
