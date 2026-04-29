import { groups, loadStoredToken, type ActionContext } from "./actions";
import { renderGroups, showText } from "./ui";

const tokenInput = document.getElementById("token-input") as HTMLInputElement;
const launchBtn = document.getElementById("launch-btn") as HTMLButtonElement;
const actionsHost = document.getElementById("actions") as HTMLElement;

// Restore last-used token so successive runs don't require typing it.
tokenInput.value = loadStoredToken();
tokenInput.addEventListener("change", () => {
    try { localStorage.setItem("bugsee.example.token", tokenInput.value.trim()); } catch {}
});

const ctx: ActionContext = {
    log: (...parts: unknown[]) => {
        // Mirror to the result panel for handlers that prefer free-form output.
        showText(parts.map(String).join(" "));
    },
};

renderGroups(actionsHost, groups, ctx);

// Header "Launch" runs the first action of the first group, which is the
// canonical Bugsee.launch entry — convenient one-tap access from up top.
launchBtn.addEventListener("click", () => {
    const launch = groups[0].actions[0];
    document.querySelectorAll<HTMLButtonElement>(".group-body button").forEach((b) => {
        if (b.querySelector(".label")?.textContent === launch.label) {
            b.click();
        }
    });
});

// Add a tiny inline stylesheet for payment-form widgets — kept here so
// style.css stays focused on the action list chrome.
const paymentStyle = document.createElement("style");
paymentStyle.textContent = `
#payment-form { background:#fafbfc; border-radius:8px; padding:12px; color:#1f2328; }
#payment-form h3 { margin:0 0 10px 0; font-size:14px; }
#payment-form .row { margin-bottom:8px; }
#payment-form .row.split { display:flex; gap:8px; }
#payment-form .row.split label { flex:1; }
#payment-form label { display:block; font-size:12px; color:#57606a; }
#payment-form label > span { display:block; margin-bottom:4px; }
#payment-form input { width:100%; padding:8px 10px; border:1px solid #d0d7de; border-radius:6px; font-size:14px; background:#fff; color:#1f2328; }
#payment-form button { margin-top:6px; }
.payment-result { margin-top:8px; color:#117a3a; font-size:13px; min-height:16px; }
`;
document.head.appendChild(paymentStyle);
