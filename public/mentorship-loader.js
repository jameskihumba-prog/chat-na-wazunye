(function () {
  "use strict";
  async function startTutorMentorship() {
    if (document.getElementById("teMentorFab") || document.querySelector("script[data-te-mentorship]")) return;
    // This launcher is independent of the Support widget and userbar UI.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch("/api/me", {
          method: "GET", credentials: "same-origin", cache: "no-store",
          headers: { "Accept": "application/json" }
        });
        if (response.ok) {
          const data = await response.json();
          const user = data && data.loggedIn && data.user;
          const role = String(user && (user.role || user.account_type || user.user_type || user.accountType || user.userRole || user.type) || "")
            .trim().toLowerCase().replace(/\s+/g, "");
          if (user && ["tutor", "teacher", "tutors", "teachers"].includes(role)) {
            if (!document.getElementById("teMentorFab") && !document.querySelector("script[data-te-mentorship]")) {
              const script = document.createElement("script");
              script.src = "/mentorship.js?v=20261228-independent";
              script.dataset.teMentorship = "1";
              document.head.appendChild(script);
            }
          }
          return;
        }
      } catch (_) {}
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 800));
    }
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startTutorMentorship, { once: true });
  } else {
    startTutorMentorship();
  }
})();