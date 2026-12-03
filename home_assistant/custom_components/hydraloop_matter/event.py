"""Fault transitions from the ECU's Matter event log."""

from matter_server.common.models import EventType

from homeassistant.components import persistent_notification
from homeassistant.components.event import EventEntity
from homeassistant.core import callback

from . import FAULT_PATH, FAULTS
from .entity import HydraloopEntity
from .faults import T4_OVERFLOWING, decode_fault


class FaultChangedEvent(HydraloopEntity, EventEntity):
    _attr_event_types = ["raised", "cleared"]

    def __init__(self, coordinator):
        super().__init__(coordinator, FAULT_PATH + "/event", "fault_changed")
        self._client = None
        self._unsubscribe = None
        self._last_number = -1
        self._overflow_active = False

    @property
    def available(self):
        return self.coordinator.last_update_success and self.coordinator.data.get(FAULT_PATH) is not None

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        self._last_number = self.state_attributes.get("event_number", -1)
        self._bind()
        self._check_active_overflow()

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
        self._check_active_overflow()

    @callback
    def _check_active_overflow(self):
        faults = self.coordinator.data.get(FAULT_PATH)
        if self.coordinator.last_update_success and isinstance(faults, list):
            self._set_overflow(any(fault and fault["code"] == T4_OVERFLOWING
                                   for fault in map(decode_fault, faults)))

    @callback
    def _set_overflow(self, active):
        if active and not self._overflow_active:
            persistent_notification.async_create(
                self.hass,
                "The Hydraloop reported that its T4 tank is overflowing. Check the unit immediately.",
                title="Hydraloop critical fault: T4 tank overflowing",
                notification_id=f"hydraloop_t4_overflow_{self.coordinator.identifier[1]}",
            )
        self._overflow_active = active

    @callback
    def _on_event(self, event_type, event):
        if (event.endpoint_id, event.cluster_id) != (1, FAULTS) or event.event_id not in (0, 1):
            return
        if event.event_number <= self._last_number:
            return
        fault = decode_fault(event.data)
        if fault is None or type(active := event.data.get("3", event.data.get("active"))) is not bool:
            return
        self._last_number = event.event_number
        if fault["code"] == T4_OVERFLOWING:
            self._set_overflow(active)
        self._trigger_event("raised" if active else "cleared", {**fault, "event_number": event.event_number})
        self.async_write_ha_state()
        self.hass.async_create_task(self.coordinator.async_request_refresh())


async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([FaultChangedEvent(entry.runtime_data)])
