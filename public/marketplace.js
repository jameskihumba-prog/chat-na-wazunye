
(function () {
  "use strict";

  if (window.teachEarnMarketplaceLoaded) return;
  window.teachEarnMarketplaceLoaded = true;

  const API_URL = "/api/marketplace";

  async function readApiJson(response, context) {
    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    const raw = await response.text();
    if (!contentType.includes("application/json")) {
      throw new Error(
        response.status === 503
          ? "Teach & Earn's server is temporarily unavailable. Please try again shortly."
          : "The server returned an unexpected response. Please refresh and try again."
      );
    }
    try {
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      throw new Error("The server returned an invalid response. Please refresh and try again.");
    }
  }
  const PACKAGE_URL = "/packages.html?welcome=first-income";

  // Priority languages shown first.
  const priorityLanguages = [
    "Swahili",
    "Luganda",
    "Yoruba",
    "Zulu",
    "Kalenjin",
    "Sheng",
    "Kikuyu",
    "Igbo",
    "Mandarin Chinese",
    "French"
  ];

  const languages = [
    ...priorityLanguages,
    "Somali",
    "Amharic",
    "Hausa",
    "Wolof",
    "Oromo",
    "Twi",
    "Xhosa",
    "Afrikaans",
    "Cantonese",
    "Japanese",
    "Korean",
    "Hindi",
    "Urdu",
    "Tamil",
    "Bengali",
    "Vietnamese",
    "Thai",
    "Arabic",
    "English",
    "Spanish",
    "Portuguese",
    "German",
    "Italian"
  ];

  const countries = [
    "Austria",
    "Belgium",
    "Czech Republic",
    "Denmark",
    "Finland",
    "France",
    "Germany",
    "Greece",
    "Hungary",
    "Ireland",
    "Italy",
    "Netherlands",
    "Norway",
    "Poland",
    "Portugal",
    "Romania",
    "Spain",
    "Sweden",
    "Switzerland",
    "United Kingdom"
  ];

  // --------------------------------------------------
  // MARKETPLACE DESIGN
  // --------------------------------------------------

  const style = document.createElement("style");

  style.textContent = `
    #teach-earn-marketplace {
      width: 100%;
      max-width: 1240px;
      margin: 10px auto;
      padding: 8px;
      box-sizing: border-box;
      font-family: Arial, sans-serif;
      color: #172033;
    }

    #teach-earn-marketplace * {
      box-sizing: border-box;
    }

    .te-market-header {
      background: linear-gradient(135deg, #102a43, #176b55);
      color: white;
      padding: 12px 15px;
      border-radius: 10px;
      margin-bottom: 9px;
    }

    .te-market-header h2 {
      margin: 0 0 3px;
      font-size: 19px;
    }

    .te-market-header p {
      margin: 0;
      line-height: 1.35;
      font-size: 11px;
    }

    .te-filters {
      display: grid;
      grid-template-columns: 2fr repeat(3, minmax(0, 1fr));
      gap: 6px;
      margin-bottom: 9px;
      padding: 8px;
      background: #f5f7fa;
      border-radius: 12px;
    }

    .te-filters label {
      display: block;
      font-size: 10px;
      font-weight: bold;
      margin-bottom: 3px;
    }

    .te-filters input,
    .te-filters select {
      width: 100%;
      min-width: 0;
      padding: 7px 8px;
      border: 1px solid #ccd3dc;
      border-radius: 6px;
      background: white;
      font-size: 11px;
    }

    .te-profile-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 7px;
    }

    .te-profile-card {
      border: 1px solid #e1e7ee;
      border-radius: 9px;
      overflow: hidden;
      background: white;
      box-shadow: 0 2px 7px rgba(0,0,0,.045);
      cursor: pointer;
      transition: transform .18s, box-shadow .18s;
      min-width: 0;
    }

    .te-profile-card:hover {
      transform: translateY(-3px);
      box-shadow: 0 8px 22px rgba(0,0,0,.09);
    }

    .te-profile-card:focus {
      outline: 3px solid #176b55;
      outline-offset: 3px;
    }

    .te-profile-card img {
      display: block;
      width: 100%;
      height: 155px;
      object-fit: cover;
      object-position: center 30%;
      background: #edf1f5;
    }

    .te-profile-content {
      padding: 7px;
    }

    .te-latest-badge {
      display: inline-block;
      margin: 0 0 4px;
      padding: 2px 6px;
      border-radius: 999px;
      background: #fff0c7;
      color: #76500b;
      font-size: 8px;
      font-weight: 900;
      letter-spacing: .35px;
      vertical-align: middle;
    }

    .te-profile-content h3 {
      margin: 0 0 4px;
      font-size: 12px;
      color: #172033;
      overflow-wrap: anywhere;
    }

    .te-profile-content p {
      font-size: 10px;
      color: #475569;
      line-height: 1.3;
      margin: 3px 0;
      overflow-wrap: anywhere;
    }

    .te-budget {
      color: #176b55 !important;
      font-size: 11px !important;
      font-weight: bold;
    }

    .te-status {
      color: #176b55 !important;
      font-weight: bold;
    }

    .te-card-hint {
      color: #176b55 !important;
      font-weight: bold;
      margin-top: 11px !important;
    }

    .te-market-status {
      margin: 6px 0;
      color: #64748b;
      font-size: 10px;
      line-height: 1.5;
    }

    .te-see-more-wrap {
      display: flex;
      justify-content: center;
      margin: 9px 0 5px;
    }

    .te-see-more-button {
      border: 0;
      border-radius: 9px;
      padding: 8px 16px;
      background: #176b55;
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
      min-width: 140px;
    }

    .te-see-more-button:hover {
      background: #10533f;
    }

    .te-profile-card.te-profile-hidden {
      display: none;
    }

    .te-market-error {
      color: #a12626;
      background: #fff0f0;
      padding: 13px;
      border-radius: 8px;
    }

    .te-empty {
      background: #f5f7fa;
      padding: 12px;
      border-radius: 8px;
      color: #64748b;
      line-height: 1.5;
      grid-column: 1 / -1;
    }

    .te-modal-overlay {
      position: fixed;
      inset: 0;
      z-index: 99999;
      background: rgba(10, 20, 30, .72);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 15px;
      overflow-y: auto;
    }

    .te-modal {
      background: white;
      width: 100%;
      max-width: 480px;
      max-height: 90vh;
      overflow-y: auto;
      border-radius: 17px;
      padding: 22px;
      position: relative;
      box-shadow: 0 15px 50px rgba(0,0,0,.25);
    }

    .te-modal h2 {
      margin: 0 35px 12px 0;
      color: #123d30;
      font-size: 23px;
    }

    .te-modal p {
      color: #475569;
      line-height: 1.6;
      font-size: 14px;
    }

    .te-modal-photo {
      display: block;
      width: 100%;
      height: 230px;
      object-fit: cover;
      object-position: center 30%;
      border-radius: 12px;
      margin: 8px 0 15px;
      background: #edf1f5;
    }

    .te-modal-close {
      position: absolute;
      right: 14px;
      top: 12px;
      width: 36px;
      height: 36px;
      border: 0;
      border-radius: 50%;
      background: #edf1f5;
      color: #172033;
      font-size: 22px;
      cursor: pointer;
    }

    .te-join-button {
      display: block;
      width: 100%;
      padding: 14px;
      border: 0;
      border-radius: 9px;
      background: #176b55;
      color: white;
      font-size: 16px;
      font-weight: bold;
      text-align: center;
      cursor: pointer;
      margin-top: 12px;
    }

    .te-join-button:hover {
      background: #10533f;
    }

    .te-join-button:disabled {
      opacity: .65;
      cursor: not-allowed;
    }

    .te-live-disclosure {
      color: #176b55 !important;
      font-size: 11px !important;
      font-weight: bold;
      margin-top: 8px;
    }

    /* Small, subtle practice-profile note */
    .te-practice-disclosure {
      background: transparent;
      border: 0;
      color: #84918a !important;
      padding: 0;
      border-radius: 0;
      font-size: 10px !important;
      line-height: 1.4;
      margin-top: 8px;
    }

    /* Tablet and phone layout */

    @media (max-width: 750px) {
      #teach-earn-marketplace {
        padding: 10px;
      }

      .te-filters {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 5px;
        padding: 7px;
      }

      .te-profile-grid {
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 6px;
      }

      .te-profile-card img {
        height: 115px;
      }

      .te-profile-content {
        padding: 6px;
      }

      .te-profile-content h3 {
        font-size: 11px;
      }

      .te-profile-content p {
        font-size: 9px;
      }

      .te-market-header {
        padding: 10px 12px;
      }

      .te-market-header h2 {
        font-size: 16px;
      }
    }

    /* Small phones */

    @media (max-width: 430px) {
      .te-profile-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 6px;
      }

      .te-profile-card img {
        height: 78px;
      }

      .te-profile-content {
        padding: 6px;
      }

      .te-profile-content h3 {
        font-size: 10px;
      }

      .te-profile-content p {
        font-size: 9px;
      }

      .te-card-hint {
        font-size: 11px !important;
      }

      .te-modal {
        padding: 18px;
      }
    }

    /* Very small phones */

    @media (max-width: 360px) {
      .te-profile-card img {
        height: 88px;
      }

      .te-profile-content h3 {
        font-size: 12px;
      }

      .te-profile-content p {
        font-size: 10px;
      }

      .te-filters input,
      .te-filters select {
        padding: 9px;
        font-size: 12px;
      }
    }
  `;

  document.head.appendChild(style);

  // Consistent circular profile portraits across learner marketplace cards.
  const avatarStyle = document.createElement("style");
  avatarStyle.textContent = `
    .te-profile-card .te-profile-avatar,
    .te-profile-card img.te-profile-avatar {
      display: block;
      width: 94px;
      height: 94px;
      min-width: 94px;
      margin: 17px auto 8px;
      border-radius: 50%;
      object-fit: cover;
      object-position: center;
      border: 4px solid #fff;
      outline: 3px solid #e7b64b;
      box-shadow: 0 5px 18px rgba(6,69,47,.18);
      background: linear-gradient(135deg,#087b50,#06452f 65%,#e7b64b);
    }
    .te-profile-card .te-profile-avatar-fallback,
    .te-profile-card .te-profile-avatar.te-profile-avatar-fallback {
      display: grid;
      place-items: center;
      color: #fff;
      font: 800 34px/1 Arial,sans-serif;
      text-shadow: 0 2px 5px #0003;
    }
    .te-profile-card .te-profile-content { text-align: center; }
    .te-modal .te-modal-photo {
      width: 132px;
      height: 132px;
      margin: 8px auto 18px;
      border-radius: 50%;
      border: 5px solid #fff;
      outline: 3px solid #e7b64b;
      box-shadow: 0 8px 24px rgba(6,69,47,.2);
      object-fit: cover;
    }
    .te-modal .te-modal-avatar-fallback {
      display: grid;
      place-items: center;
      color: #fff;
      font: 800 48px/1 Arial,sans-serif;
      background: linear-gradient(135deg,#087b50,#06452f 65%,#e7b64b);
    }
    @media(max-width:430px) {
      .te-profile-card .te-profile-avatar,
      .te-profile-card img.te-profile-avatar {
        width: 58px; height: 58px; min-width: 58px;
        margin-top: 8px;
      }
    }
  `;
  document.head.appendChild(avatarStyle);

  // --------------------------------------------------
  // GENERAL HELPERS
  // --------------------------------------------------

  function element(tag, className, text) {
    const item = document.createElement(tag);

    if (className) {
      item.className = className;
    }

    if (text !== undefined) {
      item.textContent = text;
    }

    return item;
  }

  function addFilter(wrapper, labelText, control) {
    const group = document.createElement("div");
    const label = element("label", "", labelText);

    group.appendChild(label);
    group.appendChild(control);
    wrapper.appendChild(group);
  }

  function makeSelect(placeholder, options) {
    const select = document.createElement("select");

    const first = document.createElement("option");
    first.value = "";
    first.textContent = placeholder;
    select.appendChild(first);

    options.forEach(function (value) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      select.appendChild(option);
    });

    return select;
  }

  function makeNumberInput(placeholder, value) {
    const input = document.createElement("input");

    input.type = "number";
    input.min = "0";
    input.step = "1";
    input.placeholder = placeholder;
    input.value = value;

    return input;
  }

  function getLearningLanguages(profile) {
    const values = Array.isArray(profile.languages) ? profile.languages : [];
    const cleaned = values.map(function (language) { return String(language || "").trim(); }).filter(Boolean);
    if (cleaned.length) return Array.from(new Set(cleaned));
    const subject = String(profile.subject || "").trim();
    return subject && subject.toLowerCase() !== "language" ? [subject] : [];
  }

  function languageRank(profile) {
    const subject = String(profile.subject || "")
      .trim()
      .toLowerCase();

    const index = priorityLanguages.findIndex(function (language) {
      return language.toLowerCase() === subject;
    });

    return index === -1 ? priorityLanguages.length : index;
  }

  // --------------------------------------------------
  // JOIN DESTINATIONS
  // --------------------------------------------------

  function getRegistrationUrl() {
    return "/register.html?role=tutor&next=" +
      encodeURIComponent(PACKAGE_URL);
  }

  function getLoginUrl() {
    return "/login.html?next=" +
      encodeURIComponent(PACKAGE_URL);
  }

  /*
    The registration page saves "registeredEmail" in localStorage.
    This lets the page recognize returning users on the same browser.

    New visitor: registration.
    Returning registered visitor: login.
  */

  function getLoggedOutDestination() {
    try {
      const savedEmail = localStorage.getItem("registeredEmail");

      if (savedEmail && savedEmail.trim()) {
        return getLoginUrl();
      }
    } catch (error) {
      // Browser storage may be unavailable.
    }

    return getRegistrationUrl();
  }

  function goToLoggedOutPage() {
    window.location.assign(getLoggedOutDestination());
  }

  // --------------------------------------------------
  // PROFILE MODALS
  // --------------------------------------------------

  function createModal(title) {
    const overlay = element("div", "te-modal-overlay");
    const modal = element("div", "te-modal");

    overlay.setAttribute("role", "presentation");

    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", title);

    const close = element("button", "te-modal-close", "×");

    close.type = "button";
    close.setAttribute("aria-label", "Close");

    close.addEventListener("click", function () {
      overlay.remove();
    });

    overlay.addEventListener("click", function (event) {
      if (event.target === overlay) {
        overlay.remove();
      }
    });

    modal.appendChild(close);
    modal.appendChild(element("h2", "", title));

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    return {
      overlay: overlay,
      modal: modal
    };
  }

  // --------------------------------------------------
  // LOGGED-IN LEARNER ACCOUNT
  // --------------------------------------------------

  function showLearnerAccountMessage() {
    const view = createModal("Teacher Account Required");

    view.modal.appendChild(
      element(
        "p",
        "",
        "You are currently signed in with a learner account. To continue as a teacher, please log out and then sign in using your teacher account."
      )
    );

    const logoutButton = element(
      "button",
      "te-join-button",
      "LOG OUT AND CONTINUE"
    );

    logoutButton.type = "button";

    logoutButton.addEventListener("click", async function () {
      logoutButton.disabled = true;
      logoutButton.textContent = "Logging out...";

      try {
        const response = await fetch("/api/logout", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store"
        });

        if (!response.ok) {
          throw new Error("Could not log out. Please try again.");
        }

        view.overlay.remove();

        window.location.assign(getLoginUrl());

      } catch (error) {
        logoutButton.disabled = false;
        logoutButton.textContent = "LOG OUT AND CONTINUE";
        alert(error.message || "Please try again.");
      }
    });

    view.modal.appendChild(logoutButton);
  }

  // --------------------------------------------------
  // MEMBERSHIP PROMPT BEFORE STARTING A CLASS
  // --------------------------------------------------

  function showMembershipPrompt() {
    const view = createModal("Become a Teach & Earn Member?");
    view.modal.appendChild(
      element(
        "p",
        "",
        "To start teaching learners on the marketplace, you need an active tutor membership. Would you like to become a member now?"
      )
    );

    const sureButton = element("button", "te-join-button", "SURE — VIEW PACKAGES");
    sureButton.type = "button";
    sureButton.addEventListener("click", function () {
      window.location.assign(PACKAGE_URL);
    });
    view.modal.appendChild(sureButton);

    const laterButton = element("button", "te-join-button", "NOT NOW");
    laterButton.type = "button";
    laterButton.style.background = "#64748b";
    laterButton.addEventListener("click", function () {
      view.overlay.remove();
    });
    view.modal.appendChild(laterButton);
  }

  // --------------------------------------------------
  // MAIN START CLASS ACTION
  // --------------------------------------------------

  async function continueToJoin(profile, button, view) {
    if (!profile || !["real", "sample", "registered"].includes(profile.profile_type)) {
      alert("This learner cannot receive a teaching request.");
      return;
    }

    if (button) {
      button.disabled = true;
      button.textContent = "SENDING REQUEST...";
    }

    try {
      const response = await fetch("/api/me", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store"
      });

      if (!response.ok) {
        goToLoggedOutPage();
        return;
      }

      const result = await readApiJson(response, "account");
      if (!result.loggedIn || !result.user) {
        goToLoggedOutPage();
        return;
      }
      if (result.user.role !== "tutor") {
        showLearnerAccountMessage();
        return;
      }

      // The API enforces active paid membership. Send immediately without
      // asking the tuitor to complete an introduction form.
      const requestMessage = "I would like to teach you. Please review my request and let me know if you would like to connect.";
      const offerResponse = await fetch("/api/marketplace/" +
        encodeURIComponent(profile.profile_type) + "/" +
        encodeURIComponent(profile.id) + "/offer", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ message: requestMessage })
      });
      const offerResult = await readApiJson(offerResponse, "teaching request");

      if (!offerResponse.ok) {
        if (offerResponse.status === 402 && offerResult.redirectTo) {
          window.location.assign(offerResult.redirectTo);
          return;
        }
        throw new Error(offerResult.error || "Could not send the teaching request.");
      }

      if (profile.profile_type !== "sample") profile.has_requested = true;
      if (button) {
        button.disabled = true;
        button.textContent = profile.profile_type === "sample" ? "PRACTICE REQUEST SAVED" : "REQUESTED";
        button.style.background = "#64748b";
        button.setAttribute("aria-label", "Teaching request sent");
      }
      if (view && view.modal) {
        const previousStatus = view.modal.querySelector(".te-request-status");
        if (previousStatus) previousStatus.remove();
        const status = element("p", "te-request-status", profile.profile_type === "sample"
          ? "Practice request saved. This demo profile does not contact a real learner."
          : "REQUESTED — Your teaching request has been sent to the learner.");
        status.style.cssText = "padding:12px;border-radius:10px;background:#e8f5ee;color:#075b3b;font-weight:700;text-align:center;";
        view.modal.appendChild(status);
      } else {
        alert(offerResult.message || "Your teaching request has been sent.");
      }
    } catch (error) {
      console.error("MARKETPLACE teaching request:", error);
      if (button) {
        button.disabled = false;
        button.textContent = "REQUEST TO TEACH";
      }
      alert(error.message || "Could not send the teaching request. Please try again.");
    }
  }

  // --------------------------------------------------
  // INDIVIDUAL LEARNER PROFILE
  // --------------------------------------------------

  function showProfile(profile) {
    const view = createModal(
      profile.full_name || "Language Learner Profile"
    );

    const modalAvatar = profile.photo_url
      ? document.createElement("img")
      : element("div", "te-modal-avatar-fallback", (String(profile.full_name || "L").trim().charAt(0) || "L").toUpperCase());
    modalAvatar.classList.add("te-modal-photo");
    if (profile.photo_url) {
      modalAvatar.src = profile.photo_url;
      modalAvatar.alt = (profile.full_name || "Learner") + " profile photo";
      modalAvatar.loading = "lazy";
      modalAvatar.onerror = function () {
        const fallback = element("div", "te-modal-avatar-fallback", (String(profile.full_name || "L").trim().charAt(0) || "L").toUpperCase());
        modalAvatar.replaceWith(fallback);
      };
    } else {
      modalAvatar.setAttribute("aria-hidden", "true");
    }
    view.modal.appendChild(modalAvatar);

    const details = [
      "Wants to learn: " + (getLearningLanguages(profile).join(", ") || "Not specified"),
      "Country: " + (profile.country || "Not specified"),
    ];
    if (profile.budget !== null && profile.budget !== undefined && profile.budget !== "") {
      details.push("Budget: " + (profile.currency || "USD") + " " + profile.budget);
    }
    details.push(
      "Availability: " +
        (profile.availability || "Not specified"),
      "Preferred schedule: " +
        (profile.preferred_schedule || "Not specified")
    );

    details.forEach(function (detail) {
      view.modal.appendChild(element("p", "", detail));
    });

    if (profile.description) {
      view.modal.appendChild(
        element("p", "", profile.description)
      );
    }

    // Keep learner details visible without displaying a practice-profile label.
    if (profile.profile_type === "real") {
      view.modal.appendChild(element("p", "te-live-disclosure", "Live learner request"));
    } else if (profile.profile_type === "registered") {
      view.modal.appendChild(element("p", "te-live-disclosure", "Registered learner"));
    }

    const joinButton = element(
      "button",
      "te-join-button",
      "REQUEST TO TEACH"
    );

    joinButton.type = "button";
    if (profile.profile_type !== "sample" && profile.has_requested) {
      joinButton.disabled = true;
      joinButton.textContent = "REQUEST SENT";
      const status = element("p", "te-request-status", "Your request is already with this learner. The button will remain unavailable until the learner responds.");
      status.style.cssText = "padding:12px;border-radius:10px;background:#eef3f0;color:#345747;font-weight:700;text-align:center;";
      view.modal.appendChild(status);
    }

    joinButton.addEventListener("click", function () {
      continueToJoin(profile, joinButton, view);
    });

    view.modal.appendChild(joinButton);
  }

  // --------------------------------------------------
  // PROFILE CARDS
  // --------------------------------------------------

  function createProfileCard(profile) {
    const isGenuineLearner = profile.profile_type === "real" || profile.profile_type === "registered";
    const card = element("article", "te-profile-card" + (isGenuineLearner ? " te-real-profile" : ""));

    card.tabIndex = 0;
    card.setAttribute("role", "button");

    card.setAttribute(
      "aria-label",
      "View language learner profile for " +
        (profile.full_name || "learner")
    );

    const avatar = profile.photo_url
      ? document.createElement("img")
      : element("div", "te-profile-avatar-fallback", (String(profile.full_name || "L").trim().charAt(0) || "L").toUpperCase());

    if (profile.photo_url) {
      avatar.src = profile.photo_url;
      avatar.alt = (profile.full_name || "Learner") + " profile photo";
      avatar.loading = "lazy";
      avatar.onerror = function () {
        const fallback = element("div", "te-profile-avatar-fallback", (String(profile.full_name || "L").trim().charAt(0) || "L").toUpperCase());
        avatar.replaceWith(fallback);
      };
    } else {
      avatar.setAttribute("aria-hidden", "true");
    }
    avatar.classList.add("te-profile-avatar");
    card.appendChild(avatar);

    const content = element("div", "te-profile-content");

    if (profile.is_latest === true) {
      const latestBadge = element("span", "te-latest-badge", "LATEST");
      latestBadge.setAttribute("aria-label", "Recently registered real learner");
      content.appendChild(latestBadge);
    }

    content.appendChild(
      element(
        "h3",
        "",
        profile.full_name || "Language learner"
      )
    );

    content.appendChild(
      element(
        "p",
        "",
        "Wants to learn: " + (getLearningLanguages(profile).join(", ") || "Not specified")
      )
    );

    content.appendChild(
      element(
        "p",
        "",
        "Country: " + (profile.country || "Europe")
      )
    );

    if (profile.budget !== null && profile.budget !== undefined && profile.budget !== "") {
      content.appendChild(
        element(
          "p",
          "te-budget",
          "Budget: " + (profile.currency || "USD") + " " + profile.budget
        )
      );
    }

    content.appendChild(
      element(
        "p",
        "te-status",
        profile.availability || "Availability not specified"
      )
    );

    content.appendChild(
      element(
        "p",
        "",
        "Schedule: " +
          (profile.preferred_schedule || "Not specified")
      )
    );

    if (profile.profile_type === "real") {
      content.appendChild(element("p", "te-live-disclosure", "LIVE LEARNER"));
    } else if (profile.profile_type === "registered") {
      content.appendChild(element("p", "te-live-disclosure", "REGISTERED LEARNER"));
    }

    content.appendChild(
      element(
        "p",
        "te-card-hint",
        "View profile and REQUEST TO TEACH →"
      )
    );

    card.appendChild(content);

    card.addEventListener("click", function () {
      showProfile(profile);
    });

    card.addEventListener("keydown", function (event) {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        showProfile(profile);
      }
    });

    return card;
  }

  // --------------------------------------------------
  // MARKETPLACE
  // --------------------------------------------------

  function startMarketplace() {
    if (document.getElementById("teach-earn-marketplace")) {
      return;
    }

    const root = element("div");
    root.id = "teach-earn-marketplace";

    const header = element("div", "te-market-header");

    header.appendChild(
      element("h2", "", "Available Language Learners")
    );

    header.appendChild(
      element(
        "p",
        "",
        "Explore language-learning profiles across Europe and discover opportunities to teach African, Asian and international languages."
      )
    );

    root.appendChild(header);

    // Filters
    const filters = element("div", "te-filters");

    const languageFilter = makeSelect(
      "All languages",
      languages
    );

    const countryFilter = makeSelect(
      "All European countries",
      countries
    );

    const minBudget = makeNumberInput(
      "Minimum budget",
      "0"
    );

    const maxBudget = makeNumberInput(
      "Maximum budget",
      "1000"
    );

    addFilter(filters, "Language", languageFilter);
    addFilter(filters, "Country", countryFilter);
    addFilter(filters, "Minimum budget (USD)", minBudget);
    addFilter(filters, "Maximum budget (USD)", maxBudget);

    root.appendChild(filters);

    const grid = element("div", "te-profile-grid");
    root.appendChild(grid);

    const status = element(
      "p",
      "te-market-status",
      "Loading language learners..."
    );

    root.appendChild(status);

    const seeMoreWrap = element("div", "te-see-more-wrap");
    const seeMoreButton = element("button", "te-see-more-button", "SEE MORE LEARNERS");
    seeMoreButton.type = "button";
    seeMoreButton.hidden = true;
    seeMoreWrap.appendChild(seeMoreButton);
    root.appendChild(seeMoreWrap);

    // Show a much larger first page, then append more in manageable batches.
    const PAGE_SIZE = 30;
    let visibleProfileCount = PAGE_SIZE;

    seeMoreButton.addEventListener("click", function () {
      visibleProfileCount += PAGE_SIZE;
      renderVisibleProfiles();
    });

    function renderVisibleProfiles() {
      const cards = Array.from(grid.querySelectorAll(".te-profile-card"));
      const hiddenCount = Math.max(0, cards.length - visibleProfileCount);
      cards.forEach(function (card, index) {
        card.classList.toggle("te-profile-hidden", index >= visibleProfileCount);
      });
      seeMoreButton.hidden = hiddenCount === 0;
      seeMoreButton.textContent = "LOAD MORE LEARNERS (" + hiddenCount + " remaining)";
      seeMoreButton.setAttribute("aria-expanded", String(hiddenCount === 0));
    }

    const pageMain =
      document.querySelector("main") ||
      document.querySelector(".container") ||
      document.querySelector("#content");

    const isPackagesPage =
      window.location.pathname.toLowerCase().endsWith("/packages.html");

    if (isPackagesPage) {
      // Keep the marketplace after existing package-page content.
      document.body.appendChild(root);
    } else if (pageMain) {
      // Other pages keep the marketplace near the top.
      pageMain.insertBefore(root, pageMain.firstChild);
    } else {
      document.body.insertBefore(root, document.body.firstChild);
    }

    // Direct links from the teacher dashboard land on the marketplace,
    // even though this section is created dynamically.
    if (window.location.hash === "#teach-earn-marketplace") {
      requestAnimationFrame(function () {
        root.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }

    let timer = null;

    function scheduleLoad() {
      clearTimeout(timer);
      timer = setTimeout(loadLearners, 300);
    }

    // ------------------------------------------------
    // LOAD AND SORT LEARNERS
    // ------------------------------------------------

    async function loadLearners() {
      const minimumValue =
        minBudget.value === ""
          ? 0
          : Number(minBudget.value);

      const maximumValue =
        maxBudget.value === ""
          ? 1000
          : Number(maxBudget.value);

      if (
        !Number.isFinite(minimumValue) ||
        !Number.isFinite(maximumValue) ||
        minimumValue < 0 ||
        maximumValue < minimumValue
      ) {
        status.className = "te-market-error";
        status.textContent =
          "Please enter a valid budget range.";
        return;
      }

      status.className = "te-market-status";
      status.textContent = "Updating language learners...";
      seeMoreButton.hidden = true;
      grid.replaceChildren();

      const params = new URLSearchParams();

      params.set("minBudget", String(minimumValue));
      params.set("maxBudget", String(maximumValue));

      if (languageFilter.value) {
        params.set("subject", languageFilter.value);
      }

      if (countryFilter.value) {
        params.set("country", countryFilter.value);
      }

      try {
        const response = await fetch(
          API_URL + "?" + params.toString(),
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store"
          }
        );

        const data = await response.json();

        if (!response.ok) {
          throw new Error(
            data.error || "Could not load language learners."
          );
        }

        // Genuine learners always appear before practice/demo profiles.
        // Combine active learner requests and registered learner accounts,
        // then put the newest genuine profiles first.
        const realProfiles = Array.isArray(data.realLearners)
          ? data.realLearners
          : [];
        const registeredProfiles = Array.isArray(data.registeredLearners)
          ? data.registeredLearners
          : [];
        const practiceProfiles = Array.isArray(data.practiceProfiles)
          ? data.practiceProfiles
          : [];

        const newestRegisteredFirst = registeredProfiles.slice().sort(function (a, b) {
          return new Date(b.created_at || 0).getTime() -
            new Date(a.created_at || 0).getTime();
        });
        if (newestRegisteredFirst.length) {
          newestRegisteredFirst[0].is_latest = true;
        }

        const genuineProfiles = realProfiles.concat(newestRegisteredFirst);
        genuineProfiles.sort(function (a, b) {
          return new Date(b.created_at || 0).getTime() -
            new Date(a.created_at || 0).getTime();
        });

        // Keep genuine learner profiles first, followed by practice profiles,
        // but do not label any learner card as a practice profile.
        practiceProfiles.sort(function (a, b) {
          return languageRank(a) - languageRank(b);
        });
        const profiles = genuineProfiles.concat(practiceProfiles);

        if (profiles.length === 0) {
          grid.appendChild(
            element(
              "div",
              "te-empty",
              "No language profiles match these filters. Try changing the language, country or budget."
            )
          );
        } else {
          profiles.forEach(function (profile) {
            grid.appendChild(createProfileCard(profile));
          });
          renderVisibleProfiles();
        }

        status.textContent =
          profiles.length +
          " language profile" +
          (profiles.length === 1 ? "" : "s") +
          " found.";

      } catch (error) {
        console.error("Teach & Earn marketplace:", error);

        status.className = "te-market-error";
        status.textContent =
          error.message ||
          "The marketplace could not load. Please refresh and try again.";
      }
    }

    // Rotate genuine learner cards frequently without reloading the API or
    // disturbing profile click handlers. Practice profiles always stay after
    // all genuine learners, and the LATEST badge travels with its profile.
    const REAL_LEARNER_ROTATION_MS = 5000;
    let learnerRotationTimer = null;

    function rotateRealLearners() {
      const realCards = Array.from(grid.querySelectorAll(".te-profile-card.te-real-profile"));
      if (realCards.length < 2) return;

      const firstRealCard = realCards[0];
      const lastRealCard = realCards[realCards.length - 1];
      grid.insertBefore(firstRealCard, lastRealCard.nextSibling);
      renderVisibleProfiles();
    }

    function startLearnerRotation() {
      clearInterval(learnerRotationTimer);
      learnerRotationTimer = setInterval(rotateRealLearners, REAL_LEARNER_ROTATION_MS);
    }

    // Filter events
    languageFilter.addEventListener("change", scheduleLoad);
    countryFilter.addEventListener("change", scheduleLoad);
    minBudget.addEventListener("input", scheduleLoad);
    maxBudget.addEventListener("input", scheduleLoad);

    loadLearners();
    startLearnerRotation();
  }

  // --------------------------------------------------
  // START
  // --------------------------------------------------

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      startMarketplace
    );
  } else {
    startMarketplace();
  }

})();
