// Home Assistant supplies the state of the selected sensor to its more-info element.
class HydraloopTankDetails extends HTMLElement {
    constructor() {
        super();
        this.attachShadow({ mode: "open" });
        this.shadowRoot.innerHTML = `
            <style>
                :host {
                    display: block; padding: 0 24px 20px; color: var(--primary-text-color);
                    --water: color-mix(in srgb, #5796a7 80%, var(--primary-color));
                    --edge: color-mix(in srgb, var(--water) 38%, var(--divider-color));
                    --surface: var(--card-background-color, var(--ha-card-background, white));
                }
                * { box-sizing: border-box; }
                .summary, article { border: 1px solid var(--edge); border-radius: 14px; }
                .summary {
                    padding: 15px 18px; background: linear-gradient(110deg,
                        color-mix(in srgb, var(--water) 19%, var(--surface)), var(--surface));
                }
                h3, h4, p { margin: 0; }
                h3, h4 { font-size: 14px; font-weight: 600; }
                .reading { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin: 5px 0 9px; }
                strong { font-size: 26px; line-height: 1.2; font-weight: 600; font-variant-numeric: tabular-nums; }
                .unit, .percent, .amount { font-size: 14px; }
                .unit, .amount { color: var(--secondary-text-color); }
                .track { height: 6px; background: color-mix(in srgb, var(--water) 18%, var(--surface)); border-radius: 6px; overflow: hidden; }
                .fill { display: block; height: 100%; background: var(--water); border-radius: inherit; }
                .tanks { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr)); gap: 10px; margin-top: 10px; }
                article { background: var(--surface); padding: 14px; display: flex; align-items: center; gap: 14px; }
                article strong { display: block; font-size: 21px; margin: 3px 0; }
                .vessel { position: relative; flex: 0 0 32px; height: 53px; border: 2px solid var(--edge);
                    border-radius: 8px 8px 11px 11px; overflow: hidden; background: color-mix(in srgb,var(--water) 8%,var(--surface)); }
                .liquid { position: absolute; inset: auto 0 0; background: var(--water); border-radius: 25% 20% 0 0 / 2px 3px 0 0; }
                .vessel::after { content: ""; position: absolute; right: 0; top: 25%; width: 6px; height: 1px;
                    background: var(--secondary-text-color); box-shadow: 0 12px var(--secondary-text-color), 0 24px var(--secondary-text-color); }
                @media (max-width: 450px) {
                    :host { padding-inline: 16px; }
                    .tanks { grid-template-columns: repeat(2, minmax(0, 1fr)); }
                    article { padding: 10px; gap: 8px; }
                    .vessel { flex-basis: 23px; height: 43px; }
                }
                @media (max-width: 350px) { .tanks { grid-template-columns: 1fr; } }
            </style>
            <section class="summary" aria-label="Combined tank level">
                <h3>Leveled volume</h3>
                <div class="reading"><span><strong id="volume"></strong> <span class="unit">L</span></span><span class="percent"></span></div>
                <div class="track" aria-hidden="true"><span class="fill"></span></div>
            </section>
            <div class="tanks"></div>
            <template><article>
                <div class="vessel" aria-hidden="true"><div class="liquid"></div></div>
                <div><h4></h4><strong></strong><p class="amount"></p></div>
            </article></template>`;
    }

    set stateObj(state) {
        if (state === this._state) return;
        this._state = state;
        const attrs = state?.attributes || {};
        const available = state && state.state !== "unavailable";
        const root = this.shadowRoot;
        const number = (n) => available && Number.isFinite(n)
            ? n.toLocaleString(undefined, { maximumFractionDigits: 1 }) : "—";
        const fill = (n) => available && Number.isFinite(n) ? Math.max(0, Math.min(100, n)) + "%" : "0%";
        const percent = Number.parseFloat(state?.state);
        root.querySelector("#volume").textContent = number(attrs.leveled_liters);
        root.querySelector(".percent").textContent = Number.isFinite(percent) ? number(percent) + "%" : "Awaiting leveled reading";
        root.querySelector(".fill").style.width = fill(percent);

        const cards = [];
        const sides = "t1_b_percent" in attrs ? ["_a", "_b"] : [""];
        for (const side of sides) {
            for (const tank of ["t1", "t2"]) {
                const prefix = tank + side;
                const level = attrs[prefix + "_percent"];
                const volume = attrs[prefix + "_estimated_liters"];
                const card = root.querySelector("template").content.cloneNode(true);
                card.querySelector("h4").textContent = tank.toUpperCase() + (side ? " · Side " + side[1].toUpperCase() : "");
                card.querySelector("strong").textContent = Number.isFinite(level) ? number(level) + "%" : "—";
                card.querySelector(".amount").textContent = Number.isFinite(volume) ? number(volume) + " L est." : "— L est.";
                card.querySelector(".liquid").style.height = fill(level);
                cards.push(card);
            }
        }
        root.querySelector(".tanks").replaceChildren(...cards);
    }
}

if (!customElements.get("hydraloop-tank-details")) {
    customElements.define("hydraloop-tank-details", HydraloopTankDetails);
}
