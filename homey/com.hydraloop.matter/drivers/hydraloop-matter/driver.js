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
    }
  }

  /**
   * Pairing: the user enters the Matter pairing code (pincode template).
   * The handler runs while the Homey UI shows a loading state, so it may
   * safely take a few minutes (discovery + commissioning).
   */
  onPair(session) {
    session.setHandler('pincode', async (code) => {
      // The pincode template delivers the entered characters as an array.
      const input = (Array.isArray(code) ? code.join('') : String(code || '')).trim();
      if (!input) return false;

      if (!this.matterController || !this.matterController.isRunning) {
        this.error('Matter controller is not running; cannot pair');
        return false;
      }

      try {
        this.log('Pairing Hydraloop via Matter...');
        const nodeId = await this.matterController.commission(input);
        this.homey.createDevice({
          name: 'Hydraloop',
          data: { nodeId },
          store: { nodeId },
        });
        this.log(`Hydraloop paired as node ${nodeId}`);
        return true;
      } catch (error) {
        this.error(`Matter pairing failed: ${error.message}`);
        return false;
      }
    });
  }

  async onUninit() {
    if (this.matterController) {
      await this.matterController.stop();
      this.matterController = null;
    }
  }
};
