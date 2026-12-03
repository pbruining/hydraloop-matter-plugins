'use strict';

/**
 * Hydraloop Matter data model.
 *
 * The Hydraloop ECU (firmware branch `matter`) exposes a fixed endpoint
 * layout. The mapping in this file follows the Hydraloop matter-server
 * integration (home_assistant/custom_components/hydraloop_matter), which was
 * verified against a real ECU.
 *
 * Attribute values are addressed as `endpoint/cluster/attribute` strings
 * (decimal ids), the same path format the Home Assistant matter-server uses:
 *   data["0/40/3"]  - BasicInformation VendorName on the root endpoint
 *   data["1/16777190/0"] - vendor 0xFFF1FC01 attribute 0 on endpoint 1
 *
 * Identification:  data["0/40/3"] === "Hydraloop"
 *                  and the server endpoint (1) supports vendor cluster
 *                  0xFFF1FC02 (Cleaning) in its supported-cluster list.
 */

const ENDPOINTS = {
  root: 0,
  server: 1,
  tankT3: 2,
  cloudLogging: 3,
  tankT1: 5,
  tankT2: 6,
  tankT1SideB: 7, // H600 (dual-side)
  tankT2SideB: 8, // H600 (dual-side)
};

const CLUSTERS = {
  basicInformation: 0x0028, // 40 (ProductName attribute 3 = "Hydraloop")
  onOff: 0x0006, // 6
  waterTankLevelMonitoring: 0x0079, // 121
  valveConfigurationAndControl: 0x0081, // 129 (standard drain valves)
  hydraloopDiagnostics: 0xfff1fc01, // HDM/cloud connection diagnostics
  hydraloopCleaning: 0xfff1fc02, // cleaning status
  hydraloopProcessTanks: 0xfff1fc05, // T1/T2 pressure + leveling measurements
  hydraloopRecycledWater: 0xfff1fc07, // recycled water counters
  hydraloopFaults: 0xfff1fc04, // active faults + FaultChanged event
};

/** Attributes of the OnOff cluster (endpoint 3, "cloud logging" switch). */
const ONOFF_ATTRIBUTES = {
  state: 0,
};

/** Attributes of the ValveConfigurationAndControl cluster (drain valves,
 * endpoints 7+8 on H300 and 9+10 on H600). */
const VALVE_ATTRIBUTES = {
  currentState: 4, // 0 closed, 1 open, 2 transitioning
};

/** Attributes of the WaterTankLevelMonitoring cluster (endpoints 2,5,6,7,8). */
const TANK_ATTRIBUTES = {
  condition: 0, // 0-100 % fill of that tank
};

/**
 * Attributes of vendor cluster 0xFFF1FC01 (endpoint 1):
 * HDM/cloud connection diagnostics.
 */
const DIAGNOSTIC_ATTRIBUTES = {
  cloudLoggingPermission: 0, // stored "cloud logging allowed" permission (bool)
  cloudConnected: 1, // currently connected to the cloud (bool)
  lastConnectionError: 2,
  connectionAttempts: 3,
  lastAttemptStart: 4, // ms since ECU boot
  lastAttemptCompletion: 5, // ms since ECU boot
  connectionPhase: 6, // 0 not attempted, 1 connecting, 2 connected, 3 failed, 4 cancelled
  freeInternalRam: 7,
  largestFreeRamBlock: 8,
  freeRamBeforeConnection: 9,
  largestBlockBeforeConnection: 10,
  lastTransportError: 11,
  minimumRamDuringConnection: 12,
  failedAllocationSize: 13,
  failedAllocationCapabilities: 14,
  cloudLoggingEndpointRam: 15,
};

/**
 * Attributes of vendor cluster 0xFFF1FC05: process tank (T1 + T2)
 * measurements, reported on endpoint 6 (standard) and 8 (H600 side B).
 */
const PROCESS_TANK_ATTRIBUTES = {
  t1Pressure: 0,
  t2Pressure: 1,
  leveledT2: 2, // absolute T2 pressure while leveling (used for volume)
  volumeRatio: 3, // T1/T2 volume split (T2 share, in % of the remaining 100)
};

/**
 * Attributes of vendor cluster 0xFFF1FC07 (endpoint 1):
 * recycled water counters in liters.
 */
const RECYCLED_WATER_ATTRIBUTES = {
  total: 0, // total recycled water since install (L)
  today: 1,
  week: 2,
  month: 3,
};

/** Attributes of vendor cluster 0xFFF1FC02 (endpoint 1). */
const CLEANING_ATTRIBUTES = {
  status: 0, // cleaning status string
  lastSelfCleaning: 1, // epoch seconds of the last self-cleaning run
};

/** Attributes of vendor cluster 0xFFF1FC04 (endpoint 1). */
const FAULT_ATTRIBUTES = {
  activeFaults: 0, // list of { code, name, severity }
};

/**
 * Fault event (vendor cluster 0xFFF1FC04, event 0):
 * fields { code, name, severity, active } with a Matter eventNumber.
 */
const FAULT_EVENT_ID = 0;

/** Known Hydraloop fault codes. */
const FAULT_CODES = {
  uvLamp: 1,
  transferFailed: 2,
  releaseAirValveStuck: 11,
  toiletLeak: 20,
  backupValveStuckT4: 26,
  backupValveStuckT3: 27,
  releaseAirValveFailed: 36,
  transferPipingClogged: 47,
  waterLeak: 104,
  t4Overflowing: 112,
};

/** Fault severities as reported by the ECU. */
const FAULT_SEVERITIES = {
  error: 1,
  warning: 2,
  silentProblem: 3,
};

/**
 * Human-readable names for the known fault codes — the string mapping from
 * the Home Assistant integration. Codes outside this map fall back to the
 * name reported by the ECU (or a generated one).
 */
const FAULT_DISPLAY_NAMES = {
  [FAULT_CODES.uvLamp]: 'UV lamp fault',
  [FAULT_CODES.transferFailed]: 'Water transfer to the storage tank failed',
  [FAULT_CODES.releaseAirValveStuck]: 'Release air valve may be stuck open, or T2 may have an air leak',
  [FAULT_CODES.toiletLeak]: 'Possible toilet leak',
  [FAULT_CODES.backupValveStuckT4]: 'Backup water valve stuck on T4',
  [FAULT_CODES.backupValveStuckT3]: 'Backup water valve stuck on T3',
  [FAULT_CODES.releaseAirValveFailed]: 'Release air valve failed to open',
  [FAULT_CODES.transferPipingClogged]: 'Transfer piping is getting clogged',
  [FAULT_CODES.waterLeak]: 'Ongoing leaking toilet/wash machine',
  [FAULT_CODES.t4Overflowing]: 'T4 tank overflowing',
};

module.exports = {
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
};
