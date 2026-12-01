'use strict';

/**
 * Hydraloop Matter data points.
 *
 * These constants describe the Matter endpoint layout the Hydraloop ECU
 * firmware exposes (see the `matter` branch of Hydraloop-Micro-Main,
 * src/Shared/IO/esp/Internet/MatterService.cpp). The firmware keeps to the
 * Matter standard where a standard cluster exists and adds vendor clusters
 * for the Hydraloop-specific data points that the standard does not cover yet.
 *
 * Endpoint layout (3 endpoints total; the firmware SDK limit is 3):
 *
 *   Endpoint 0:  Root
 *
 *   Endpoint 1:  "sensor" endpoint (the WaterLeakDetector device)
 *     - WaterLeakSensor               (standard, 0x0033)
 *     - WaterTankLevelMonitoring      (standard, 0x0079)  -> T3 fill percent
 *     - PowerSource (Battery feature) (standard, 0x0071)  -> T3 fill, 0-200 half-percent
 *     - Vendor T3 fill                (0xFFF1FC00)        -> T3 fill percent (nullable)
 *     - Vendor connection diagnostics (0xFFF1FC01)        -> read-only HDM link diagnostics
 *
 *   Endpoint 2:  "server logging" switch (OnOff cluster)
 *     - Toggling it enables/disables the ECU's connection to the Hydraloop
 *       Device Manager (main server). Matter never writes to physical outputs.
 */

const ENDPOINTS = {
  root: 0,
  sensor: 1,
  serverLogging: 2,
};

const CLUSTERS = {
  onOff: 0x0006,
  waterLeakSensor: 0x0033,
  waterTankLevelMonitoring: 0x0079,
  powerSource: 0x0071,
  vendorT3Fill: 0xfff1fc00,
  vendorConnectionDiagnostics: 0xfff1fc01,
};

const ATTRIBUTES = {
  onOff: 0x0000,
  leak: 0x0000, // WaterLeakSensor: 0 = no leak, 1 = leak, 2 = leak suspected
  tankCondition: 0x0000, // WaterTankLevelMonitoring: 0-100 percent of usable volume
  tankDegradationDirection: 0x0001,
  tankChangeIndication: 0x0002,
  batPercentRemaining: 0x0007, // PowerSource: 0-200 half-percent units
  t3Fill: 0x0000, // vendor 0xFFF1FC00: nullable uint8 percent
};

/** Vendor connection diagnostics attribute ids (all read-only). */
const DIAGNOSTICS = {
  serverLoggingEnabled: 0, // bool: saved logging-enabled flag
  serverConnected: 1, // bool: main-server connected flag
  connectError: 2, // int32
  reconnectAttempts: 3, // uint32
  lastAttemptStartMs: 4, // uint32, since boot
  lastAttemptCompletionMs: 5, // uint32, since boot
  connectPhase: 6, // uint8: 0 never, 1 connecting, 2 succeeded, 3 failed, 4 cancelled
  freeDramBytes: 7, // uint32
  largestDramBlock: 8, // uint32
  freeDramAtStart: 9, // uint32
  largestDramAtStart: 10, // uint32
  transportError: 11, // int32
};

module.exports = { ENDPOINTS, CLUSTERS, ATTRIBUTES, DIAGNOSTICS };
