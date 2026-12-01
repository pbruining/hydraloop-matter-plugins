"""Shared Matter attribute entity."""

from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.update_coordinator import CoordinatorEntity


class HydraloopEntity(CoordinatorEntity):
    _attr_has_entity_name = True

    def __init__(self, coordinator, path, translation_key):
        super().__init__(coordinator)
        self.path = path
        self._attr_translation_key = translation_key
        self._attr_unique_id = f"{coordinator.identifier[1]}-{path}"
        native_device = dr.async_get(coordinator.hass).async_get_device_by_identifier(
            coordinator.identifier, coordinator.matter_entry
        )
        self._attr_device_info = dr.DeviceInfo(identifiers={coordinator.identifier})
        if native_device:
            self._attr_device_info["via_device_id"] = native_device.id

    @property
    def value(self):
        return self.coordinator.data.get(self.path)

    @property
    def available(self):
        return super().available and self.value is not None
