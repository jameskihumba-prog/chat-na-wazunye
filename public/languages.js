(() => {
  const languages = [
    "Acholi","Adangme","Afar","Afrikaans","Aghem","Akan","Alur","Amharic","Anuak","Arabic","Asante Twi","Bafut","Bakweri","Bambara","Bamileke","Bemba","Bena","Berber (Tamazight)","Bete","Bilen","Bini (Edo)","Borana","Chichewa","Chiga","Chokwe","Dagaare","Dinka","Duala","Ebira","Edo","Efik","Ewe","Fang","Fante","Fon","Fulfulde (Fula)","Fur","Ga","Luganda","Kikuyu","Gogo","Gusii (Ekegusii)","Hausa","Herero","Igbo","Ik","Isoko","Jola","Kalenjin","Kamba","Kanuri","Karamojong","Kasem","Kikongo","Kimbundu","Kinyarwanda","Kirundi","Swahili","Koti","Krio","Kpelle","Lango","Lingala","Lozi","Luba-Kasai (Tshiluba)","Luba-Katanga","Luo","Luhya (Luyia)","Maasai (Maa)","Makonde","Makhuwa","Malagasy","Mandinka","Mandingo","Mandarin Chinese","Chinese","Maragoli","Meru (Kimeru)","Mijikenda","Moba","Mossi (Mooré)","Ndebele (Northern)","Ndebele (Southern)","Ndonga","Ngambay","Nuer","Oromo","Pedi (Sepedi)","Sango","Shona","Sidamo","Somali","Sotho (Southern Sesotho)","Tigrinya","Tamasheq","Tsonga","Tswana (Setswana)","Tumbuka","Turkana","Umbundu","Venda","Wolaytta","Wolof","Xhosa","Yao (Chiyao)","Yoruba","Zarma","Zulu","Sheng","Kenyan Sign Language","South African Sign Language","Ghanaian Sign Language","Nigerian Sign Language","Ethiopian Sign Language",
    "Albanian","Armenian","Basque","Belarusian","Bosnian","Breton","Bulgarian","Catalan","Cornish","Croatian","Czech","Danish","Dutch","English","Estonian","Faroese","Finnish","French","Frisian","Galician","Georgian","German","Greek","Hungarian","Icelandic","Irish","Italian","Latvian","Lithuanian","Luxembourgish","Macedonian","Maltese","Norwegian","Occitan","Polish","Portuguese","Romanian","Romani","Romansh","Russian","Sardinian","Scottish Gaelic","Serbian","Slovak","Slovenian","Spanish","Swedish","Ukrainian","Welsh","Yiddish",
    "Azerbaijani","Balochi","Dari","Hebrew","Kazakh","Kurdish (Kurmanji)","Kurdish (Sorani)","Kyrgyz","Pashto","Persian (Farsi)","Tajik","Turkish","Turkmen","Uyghur","Uzbek",
    "Assamese","Balinese","Bengali","Bhojpuri","Burmese","Cantonese","Dzongkha","Filipino","Gujarati","Hakka","Hindi","Hmong","Indonesian","Japanese","Javanese","Kannada","Khmer","Korean","Lao","Malay","Malayalam","Manipuri (Meitei)","Marathi","Mongolian","Nepali","Odia","Punjabi","Sanskrit","Santali","Sindhi","Sinhala","Tamil","Telugu","Thai","Tibetan","Urdu","Vietnamese","Wu Chinese","Yue Chinese",
    "Fijian","Hawaiian","Maori","Samoan","Tahitian","Tongan","Tok Pisin","Bislama","Chamorro","Marshallese","Palauan","Yolŋu Matha",
    "Aymara","Cherokee","Cree","Guarani","Haitian Creole","Inuktitut","Mapudungun","Nahuatl","Navajo","Quechua","Arapaho","Greenlandic","Mayan languages","Ojibwe","Papiamento","Sranan Tongo","Tzotzil","Zapotec","American Sign Language","British Sign Language","International Sign"
  ];
  const catalogue = [...new Set(languages)].sort((a,b) => a.localeCompare(b));
  const clean = value => String(value || "").trim().replace(/\s+/g," ");
  const key = value => clean(value).toLocaleLowerCase();

  function init(root) {
    if (!root) throw new Error("Language picker container was not found.");
    const search=root.querySelector("[data-language-search]");
    // Restore native autocomplete suggestions as the user types.
    const suggestionList=document.createElement("datalist");
    suggestionList.id="teachEarnLanguageSuggestions";
    catalogue.forEach(language=>{
      const option=document.createElement("option");
      option.value=language;
      suggestionList.appendChild(option);
    });
    root.appendChild(suggestionList);
    search.setAttribute("list",suggestionList.id);
    search.setAttribute("autocomplete","on");
    const results=root.querySelector("[data-language-results]");
    const chips=root.querySelector("[data-language-selected]");
    const popular=root.querySelector("[data-language-popular]");
    const addButton=root.querySelector("[data-language-add]");
    const status=root.querySelector("[data-language-status]");
    const selected=new Map();
    const quickLanguages=["Swahili","English","Kikuyu","Kalenjin","Sheng","Luganda","Igbo","French","Chinese","Zulu"];

    function add(value) {
      const valueClean=clean(value), id=key(valueClean);
      if(!valueClean || selected.has(id)) return false;
      if(selected.size>=20){status.textContent="You can select up to 20 languages.";return false;}
      selected.set(id,valueClean);
      render();
      return true;
    }
    function remove(value){selected.delete(key(value));render();}

    function renderPopular(){
      if(!popular)return;
      popular.replaceChildren();
      const heading=document.createElement("span");
      heading.className="language-popular-label";
      heading.textContent="Popular languages — tap to select";
      popular.appendChild(heading);
      quickLanguages.forEach(language=>{
        const button=document.createElement("button");
        button.type="button";
        button.className="language-quick-option";
        button.textContent=language;
        button.setAttribute("aria-pressed",String(selected.has(key(language))));
        button.addEventListener("click",()=>selected.has(key(language))?remove(language):add(language));
        popular.appendChild(button);
      });
    }

    function render(){
      const query=key(search.value);
      results.replaceChildren();
      results.classList.toggle("has-query",Boolean(query));
      if(query){
        const matches=catalogue.filter(language=>key(language).includes(query)).slice(0,30);
        if(!matches.length){
          const empty=document.createElement("p");
          empty.className="language-empty";
          empty.textContent="No matching language found. You can add it using the button below.";
          results.appendChild(empty);
        } else {
          matches.forEach(language=>{
            const label=document.createElement("label");
            label.className="language-option";
            const checkbox=document.createElement("input");
            checkbox.type="checkbox";
            checkbox.checked=selected.has(key(language));
            checkbox.addEventListener("change",()=>checkbox.checked?add(language):remove(language));
            const text=document.createElement("span");
            text.textContent=language;
            label.append(checkbox,text);
            results.appendChild(label);
          });
        }
      }
      chips.replaceChildren();
      if(!selected.size){
        const empty=document.createElement("span");
        empty.className="language-empty";
        empty.textContent="No languages selected yet. Choose one above to get started.";
        chips.appendChild(empty);
      } else {
        selected.forEach(language=>{
          const chip=document.createElement("span");
          chip.className="language-chip";
          const text=document.createElement("span");
          text.textContent=language;
          const removeButton=document.createElement("button");
          removeButton.type="button";
          removeButton.textContent="×";
          removeButton.setAttribute("aria-label","Remove "+language);
          removeButton.addEventListener("click",()=>remove(language));
          chip.append(text,removeButton);
          chips.appendChild(chip);
        });
      }
      const custom=clean(search.value);
      const exact=catalogue.some(language=>key(language)===key(custom));
      addButton.hidden=!custom || exact || selected.has(key(custom));
      addButton.textContent=custom?'Add "'+custom+'"':"Add language";
      status.textContent=selected.size
        ? selected.size+" of 20 languages selected."
        : "You can select up to 20 languages.";
      renderPopular();
    }

    search.addEventListener("input",render);
    addButton.addEventListener("click",()=>{
      if(add(search.value))search.value="";
      render();
      search.focus();
    });
    render();
    return {
      getValues:()=>Array.from(selected.values()),
      setValues:values=>{
        selected.clear();
        (Array.isArray(values)?values:[]).slice(0,20).forEach(value=>{
          const valueClean=clean(value);
          if(valueClean)selected.set(key(valueClean),valueClean);
        });
        render();
      }
    };
  }
  window.TeachEarnLanguagePicker={init,catalogue};
})();
