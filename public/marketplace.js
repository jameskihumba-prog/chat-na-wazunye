
(function () {
  "use strict";

  const API_URL = "/api/marketplace";

  const style = document.createElement("style");
  style.textContent = `
    #teach-earn-marketplace {
      width: 100%;
      max-width: 1200px;
      margin: 24px auto;
      padding: 20px;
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
      padding: 25px;
      border-radius: 16px;
      margin-bottom: 20px;
    }

    .te-market-header h2 {
      margin: 0 0 9px;
      font-size: 25px;
    }

    .te-market-header p {
      margin: 0;
      line-height: 1.6;
    }

    .te-filters {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 25px;
      background: #f5f7fa;
      padding: 16px;
      border-radius: 12px;
    }

    .te-filters label {
      display: block;
      font-size: 13px;
      font-weight: bold;
      margin-bottom: 6px;
    }

    .te-filters input,
    .te-filters select {
      width: 100%;
      min-width: 0;
      padding: 11px;
      border: 1px solid #ccd3dc;
      border-radius: 8px;
      background: white;
      font-size: 14px;
    }

    .te-filter-button {
      border: 0;
      border-radius: 8px;
      background: #176b55;
      color: white;
      font-weight: bold;
      padding: 12px;
      cursor: pointer;
      width: 100%;
    }

    .te-market-section {
      margin-top: 28px;
    }

    .te-market-section h3 {
      font-size: 20px;
      margin-bottom: 7px;
    }

    .te-section-description {
      color: #64748b;
      font-size: 14px;
      line-height: 1.5;
      margin-bottom: 16px;
    }

    .te-profile-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 16px;
    }

    .te-profile-card {
      border: 1px solid #e1e7ee;
      border-radius: 13px;
      overflow: hidden;
      background: white;
      box-shadow: 0 3px 12px rgba(0,0,0,.05);
    }

    .te-profile-card img {
      display: block;
      width: 100%;
      height: 190px;
      object-fit: cover;
      background: #edf1f5;
    }

    .te-profile-content {
      padding: 15px;
    }

    .te-profile-content h4 {
      margin: 0 0 10px;
      font-size: 17px;
    }

    .te-profile-content p {
      font-size: 14px;
      color: #475569;
      line-height: 1.5;
      margin: 7px 0;
      overflow-wrap: anywhere;
    }

    .te-budget {
      color: #176b55 !important;
      font-weight: bold;
      font-size: 17px !important;
    }

    .te-empty {
      background: #f5f7fa;
      padding: 20px;
      border-radius: 10px;
      color: #64748b;
      line-height: 1.5;
    }

    .te-practice-notice {
      background: #fff8e8;
      color: #805a12;
      border: 1px solid #f1dfb7;
      padding: 12px;
      border-radius: 9px;
      font-size: 13px;
      line-height: 1.5;
      margin-bottom: 15px;
    }

    .te-status {
      color: #176b55 !important;
      font-weight: bold;
    }

    .te-market-error {
      color: #a12626;
      background: #fff0f0;
      padding: 13px;
      border-radius: 8px;
    }

    @media (max-width: 750px) {
      #teach-earn-marketplace {
        padding: 12px;
        margin: 15px auto;
      }

      .te-filters {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }

      .te-profile-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
      }

      .te-profile-card img {
        height: 145px;
      }

      .te-profile-content {
        padding: 11px;
      }

      .te-profile-content h4 {
        font-size: 15px;
      }
    }

    @media (max-width: 430px) {
      .te-profile-grid {
        grid-template-columns: 1fr;
      }

      .te-profile-card img {
        height: 210px;
      }

      .te-market-header {
        padding: 19px;
      }

      .te-market-header h2 {
        font-size: 22px;
      }
    }
  `;
  document.head.appendChild(style);

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);

    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;

    return element;
  }

  function makeFilter(labelText, input) {
    const wrapper = document.createElement("div");
    const label = makeElement("label", "", labelText);

    wrapper.appendChild(label);
    wrapper.appendChild(input);

    return wrapper;
  }

  function makeInput(type, placeholder, value) {
    const input = document.createElement("input");
    input.type = type;
    input.placeholder = placeholder;

    if (value !== undefined) input.value = value;

    return input;
  }

  function makeSelect(placeholder, options) {
    const select = document.createElement("select");

    const first = document.createElement("option");
    first.value = "";
    first.textContent = placeholder;
    select.appendChild(first);

    options.forEach(function (option) {
      const item = document.createElement("option");
      item.value = option;
      item.textContent = option;
      select.appendChild(item);
    });

    return select;
  }

  function createProfile(profile) {
    const card = makeElement("article", "te-profile-card");

    const image = document.createElement("img");
    image.src = profile.photo_url || "";
    image.alt = "Profile photograph";
    image.loading = "lazy";

    image.onerror = function () {
      image.style.display = "none";
    };

    const content = makeElement("div", "te-profile-content");

    content.appendChild(
      makeElement("h4", "", profile.full_name || "Learner")
    );

    content.appendChild(
      makeElement("p", "", "Subject: " + (profile.subject || "Not specified"))
    );

    content.appendChild(
      makeElement("p", "", "Country: " + (profile.country || "Not specified"))
    );

    content.appendChild(
      makeElement(
        "p",
        "te-budget",
        "Budget: " +
          (profile.currency || "USD") +
          " " +
          (profile.budget || "Not specified")
      )
    );

    content.appendChild(
      makeElement(
        "p",
        "te-status",
        profile.availability || "Availability not specified"
      )
    );

    content.appendChild(
      makeElement(
        "p",
        "",
        "Preferred schedule: " +
          (profile.preferred_schedule || "Not specified")
      )
    );

    if (profile.description) {
      content.appendChild(
        makeElement("p", "", profile.description)
      );
    }

    card.appendChild(image);
    card.appendChild(content);

    return card;
  }

  function createSection(title, description) {
    const section = makeElement("section", "te-market-section");

    section.appendChild(makeElement("h3", "", title));
    section.appendChild(
      makeElement("p", "te-section-description", description)
    );

    const grid = makeElement("div", "te-profile-grid");
    section.appendChild(grid);

    return { section: section, grid: grid };
  }

  function startMarketplace() {
    if (document.getElementById("teach-earn-marketplace")) return;

    const root = makeElement("div");
    root.id = "teach-earn-marketplace";

    const header = makeElement("div", "te-market-header");
    header.appendChild(
      makeElement("h2", "", "Available Learners")
    );
    header.appendChild(
      makeElement(
        "p",
        "",
        "Discover learner requests, explore subjects and find suitable teaching opportunities."
      )
    );

    root.appendChild(header);

    const filters = makeElement("div", "te-filters");

    const subject = makeSelect("All subjects", [
      "Mathematics",
      "Maths",
      "Programming",
      "English",
      "Business",
      "Science",
      "Computer Skills",
      "French",
      "Finance",
      "Digital Marketing",
      "Physics",
      "Spanish",
      "Chemistry"
    ]);

    const country = makeSelect("All countries", [
      "United States",
      "United Kingdom",
      "Canada",
      "Australia",
      "Ireland",
      "France",
      "Spain",
      "Kenya"
    ]);

    const minimum = makeInput("number", "Minimum budget", "0");
    minimum.min = "0";

    const maximum = makeInput("number", "Maximum budget", "1000");
    maximum.min = "0";

    const searchButton = makeElement(
      "button",
      "te-filter-button",
      "Search Learners"
    );
    searchButton.type = "button";

    filters.appendChild(makeFilter("Subject", subject));
    filters.appendChild(makeFilter("Country", country));
    filters.appendChild(makeFilter("Minimum budget (USD)", minimum));
    filters.appendChild(makeFilter("Maximum budget (USD)", maximum));

    const buttonWrapper = document.createElement("div");
    buttonWrapper.appendChild(searchButton);
    filters.appendChild(buttonWrapper);

    root.appendChild(filters);

    const realSection = createSection(
      "Genuine Learner Requests",
      "These are requests submitted by learners looking for teachers."
    );

    root.appendChild(realSection.section);

    const practiceSection = createSection(
      "Practice Profiles",
      "These fictional profiles are provided for teachers to practise using the marketplace. They are not genuine learner requests."
    );

    const practiceNotice = makeElement(
      "div",
      "te-practice-notice",
      "Practice profiles are separate from genuine learner requests. Sending a practice offer does not contact a real learner."
    );

    practiceSection.section.insertBefore(
      practiceNotice,
      practiceSection.grid
    );

    root.appendChild(practiceSection.section);

    const status = makeElement("p", "te-section-description", "Loading learners...");
    root.appendChild(status);

    const pageMain =
      document.querySelector("main") ||
      document.querySelector(".container") ||
      document.querySelector("#content");

    if (pageMain) {
      pageMain.insertBefore(root, pageMain.firstChild);
    } else {
      document.body.insertBefore(root, document.body.firstChild);
    }

    async function loadLearners() {
      const min = Number(minimum.value);
      const max = Number(maximum.value);

      if (
        minimum.value === "" ||
        maximum.value === "" ||
        !Number.isFinite(min) ||
        !Number.isFinite(max) ||
        min < 0 ||
        max < min
      ) {
        status.textContent = "Please enter valid budget filters.";
        status.className = "te-market-error";
        return;
      }

      status.className = "te-section-description";
      status.textContent = "Loading learners...";

      realSection.grid.replaceChildren();
      practiceSection.grid.replaceChildren();

      const params = new URLSearchParams({
        minBudget: String(min),
        maxBudget: String(max)
      });

      if (subject.value) params.set("subject", subject.value);
      if (country.value) params.set("country", country.value);

      try {
        const response = await fetch(API_URL + "?" + params.toString());

        if (!response.ok) {
          throw new Error("Marketplace request failed.");
        }

        const data = await response.json();

        const realLearners = Array.isArray(data.realLearners)
          ? data.realLearners
          : [];

        const practiceProfiles = Array.isArray(data.practiceProfiles)
          ? data.practiceProfiles
          : [];

        realLearners.forEach(function (profile) {
          realSection.grid.appendChild(createProfile(profile));
        });

        practiceProfiles.forEach(function (profile) {
          practiceSection.grid.appendChild(createProfile(profile));
        });

        if (realLearners.length === 0) {
          realSection.grid.appendChild(
            makeElement(
              "div",
              "te-empty",
              "There are currently no genuine learner requests. New requests will appear here when learners publish them."
            )
          );
        }

        if (practiceProfiles.length === 0) {
          practiceSection.grid.appendChild(
            makeElement(
              "div",
              "te-empty",
              "No practice profiles match these filters."
            )
          );
        }

        status.textContent =
          realLearners.length +
          " genuine requests and " +
          practiceProfiles.length +
          " practice profiles found.";

      } catch (error) {
        console.error("Teach & Earn marketplace:", error);
        status.textContent =
          "The marketplace could not load. Please refresh the page and try again.";
        status.className = "te-market-error";
      }
    }

    searchButton.addEventListener("click", loadLearners);

    loadLearners();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startMarketplace);
  } else {
    startMarketplace();
  }
})();
