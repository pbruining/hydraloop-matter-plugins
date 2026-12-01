'use strict';

const Homey = require('homey');

const { ENDPOINTS, CLUSTERS, ATTRIBUTES, DIAGNOSTICS } = require('../../lib/hydraloop-data');

const SENSOR_ENDPOINT = ENDPOINTS.sensor;

// Polling interval as a safety net on top of the Matter subscription.
const POLL_INTERVAL_MS = 60 * 1000;

// Matter.js NodeStates (from @project-chip/matter.js PairedNode)
const NODE_STATE = {
  Connected: 0,
  Disconnected: 1,
  Reconnecting: 2,
  WaitingForDeviceDiscovery: 3,
};

/**
 * Device representing one Hydraloop ECU, commissioned to this app's Matter
 * fabric during pairing (see driver.js onPair).
 *
 * Capability mapping (v0.1, standard clusters only):
 *   availability (online/offline) - the node's Matter connection state, via
 *     setAvailable()/setUnavailable() (Homey has no "online" capability)
 *   alarm_water            - WaterLeakSensor.Leak: 0 = no leak, 1 = leak,
 *                            2 = leak suspected
 *   measure_content_volume - WaterTankLevelMonitoring.Condition (0-100 % of
 *                            the usable T3 tank volume) converted to liters
 *                            using the "tank_capacity" device setting
 *
 * The vendor clusters (T3 fill 0xFFF1FC00, connection diagnostics 0xFFF1FC01)
 * and the EP2 "server logging" OnOff switch are logged for now; their full
 * mapping is a later iteration.
 */
module.exports = class HydraloopMatterDevice extends Homey.Device {
  get nodeId() {
    return this.getData().nodeId;
  }

  async onInit() {
    this.connectAndSubscribe();
  }

  async onAdded() {
    this.log(`Hydraloop device added (node ${this.nodeId})`);
    this.connectAndSubscribe();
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
    if (this.stateSubscription) {
      this.stateSubscription.unsubscribe();
      this.stateSubscription = null;
    }
    if (this.attributeSubscription) {
      this.attributeSubscription.unsubscribe();
      this.attributeSubscription = null;
    }
    this.matterNode = null;
  }

  async connectAndSubscribe() {
    const controller = this.driver.matterController;
    if (!controller || !controller.isRunning) {
      this.log('Matter controller is not running; cannot connect');
      await this.setAvailableSafe(false, 'Matter controller is not running');
      return;
    }

    try {
      const node = await controller.getNode(this.nodeId);
      this.matterNode = node;

      this.stateSubscription = node.events.stateChanged.subscribe((state) => {
        this.handleNodeState(state);
      });
      this.attributeSubscription = node.events.attributeChanged.subscribe((report) => {
        this.applyAttributeReport(report);
      });

      // Connect is non-blocking; autoSubscribe (controller default) sets up
      // the subscription, after which attribute reports flow in.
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
    // Available while connected; during reconnects we mark the device
    // unavailable (Homey shows the stale last value with an unavailable
    // banner) but keep the connection alive in the background.
    if (state === NODE_STATE.Connected) {
      this.setAvailableSafe(true);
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

  /**
   * Convert the tank level percentage to liters using the device setting.
   */
  getTankCapacityLiters() {
    const capacity = Number(this.getSetting('tank_capacity'));
    return Number.isFinite(capacity) && capacity > 0 ? capacity : 117;
  }

  percentToLiters(percent) {
    return Math.round((percent / 100) * this.getTankCapacityLiters() * 10) / 10;
  }

  /**
   * Map an attribute report onto capabilities. Used for both live
   * subscription reports and periodic poll results.
   */
  applyAttributeReport(report) {
    const { endpointId, clusterId, attributeId, value } = report.path;
    if (endpointId !== SENSOR_ENDPOINT) return;

    if (clusterId === CLUSTERS.waterLeakSensor && attributeId === ATTRIBUTES.leak) {
      if (typeof value !== 'number') return;
      // 0 = no leak, 1 = leak, 2 = leak suspected
      this.setCapabilitySafe('alarm_water', value !== 0);
      if (value !== 0) {
        this.error(`Hydraloop leak indication: ${value === 1 ? 'leak' : 'leak suspected'}`);
      }
    } else if (
      clusterId === CLUSTERS.waterTankLevelMonitoring &&
      attributeId === ATTRIBUTES.tankCondition
    ) {
      if (typeof value === 'number' && value >= 0 && value <= 100) {
        this.setCapabilitySafe('measure_content_volume', this.percentToLiters(value));
      }
    } else if (clusterId === CLUSTERS.vendorT3Fill && attributeId === ATTRIBUTES.t3Fill) {
      // Fallback data point for the same physical value (T3 tank fill).
      if (value !== null && typeof value === 'number' && value >= 0 && value <= 100) {
        this.setCapabilitySafe('measure_content_volume', this.percentToLiters(value));
      }
    } else if (clusterId === CLUSTERS.vendorConnectionDiagnostics) {
      // Read-only HDM link diagnostics; logged until they get their own
      // capabilities in a later iteration.
      const name = Object.entries(DIAGNOSTICS).find(([key, id]) => id === attributeId)?.[0];
      this.log(`Hydraloop diagnostics ${name || attributeId}: ${JSON.stringify(value)}`);
    }
  }

  async setCapabilitySafe(capabilityId, value) {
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
      const reports = await client.getMultipleAttributes({
        attributes: [
          { endpointId: SENSOR_ENDPOINT, clusterId: CLUSTERS.waterLeakSensor, attributeId: ATTRIBUTES.leak },
          {
            endpointId: SENSOR_ENDPOINT,
            clusterId: CLUSTERS.waterTankLevelMonitoring,
            attributeId: ATTRIBUTES.tankCondition,
          },
        ],
      });
      for (const report of reports) {
        this.applyAttributeReport(report);
      }
    } catch (error) {
      this.log(`Polling the Hydraloop failed: ${error.message}`);
    }
  }
};
