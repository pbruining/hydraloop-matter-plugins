"""Start the ECU's drain cycles through the standard Matter Water Valve cluster."""

import asyncio

from chip.clusters import Objects as clusters
from homeassistant.components.button import ButtonEntity
from homeassistant.exceptions import HomeAssistantError

from . import PROCESS_TANKS, VALVE, VALVE_STATE
from .entity import HydraloopEntity

VALVE_OPEN = 1
VALVE_TRANSITIONING = 2


class TankDrainButton(HydraloopEntity, ButtonEntity):
    _attr_icon = "mdi:water-minus"

    def __init__(self, coordinator, endpoint, translation_key):
        super().__init__(coordinator, f"{endpoint}/{VALVE}/{VALVE_STATE}", translation_key)
        self.endpoint = endpoint

    @property
    def extra_state_attributes(self):
        return {"draining": self.value in (VALVE_OPEN, VALVE_TRANSITIONING)}

    async def async_press(self):
        client = self.coordinator.client()
        try:
            async with asyncio.timeout(15):
                await client.send_device_command(
                    self.coordinator.node_id, self.endpoint,
                    clusters.ValveConfigurationAndControl.Commands.Open(),
                )
                for _ in range(4):
                    readings = await client.read_attribute(self.coordinator.node_id, [self.path])
                    if readings.get(self.path) == VALVE_OPEN:
                        self.coordinator.async_set_updated_data({**self.coordinator.data, **readings})
                        return
                    await asyncio.sleep(0.5)
        except Exception as err:
            raise HomeAssistantError(f"Unable to start the tank drain: {err}") from err
        raise HomeAssistantError("The ECU did not open the drain. It may be busy or starting up.")


async def async_setup_entry(hass, entry, async_add_entities):
    coordinator = entry.runtime_data
    # The firmware appends the two drains after the optional H600 side B tank pair.
    first_endpoint = 9 if coordinator.supports(f"8/{PROCESS_TANKS}/2") else 7
    drains = ("empty_cleaning_tanks", "empty_reusable_water_tank")
    async_add_entities([
        TankDrainButton(coordinator, endpoint, key)
        for endpoint, key in enumerate(drains, first_endpoint)
        if coordinator.supports(f"{endpoint}/{VALVE}/{VALVE_STATE}")
    ])
