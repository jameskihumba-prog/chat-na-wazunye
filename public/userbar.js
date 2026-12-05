(function () {
  "use strict";

  async function showSignedInName() {
    try {
      const response = await fetch("/api/me", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Accept": "application/json" }
      });

      if (!response.ok) return;

      const data = await response.json();
      if (!data || !data.loggedIn || !data.user) return;

      const displayName = String(data.user.full_name || "").trim();
      if (!displayName || document.getElementById("te-userbar")) return;

      const style = document.createElement("style");
      style.textContent = `
        #te-userbar {
          box-sizing: border-box;
          width: 100%;
          min-height: 36px;
          padding: 7px clamp(14px, 4vw, 32px);
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 6px;
          background: #06452f;
          color: #e8f5ed;
          font: 600 13px/1.35 Arial, Helvetica, sans-serif;
          position: relative;
          z-index: 1000;
        }
        #te-userbar strong {
          color: #ffffff;
          font-weight: 800;
          overflow-wrap: anywhere;
        }
        @media (max-width: 600px) {
          #te-userbar {
            justify-content: center;
            text-align: center;
            font-size: 12px;
            padding: 8px 12px;
          }
        }
      `;
      document.head.appendChild(style);

      const bar = document.createElement("div");
      bar.id = "te-userbar";
      bar.setAttribute("role", "status");
      bar.setAttribute("aria-label", "Signed-in account");

      const label = document.createElement("span");
      label.textContent = "Signed in as";

      const name = document.createElement("strong");
      name.textContent = displayName;

      bar.append(label, name);

      const bodyStyle = window.getComputedStyle(document.body);
      if (bodyStyle.display === "flex") {
        // Keep the sign-in banner above centered login and registration forms.
        document.body.style.position = "relative";
        document.body.style.paddingTop = "60px";
        bar.style.position = "absolute";
        bar.style.top = "0";
        bar.style.left = "0";
        bar.style.right = "0";
      }

      document.body.insertBefore(bar, document.body.firstChild);
    } catch (error) {
      console.error("Unable to display signed-in account name:", error);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", showSignedInName, { once: true });
  } else {
    showSignedInName();
  }
})();
