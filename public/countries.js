(() => {
  const countries = [
    "Afghanistan","Albania","Algeria","Andorra","Angola","Antigua and Barbuda","Argentina","Armenia","Australia","Austria","Azerbaijan",
    "Bahamas","Bahrain","Bangladesh","Barbados","Belarus","Belgium","Belize","Benin","Bhutan","Bolivia","Bosnia and Herzegovina","Botswana","Brazil","Brunei","Bulgaria","Burkina Faso","Burundi",
    "Cabo Verde","Cambodia","Cameroon","Canada","Central African Republic","Chad","Chile","China","Colombia","Comoros","Congo (Republic of the)","Costa Rica","Côte d’Ivoire","Croatia","Cuba","Cyprus","Czechia",
    "Democratic Republic of the Congo","Denmark","Djibouti","Dominica","Dominican Republic",
    "Ecuador","Egypt","El Salvador","Equatorial Guinea","Eritrea","Estonia","Eswatini","Ethiopia",
    "Fiji","Finland","France",
    "Gabon","Gambia","Georgia","Germany","Ghana","Greece","Grenada","Guatemala","Guinea","Guinea-Bissau","Guyana",
    "Haiti","Honduras","Hungary",
    "Iceland","India","Indonesia","Iran","Iraq","Ireland","Israel","Italy",
    "Jamaica","Japan","Jordan",
    "Kazakhstan","Kenya","Kiribati","Kuwait","Kyrgyzstan",
    "Laos","Latvia","Lebanon","Lesotho","Liberia","Libya","Liechtenstein","Lithuania","Luxembourg",
    "Madagascar","Malawi","Malaysia","Maldives","Mali","Malta","Marshall Islands","Mauritania","Mauritius","Mexico","Micronesia","Moldova","Monaco","Mongolia","Montenegro","Morocco","Mozambique","Myanmar",
    "Namibia","Nauru","Nepal","Netherlands","New Zealand","Nicaragua","Niger","Nigeria","North Korea","North Macedonia","Norway",
    "Oman",
    "Pakistan","Palau","Palestine","Panama","Papua New Guinea","Paraguay","Peru","Philippines","Poland","Portugal",
    "Qatar",
    "Romania","Russia","Rwanda",
    "Saint Kitts and Nevis","Saint Lucia","Saint Vincent and the Grenadines","Samoa","San Marino","São Tomé and Príncipe","Saudi Arabia","Senegal","Serbia","Seychelles","Sierra Leone","Singapore","Slovakia","Slovenia","Solomon Islands","Somalia","South Africa","South Korea","South Sudan","Spain","Sri Lanka","Sudan","Suriname","Sweden","Switzerland","Syria",
    "Taiwan","Tajikistan","Tanzania","Thailand","Timor-Leste","Togo","Tonga","Trinidad and Tobago","Tunisia","Türkiye","Turkmenistan","Tuvalu",
    "Uganda","Ukraine","United Arab Emirates","United Kingdom","United States","Uruguay","Uzbekistan",
    "Vanuatu","Vatican City","Venezuela","Vietnam",
    "Yemen",
    "Zambia","Zimbabwe"
  ].sort((a,b) => a.localeCompare(b));
  const clean = value => String(value || "").trim().replace(/\\s+/g, " ");
  function init(root) {
    if (!root) throw new Error("Country selector was not found.");
    const search = root.querySelector("[data-country-search]");
    const results = root.querySelector("[data-country-results]");
    const value = root.querySelector("[data-country-value]");
    const status = root.querySelector("[data-country-status]");
    function render() {
      const query = clean(search.value).toLocaleLowerCase();
      const matches = countries.filter(country => !query || country.toLocaleLowerCase().includes(query)).slice(0, 20);
      results.replaceChildren();
      if (!matches.length) {
        const empty = document.createElement("p");
        empty.className = "country-empty";
        empty.textContent = "No country found. Try another spelling.";
        results.appendChild(empty);
      } else {
        matches.forEach(country => {
          const option = document.createElement("button");
          option.type = "button";
          option.className = "country-option";
          option.textContent = country;
          option.setAttribute("aria-pressed", String(value.value === country));
          option.addEventListener("click", () => {
            value.value = country;
            search.value = country;
            status.textContent = "Selected: " + country;
            results.replaceChildren();
          });
          results.appendChild(option);
        });
      }
    }
    search.addEventListener("input", render);
    search.addEventListener("focus", render);
    search.addEventListener("keydown", event => {
      if (event.key === "Escape") results.replaceChildren();
    });
    return {
      getValue: () => value.value,
      reset: () => { value.value = ""; search.value = ""; status.textContent = ""; results.replaceChildren(); }
    };
  }
  window.TeachEarnCountryPicker = { init, countries };
})();