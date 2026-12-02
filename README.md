# Hydraloop Matter plugins

## Home Assistant

### Pair the Hydraloop

1. Have the Hydraloop ECU and connected to the same local network as Home Assistant (no internet needed). Matter discovery needs IPv6 and multicast DNS on that network.
2. In Home Assistant OS, go to **Settings → Devices & services → Add integration**, select **Matter**, and accept the default connection option to install the official Matter Server app. For test firmware that uses development attestation certificates, turn on **Enable test-net DCL usage** in the app's **Configuration** tab and restart the app. Select **Open Web UI** to reach its dashboard.
3. To get access to the Matter connection code, as existing user, see your email.
4. In the Matter Server dashboard, select **Commission node → Commission existing device**. This option pairs a device that's already on the local network, including an unpaired ECU. Enter the setup code in **Share code**, select **Commission**, and confirm that the Hydraloop appears under **Settings → Connectivity → Matter → Devices** in Home Assistant.

If the ECU is paired to another Matter controller, you can open a sharing window there and use its sharing code. Skip pairing if the ECU already appears under Home Assistant's **Matter → Devices**. [Home Assistant Matter guide](https://www.home-assistant.io/integrations/matter/)

### Install and connect the Hydraloop Matter plugin

1. Copy the [hydraloop_matter integration folder](home_assistant/custom_components/hydraloop_matter) to `/config/custom_components/hydraloop_matter` on Home Assistant OS.
2. Copy [hydraloop-faults.mjs](home_assistant/matter_server/hydraloop-faults.mjs) to the Matter Server app's configuration folder, `addon_configs/core_matter_server/`. Inside that app the file is `/config/hydraloop-faults.mjs`.
3. In the Matter Server app's **Configuration** tab, add the setting below. Preserve other environment variables. If `NODE_OPTIONS` already exists, append the two flags to that entry. This setup was tested with Matter Server app 9.2.0.

   ```yaml
   matter_server_env_vars:
     - NODE_OPTIONS=--experimental-import-meta-resolve --import=/config/hydraloop-faults.mjs
   ```

4. Restart the Matter Server app, then restart Home Assistant. If the Hydraloop was paired before the server model was installed, open its native Matter device page and choose **Re-interview** from the device menu.
5. In **Settings → Devices & services → Add integration**, select **Hydraloop Matter**, choose the paired ECU by serial number, and finish setup. Open the serial-numbered Hydraloop device page to check that tank readings and active faults appear.

See the [Home Assistant guide](home_assistant/README.md) for dashboard setup and supported entities.

## Homey

See the [Homey app guide](homey/com.hydraloop.matter/README.md).
