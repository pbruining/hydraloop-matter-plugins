"""Fault transitions from the ECU's Matter event log."""

from matter_server.common.models import EventType

from homeassistant.components.event import EventEntity
from homeassistant.core import callback

from . import FAULT_PATH, FAULTS
from .entity import HydraloopEntity
from .faults import decode_fault


class FaultChangedEvent(HydraloopEntity, EventEntity):
    _attr_event_types = ["raised", "cleared"]

    def __init__(self, coordinator):
        super().__init__(coordinator, FAULT_PATH + "/event", "fault_changed")
        self._client = None
        self._unsubscribe = None
        self._last_number = -1

    @property
    def available(self):
        return self.coordinator.last_update_success and self.coordinator.data.get(FAULT_PATH) is not None

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        self._last_number = self.state_attributes.get("event_number", -1)
        self._bind()

    async def async_will_remove_from_hass(self):
        if self._unsubscribe:
            self._unsubscribe()
        await super().async_will_remove_from_hass()

    @callback
    def _bind(self):
        if self.coordinator.last_update_success:
            client = self.coordinator.client()
            if client is not self._client:
                if self._unsubscribe:
                    self._unsubscribe()
                self._client = client
                self._unsubscribe = client.subscribe_events(
                    self._on_event, EventType.NODE_EVENT, self.coordinator.node_id
                )

    @callback
    def _handle_coordinator_update(self):
        self._bind()
        super()._handle_coordinator_update()

    @callback
    def _on_event(self, event_type, event):
        if (event.endpoint_id, event.cluster_id, event.event_id) != (1, FAULTS, 0):
            return
        if event.event_number <= self._last_number:
            return
        fault = decode_fault(event.data)
        if fault is None or type(active := event.data.get("3", event.data.get("active"))) is not bool:
            return
        self._last_number = event.event_number
        self._trigger_event("raised" if active else "cleared", {**fault, "event_number": event.event_number})
        self.async_write_ha_state()
        self.hass.async_create_task(self.coordinator.async_request_refresh())


async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([FaultChangedEvent(entry.runtime_data)])
