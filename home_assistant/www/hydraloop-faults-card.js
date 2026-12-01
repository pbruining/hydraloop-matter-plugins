// Home Assistant dashboard card for one ECU. Uses the logged-in operator's recorder access.
class HydraloopFaultsCard extends HTMLElement {
    constructor() {
        super();
        const root = this.attachShadow({mode: "open"});
        root.innerHTML = `
            <style>
                ha-card { padding: 20px; color: var(--primary-text-color); }
                h2, h3, p, ul, ol { margin: 0; }
                h2 { font-size: 1.35rem; font-weight: 500; }
                h3 { font-size: 1rem; margin-top: 24px; }
                #current { margin: 12px 0; }
                ul, ol { list-style: none; padding: 0; }
                li { padding: 7px 0; overflow-wrap: anywhere; }
                ul li { font-weight: 500; }
                .error { color: var(--error-color); }
                .warning { color: var(--warning-color); }
                ol { max-height: 20rem; overflow-y: auto; }
                ol li { border-bottom: 1px solid var(--divider-color); }
                time, #history-status { display: block; color: var(--secondary-text-color); font-size: .9rem; }
                button { background: none; border: 0; color: var(--primary-color); cursor: pointer; font: inherit; padding: 4px 0; }
            </style>
            <ha-card>
                <h2>Active faults</h2><div id="current" aria-live="polite"></div>
                <button type="button">View fault details and history</button>
                <h3>Fault activity · last 24 hours</h3>
                <p id="history-status"></p><ol aria-label="Fault activity"></ol>
            </ha-card>`;
        root.querySelector("button").onclick = () => this.dispatchEvent(new CustomEvent("hass-more-info", {
            bubbles: true, composed: true, detail: {entityId: this.config.entity},
        }));
        this.events = new Map();
    }

    setConfig(config) {
        if (!config.entity || !config.event_entity) throw new Error("Select an Active faults sensor and Fault changed event.");
        this.config = config;
        this.events.clear();
        this.rendered = false;
        this.previousStatus = this.previousEvent = this.request = undefined;
        this.historyStatus = "Loading fault activity…";
        if (this.home) this.hass = this.home;
    }

    connectedCallback() {
        this.timer = setInterval(() => this.loadHistory(), 5 * 60 * 1000);
        this.loadHistory();
    }

    disconnectedCallback() {
        clearInterval(this.timer);
    }

    set hass(home) {
        const first = !this.home || this.home.connection !== home.connection;
        this.home = home;
        if (!this.config) return;
        const status = home.states[this.config.entity];
        const event = home.states[this.config.event_entity];
        if (first || !this.rendered || status !== this.previousStatus) this.renderStatus(status);
        if (first || event !== this.previousEvent) {
            this.remember(event);
            this.renderHistory();
        }
        this.previousStatus = status;
        this.previousEvent = event;
        if (first || !this.rendered) this.loadHistory();
        this.rendered = true;
    }

    renderStatus(status) {
        const current = this.shadowRoot.querySelector("#current");
        const faults = status?.attributes.active_faults;
        if (!Array.isArray(faults) || ["unknown", "unavailable"].includes(status?.state)) {
            current.textContent = "Fault status unavailable";
            return;
        }
        if (!faults.length) {
            current.textContent = "No active faults";
            return;
        }
        const list = document.createElement("ul");
        for (const fault of faults) {
            const item = document.createElement("li");
            const severity = String(fault.severity).replaceAll("_", " ");
            item.textContent = severity.charAt(0).toUpperCase() + severity.slice(1) + " · " + (fault.display_name || fault.name);
            if (["error", "warning"].includes(severity)) item.className = severity;
            list.append(item);
        }
        current.replaceChildren(list);
    }

    remember(state) {
        const data = state?.attributes;
        const when = Date.parse(state?.state);
        if (!Number.isFinite(when) || !Number.isInteger(data?.event_number) ||
            !["raised", "cleared"].includes(data.event_type)) return;
        this.events.set(data.event_number, {when, data});
    }

    async loadHistory() {
        if (!this.home || !this.config || !this.isConnected || this.request) return;
        const config = this.config;
        this.request = config;
        const start = new Date(Date.now() - 86400000).toISOString();
        try {
            const rows = await this.home.callApi("GET", "history/period/" + start +
                "?filter_entity_id=" + encodeURIComponent(config.event_entity));
            if (this.config !== config) return;
            for (const state of rows[0] || []) this.remember(state);
            this.historyStatus = "";
        } catch {
            if (this.config !== config) return;
            this.historyStatus = "Recorded activity unavailable";
        } finally {
            if (this.request === config) {
                this.request = undefined;
                this.renderHistory();
            }
        }
    }

    renderHistory() {
        const cutoff = Date.now() - 86400000;
        for (const [number, event] of this.events) {
            if (event.when < cutoff) this.events.delete(number);
        }
        const sorted = [...this.events.values()].sort((a, b) =>
            b.when - a.when || b.data.event_number - a.data.event_number);
        const list = this.shadowRoot.querySelector("ol");
        const date = new Intl.DateTimeFormat(this.home.locale?.language, {
            month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
            timeZone: this.home.config.time_zone,
        });
        const rows = sorted.map(({when, data}) => {
            const row = document.createElement("li");
            const action = data.event_type === "raised" ? "Raised" : "Cleared";
            row.textContent = action + " · " + (data.display_name || data.name);
            const time = document.createElement("time");
            time.dateTime = new Date(when).toISOString();
            time.textContent = date.format(when);
            row.append(time);
            return row;
        });
        list.replaceChildren(...rows);
        this.shadowRoot.querySelector("#history-status").textContent =
            this.historyStatus || (rows.length ? "" : "No fault changes in the last 24 hours");
    }
}

if (!customElements.get("hydraloop-faults-card")) {
    customElements.define("hydraloop-faults-card", HydraloopFaultsCard);
}
