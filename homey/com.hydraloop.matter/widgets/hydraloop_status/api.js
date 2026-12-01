'use strict';

module.exports = {
  async getStatus({ homey }) {
    const status = homey.app && homey.app.hydraloopStatus;
    if (!status) {
      // The device has not reported yet (or the app just (re)started).
      return { available: false };
    }
    return status;
  },
};
