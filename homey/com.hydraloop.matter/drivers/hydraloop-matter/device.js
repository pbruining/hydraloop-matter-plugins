'use strict';

const Homey = require('homey');
const { OnOffCluster, ValveConfigurationAndControlCluster } = require('@project-chip/matter.js/cluster');

const {
  ENDPOINTS,
  CLUSTERS,
  ONOFF_ATTRIBUTES,
  VALVE_ATTRIBUTES,
  TANK_ATTRIBUTES,
  DIAGNOSTIC_ATTRIBUTES,
  PROCESS_TANK_ATTRIBUTES,
  RECYCLED_WATER_ATTRIBUTES,
  CLEANING_ATTRIBUTES,
  FAULT_ATTRIBUTES,
  FAULT_EVENT_ID,
  FAULT_CODES,
  FAULT_SEVERITIES,
  FAULT_DISPLAY_NAMES,
} = require('../../lib/hydraloop-data');

const { tankReadings, PROFILES, t3Volume, t3ProfileKey } = require('../../lib/tank-calibration');

// Polling interval, matching the Home Assistant integration (30 s). The
// Matter subscription pushes attribute reports in real time; the poll is a
// safety net (and the initial full state read).
const POLL_INTERVAL_MS = 30 * 1000;

// Drain valves are standard ValveConfigurationAndControl endpoints appended
// by the firmware after the tank endpoints: H300 -> 7 + 8, H600 -> 9 + 10.
// The bypass-mode OnOff endpoint (firmware 9.25.15+) is 9 on H300 and 11 on
// H600. Older firmware exposes neither; those paths produce per-path error
// reports, which are ignored.
const VALVE_ENDPOINT_CANDIDATES = [7, 8, 9, 10];
const BYPASS_ENDPOINT_CANDIDATES = [9, 11];

// Matter.js PairedNode states (see @project-chip/matter.js PairedNode).
const NODE_STATE = {
  Connected: 0,
  Disconnected: 1,
  Reconnecting: 2,
  WaitingForDeviceDiscovery: 3,
};

const FAULT_SEVERITY_LABELS = {
  [FAULT_SEVERITIES.error]: 'error',
  [FAULT_SEVERITIES.warning]: 'warning',
  [FAULT_SEVERITIES.silentProblem]: 'silent problem',
};

/** Attribute path key, the same `endpoint/cluster/attribute` format the Home
 * Assistant matter-server integration uses (decimal ids). */
const key = (endpoint, cluster, attribute) => `${endpoint}/${cluster}/${attribute}`;

/**
 * All attribute paths this app reads from the Hydraloop. Paths that do not
 * exist on a node (e.g. the side-B endpoints on a single-side ECU) simply
 * produce per-path error reports, which are ignored.
 */
function pollPaths() {
  const paths = [];

  // Tank fill percentages (WaterTankLevelMonitoring / Condition).
  for (const endpoint of [
    ENDPOINTS.tankT3,
    ENDPOINTS.tankT1,
    ENDPOINTS.tankT2,
    ENDPOINTS.tankT1SideB,
    ENDPOINTS.tankT2SideB,
  ]) {
    paths.push({
      endpointId: endpoint,
      clusterId: CLUSTERS.waterTankLevelMonitoring,
      attributeId: TANK_ATTRIBUTES.condition,
    });
  }

  // Process tank (T1 + T2) measurements, standard endpoint 6 and
  // H600 side-B endpoint 8.
  for (const endpoint of [ENDPOINTS.tankT2, ENDPOINTS.tankT2SideB]) {
    for (const attributeId of [
      PROCESS_TANK_ATTRIBUTES.t1Pressure,
      PROCESS_TANK_ATTRIBUTES.t2Pressure,
      PROCESS_TANK_ATTRIBUTES.leveledT2,
      PROCESS_TANK_ATTRIBUTES.volumeRatio,
    ]) {
      paths.push({ endpointId: endpoint, clusterId: CLUSTERS.hydraloopProcessTanks, attributeId });
    }
  }

  // Recycled water counter. The ECU exposes the running total only; the
  // today/week/month counters are derived from per-day baselines of that
  // total (see recycledPeriods).
  paths.push({ endpointId: ENDPOINTS.server, clusterId: CLUSTERS.hydraloopRecycledWater, attributeId: RECYCLED_WATER_ATTRIBUTES.total });

  // HDM/cloud connection diagnostics (attribute 0..15).
  for (let attributeId = 0; attributeId <= DIAGNOSTIC_ATTRIBUTES.cloudLoggingEndpointRam; attributeId += 1) {
    paths.push({ endpointId: ENDPOINTS.server, clusterId: CLUSTERS.hydraloopDiagnostics, attributeId });
  }

  // Active faults, cleaning status, cloud logging state, and the root
  // endpoint vendor name (identification).
  paths.push({ endpointId: ENDPOINTS.server, clusterId: CLUSTERS.hydraloopFaults, attributeId: FAULT_ATTRIBUTES.activeFaults });
  paths.push({ endpointId: ENDPOINTS.server, clusterId: CLUSTERS.hydraloopCleaning, attributeId: CLEANING_ATTRIBUTES.status });
  paths.push({ endpointId: ENDPOINTS.server, clusterId: CLUSTERS.hydraloopCleaning, attributeId: CLEANING_ATTRIBUTES.lastSelfCleaning });
  paths.push({ endpointId: ENDPOINTS.cloudLogging, clusterId: CLUSTERS.onOff, attributeId: ONOFF_ATTRIBUTES.state });

  // Drain valve states (H300 endpoints 7+8, H600 endpoints 9+10) and the
  // bypass-mode OnOff state (H300 endpoint 9, H600 endpoint 11).
  for (const endpointId of VALVE_ENDPOINT_CANDIDATES) {
    paths.push({ endpointId, clusterId: CLUSTERS.valveConfigurationAndControl, attributeId: VALVE_ATTRIBUTES.currentState });
  }
  for (const endpointId of BYPASS_ENDPOINT_CANDIDATES) {
    paths.push({ endpointId, clusterId: CLUSTERS.onOff, attributeId: ONOFF_ATTRIBUTES.state });
  }
  paths.push({ endpointId: ENDPOINTS.root, clusterId: CLUSTERS.basicInformation, attributeId: 3 });

  return paths;
}

/**
 * Device representing one Hydraloop ECU, commissioned to this app's Matter
 * fabric during pairing (see driver.js onPair).
 *
 * Capability mapping (v0.2, ported from the Home Assistant integration):
 *
 *   availability          - the node's Matter connection state (via
 *                           setAvailable()/setUnavailable(); Homey has no
 *                           generic "online" capability)
 *   alarm_problem         - any active fault (water leak on older firmware,
 *                           UV lamp, transfer, ...; there is no dedicated
 *                           water alarm — the ECU stopped reporting leaks)
 *   measure_tank_volume_t1t2 - combined T1 + T2 process tank volume in liters
 *                           (calibrated pressure -> volume per hardware
 *                           profile; requires the 0xFFF1FC05 cluster)
 *   meter_water           - total recycled water in m3 (counter 0xFFF1FC07
 *                           attribute 0, liters / 1000)
 *   hydraloop_cloud_logging - the "cloud logging" switch (endpoint 3 OnOff)
 *   hydraloop_drain_cleaning_tanks - one-shot button that opens the
 *                           cleaning tank drain valve (T1+T2)
 *   hydraloop_drain_reusable_tank  - one-shot button that opens the
 *                           reusable tank drain valve (T3)
 *   hydraloop_cleaning_status - the self-cleaning routine (vendor cluster
 *                           0xFFF1FC02 attribute 0, enum-mapped)
 *   hydraloop_cloud_connected - HDM/cloud connection state (diagnostics
 *                           0xFFF1FC01 attribute 1)
 *   hydraloop_recycled_today/_week/_month - period counters (0xFFF1FC07
 *                           attributes 1-3, liters)
 *   hydraloop_draining      - a drain valve is open (ValveConfigurationAndControl
 *                           currentState 1/2 on a drain endpoint)
 *   hydraloop_bypass_mode   - the "Bypass mode" OnOff endpoint (firmware
 *                           9.25.15+; added/removed at runtime)
 *
 * Device setting:
 *   drain_action          - one-shot "empty tank" command (drain valve open,
 *                           verified by valve state)
 *
 * Flow trigger:
 *   fault_changed         - fired when the active fault set changes
 *                           (each fault raised / cleared separately)
 */
module.exports = class HydraloopMatterDevice extends Homey.Device {
  get nodeId() {
    return this.getData().nodeId;
  }

  async onInit() {
    this.data = {}; // "endpoint/cluster/attribute" -> value
    this.extendedData = {}; // extended data points for flow cards
    this.activeFaultCodes = new Set();
    this.vendorNameLogged = false;

    await this.migrateInsightsCapabilities();
    await this.removeAlarmWaterCapability();
    await this.migrateInfoPointCapabilities();
    await this.migrateLatestCapabilities();
    await this.migrateCloudLoggingCapability();
    await this.migrateRecycledInsightsCapabilities();

    this.registerCapabilityListener('hydraloop_cloud_logging', async (value) => {
      try {
        this.log(`Cloud logging switch: ${value ? 'on' : 'off'} (user request)`);
        await this.setCloudLogging(!!value);
      } catch (error) {
        this.error(`Could not change the cloud logging switch: ${error.message}`);
        try {
          await this.setCapabilityValue('hydraloop_cloud_logging', !value);
        } catch {
          // keep the reported state as the last known truth
        }
      }
    });

    this.registerCapabilityListener('hydraloop_bypass_mode', async (value) => {
      try {
        this.log(`Bypass mode switch: ${value ? 'on' : 'off'} (user request)`);
        await this.setBypass(!!value);
      } catch (error) {
        this.error(`Could not change the bypass mode: ${error.message}`);
        try {
          await this.setCapabilityValue('hydraloop_bypass_mode', !value);
        } catch {
          // keep the reported state as the last known truth
        }
      }
    });

    this.registerCapabilityListener('hydraloop_drain_cleaning_tanks', async (value) => {
      try {
        if (value) {
          this.log('Empty cleaning tanks button pressed: opening the cleaning tank drain valve');
          await this.runDrain('cleaning_tanks');
        }
        // One-shot action: flip back to off; the "Tanks leegmaken" tile
        // shows the live valve state while the water runs out.
        await this.setCapabilityValue('hydraloop_drain_cleaning_tanks', false);
      } catch (error) {
        this.error(`Could not empty the cleaning tanks: ${error.message}`);
        try {
          await this.setCapabilityValue('hydraloop_drain_cleaning_tanks', false);
        } catch {
          // keep the reported state as the last known truth
        }
      }
    });

    this.registerCapabilityListener('hydraloop_drain_reusable_tank', async (value) => {
      try {
        if (value) {
          this.log('Empty reusable tank button pressed: opening the reusable tank drain valve');
          await this.runDrain('reusable_tank');
        }
        await this.setCapabilityValue('hydraloop_drain_reusable_tank', false);
      } catch (error) {
        this.error(`Could not empty the reusable tank: ${error.message}`);
        try {
          await this.setCapabilityValue('hydraloop_drain_reusable_tank', false);
        } catch {
          // keep the reported state as the last known truth
        }
      }
    });

    this.connectAndSubscribe();
  }

  /**
   * One-time migration: re-add the four tank capabilities so the device
   * instance picks up their current definition (including
   * `insights: true`).
   *
   * Devices paired before the insights flag was added keep capability
   * instances created without it, and Homey does not record Insights data
   * for those — even though the tiles show up. Re-adding recreates the
   * instances from the current manifest. The capabilities have no flow
   * cards and their values return on the next Matter poll, so the
   * interruption is a couple of seconds.
   */
  async migrateInsightsCapabilities() {
    const INSIGHTS_CAPABILITIES = [
      'measure_tank_level_t1t2',
      'measure_tank_level_t3',
      'measure_tank_volume_t1t2',
      'measure_tank_volume_t3',
    ];
    try {
      if (this.getStoreValue('insightsMigrated')) return;
      for (const capabilityId of INSIGHTS_CAPABILITIES) {
        if (this.hasCapability(capabilityId)) {
          await this.removeCapability(capabilityId);
        }
        await this.addCapability(capabilityId);
        this.log(`Insights migration: re-added ${capabilityId}`);
      }
      await this.setStoreValue('insightsMigrated', true);
    } catch (error) {
      this.error(`Insights migration failed (will retry on next app start): ${error.message}`);
    }
  }

  /**
   * One-time migration: remove the obsolete `alarm_water` capability from
   * already paired devices. The ECU stopped reporting water leaks, the
   * capability left the driver, and any fault (leak included, on firmware
   * that still reports it) now surfaces as `alarm_problem`.
   */
  async removeAlarmWaterCapability() {
    try {
      if (this.getStoreValue('alarmWaterRemoved')) return;
      if (this.hasCapability('alarm_water')) {
        await this.removeCapability('alarm_water');
        this.log('Migration: removed the obsolete alarm_water capability');
      }
      await this.setStoreValue('alarmWaterRemoved', true);
    } catch (error) {
      this.error(`alarm_water migration failed (will retry on next app start): ${error.message}`);
    }
  }

  /**
   * One-time migration: add the capabilities introduced by the "all info
   * points" update (cloud connected, recycled period counters, draining)
   * to already paired devices, whose capability list is frozen from the
   * pairing-time manifest. The bypass capability is handled dynamically
   * by syncBypassCapability.
   */
  async migrateInfoPointCapabilities() {
    const INFO_POINT_CAPABILITIES = [
      'hydraloop_cloud_connected',
      'hydraloop_recycled_today',
      'hydraloop_recycled_week',
      'hydraloop_recycled_month',
      'hydraloop_draining',
    ];
    try {
      if (this.getStoreValue('infoPointsMigrated')) return;
      for (const capabilityId of INFO_POINT_CAPABILITIES) {
        if (!this.hasCapability(capabilityId)) {
          await this.addCapability(capabilityId);
          this.log(`Info points migration: added ${capabilityId}`);
        }
      }
      await this.setStoreValue('infoPointsMigrated', true);
    } catch (error) {
      this.error(`Info points migration failed (will retry on next app start): ${error.message}`);
    }
  }

  /**
   * Migration for devices paired before the latest capability additions:
   * the per-device capability list is frozen at pairing time, so add any
   * capability that is in the current manifest but not yet on the device
   * (idempotent — a freshly paired device already has the full list).
   */
  async migrateLatestCapabilities() {
    const LATEST_CAPABILITIES = [
      'hydraloop_drain_cleaning_tanks',
      'hydraloop_drain_reusable_tank',
      'hydraloop_cleaning_status',
      'hydraloop_fault_code',
      'hydraloop_fault_message',
    ];
    try {
      for (const capabilityId of LATEST_CAPABILITIES) {
        if (!this.hasCapability(capabilityId)) {
          await this.addCapability(capabilityId);
          this.log(`Migration: added the ${capabilityId} capability`);
        }
      }
      // The original single "Leeg tanks" button was split into one per
      // tank; remove the combined one so it does not linger on the
      // screen. Note: hydraloop_drain_tanks.json stays in the app
      // package (but out of the driver manifest) because the SDK
      // validates removeCapability against the app's capability list;
      // it can be deleted once every paired device has been migrated.
      if (this.hasCapability('hydraloop_drain_tanks')) {
        await this.removeCapability('hydraloop_drain_tanks');
        this.log('Migration: removed the combined drain button (split per tank)');
      }
    } catch (error) {
      this.log(`Could not migrate the latest capabilities: ${error.message}`);
    }
  }

  /**
   * One-time migration: cloud logging moved from the built-in `onoff`
   * capability (Homey renders a quick-action power button for it on the
   * home-screen card) to a dedicated boolean capability without that
   * button. Cloud logging is a consequential action and should not sit on
   * the card like a light switch.
   */
  async migrateCloudLoggingCapability() {
    try {
      if (!this.hasCapability('hydraloop_cloud_logging')) {
        await this.addCapability('hydraloop_cloud_logging');
        this.log('Migration: added the hydraloop_cloud_logging capability');
      }
      if (this.hasCapability('onoff')) {
        await this.removeCapability('onoff');
        this.log('Migration: removed the built-in onoff capability (no power button on the card)');
      }
    } catch (error) {
      this.log(`Cloud logging migration: ${error.message}`);
    }
  }

  /**
   * One-time migration: the recycled period counters moved to
   * `insights: true` and rolling-window labels (24h / 7 days / 30 days),
   * so re-add the three capabilities so the device instance picks up the
   * current definition (same reason as migrateInsightsCapabilities).
   */
  async migrateRecycledInsightsCapabilities() {
    const RECYCLED_INSIGHTS_CAPABILITIES = [
      'hydraloop_recycled_today',
      'hydraloop_recycled_week',
      'hydraloop_recycled_month',
    ];
    try {
      if (this.getStoreValue('recycledInsightsMigrated')) return;
      for (const capabilityId of RECYCLED_INSIGHTS_CAPABILITIES) {
        if (this.hasCapability(capabilityId)) {
          await this.removeCapability(capabilityId);
        }
        await this.addCapability(capabilityId);
        this.log(`Migration: re-added ${capabilityId} (insights + rolling window labels)`);
      }
      await this.setStoreValue('recycledInsightsMigrated', true);
    } catch (error) {
      this.error(`Recycled insights migration failed (will retry on next app start): ${error.message}`);
    }
  }

  async onAdded() {
    this.log(`Hydraloop device added (node ${this.nodeId})`);
    // A freshly paired device already has the current capability set from
    // the manifest; mark it so the one-time migrations in onInit are
    // skipped.
    try {
      if (!this.getStoreValue('insightsMigrated')) {
        await this.setStoreValue('insightsMigrated', true);
      }
      if (!this.getStoreValue('alarmWaterRemoved')) {
        await this.setStoreValue('alarmWaterRemoved', true);
      }
      if (!this.getStoreValue('infoPointsMigrated')) {
        await this.setStoreValue('infoPointsMigrated', true);
      }
      if (!this.getStoreValue('recycledInsightsMigrated')) {
        await this.setStoreValue('recycledInsightsMigrated', true);
      }
    } catch {
      // non-fatal: the migrations in onInit are harmless no-ops here
    }
    this.connectAndSubscribe();
  }

  onSettings(settings) {
    if (settings.tank_profile !== undefined) {
      this.log(`Tank calibration profile changed to ${settings.tank_profile}`);
      this.applyAll();
    }
    if (settings.drain_action !== undefined && settings.drain_action !== 'none') {
      this.log(`Drain action requested: ${settings.drain_action}`);
      // Reset the dropdown so the same action can be re-triggered and the
      // UI does not suggest the action is still pending.
      this.setSettingValue('drain_action', 'none');
      this.runDrain(settings.drain_action).catch((error) => {
        this.error(`Drain action failed: ${error.message}`);
      });
    }
  }

  async onDeleted() {
    this.log(`Hydraloop device removed (node ${this.nodeId})`);
    this.cleanup();
    const controller = this.driver.matterController;
    if (controller && controller.isRunning) {
      try {
        await controller.removeNode(this.nodeId);
        this.log(`Decommissioned Hydraloop node ${this.nodeId} from the fabric`);
      } catch (error) {
        this.log(`Could not decommission node ${this.nodeId}: ${error.message}`);
      }
    }
  }

  cleanup() {
    if (this.pollTimer) {
      this.homey.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.stateSubscription && this.matterNode) {
      this.matterNode.events.stateChanged.off(this.stateSubscription);
      this.stateSubscription = null;
    }
    if (this.attributeSubscription && this.matterNode) {
      this.matterNode.events.attributeChanged.off(this.attributeSubscription);
      this.attributeSubscription = null;
    }
    if (this.eventSubscription && this.matterNode) {
      this.matterNode.events.eventTriggered.off(this.eventSubscription);
      this.eventSubscription = null;
    }
    this.matterNode = null;
  }

  async connectAndSubscribe() {
    if (this.matterNode) return; // idempotent (onInit + onAdded)

    const controller = this.driver.matterController;
    if (!controller || !controller.isRunning) {
      this.log('Matter controller is not running; cannot connect');
      await this.setAvailableSafe(false, 'Matter controller is not running');
      return;
    }

    try {
      const node = await controller.getNode(BigInt(this.nodeId));
      this.matterNode = node;

      this.stateSubscription = (state) => this.handleNodeState(state);
      node.events.stateChanged.on(this.stateSubscription);
      this.attributeSubscription = (report) => this.handleAttributeReport(report);
      node.events.attributeChanged.on(this.attributeSubscription);
      this.eventSubscription = (report) => this.handleEventReport(report);
      node.events.eventTriggered.on(this.eventSubscription);

      // Connect is non-blocking; autoSubscribe (controller default) sets up
      // the subscription, after which attribute and event reports flow in.
      node.connect();
      this.log(`Connection to Hydraloop node ${this.nodeId} initiated`);
      this.handleNodeState(node.state);
    } catch (error) {
      this.error(`Could not connect to Hydraloop node ${this.nodeId}: ${error.message}`);
      await this.setAvailableSafe(false, error.message);
    }

    this.startPolling();
  }

  handleNodeState(state) {
    this.log(`Hydraloop node state: ${state}`);
    if (state === NODE_STATE.Connected) {
      this.setAvailableSafe(true);
      // Full state sync after (re)connect: attribute subscriptions only
      // report *changes* after the initial read.
      this.pollOnce();
      this.discoverClusters();
    } else if (state === NODE_STATE.Reconnecting) {
      this.setAvailableSafe(false, 'Reconnecting to the Hydraloop...');
    } else {
      this.setAvailableSafe(false, 'Hydraloop is unreachable');
    }
  }

  /**
   * Diagnostic: read the supported-cluster list (attribute 29/1, the same
   * list the Home Assistant integration uses for feature detection) on
   * endpoints 0-15 and log it. Re-logs only when the list changes, so
   * reboots and firmware updates stay quiet until something differs.
   */
  async discoverClusters() {
    const node = this.matterNode;
    if (!node || node.state !== NODE_STATE.Connected) return;
    try {
      const client = await node.getInteractionClient();
      const reports = await client.getMultipleAttributes({
        attributes: Array.from({ length: 16 }, (_, endpointId) => ({
          endpointId,
          clusterId: 29, // supported cluster list (decimal)
          attributeId: 1,
        })),
      });
      const supported = {};
      for (const report of reports) {
        if (!report || !report.path || report.error !== undefined || !Array.isArray(report.value)) continue;
        supported[report.path.endpointId] = report.value.map((id) =>
          id > 0xffff ? '0x' + id.toString(16).toUpperCase() : id,
        );
      }
      const json = JSON.stringify(supported);
      if (json !== this._discoveredClusters) {
        this._discoveredClusters = json;
        this.log(`Supported clusters per endpoint: ${json}`);
      }
    } catch (error) {
      this.log(`Cluster discovery failed: ${error.message}`);
    }
  }

  async setAvailableSafe(available, message) {
    try {
      if (available) {
        await this.setAvailable();
      } else {
        await this.setUnavailable(message);
      }
    } catch (error) {
      this.log(`Could not update availability: ${error.message}`);
    }
  }

  handleAttributeReport(report) {
        try {
      const { endpointId, clusterId, attributeId } = report.path;
      this.data[key(endpointId, clusterId, attributeId)] = report.value;
      this.applyAll();
    } catch (error) {
      this.log(`Could not handle an attribute report: ${error.message}`);
    }
  }

  /**
   * Cluster event reports. The FaultChanged event (vendor cluster
   * 0xFFF1FC04, event 0) triggers an immediate refresh so the flow trigger
   * fires without waiting for the 30 s poll. The event payload is only used
   * as a wake-up signal; the authoritative state is the ActiveFaults
   * attribute, which is decoded positionally or by name.
   */
  handleEventReport(report) {
    try {
      const { endpointId, clusterId, eventId } = report.path;
      const eventNumber = report.events && report.events.length ? report.events[0].eventNumber : null;

      if (clusterId === CLUSTERS.hydraloopFaults && eventId === FAULT_EVENT_ID) {
        this.log(`FaultChanged event (Matter event #${eventNumber}); refreshing fault state`);
        this.pollOnce();
        return;
      }

      // Log other vendor events for now (first sight is interesting).
      this.log(`Matter event: endpoint ${endpointId}, cluster ${clusterId}, event ${eventId}`);
    } catch (error) {
      this.log(`Could not handle an event report: ${error.message}`);
    }
  }

  /**
   * Decode the ActiveFaults attribute value. Depending on whether the
   * Hydraloop faults model is loaded into matter.js, entries are named
   * objects ({ Code, Name, Severity }) or positional arrays
   * ([code, name, severity]); numeric-keyed objects are handled as well.
   *
   * @returns {Array<{code: number, name: string, severity: number|null}>|null}
   */
  decodeFaults(raw) {
    if (!Array.isArray(raw)) return null;

    const faults = [];
    for (const item of raw) {
      let code;
      let name;
      let severity;

      if (Array.isArray(item)) {
        [code, name, severity] = item;
      } else if (item && typeof item === 'object') {
        code = item.Code !== undefined ? item.Code : item.code !== undefined ? item.code : item[0];
        name = item.Name !== undefined ? item.Name : item.name !== undefined ? item.name : item[1];
        severity = item.Severity !== undefined ? item.Severity : item.severity !== undefined ? item.severity : item[2];
      }

      if (typeof code !== 'number') continue;
      faults.push({
        code,
        // Prefer the local string mapping (the one from the HA integration)
        // so the name is stable per code; fall back to the ECU-reported
        // name for unknown codes.
        name: FAULT_DISPLAY_NAMES[code] || (typeof name === 'string' && name ? name : `Fault ${code}`),
        severity: typeof severity === 'number' ? severity : null,
      });
    }
    return faults;
  }

  /**
   * Effective severity of a decoded fault, mirroring the display rules of
   * the HA integration: the ECU classifies a toilet leak (20) as a silent
   * problem, but it is shown as a warning; a T4 overflow (112) is always
   * critical. The rank orders faults most-severe first (0 = critical,
   * 1 = error, 2 = warning, 3 = silent problem, 4 = unknown).
   *
   * @param {{code: number, name: string, severity: number|null}} fault
   * @returns {{label: string, rank: number}}
   */
  faultSeverityInfo(fault) {
    if (fault.code === FAULT_CODES.t4Overflowing) return { label: 'critical', rank: 0 };
    if (fault.code === FAULT_CODES.toiletLeak && fault.severity === FAULT_SEVERITIES.silentProblem) {
      return { label: 'warning', rank: FAULT_SEVERITIES.warning };
    }
    const severity = typeof fault.severity === 'number' ? fault.severity : null;
    const label = severity !== null ? FAULT_SEVERITY_LABELS[severity] || String(severity) : 'unknown';
    return { label, rank: severity !== null ? severity : 4 };
  }

  /**
   * The representative active fault for the fault code/message
   * capabilities: most severe first (critical > error > warning > silent
   * problem), then lowest code — the same order as the HA integration's
   * fault summary.
   *
   * @param {Array<{code: number, name: string, severity: number|null}>|null} faults
   * @returns {{code: number, name: string, severity: number|null}|null}
   */
  primaryFault(faults) {
    if (!Array.isArray(faults) || faults.length === 0) return null;
    const rank = (fault) => this.faultSeverityInfo(fault).rank;
    return faults.slice().sort((a, b) => rank(a) - rank(b) || a.code - b.code)[0];
  }

  /**
   * Raw `tank_profile` setting value. Format:
   *   - `V1_5`        (1.4/1.5 hardware, H300 T3)
   *   - `V2_0_H300`   (2.x hardware, H300 T3)
   *   - `V2_0_H600`   (2.x hardware, H600 T3)
   */
  getTankProfileRaw() {
    const value = this.getSetting('tank_profile');
    if (value === undefined || value === null || value === '') return 'V2_0_H300';
    return String(value);
  }

  /**
   * The T1 + T2 process-tank calibration profile (V1_5 / V2_0), extracted
   * from the raw `tank_profile` setting.
   */
  getTankProfile() {
    const raw = this.getTankProfileRaw();
    const base = raw === 'V1_5' ? 'V1_5' : 'V2_0';
    return PROFILES[base] ? base : 'V2_0';
  }

  /**
   * The T3 (lower tank) model, extracted from the raw `tank_profile`
   * setting. Older 1.4/1.5 hardware is always H300.
   */
  getT3Model() {
    const raw = this.getTankProfileRaw();
    if (raw === 'V1_5') return 'H300';
    return raw === 'V2_0_H600' ? 'H600' : 'H300';
  }

  /**
   * Recompute all capability values from the cached attribute data and fire
   * flow triggers for changed faults. Called on every attribute report and
   * after each poll.
   */
  applyAll() {
    try {
      const data = this.data;

      // --- Faults -----------------------------------------------------
      const faultsRaw = data[key(ENDPOINTS.server, CLUSTERS.hydraloopFaults, FAULT_ATTRIBUTES.activeFaults)];
      const faults = faultsRaw !== undefined ? this.decodeFaults(faultsRaw) : null;
      const currentCodes = new Set(faults ? faults.map((fault) => fault.code) : []);

      // Any active fault is a "problem" now that the dedicated water alarm
      // is gone. The vendor fault cluster is present on all supported
      // firmware (leaks report as fault codes 20/104); without it the
      // capability value is left untouched.
      const problemActive = faults ? currentCodes.size > 0 : null;
      const primaryFault = faults ? this.primaryFault(faults) : null;

      // --- Process tank volume (T1 + T2) + combined level (% + H600 B-side) ----
      let volume = null;
      let combinedPercent = null;
      const profile = this.getTankProfile();
      const sides = [];
      for (const endpoint of [ENDPOINTS.tankT2, ENDPOINTS.tankT2SideB]) {
        if (
          Object.prototype.hasOwnProperty.call(
            data,
            key(endpoint, CLUSTERS.hydraloopProcessTanks, PROCESS_TANK_ATTRIBUTES.t1Pressure),
          ) ||
          Object.prototype.hasOwnProperty.call(
            data,
            key(endpoint, CLUSTERS.hydraloopProcessTanks, PROCESS_TANK_ATTRIBUTES.volumeRatio),
          )
        ) {
          sides.push(endpoint);
        }
      }
      if (sides.length > 0) {
        const readings = tankReadings(data, sides, profile);
        volume = readings.details.leveled_liters;
        combinedPercent = readings.percent;
        if (volume === undefined || volume === null) {
          this.log(
            'Process tank cluster present but no leveled volume data yet; ' +
              'measure_tank_volume_t1t2 stays at its previous value',
          );
        }
      }

      // --- Recycled water total (L -> m3) ------------------------------
      const totalLiters = data[key(ENDPOINTS.server, CLUSTERS.hydraloopRecycledWater, RECYCLED_WATER_ATTRIBUTES.total)];
      const totalCubicMeters =
        typeof totalLiters === 'number' && totalLiters >= 0 ? Math.round((totalLiters / 1000) * 100) / 100 : null;

      // --- Cloud logging switch ----------------------------------------
      const cloudState = data[key(ENDPOINTS.cloudLogging, CLUSTERS.onOff, ONOFF_ATTRIBUTES.state)];
      const cloudOn = typeof cloudState === 'boolean' ? cloudState : null;

      // --- Cleaning status (enum-mapped) ---------------------------------
      const cleaningStatus = data[key(ENDPOINTS.server, CLUSTERS.hydraloopCleaning, CLEANING_ATTRIBUTES.status)];
      const cleaningValue = this.mapCleaningStatus(cleaningStatus);

      // --- Recycled water period counters (liters) -------------------------
      // The ECU exposes only the running total; the 24h/7-day/30-day
      // counters are deltas from per-hour baselines of that total, kept in
      // the device store (the same idea as the HA dashboard's
      // recycled-water history).
      const recycledPeriods = this.recycledPeriods(totalLiters);
      this.updateRecycledSnapshot(totalLiters);
      const recycledToday = recycledPeriods.today;
      const recycledWeek = recycledPeriods.week;
      const recycledMonth = recycledPeriods.month;

      // --- HDM/cloud connection state ---------------------------------------
      const cloudConnected = data[key(ENDPOINTS.server, CLUSTERS.hydraloopDiagnostics, DIAGNOSTIC_ATTRIBUTES.cloudConnected)];

      // --- Drain valves + bypass endpoint detection --------------------------
      const valveStates = {};
      for (const endpointId of VALVE_ENDPOINT_CANDIDATES) {
        const state = data[key(endpointId, CLUSTERS.valveConfigurationAndControl, VALVE_ATTRIBUTES.currentState)];
        if (typeof state === 'number') valveStates[endpointId] = state;
      }
      const draining = Object.values(valveStates).some((state) => state === 1 || state === 2);
      let bypassEndpoint = null;
      for (const endpointId of BYPASS_ENDPOINT_CANDIDATES) {
        const state = data[key(endpointId, CLUSTERS.onOff, ONOFF_ATTRIBUTES.state)];
        if (typeof state === 'boolean') {
          bypassEndpoint = endpointId;
          this.bypassEverSeen = true;
          break;
        }
      }

      // --- Apply --------------------------------------------------------
      if (problemActive !== null) {
        this.setCapabilitySafe('alarm_problem', problemActive);
      }
      // Fault code + text message, always present (0 / "no fault" when the
      // Hydraloop reports no active faults).
      if (faults !== null) {
        this.setCapabilitySafe('hydraloop_fault_code', primaryFault ? primaryFault.code : 0);
        let messageValue = 'no_fault';
        if (primaryFault) {
          messageValue = FAULT_DISPLAY_NAMES[primaryFault.code] ? `fault_${primaryFault.code}` : 'unknown_fault';
        }
        this.setCapabilitySafe('hydraloop_fault_message', messageValue);
      }
      if (volume !== undefined && volume !== null) {
                this.setCapabilitySafe('measure_tank_volume_t1t2', volume);
      }
      if (totalCubicMeters !== null) {
                this.setCapabilitySafe('meter_water', totalCubicMeters);
      }
      if (cloudOn !== null) {
        this.setCapabilitySafe('hydraloop_cloud_logging', cloudOn);
      }
      if (cleaningValue) {
        this.setCapabilitySafe('hydraloop_cleaning_status', cleaningValue);
      }
      if (recycledToday !== null) {
        this.setCapabilitySafe('hydraloop_recycled_today', recycledToday);
      }
      if (recycledWeek !== null) {
        this.setCapabilitySafe('hydraloop_recycled_week', recycledWeek);
      }
      if (recycledMonth !== null) {
        this.setCapabilitySafe('hydraloop_recycled_month', recycledMonth);
      }
      if (typeof cloudConnected === 'boolean') {
        this.setCapabilitySafe('hydraloop_cloud_connected', cloudConnected);
      }
      this.setCapabilitySafe('hydraloop_draining', draining);
      if (bypassEndpoint !== null) {
        const bypassState = data[key(bypassEndpoint, CLUSTERS.onOff, ONOFF_ATTRIBUTES.state)];
        if (typeof bypassState === 'boolean') {
          this.setCapabilitySafe('hydraloop_bypass_mode', bypassState);
        }
      }
      this.syncBypassCapability(bypassEndpoint);

      // --- Extended device data (stored for flow cards & getDeviceData) ---
      this.storeExtendedData(data, faults, currentCodes, totalLiters, cloudState);

      // --- Combined T1+T2 tank level (% with H600 B-side) ------------------
      // Prefer the calibrated combined percent from tankReadings (which averages
      // the H600 B-side when present); fall back to the crude stored value.
      if (typeof combinedPercent === 'number') {
        this.extendedData['combined_tank_level_percent'] = combinedPercent;
      }
      const finalCombined = this.extendedData['combined_tank_level_percent'];
      if (typeof finalCombined === 'number') {
        this.setCapabilitySafe('measure_tank_level_t1t2', finalCombined);
      }

      // --- Lower tank level (T3) --------------------------------------------
      const t3Percent = this.extendedData['tank_t3_percent'];
      if (typeof t3Percent === 'number') {
        this.setCapabilitySafe('measure_tank_level_t3', t3Percent);

        // --- Lower tank volume (T3) -----------------------------------------
        const t3Key = t3ProfileKey(this.getTankProfile(), this.getT3Model());
        if (t3Key) {
          const t3VolumeLiters = t3Volume(t3Key, t3Percent);
          if (t3VolumeLiters !== null) {
            this.setCapabilitySafe('measure_tank_volume_t3', t3VolumeLiters);
          }
        }
      }

      if (!this.tankValuesLogged) {
        this.tankValuesLogged = true;
        this.log(
          `Tank levels: T1+T2 combined=${finalCombined} ` +
            `T3=${t3Percent} volume=${volume}`,
        );
      }

      // --- Identification (log once) -------------------------------------
      const vendorName = data[key(ENDPOINTS.root, CLUSTERS.basicInformation, 3)];
      if (vendorName !== undefined && !this.vendorNameLogged) {
        this.vendorNameLogged = true;
        if (vendorName === 'Hydraloop') {
          this.log('Vendor name confirmed: Hydraloop');
        } else {
          this.log(`WARNING: vendor name is "${vendorName}", expected "Hydraloop"`);
        }
      }

      // --- Fault change events -> flow trigger ---------------------------
      this.fireFaultChangeEvents(this.activeFaultCodes, currentCodes, faults);
      this.activeFaultCodes = currentCodes;
    } catch (error) {
      this.log(`Could not apply the Hydraloop data: ${error.message}`);
    }
  }

  /**
   * Store extended data points in the device's persistent data store,
   * making them available via getDeviceData() and in flow cards.
   * Mirrors the Home Assistant integration's full entity set.
   */
  storeExtendedData(data, faults, currentCodes, totalLiters, cloudState) {
    const store = this.extendedData;

    // --- Individual tank levels (%) --------------------------------------
    const tankEndpoints = [
      [ENDPOINTS.tankT3, 'tank_t3_percent'],
      [ENDPOINTS.tankT1, 'tank_t1_percent'],
      [ENDPOINTS.tankT2, 'tank_t2_percent'],
      [ENDPOINTS.tankT1SideB, 'tank_t1_b_percent'],
      [ENDPOINTS.tankT2SideB, 'tank_t2_b_percent'],
    ];
    for (const [endpoint, storeKey] of tankEndpoints) {
      const value = data[key(endpoint, CLUSTERS.waterTankLevelMonitoring, TANK_ATTRIBUTES.condition)];
      store[storeKey] = typeof value === 'number' && value >= 0 && value <= 100 ? value : null;
    }

    // --- Combined tank level (%) -----------------------------------------
    // Use the same leveling calculation as the HA integration.
    const profile = this.getTankProfile();
    const combinedPercent = this.data && this.data[key(ENDPOINTS.tankT2, CLUSTERS.hydraloopProcessTanks, PROCESS_TANK_ATTRIBUTES.leveledT2)] !== undefined
      ? (data[key(ENDPOINTS.tankT2, CLUSTERS.hydraloopProcessTanks, PROCESS_TANK_ATTRIBUTES.leveledT2)] !== undefined
        ? Math.round(
            (data[key(ENDPOINTS.tankT2, CLUSTERS.hydraloopProcessTanks, PROCESS_TANK_ATTRIBUTES.leveledT2)] / 596) * 100,
          )
        : null)
      : null;
    store['combined_tank_level_percent'] = combinedPercent;

    // --- Cleaning status --------------------------------------------------
    const cleaning = data[key(ENDPOINTS.server, CLUSTERS.hydraloopCleaning, CLEANING_ATTRIBUTES.status)];
    store['cleaning_status'] = typeof cleaning === 'string' ? cleaning : null;
    if (cleaning !== this._lastCleanedStatus) {
      this._lastCleanedStatus = cleaning;
      this.log(`Cleaning status: ${JSON.stringify(cleaning)}`);
    }
    const lastSelfCleaning = data[key(ENDPOINTS.server, CLUSTERS.hydraloopCleaning, CLEANING_ATTRIBUTES.lastSelfCleaning)];
    store['last_self_cleaning'] = typeof lastSelfCleaning === 'number' && lastSelfCleaning > 0 ? lastSelfCleaning : null;
    if (lastSelfCleaning !== this._lastSelfCleaningLogged) {
      this._lastSelfCleaningLogged = lastSelfCleaning;
      this.log(`Last self-cleaning (epoch seconds): ${JSON.stringify(lastSelfCleaning)}`);
    }

    // --- Recycled water breakdown (liters) ---------------------------------
    // The ECU only exposes the running total; the period counters are
    // derived from per-hour baselines (same as the capability values).
    const recycledPeriods = this.recycledPeriods(totalLiters);
    store['recycled_total_liters'] = typeof totalLiters === 'number' && totalLiters >= 0 ? totalLiters : null;
    store['recycled_today_liters'] = recycledPeriods.today;
    store['recycled_week_liters'] = recycledPeriods.week;
    store['recycled_month_liters'] = recycledPeriods.month;

    // --- Fault count + decoded faults --------------------------------------
    store['fault_count'] = faults ? faults.length : null;
    store['faults'] = faults
      ? faults.map((f) => ({
          code: f.code,
          name: f.name,
          severity: this.faultSeverityInfo(f).label,
        }))
      : [];

    // --- Cloud connected ----------------------------------------------------
    const cloudConnected = data[key(ENDPOINTS.server, CLUSTERS.hydraloopDiagnostics, DIAGNOSTIC_ATTRIBUTES.cloudConnected)];
    store['cloud_connected'] = typeof cloudConnected === 'boolean' ? cloudConnected : null;
    store['cloud_logging'] = typeof cloudState === 'boolean' ? cloudState : null;

    // --- Connection diagnostics ---------------------------------------------
    const diag = {};
    for (let attr = 2; attr <= DIAGNOSTIC_ATTRIBUTES.cloudLoggingEndpointRam; attr++) {
      const val = data[key(ENDPOINTS.server, CLUSTERS.hydraloopDiagnostics, attr)];
      if (val !== undefined) diag[attr] = val;
    }
    store['diagnostics'] = Object.keys(diag).length > 0 ? diag : null;

    // --- Drain valves + bypass mode ------------------------------------------
    const valve = {};
    for (const endpointId of VALVE_ENDPOINT_CANDIDATES) {
      const state = data[key(endpointId, CLUSTERS.valveConfigurationAndControl, VALVE_ATTRIBUTES.currentState)];
      if (typeof state === 'number') valve[endpointId] = state;
    }
    store['valve_states'] = Object.keys(valve).length > 0 ? valve : null;
    store['draining'] = Object.values(valve).some((state) => state === 1 || state === 2);
    let bypassState = null;
    for (const endpointId of BYPASS_ENDPOINT_CANDIDATES) {
      const state = data[key(endpointId, CLUSTERS.onOff, ONOFF_ATTRIBUTES.state)];
      if (typeof state === 'boolean') {
        bypassState = state;
        break;
      }
    }
    store['bypass_mode'] = bypassState;

    // --- Share with the app context (for the dashboard widget) -------------
    if (this.homey && this.homey.app) {
      this.homey.app.hydraloopStatus = {
        deviceId: this.getId(),
        deviceName: this.getName(),
        updatedAt: new Date().toISOString(),
        data: Object.assign({}, store),
      };
    }
  }

  /** Local calendar-hour key (YYYY-MM-DD-HH) for a Date. */
  _recycledHourKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}`;
  }

  /**
   * Derive the recycled water period counters (last 24 hours, last 7 days,
   * last 30 days) from the ECU's running total. The baseline of a period is
   * the first total observed in the hour nearest to the start of the period
   * (see updateRecycledSnapshot); a period counter is the current total
   * minus that baseline. Counters whose baseline is missing (app offline
   * around the start of the period) or whose baseline exceeds the current
   * total (total was reset) are null.
   *
   * @param {number|null} totalLiters the current running total in liters
   * @returns {{ today: number|null, week: number|null, month: number|null }}
   */
  recycledPeriods(totalLiters) {
    const result = { today: null, week: null, month: null };
    if (typeof totalLiters !== 'number' || totalLiters < 0) return result;
    try {
      const snapshots = this.getStoreValue('recycledSnapshots');
      if (!snapshots || typeof snapshots !== 'object') return result;
      const baselineFor = (hoursAgo) => {
        // Walk backwards from the start of the period for the closest
        // recorded snapshot (at most 10% of the period, 72h max).
        const start = Date.now() - hoursAgo * 3600e3;
        const searchHours = Math.min(Math.max(1, Math.round(hoursAgo * 0.1)), 72);
        for (let back = 0; back <= searchHours; back += 1) {
          const value = snapshots[this._recycledHourKey(new Date(start - back * 3600e3))];
          if (typeof value === 'number') return value;
        }
        return null;
      };
      const periods = { today: 24, week: 24 * 7, month: 24 * 30 };
      for (const name of Object.keys(periods)) {
        const base = baselineFor(periods[name]);
        if (base !== null && totalLiters >= base) result[name] = totalLiters - base;
      }
    } catch (error) {
      this.log(`Recycled water periods: ${error.message}`);
    }
    return result;
  }

  /**
   * Snapshot the first total observed in the current hour so
   * recycledPeriods has a per-hour baseline. Fire-and-forget; prunes
   * baselines older than 35 days.
   */
  updateRecycledSnapshot(totalLiters) {
    if (typeof totalLiters !== 'number' || totalLiters < 0) return;
    const hourKey = this._recycledHourKey(new Date());
    const snapshots = this.getStoreValue('recycledSnapshots');
    if (snapshots && typeof snapshots === 'object' && snapshots[hourKey] !== undefined) return;
    const updated = snapshots && typeof snapshots === 'object' ? Object.assign({}, snapshots) : {};
    updated[hourKey] = totalLiters;
    const pruneKey = this._recycledHourKey(new Date(Date.now() - 35 * 24 * 3600e3));
    for (const key of Object.keys(updated)) {
      if (key < pruneKey) delete updated[key];
    }
    this.setStoreValue('recycledSnapshots', updated).catch((error) => {
      this.log(`Could not store the recycled water snapshot: ${error.message}`);
    });
  }

  /**
   * Map the ECU's cleaning status string (firmware routineName() /
   * updateCleaningStatus()) to the `hydraloop_cleaning_status` enum value.
   * H600 reports both sides ("A: <state>; B: <state>"): an identical pair
   * maps to that state, a mixed pair to the active side (or multiple_zones).
   */
  mapCleaningStatus(status) {
    if (typeof status !== 'string' || !status.trim()) return 'unknown';
    const s = status.toLowerCase();
    const direct = {
      initializing: 'initializing',
      inactive: 'inactive',
      standby: 'standby',
      'incoming water': 'incoming_water',
      'skim level determination': 'skim_level_determination',
      'filth removal': 'filth_removal',
      'transfer to storage tank': 'transfer_to_storage_tank',
      'storage tank self-cleaning': 'storage_tank_self_cleaning',
      unavailable: 'unavailable',
    };
    if (direct[s]) return direct[s];

    const parts = s
      .split(';')
      .map((part) => part.split(':').pop().trim())
      .filter(Boolean);
    if (parts.length === 2) {
      const a = direct[parts[0]] || 'unknown';
      const b = direct[parts[1]] || 'unknown';
      if (a === b) return a;
      const active = ['filth_removal', 'skim_level_determination', 'transfer_to_storage_tank', 'storage_tank_self_cleaning'];
      const aActive = active.includes(a);
      const bActive = active.includes(b);
      if (aActive !== bActive) return aActive ? a : b;
      return 'multiple_zones';
    }
    return 'unknown';
  }

  /**
   * Add or remove the `hydraloop_bypass_mode` capability depending on
   * whether the ECU exposes the bypass OnOff endpoint (firmware 9.25.15+).
   * Idempotent; called from applyAll with the detected endpoint (or null).
   */
  async syncBypassCapability(endpointId) {
    // Guard against overlapping syncs (applyAll can run every 30 s and also
    // right after bypass/drain commands).
    if (this._syncingBypassCapability) return;
    this._syncingBypassCapability = true;
    try {
      const has = this.hasCapability('hydraloop_bypass_mode');
      if (endpointId && !has) {
        try {
          await this.addCapability('hydraloop_bypass_mode');
          this.log(`Bypass endpoint found (endpoint ${endpointId}); added the bypass capability`);
        } catch (error) {
          this.log(`Could not add the bypass capability: ${error.message}`);
        }
      } else if (!endpointId && has && this.bypassEverSeen) {
        // Only remove after the endpoint was actually seen once: right after
        // a (re)start the first data snapshot is incomplete and would
        // otherwise flap the capability on every boot.
        try {
          await this.removeCapability('hydraloop_bypass_mode');
          this.log('Bypass endpoint no longer exposed; removed the bypass capability');
        } catch (error) {
          this.log(`Could not remove the bypass capability: ${error.message}`);
        }
      }
    } finally {
      this._syncingBypassCapability = false;
    }
  }

  /**
   * Probe the bypass OnOff endpoints (9 on H300, 11 on H600) and return the
   * endpoint id that responds with a boolean state, or null.
   */
  async findBypassEndpoint() {
    const node = this.matterNode;
    if (!node || node.state !== NODE_STATE.Connected) return null;
    try {
      const client = await node.getInteractionClient();
      const reports = await client.getMultipleAttributes({
        attributes: BYPASS_ENDPOINT_CANDIDATES.map((endpointId) => ({
          endpointId,
          clusterId: CLUSTERS.onOff,
          attributeId: ONOFF_ATTRIBUTES.state,
        })),
      });
      for (const endpointId of BYPASS_ENDPOINT_CANDIDATES) {
        const report = reports.find((r) => r && r.path && r.path.endpointId === endpointId);
        if (report && report.error === undefined && typeof report.value === 'boolean') return endpointId;
      }
    } catch (error) {
      this.log(`Bypass endpoint probe failed: ${error.message}`);
    }
    return null;
  }

  /**
   * Set the bypass mode (the "Bypass mode" OnOff endpoint, firmware 9.25.15+).
   * The ECU stores the request as the current epoch hour; it auto-expires
   * within the hour and the reported state flips back on its own.
   */
  async setBypass(on) {
    const node = this.matterNode;
    if (!node) throw new Error('Not connected to the Hydraloop');
    if (node.state !== NODE_STATE.Connected) throw new Error('The Hydraloop is not connected');
    const endpointId = await this.findBypassEndpoint();
    if (!endpointId) {
      throw new Error('This Hydraloop firmware does not expose a bypass endpoint (requires firmware 9.25.15+)');
    }

    const clusterClient = node.getClusterClientForDevice(endpointId, OnOffCluster);
    if (!clusterClient) {
      throw new Error(`The OnOff cluster (endpoint ${endpointId}) is not available`);
    }

    if (on) {
      await clusterClient.on();
    } else {
      await clusterClient.off();
    }

    // Read back after a short grace period.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const client = await node.getInteractionClient();
    const reports = await client.getMultipleAttributes({
      attributes: [{ endpointId, clusterId: CLUSTERS.onOff, attributeId: ONOFF_ATTRIBUTES.state }],
    });
    for (const report of reports) {
      if (!report || !report.path || report.error !== undefined) continue;
      this.data[key(report.path.endpointId, report.path.clusterId, report.path.attributeId)] = report.value;
    }

    const state = this.data[key(endpointId, CLUSTERS.onOff, ONOFF_ATTRIBUTES.state)];
    if (typeof state === 'boolean' && state !== on) {
      throw new Error(`The Hydraloop did not confirm the change (bypass is now ${state ? 'on' : 'off'})`);
    }

    this.applyAll();
  }

  /**
   * Open a drain valve (standard ValveConfigurationAndControl "open" command)
   * and verify the valve actually transitions to open. Mirrors the Home
   * Assistant integration's drain buttons.
   *
   * @param {'cleaning_tanks'|'reusable_tank'} action
   */
  async runDrain(action) {
    const node = this.matterNode;
    if (!node) throw new Error('Not connected to the Hydraloop');
    if (node.state !== NODE_STATE.Connected) throw new Error('The Hydraloop is not connected');

    // The firmware appends the drain valves after the tank endpoints:
    // H300 -> 7 (cleaning tanks) + 8 (reusable tank), H600 -> 9 + 10.
    // Read which valve endpoints exist.
    const client = await node.getInteractionClient();
    const reports = await client.getMultipleAttributes({
      attributes: VALVE_ENDPOINT_CANDIDATES.map((endpointId) => ({
        endpointId,
        clusterId: CLUSTERS.valveConfigurationAndControl,
        attributeId: VALVE_ATTRIBUTES.currentState,
      })),
    });
    const valveEndpoints = [];
    for (const endpointId of VALVE_ENDPOINT_CANDIDATES) {
      const report = reports.find((r) => r && r.path && r.path.endpointId === endpointId);
      if (report && report.error === undefined && typeof report.value === 'number') valveEndpoints.push(endpointId);
    }
    if (valveEndpoints.length < 2) {
      throw new Error('No drain valves found on this Hydraloop (expected endpoints 7+8 or 9+10)');
    }
    const endpointId = action === 'cleaning_tanks' ? valveEndpoints[0] : valveEndpoints[1];

    const clusterClient = node.getClusterClientForDevice(endpointId, ValveConfigurationAndControlCluster);
    if (!clusterClient) {
      throw new Error(`The valve cluster (endpoint ${endpointId}) is not available`);
    }

    // The Open command's request is optional but must be an object:
    // matter.js validates/encodes it field by field and crashes on
    // undefined (first field is openDuration). {} means "no open
    // duration": the valve stays open until closed.
    await clusterClient.open({});
    this.log(`Drain command sent to endpoint ${endpointId} (${action})`);

    // Verify: read the valve state a few times at 500 ms, expecting Open (1);
    // Transitioning (2) is allowed while the valve is still moving.
    let state = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const check = await client.getMultipleAttributes({
        attributes: [{ endpointId, clusterId: CLUSTERS.valveConfigurationAndControl, attributeId: VALVE_ATTRIBUTES.currentState }],
      });
      const report = check.find((r) => r && r.path && r.path.endpointId === endpointId);
      if (report && report.error === undefined && typeof report.value === 'number') {
        state = report.value;
        this.data[key(endpointId, CLUSTERS.valveConfigurationAndControl, VALVE_ATTRIBUTES.currentState)] = state;
      }
    }
    this.applyAll();

    if (state === 1) {
      this.log(`Drain valve (endpoint ${endpointId}) is open; ${action === 'cleaning_tanks' ? 'the cleaning tanks' : 'the reusable water tank'} is being emptied`);
    } else {
      throw new Error(`Drain valve (endpoint ${endpointId}) did not confirm open (state ${state})`);
    }
  }


  /**
   * Compare the previous and the current active fault set; fire the
   * fault_changed flow trigger for every fault that was raised or cleared.
   */
  fireFaultChangeEvents(previousCodes, currentCodes, faults) {
    const byCode = new Map((faults || []).map((fault) => [fault.code, fault]));

    for (const code of currentCodes) {
      if (!previousCodes.has(code)) {
        this.fireFaultTrigger('raised', code, byCode.get(code) || null);
      }
    }
    for (const code of previousCodes) {
      if (!currentCodes.has(code)) {
        this.fireFaultTrigger('cleared', code, null);
      }
    }
  }

  fireFaultTrigger(eventType, code, fault) {
    // Localize the flow tokens with the i18n manager (the locale files
    // carry Dutch and English fault names and event words); fall back to
    // the English mapping when i18n is unavailable or the key is missing.
    const i18n = this.homey.manager && this.homey.manager.i18n;
    const translatedName = i18n && i18n.translate(`fault_${code}`);
    const name =
      typeof translatedName === 'string' && translatedName && translatedName !== `fault_${code}`
        ? translatedName
        : fault && fault.name ? fault.name : FAULT_DISPLAY_NAMES[code] || `Fault ${code}`;
    const translatedEvent = i18n && i18n.translate(eventType === 'raised' ? 'fault_raised' : 'fault_cleared');
    const eventTypeText =
      typeof translatedEvent === 'string' && translatedEvent ? translatedEvent : eventType;
    const severity = fault ? this.faultSeverityInfo(fault).label : 'unknown';

    if (eventType === 'raised') {
      this.error(`Hydraloop fault raised: ${code} (${name}, severity ${severity})`);
    } else {
      this.log(`Hydraloop fault cleared: ${code} (${name})`);
    }

    const triggerCard = this.homey.flow.getDeviceTriggerCard('fault_changed');
    try {
      const store = this.extendedData;
      const promise = triggerCard.trigger(this, {
        event_type: eventTypeText,
        fault_code: code,
        fault_name: name,
        severity,
        tank_t1_percent: store.tank_t1_percent ?? undefined,
        tank_t2_percent: store.tank_t2_percent ?? undefined,
        tank_t3_percent: store.tank_t3_percent ?? undefined,
        combined_tank_level_percent: store.combined_tank_level_percent ?? undefined,
        recycled_today_liters: store.recycled_today_liters ?? undefined,
        cloud_connected: store.cloud_connected !== undefined && store.cloud_connected !== null ? (store.cloud_connected ? "yes" : "no") : undefined,
      });
      if (promise && typeof promise.catch === 'function') {
        promise.catch((error) => {
          this.log(`Could not fire the fault_changed flow trigger: ${error.message}`);
        });
      }
    } catch (error) {
      this.log(`Could not fire the fault_changed flow trigger: ${error.message}`);
    }
  }

  /**
   * Set the "cloud logging" switch (endpoint 3, OnOff) and verify the
   * device actually applied the change (same double-check as the Home
   * Assistant integration: OnOff state + stored permission attribute).
   */
  async setCloudLogging(on) {
    const node = this.matterNode;
    if (!node) throw new Error('Not connected to the Hydraloop');
    if (node.state !== NODE_STATE.Connected) throw new Error('The Hydraloop is not connected');

    const clusterClient = node.getClusterClientForDevice(ENDPOINTS.cloudLogging, OnOffCluster);
    if (!clusterClient) {
      throw new Error('The OnOff cluster (endpoint 3) is not available on this Hydraloop');
    }

    if (on) {
      await clusterClient.on();
    } else {
      await clusterClient.off();
    }

    // Read back after a short grace period.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const client = await node.getInteractionClient();
    const reports = await client.getMultipleAttributes({
      attributes: [
        { endpointId: ENDPOINTS.cloudLogging, clusterId: CLUSTERS.onOff, attributeId: ONOFF_ATTRIBUTES.state },
        {
          endpointId: ENDPOINTS.server,
          clusterId: CLUSTERS.hydraloopDiagnostics,
          attributeId: DIAGNOSTIC_ATTRIBUTES.cloudLoggingPermission,
        },
      ],
    });
    for (const report of reports) {
      if (!report || !report.path || report.error !== undefined) continue;
      this.data[key(report.path.endpointId, report.path.clusterId, report.path.attributeId)] = report.value;
    }

    const state = this.data[key(ENDPOINTS.cloudLogging, CLUSTERS.onOff, ONOFF_ATTRIBUTES.state)];
    if (typeof state === 'boolean' && state !== on) {
      throw new Error(`The Hydraloop did not confirm the change (switch is now ${state ? 'on' : 'off'})`);
    }

    this.applyAll();
  }

  async setCapabilitySafe(capabilityId, value) {
    // Skip capabilities the device does not have (e.g. a device that predates a
    // newly added capability) instead of logging an error on every poll.
    if (typeof this.hasCapability === "function" && !this.hasCapability(capabilityId)) {
      if (!this.missingCapLogged) this.missingCapLogged = {};
      if (!this.missingCapLogged[capabilityId]) {
        this.missingCapLogged[capabilityId] = true;
        this.log(`Device lacks capability ${capabilityId}; skipping until the device is re-added`);
      }
      return;
    }
    try {
      await this.setCapabilityValue(capabilityId, value);
    } catch (error) {
      this.log(`Could not set capability ${capabilityId}: ${error.message}`);
    }
  }

  startPolling() {
    if (this.pollTimer) this.homey.clearInterval(this.pollTimer);
    this.pollTimer = this.homey.setInterval(() => {
      this.pollOnce();
    }, POLL_INTERVAL_MS);
  }

  async pollOnce() {
    const node = this.matterNode;
    if (!node || node.state !== NODE_STATE.Connected) return;

    try {
      const client = await node.getInteractionClient();
      const reports = await client.getMultipleAttributes({ attributes: pollPaths() });
      for (const report of reports) {
        // Per-path errors (e.g. endpoints that do not exist) carry an
        // `error` field; those paths are simply absent from the data map.
        if (!report || !report.path || report.error !== undefined) continue;
        this.data[key(report.path.endpointId, report.path.clusterId, report.path.attributeId)] = report.value;
      }
            this.applyAll();
    } catch (error) {
      this.log(`Polling the Hydraloop failed: ${error.message}`);
    }
  }
};
