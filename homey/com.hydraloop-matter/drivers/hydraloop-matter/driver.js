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
      return;
    }

    // Adopt any Hydraloop that was already commissioned into our fabric but
    // does not yet have a Homey device (e.g. commissioned before a crash or
    // an app update). This runs after the controller has started, so the
    // fabric storage (and thus the node list) is available.
    await this.adoptCommissionedNodes();
  }

  /**
   * Pairing: the user enters the Matter pairing code (pincode template).
   * The handler runs while the Homey UI shows a pairing screen, so it may
   * safely take a few minutes (discovery + commissioning).
   */
  onPair(session) {
    session.setHandler('pincode', async (code) => {
      // The pincode template delivers the entered characters as an array.
      const input = (Array.isArray(code) ? code.join('') : String(code || '')).trim();
      if (!input) return false;

      if (!this.matterController || !this.matterController.isRunning) {
        this.error('Matter pairing failed: Matter controller is not running');
        return false;
      }

      try {
        this.log('Pairing Hydraloop via Matter...');
        const nodeId = await this.matterController.commission(input);
        await this.createHydraloopDevice(nodeId);
        this.log(`Hydraloop paired as node ${nodeId}`);
        return true;
      } catch (error) {
        this.error(`Matter pairing failed: ${error.message}`);
        return false;
      }
    });
  }

  /**
   * Create a Homey device for a commissioned Matter node using the Homey
   * Apps SDK v3 API (v2's `homey.createDevice` no longer exists). Skips
   * creation when a device for this node already exists.
   *
   * @returns {Promise<boolean>} true if a device was created.
   */
  async createHydraloopDevice(nodeId) {
    const existing = await this.findHydraloopDevice(nodeId);
    if (existing) {
      this.log(`Hydraloop device for node ${nodeId} already exists; skipping`);
      return false;
    }
    const device = new Homey.Device({
      name: 'Hydraloop',
      data: { nodeId },
      store: { nodeId },
    });
    await this.homey.api.devices.create(device);
    return true;
  }

  /**
   * Find an existing Homey device for a given Matter node id, or null.
   */
  async findHydraloopDevice(nodeId) {
    try {
      const devices = await this.homey.api.devices.list();
      return devices.find((d) => d.data && d.data.nodeId === nodeId) || null;
    } catch (error) {
      this.log(`Could not list devices while adopting nodes: ${error.message}`);
      return null;
    }
  }

  /**
   * Adopt every commissioned node that does not have a Homey device yet, so
   * a Hydraloop that was paired in a previous run reappears without needing
   * the user to re-open a commissioning window.
   */
  async adoptCommissionedNodes() {
    if (!this.matterController || !this.matterController.isRunning) return;
    let nodeIds;
    try {
      nodeIds = this.matterController.listNodeIds();
    } catch (error) {
      this.log(`Could not list commissioned nodes: ${error.message}`);
      return;
    }
    for (const nodeId of nodeIds) {
      try {
        const created = await this.createHydraloopDevice(nodeId);
        if (created) {
          this.log(`Adopted commissioned node ${nodeId} as a Homey device`);
        }
      } catch (error) {
        this.log(`Could not adopt node ${nodeId}: ${error.message}`);
      }
    }
  }

  /**
   * Handle the custom pairing view: commission the Hydraloop using the
   * pairing code the user entered.
   *
   * @param {object} session - The Homey PairSession.
   */
  async onPair(session) {
    // Show the custom view for entering the pairing code.
    await session.showView('enter_pairing_code');

    // Handle the "commission" event from the front-end.
    session.setHandler('commission', async (pairingCode) => {
      this.log(`Commissioning Hydraloop with pairing code: ${pairingCode}`);
      try {
        // Show a loading view while commissioning.
        await session.showView('loading');
        const nodeId = await this.matterController.commission(String(pairingCode || '').trim(), {
          onProgress: (msg) => this.log(`Commission progress: ${msg}`),
        });
        this.log(`Commissioned node ${nodeId}`);
        // Close the pair session — the device is created by the front-end.
        await session.done();
      } catch (error) {
        this.error(`Commissioning failed: ${error.message}`);
        // Go back to the pairing code view so the user can retry.
        await session.showView('enter_pairing_code');
        // Emit the error message to the front-end.
        await session.emit('error', error.message);
      }
    });

    // Handle the "showView" event (fires when the view changes).
    session.setHandler('showView', async (viewId) => {
      this.log(`Pair view changed to: ${viewId}`);
    });
  }

  async onUninit() {
    if (this.matterController) {
      await this.matterController.stop();
      this.matterController = null;
    }
  }
};
