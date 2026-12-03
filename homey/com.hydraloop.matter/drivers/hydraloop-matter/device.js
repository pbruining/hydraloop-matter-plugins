'use strict';

const Homey = require('homey');
const { OnOffCluster } = require('@project-chip/matter.js/cluster');

const {
  ENDPOINTS,
  CLUSTERS,
  ONOFF_ATTRIBUTES,
  LEAK_ATTRIBUTES,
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

  // Recycled water counters (total + period counters).
  for (const attributeId of [
    RECYCLED_WATER_ATTRIBUTES.total,
    RECYCLED_WATER_ATTRIBUTES.today,
    RECYCLED_WATER_ATTRIBUTES.week,
    RECYCLED_WATER_ATTRIBUTES.month,
  ]) {
    paths.push({ endpointId: ENDPOINTS.server, clusterId: CLUSTERS.hydraloopRecycledWater, attributeId });
  }

  // HDM/cloud connection diagnostics (attribute 0..15).
  for (let attributeId = 0; attributeId <= DIAGNOSTIC_ATTRIBUTES.cloudLoggingEndpointRam; attributeId += 1) {
    paths.push({ endpointId: ENDPOINTS.server, clusterId: CLUSTERS.hydraloopDiagnostics, attributeId });
  }

  // Active faults, cleaning status, native leak sensor, cloud logging state,
  // and the root endpoint vendor name (identification).
  paths.push({ endpointId: ENDPOINTS.server, clusterId: CLUSTERS.hydraloopFaults, attributeId: FAULT_ATTRIBUTES.activeFaults });
  paths.push({ endpointId: ENDPOINTS.server, clusterId: CLUSTERS.hydraloopCleaning, attributeId: CLEANING_ATTRIBUTES.status });
  paths.push({ endpointId: ENDPOINTS.server, clusterId: CLUSTERS.waterLeakSensor, attributeId: LEAK_ATTRIBUTES.leak });
  paths.push({ endpointId: ENDPOINTS.cloudLogging, clusterId: CLUSTERS.onOff, attributeId: ONOFF_ATTRIBUTES.state });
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
 *   onoff                 - the "cloud logging" switch (endpoint 3 OnOff)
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

    this.registerCapabilityListener('onoff', async (value) => {
      try {
        this.log(`Cloud logging switch: ${value ? 'on' : 'off'} (user request)`);
        await this.setCloudLogging(!!value);
      } catch (error) {
        this.error(`Could not change the cloud logging switch: ${error.message}`);
        try {
          await this.setCapabilityValue('onoff', !value);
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
    } else if (state === NODE_STATE.Reconnecting) {
      this.setAvailableSafe(false, 'Reconnecting to the Hydraloop...');
    } else {
      this.setAvailableSafe(false, 'Hydraloop is unreachable');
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
        name: typeof name === 'string' && name ? name : FAULT_DISPLAY_NAMES[code] || `Fault ${code}`,
        severity: typeof severity === 'number' ? severity : null,
      });
    }
    return faults;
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
      // is gone: the ECU stopped reporting water leaks, but on older firmware
      // (vendor fault cluster absent) the native leak sensor still counts.
      const leakAttribute = data[key(ENDPOINTS.server, CLUSTERS.waterLeakSensor, LEAK_ATTRIBUTES.leak)];
      const problemActive = faults
        ? currentCodes.size > 0
        : typeof leakAttribute === 'number' && leakAttribute !== 0;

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

      // --- Apply --------------------------------------------------------
      this.setCapabilitySafe('alarm_problem', problemActive);
      if (volume !== undefined && volume !== null) {
                this.setCapabilitySafe('measure_tank_volume_t1t2', volume);
      }
      if (totalCubicMeters !== null) {
                this.setCapabilitySafe('meter_water', totalCubicMeters);
      }
      if (cloudOn !== null) {
        this.setCapabilitySafe('onoff', cloudOn);
      }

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

    // --- Recycled water breakdown (liters) ---------------------------------
    store['recycled_total_liters'] = typeof totalLiters === 'number' && totalLiters >= 0 ? totalLiters : null;
    store['recycled_today_liters'] = this._readNonNegNum(data, ENDPOINTS.server, CLUSTERS.hydraloopRecycledWater, RECYCLED_WATER_ATTRIBUTES.today);
    store['recycled_week_liters'] = this._readNonNegNum(data, ENDPOINTS.server, CLUSTERS.hydraloopRecycledWater, RECYCLED_WATER_ATTRIBUTES.week);
    store['recycled_month_liters'] = this._readNonNegNum(data, ENDPOINTS.server, CLUSTERS.hydraloopRecycledWater, RECYCLED_WATER_ATTRIBUTES.month);

    // --- Fault count + decoded faults --------------------------------------
    store['fault_count'] = faults ? faults.length : null;
    store['faults'] = faults
      ? faults.map((f) => ({
          code: f.code,
          name: f.name,
          severity: f.severity !== null ? FAULT_SEVERITY_LABELS[f.severity] || String(f.severity) : 'unknown',
        }))
      : [];

    // --- Cloud connected ----------------------------------------------------
    const cloudConnected = data[key(ENDPOINTS.server, CLUSTERS.hydraloopDiagnostics, DIAGNOSTIC_ATTRIBUTES.cloudConnected)];
    store['cloud_connected'] = typeof cloudConnected === 'boolean' ? cloudConnected : null;

    // --- Connection diagnostics ---------------------------------------------
    const diag = {};
    for (let attr = 2; attr <= DIAGNOSTIC_ATTRIBUTES.cloudLoggingEndpointRam; attr++) {
      const val = data[key(ENDPOINTS.server, CLUSTERS.hydraloopDiagnostics, attr)];
      if (val !== undefined) diag[attr] = val;
    }
    store['diagnostics'] = Object.keys(diag).length > 0 ? diag : null;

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

  /** Read a non-negative number from the data map, or null. */
  _readNonNegNum(data, endpoint, cluster, attribute) {
    const value = data[key(endpoint, cluster, attribute)];
    return typeof value === 'number' && value >= 0 ? value : null;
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
    const name = fault && fault.name ? fault.name : FAULT_DISPLAY_NAMES[code] || `Fault ${code}`;
    const severity =
      fault && fault.severity !== null ? FAULT_SEVERITY_LABELS[fault.severity] || String(fault.severity) : 'unknown';

    if (eventType === 'raised') {
      this.error(`Hydraloop fault raised: ${code} (${name}, severity ${severity})`);
    } else {
      this.log(`Hydraloop fault cleared: ${code} (${name})`);
    }

    const triggerCard = this.homey.flow.getDeviceTriggerCard('fault_changed');
    try {
      const store = this.extendedData;
      const promise = triggerCard.trigger(this, {
        event_type: eventType,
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
