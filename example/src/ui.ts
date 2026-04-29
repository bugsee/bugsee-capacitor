import type { Action, ActionGroup, ActionContext } from "./actions";

// ---------------------------------------------------------------------------
// Status (header subtitle)
// ---------------------------------------------------------------------------

export function setStatus(text: string, variant?: "ok" | "warn" | "err"): void {
    const el = document.getElementById("status");
    if (!el) return;
    el.textContent = text;
    el.classList.remove("ok", "warn", "err");
    if (variant) el.classList.add(variant);
}

// ---------------------------------------------------------------------------
// Result panel
// ---------------------------------------------------------------------------

let resultBody: HTMLElement;
let resultTitle: HTMLElement;

function ensurePanel(): void {
    if (resultBody) return;
    resultBody = document.getElementById("result-body") as HTMLElement;
    resultTitle = document.getElementById("result-title") as HTMLElement;
    document.getElementById("result-clear")!.addEventListener("click", () => {
        showText("(cleared)");
        resultTitle.textContent = "Result";
    });
}

export function showText(content: string): void {
    ensurePanel();
    resultBody.replaceChildren(document.createTextNode(content));
}

function setNode(node: Node): void {
    ensurePanel();
    resultBody.replaceChildren(node);
}

function setTitle(label: string): void {
    ensurePanel();
    resultTitle.textContent = label;
}

function fmtResult(value: unknown): string {
    if (value === undefined) return "(undefined)";
    if (value === null) return "(null)";
    if (typeof value === "string") return value;
    try {
        return JSON.stringify(value, null, 2);
    } catch {
        return String(value);
    }
}

// ---------------------------------------------------------------------------
// Photo / Map / Payment helpers (rich content shown in result panel body)
// ---------------------------------------------------------------------------

export function showPhoto(dataUrl: string): void {
    ensurePanel();
    const img = document.createElement("img");
    img.id = "preview-image";
    img.src = dataUrl;
    setNode(img);
    setTitle("Photo");
}

export function showMap(): void {
    ensurePanel();
    const container = document.createElement("div");
    container.id = "map-container";
    setNode(container);
    setTitle("Leaflet map");

    // Lazy-load Leaflet from the CDN tag in index.html (CSS is already
    // linked there). The JS bundle is loaded on demand to keep cold
    // start fast.
    const ensureScript = () => new Promise<any>((resolve, reject) => {
        const w = window as unknown as { L?: any };
        if (w.L) { resolve(w.L); return; }

        const s = document.createElement("script");
        s.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
        s.crossOrigin = "";
        s.integrity = "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=";
        s.onload = () => resolve((window as any).L);
        s.onerror = reject;
        document.body.appendChild(s);
    });

    ensureScript().then((L: any) => {
        const map = L.map(container).setView([37.7749, -122.4194], 12);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
            maxZoom: 19,
            attribution: "© OpenStreetMap contributors",
        }).addTo(map);
        L.marker([37.7749, -122.4194])
            .addTo(map)
            .bindPopup("Bugsee Capacitor example")
            .openPopup();
    }).catch((e) => {
        showText("Failed to load Leaflet:\n" + (e instanceof Error ? e.message : String(e)));
    });
}

// ---------------------------------------------------------------------------
// Payment form — secure-fields test
// ---------------------------------------------------------------------------

const PAYMENT_FORM_HTML = `
<form id="payment-form" autocomplete="off" novalidate>
    <h3>Checkout (test)</h3>
    <div class="row">
        <label>
            <span>Cardholder name</span>
            <input id="payment-cc-name" type="text" placeholder="Jane Doe" autocomplete="off" />
        </label>
    </div>
    <div class="row">
        <label>
            <span>Card number</span>
            <input id="payment-cc-number" type="text" inputmode="numeric"
                   placeholder="4242 4242 4242 4242" autocomplete="off" maxlength="23" />
        </label>
    </div>
    <div class="row split">
        <label>
            <span>Expiry</span>
            <input id="payment-cc-expiry" type="text" inputmode="numeric"
                   placeholder="MM/YY" autocomplete="off" maxlength="5" />
        </label>
        <label>
            <span>CVC</span>
            <input id="payment-cc-cvc" type="text" inputmode="numeric"
                   placeholder="123" autocomplete="off" maxlength="4" />
        </label>
    </div>
    <button type="submit" class="primary">Pay $42.00</button>
    <div class="payment-result"></div>
</form>
`;

export function showPaymentForm(): void {
    ensurePanel();
    const wrap = document.createElement("div");
    wrap.id = "payment-wrap";
    wrap.innerHTML = PAYMENT_FORM_HTML;
    setNode(wrap);
    setTitle("Payment");

    const form = wrap.querySelector("#payment-form") as HTMLFormElement;
    const out = wrap.querySelector(".payment-result") as HTMLElement;
    const num = wrap.querySelector("#payment-cc-number") as HTMLInputElement;
    const exp = wrap.querySelector("#payment-cc-expiry") as HTMLInputElement;

    num.addEventListener("input", () => {
        // Cosmetic 4-4-4-4 spacing; lets the field look real on video.
        const digits = num.value.replace(/\D/g, "").slice(0, 19);
        num.value = digits.replace(/(\d{4})(?=\d)/g, "$1 ").trimEnd();
    });
    exp.addEventListener("input", () => {
        const digits = exp.value.replace(/\D/g, "").slice(0, 4);
        exp.value = digits.length > 2 ? digits.slice(0, 2) + "/" + digits.slice(2) : digits;
    });

    form.addEventListener("submit", (ev) => {
        ev.preventDefault();
        out.textContent = "✓ Pretend-paid. (Nothing was sent anywhere.)";
    });
}

export function hidePaymentForm(): void {
    showText("(payment form hidden)");
    setTitle("Result");
}

/**
 * Returns the integer-pixel viewport rect of the input identified by
 * {@code elementId}, suitable for {@code Bugsee.addSecureRect}. Returns
 * {@code null} when the element isn't currently mounted.
 */
export function secureRectFor(elementId: string): {
    x: number; y: number; width: number; height: number;
} | null {
    const el = document.getElementById(elementId);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
    };
}

// ---------------------------------------------------------------------------
// Action catalog rendering + dispatcher
// ---------------------------------------------------------------------------

function makeActionButton(action: Action, ctx: ActionContext): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = action.label;
    btn.appendChild(label);
    if (action.hint) {
        const hint = document.createElement("span");
        hint.className = "hint";
        hint.textContent = action.hint;
        btn.appendChild(hint);
    }
    btn.addEventListener("click", async () => {
        setTitle(action.label);
        showText("…");
        try {
            const result = await action.run(ctx);
            if (result !== undefined) {
                showText(fmtResult(result));
            }
        } catch (e) {
            const msg = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : fmtResult(e);
            showText("✗ " + msg);
        }
    });
    return btn;
}

export function renderGroups(host: HTMLElement, groups: ActionGroup[], ctx: ActionContext): void {
    host.replaceChildren();
    for (const group of groups) {
        const section = document.createElement("section");
        section.className = "group";

        const h = document.createElement("h2");
        h.textContent = group.name;
        section.appendChild(h);

        const body = document.createElement("div");
        body.className = "group-body";
        for (const action of group.actions) {
            body.appendChild(makeActionButton(action, ctx));
        }
        section.appendChild(body);

        host.appendChild(section);
    }
}
