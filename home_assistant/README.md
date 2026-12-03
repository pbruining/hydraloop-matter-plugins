# Hydraloop Matter for Home Assistant

## Installation on Home Assistant OS

1. Install the ECU firmware. Copy `custom_components/hydraloop_matter` into Home Assistant's `custom_components/` folder.
2. Copy `matter_server/hydraloop-faults.mjs` into the **Matter Server app's configuration folder**, exposed as `addon_configs/core_matter_server/` on HAOS. Inside the app this is `/config/hydraloop-faults.mjs`.
3. In the Matter Server app's Configuration tab, add the following environment setting. Preserve existing entries. If `NODE_OPTIONS` already exists, append the two flags to that entry. Restart the Matter Server app and Home Assistant Core.

   ```yaml
   matter_server_env_vars:
     - NODE_OPTIONS=--experimental-import-meta-resolve --import=/config/hydraloop-faults.mjs
   ```

4. Pair the ECU with Home Assistant's Matter integration. For an existing paired ECU, use **Re-interview** on its Matter device page. Under **Settings > Devices & services > Add integration**, select **Hydraloop Matter**, then select the ECU by serial number.

The server model defines the fields of the Hydraloop vendor cluster for the matter.js server. The plugin uses the existing Matter fabric. These paths and options apply to the official Matter Server app 9.2.0. To uninstall the model, remove its startup option and restart the app before removing the file.

## Dashboard

After updating the integration, restart Home Assistant and reload the browser. Edit a dashboard, select **Add card > By card**, then search for **Hydraloop Matter**. The integration loads the card automatically. You can also add a **Manual** card with this configuration.

```yaml
type: custom:hydraloop-dashboard
```

The card discovers configured Hydraloop devices from Home Assistant's entity registry, including renamed entities. If you have more than one device, choose one in the card header. To dedicate a card to one ECU, add `device: <Home Assistant device ID>` to the YAML. The ID is the last part of the URL on that ECU's device page.

The tank gauges show **Cleaning tanks** (T1 and T2 combined) and **Reusable water** (T3). Select **Cleaning tanks** to see individual readings for each tank and any additional side. Select a tank, water counter, or fault row to open its details and history. Select **Cloud logging** to open the existing switch. **Diagnostics** expands to show the connection phase, connection attempts, errors, and memory readings. The card uses the data reported by your paired ECU over Matter.

**Recent self-cleaning** appears for 24 hours after a completed cleaning-tank or storage-tank self-cleaning cycle. It explains why recycling may be temporarily lower while the tanks refill. Select the notice for the completion time and history. The **Last self-cleaning** sensor on the ECU device page retains the latest recorded completion time.

**Today**, **This week**, and **This month** use the change in **Total recycled water** since the start of each period in Home Assistant's time zone. Weeks start on Monday. When there is no reading from the start of a period, the earliest available reading is used. **Last 30 days** takes today's bar from the **Today** sensor and earlier bars from Home Assistant Recorder. Select a day to see its date and volume. Gaps indicate dates without recorded statistics.

## ECU entities

**Active faults** shows `No active faults` or a description such as `Warning: UV lamp fault · Warning: Possible toilet leak`. The most severe faults appear first. Clicking it opens a history of these text states. Its `active_faults` attribute contains the full list with ECU code, ECU name, operator display name and severity. If the names exceed Home Assistant's state length limit, the summary shows how many more faults are active. A disconnected or unreadable list becomes unavailable. The plugin reads the ECU on startup, every 30 seconds and after a fault event.

**Fault count**, under Diagnostic, provides the numeric count. Upgrades from 1.1 retain the original numeric sensor's entity ID and history for existing automations. Select the entity by its display name **Active faults** for an operator-facing card. Its textual history starts when that entity is installed.

**Fault changed** publishes each `raised` or `cleared` change, with the same fields and the Matter `event_number`. The entity state is the last event timestamp. In an automation, trigger on a change of this entity and inspect `trigger.to_state.attributes.code` and `trigger.to_state.attributes.event_type`. A restored active list can contain a fault raised before Home Assistant connected.

| Code | Fault | Home Assistant severity |
| --- | --- | --- |
| 1 | Broken UV | warning |
| 2 | Broken transfer on either installed side | warning |
| 11 | Possible stuck-open release air valve or T2 air leak on either installed side | warning |
| 20 | Possible toilet leak | warning |
| 26 | Backup water valve stuck on T4 | warning |
| 27 | Backup water valve stuck on T3 | warning |
| 36 | Release air valve stuck closed on either installed side | warning |
| 47 | Transfer piping getting clogged on either installed side | warning |
| 104 | Ongoing leaking toilet/wash machine | error |
| 112 | T4 tank overflowing | critical |

The Hydraloop dashboard shows these alarms under **System health** when active. T4 overflow appears first and raises a persistent Home Assistant notification as soon as the critical Matter event arrives. The notification stays visible until dismissed, including after a brief overflow clears. The native Matter water leak entity remains available for automations that use the general distribution leak alarm. The plugin removes its previous UV, transfer and duplicate leak binary sensors on upgrade. Update automations that used those three plugin entities to use **Fault changed**, **Active faults** or the native moisture entity.

## Daily use on the ECU device page

Open **Settings > Devices & services > Devices** and select **Hydraloop** followed by the ECU serial number. **Controls** contains the Cloud logging and Bypass mode switches and the tank drain buttons on supported ECU firmware. **Sensors** shows cleaning status, tank levels and active faults. **Events** shows the most recent fault transition. **Diagnostic** includes the fault count and actual cloud connection state. The linked **Matter** device provides pairing and setup information and the native water leak sensor.

On the test PC the serial-numbered device also has a Home Assistant Template sensor called **Last fault change**. It shows a change such as “Raised · UV lamp fault”. Select the sensor to open its text history. Its own history starts when the helper is created. The existing **Fault changed** event retains its earlier records and remains the source for automations.

To add the same sensor on another installation, go to **Settings > Devices & services > Helpers > Create helper > Template > Sensor**. Name it **Last fault change**, choose the serial-numbered **Hydraloop Matter** device in the **Device** field, and enter the state template below. Replace the example entity ID with that ECU's **Fault changed** event entity ID.

```jinja
{% set e = 'event.your_ecu_fault_changed' %}
{% set action = state_attr(e, 'event_type') %}
{% set name = state_attr(e, 'display_name') %}
{{ (action | capitalize ~ ' · ' ~ name)[:255] if has_value(e) and action in ['raised', 'cleared'] and name else none }}
```

**Total recycled water**, **Recycled water today**, **Recycled water this week**, and **Recycled water this month** show the ECU's existing counters in liters. The sensors are created when the ECU exposes the recycled-water cluster and use the ECU's period boundaries.

**Cleaning tanks** is the combined T1 and T2 reading on ECUs with the process tank measurements cluster. Select it to see the combined leveled volume in liters and a gauge for each tank showing its live percentage and estimated liters. The combined and individual sensors keep their IDs for history and automations. On earlier firmware, individual tank levels remain available on the device page.

The ECU holds the last T2 sample taken after release air, T1 waste, or transfer has been on continuously for 20 seconds. The ECU restores its saved reading after reboot and updates it when a new sample qualifies. The plugin applies the Hydraloop dashboard's pressure-to-volume calibration. The percent spans the dashboard's usable range while liters include the volume below that range. The individual estimates use live pressures and the ECU's tank volume ratio, so their sum can differ from the held leveled reading. Under the integration's **Configure** menu select the tank hardware profile (2.x by default, 1.4/1.5 on older tanks). H600 shows the average of the two side percentages when both are available, with side A as the dashboard fallback. Its total liters are available once both sides have leveled.

T1 and T2 report percent of configured full height. T3 reports percent of usable volume. All three use Water Tank Level Monitoring. H600 side-B tanks now use endpoints 7 and 8 and retain their existing Home Assistant plugin entity IDs.

**Empty cleaning tanks** drains T1 and T2, cycling through both sides on H600. **Empty reusable water tank** drains T3. The Hydraloop card asks for confirmation before starting either cycle. The ECU closes each drain when its waste cycle finishes. These controls use the standard Matter Water Valve device type and Valve Configuration and Control cluster. The native Matter valve's **Close** control can stop a cycle. On a paired ECU, re-interview the Matter node after updating the firmware, then reload the Hydraloop integration.

**Bypass mode** starts the ECU’s existing timed bypass through standard Matter On/Off commands. Turn the switch off to cancel it early. The ECU automatically clears the request after up to six hours. The switch is available on the Hydraloop device page and dashboard after re-interviewing the Matter node and reloading the integration.

The controller also exposes cleaning status and cloud connection diagnostics. Connection phase codes are 0 (never attempted), 1 (connecting), 2 (connected), 3 (failed) and 4 (cancelled). Attempt timestamps are milliseconds since ECU boot. The cloud logging switch sends standard On or Off commands to endpoint 3 and reads back both the OnOff state and saved permission.

## Grouped fault verification

On November 30, 2026, the single-side USB ECU was tested with Home Assistant Core 2026.10.2 on HAOS 18.3 and Matter Server app 9.2.0. An isolated temporary USB fixture changed the reporting inputs without changing machine-control errors or actuating the hardware.

Home Assistant received all 12 expected numbered events in a sequence of individual and simultaneous raises and clears. The active code lists progressed through `[1]`, `[1, 2]`, `[1, 2, 104]`, `[1, 104]`, `[104]` and `[]`. Repeating the all-active input produced zero additional events. Raising all three together and clearing all three together each produced three distinct events. The native moisture entity followed the leak. After restarting Core with all three asserted, the integration recovered all three names, codes and severities. A separate short leak pulse produced both a raise and a clear between periodic reads.

The final production firmware was flashed back over USB with hash verification. Home Assistant reconnected to its existing fabric and showed 22 available plugin entities, zero active faults, the last leak-clear event and the native leak alarm clear. A production read returned T1 14%, T2 21% and T3 64%. Cloud logging was switched off, read back and restored to on. H600 side B and physical UV, transfer or leak failures were outside the bench test.

## Earlier hardware verification

On November 30, 2026, the previous individual-fault build was tested on the paired single-side ECU with Home Assistant Core 2026.10.2 on HAOS 18.3. Live tank values changed, the T3 reading matched USB, and the Home Assistant switch turned cloud logging off and on again with verified ECU readback and reconnection.
