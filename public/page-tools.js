(function(){
  "use strict";
  if(document.getElementById("te-page-tools")) return;
  const style=document.createElement("style");
  style.textContent=`
    #te-page-tools{position:fixed;left:12px;bottom:14px;z-index:9996;display:flex;gap:7px;align-items:center;padding:5px;border:1px solid #d9e9df;border-radius:999px;background:#ffffffed;box-shadow:0 5px 18px #123d3025;backdrop-filter:blur(10px)}
    #te-page-tools a,#te-page-tools button{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:36px;padding:7px 12px;border:0;border-radius:999px;background:linear-gradient(135deg,#087b50,#06452f);color:#fff;font:800 12px Arial,sans-serif;text-decoration:none;cursor:pointer;white-space:nowrap}
    #te-page-tools button{background:linear-gradient(135deg,#e7b64b,#f5d98d);color:#263b2e}
    #te-page-tools a:focus-visible,#te-page-tools button:focus-visible{outline:3px solid #176f9e;outline-offset:2px}
    @media(max-width:420px){#te-page-tools{left:8px;bottom:9px;gap:5px;padding:4px}#te-page-tools a,#te-page-tools button{min-height:33px;padding:6px 10px;font-size:11px}}
    @media print{#te-page-tools{display:none!important}}
  `;
  document.head.appendChild(style);
  const bar=document.createElement("div");bar.id="te-page-tools";bar.setAttribute("aria-label","Page navigation");
  const home=document.createElement("a");home.href="/";home.textContent="⌂ Home";home.setAttribute("aria-label","Go to home page");
  const refresh=document.createElement("button");refresh.type="button";refresh.textContent="↻ Refresh";refresh.setAttribute("aria-label","Refresh this page");refresh.addEventListener("click",function(){window.location.reload();});
  bar.append(home,refresh);document.body.appendChild(bar);
})();