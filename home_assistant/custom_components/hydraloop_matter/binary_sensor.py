"""Cloud connectivity."""

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.const import EntityCategory

from . import DIAGNOSTICS
from .entity import HydraloopEntity


class HydraloopBinarySensor(HydraloopEntity, BinarySensorEntity):
    @property
    def is_on(self):
        return self.value if type(self.value) is bool else None


async def async_setup_entry(hass, entry, async_add_entities):
    coord = entry.runtime_data
    connection = HydraloopBinarySensor(coord, f"1/{DIAGNOSTICS}/1", "Cloud connected")
    connection._attr_entity_category = EntityCategory.DIAGNOSTIC
    connection._attr_device_class = BinarySensorDeviceClass.CONNECTIVITY
    async_add_entities([connection])
