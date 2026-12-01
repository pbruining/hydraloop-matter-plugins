'use strict';

const path = require('path');

const Homey = require('homey');
const { MatterController } = require('../../lib/matter-controller');

/**
 * Driver for the Hydraloop Matter device.
 *
 * The app runs its own Matter controller (see lib/matter-controller.js):
 * Homey's native Matter pairing maps the standard clusters it knows about,
 * but the Hydraloop's specific data points (tank levels, leak state, HDM
 * connection diagnostics) are exposed by this driver as Homey capabilities.
 *
 * In Homey Apps SDK v3 the runtime registers the device from the device
 * payload (name / data / store) returned by onPairListDevices(). The `data`
 * object must be unique per device (we use the Matter node id).
 *
 * Commissioning is handled by the Matter controller at init: nodes that
 * were already commissioned (in a previous run) are listed automatically.
 * A fresh commissioning can be triggered via the Hydraloop Device Manager
 * (Matter > Commissioning) or the USB serial 'E' command.
 */
module.exports = class HydraloopMatterDriver extends Homey.Driver {
  async onInit() {
    // This driver lives in <app>/drivers/hydraloop-matter/
    const appDir = path.join(__dirname, '..', '..');
    const dataDir = MatterController.resolveDataDir(appDir);
    this.matterController = new MatterController({
      dataDir,
      log: (message) => this.log(message),
    });
    try {
      await this.matterController.start();
    } catch (error) {
      // Keep the app alive; pairing will surface a clear error instead.
      this.error(`Could not start the Matter controller: ${error.message}`);
      return;
    }

    // Log which commissioned nodes exist (so the user knows what will be
    // listed on the pair screen).
    try {
      const ids = this.matterController.listNodeIds();
      this.log(`Commissioned Matter node(s) in fabric: [${ids.join(', ')}]`);
    } catch (error) {
      this.log(`Could not list commissioned nodes at init: ${error.message}`);
    }
  }

  /**
   * List the already-commissioned Hydraloop nodes for the pair screen.
   * The user selects one (or all) and the runtime registers the device(s).
   */
  async onPairListDevices() {
    if (!this.matterController || !this.matterController.isRunning) {
      this.log('onPairListDevices: controller not running; no devices to list');
      return [];
    }
    let nodeIds = [];
    try {
      nodeIds = this.matterController.listNodeIds();
    } catch (error) {
      this.error(`onPairListDevices: could not list nodes: ${error.message}`);
      return [];
    }
    this.log(`onPairListDevices: listing ${nodeIds.length} node(s)`);
    return nodeIds.map((nodeId) => ({
      name: 'Hydraloop',
      data: { nodeId },
      store: { nodeId },
    }));
  }

  async onUninit() {
    if (this.matterController) {
      await this.matterController.stop();
      this.matterController = null;
    }
  }
};
