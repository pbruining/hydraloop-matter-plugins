"""Cloud logging and bypass controls using standard Matter On/Off commands."""

import asyncio

from chip.clusters import Objects as clusters
from homeassistant.components.switch import SwitchEntity
from homeassistant.exceptions import HomeAssistantError

from . import BYPASS_DEVICE_TYPE, CLOUD_PATH, DIAGNOSTICS, ON_OFF
from .entity import HydraloopEntity


class MatterOnOffSwitch(HydraloopEntity, SwitchEntity):
    def __init__(self, coordinator, path, translation_key):
        super().__init__(coordinator, path, translation_key)
        self.endpoint = int(path.split("/")[0])

    @property
    def is_on(self):
        return self.value if type(self.value) is bool else None

    async def _set_enabled(self, enabled):
        try:
            async with asyncio.timeout(30):
                command = clusters.OnOff.Commands.On() if enabled else clusters.OnOff.Commands.Off()
                await self.coordinator.client().send_device_command(self.coordinator.node_id, self.endpoint, command)
                await self.coordinator.async_refresh()
        except Exception as err:
            raise HomeAssistantError(f"Unable to set {self.name}: {err}") from err
        if not self.available or not self._confirmed(enabled):
            raise HomeAssistantError(f"The ECU did not confirm {self.name}")

    def _confirmed(self, enabled):
        return self.is_on is enabled

    async def async_turn_on(self, **kwargs):
        await self._set_enabled(True)

    async def async_turn_off(self, **kwargs):
        await self._set_enabled(False)


class CloudLoggingSwitch(MatterOnOffSwitch):
    _attr_icon = "mdi:cloud-upload-outline"

    def _confirmed(self, enabled):
        return super()._confirmed(enabled) and self.coordinator.data.get(f"1/{DIAGNOSTICS}/0") is enabled


class BypassSwitch(MatterOnOffSwitch):
    _attr_icon = "mdi:water-off-outline"


async def async_setup_entry(hass, entry, async_add_entities):
    coordinator = entry.runtime_data
    switches = [CloudLoggingSwitch(coordinator, CLOUD_PATH, "cloud_logging")]
    for path, types in coordinator.data.items():
        if not path.endswith("/29/0") or not isinstance(types, list):
            continue
        if any(isinstance(item, dict) and item.get("0", item.get("deviceType")) == BYPASS_DEVICE_TYPE
               for item in types):
            switches.append(BypassSwitch(coordinator, f"{path.split('/')[0]}/{ON_OFF}/0", "bypass_mode"))
    async_add_entities(switches)
