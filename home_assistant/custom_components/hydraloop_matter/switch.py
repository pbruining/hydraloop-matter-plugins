"""Persisted cloud logging permission."""

import asyncio

from chip.clusters import Objects as clusters
from homeassistant.components.switch import SwitchEntity
from homeassistant.exceptions import HomeAssistantError

from . import CLOUD_PATH, DIAGNOSTICS
from .entity import HydraloopEntity


class CloudLoggingSwitch(HydraloopEntity, SwitchEntity):
    _attr_icon = "mdi:cloud-upload-outline"

    @property
    def is_on(self):
        return self.value if type(self.value) is bool else None

    async def _set_enabled(self, enabled):
        try:
            async with asyncio.timeout(30):
                command = clusters.OnOff.Commands.On() if enabled else clusters.OnOff.Commands.Off()
                await self.coordinator.client().send_device_command(self.coordinator.node_id, 3, command)
                await self.coordinator.async_refresh()
        except Exception as err:
            raise HomeAssistantError(f"Cloud logging write failed: {err}") from err
        if (not self.available or self.is_on is not enabled or
                self.coordinator.data.get(f"1/{DIAGNOSTICS}/0") is not enabled):
            raise HomeAssistantError("The ECU did not confirm the cloud logging setting")

    async def async_turn_on(self, **kwargs):
        await self._set_enabled(True)

    async def async_turn_off(self, **kwargs):
        await self._set_enabled(False)


async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([CloudLoggingSwitch(entry.runtime_data, CLOUD_PATH, "Cloud logging")])
