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
      style.textContent = `#te-support-widget{position:fixed;right:22px;bottom:138px;z-index:9998;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Arial,sans-serif;color:#17382f}
#te-support-open{border:1px solid #ffffff55;border-radius:30px;background:linear-gradient(120deg,#087b58,#315e9a);color:#fff;padding:14px 20px;font-weight:850;font-size:14px;letter-spacing:.1px;box-shadow:0 10px 30px #0b543c45;cursor:pointer;transition:transform .2s,box-shadow .2s;animation:teSupportPulse 3.8s ease-in-out infinite}
#te-support-open:hover{transform:translateY(-3px);box-shadow:0 14px 34px #0b543c55}
@keyframes teSupportPulse{0%,100%{box-shadow:0 10px 30px #0b543c40}50%{box-shadow:0 12px 34px #315e9a55}}
#te-support-panel{display:none;position:absolute;right:0;bottom:68px;width:min(390px,calc(100vw - 28px));height:min(560px,76vh);min-height:390px;background:#fffffffa;border:1px solid #dcebe3;border-radius:23px;box-shadow:0 22px 70px #102f2940;overflow:hidden;color:#18372b;backdrop-filter:blur(18px)}
#te-support-panel.open{display:flex;flex-direction:column;animation:teSupportIn .24s ease-out}
@keyframes teSupportIn{from{opacity:0;transform:translateY(12px) scale(.98)}to{opacity:1;transform:translateY(0) scale(1)}}
#te-support-head{background:linear-gradient(120deg,#073f32,#087b58 58%,#315e9a);color:#fff;padding:16px 17px;display:flex;justify-content:space-between;align-items:center;font-weight:850;box-shadow:0 5px 18px #0c493322}
#te-support-head span{display:flex;align-items:center;gap:9px}
#te-support-head span:before{content:"";width:10px;height:10px;border-radius:50%;background:#71f2b0;box-shadow:0 0 0 4px #71f2b025}
#te-support-close{background:#ffffff20;color:white;border:1px solid #ffffff35;width:32px;height:32px;border-radius:50%;font-size:21px;line-height:1;cursor:pointer}
#te-support-messages{padding:16px 13px;overflow:auto;flex:1;display:flex;flex-direction:column;gap:10px;background:radial-gradient(ellipse at 100% 0%,#eeedff 0,transparent 42%),linear-gradient(145deg,#f6fbf8,#f7f8fc);scroll-behavior:smooth}
.te-support-bubble{max-width:88%;padding:11px 13px;border-radius:16px 16px 16px 5px;background:#fff;border:1px solid #e7efea;box-shadow:0 4px 14px #183b2c0c;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.5;align-self:flex-start}
.te-support-bubble.admin{background:linear-gradient(135deg,#d9f8e8,#e8edff);border-color:#d6e9e1;align-self:flex-end;border-radius:16px 16px 5px 16px}
.te-support-time{display:block;font-size:10px;color:#71827b;margin-top:5px}
#te-support-form{display:flex;gap:8px;padding:12px;border-top:1px solid #e6eee9;background:#fff;align-items:flex-end}
#te-support-text{min-width:0;flex:1;resize:none;height:54px;max-height:110px;border:1px solid #d6e3dc;border-radius:13px;padding:10px 12px;font:13px/1.4 Arial,sans-serif;outline:none;transition:border-color .2s,box-shadow .2s}
#te-support-text:focus{border-color:#36a77d;box-shadow:0 0 0 4px #2eae7c18}
#te-support-send{border:0;border-radius:12px;background:linear-gradient(120deg,#07815a,#315e9a);color:#fff;padding:0 15px;height:42px;font-weight:800;cursor:pointer;box-shadow:0 5px 14px #087b5028}
#te-support-send:disabled{opacity:.55;cursor:wait}
#te-support-info{padding:14px 15px;font-size:13px;color:#53675b;line-height:1.6;background:#fff;border:1px solid #e7efea;border-radius:14px}
#te-support-info a{color:#087b58;font-weight:800}
@media(max-width:480px){#te-support-widget{right:12px;bottom:126px}#te-support-panel{bottom:62px;width:calc(100vw - 24px);height:min(590px,78vh)}}`;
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

  function addSupportWidget() {
    // Keep the registration screen focused on account creation; support remains available elsewhere.
    if (window.location.pathname === "/register.html") return;
    if (document.getElementById("te-support-widget")) return;
    const style = document.createElement("style");
    style.textContent = `
      #te-support-widget{position:fixed;right:20px;bottom:138px;z-index:9998;font-family:Arial,sans-serif}
      #te-support-open{border:0;border-radius:28px;background:#087b50;color:#fff;padding:13px 18px;font-weight:800;font-size:14px;box-shadow:0 5px 22px #123d3040;cursor:pointer}
      #te-support-panel{display:none;position:absolute;right:0;bottom:60px;width:min(360px,calc(100vw - 28px));height:440px;max-height:70vh;background:#fff;border:1px solid #dce8df;border-radius:15px;box-shadow:0 12px 40px #102a4333;overflow:hidden;color:#18372b}
      #te-support-panel.open{display:flex;flex-direction:column}
      #te-support-head{background:#0d553b;color:#fff;padding:13px 15px;display:flex;justify-content:space-between;align-items:center;font-weight:800}
      #te-support-close{background:transparent;color:white;border:0;font-size:22px;cursor:pointer}
      #te-support-messages{padding:12px;overflow:auto;flex:1;display:flex;flex-direction:column;gap:8px;background:#f7faf8}
      .te-support-bubble{max-width:88%;padding:9px 11px;border-radius:12px;background:#e7eee9;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.4;align-self:flex-start}
      .te-support-bubble.admin{background:#d9f1e2;align-self:flex-end}
      .te-support-time{display:block;font-size:10px;color:#64766b;margin-top:4px}
      #te-support-form{display:flex;gap:7px;padding:10px;border-top:1px solid #e4ece6}
      #te-support-text{min-width:0;flex:1;resize:none;height:54px;border:1px solid #cbd9cf;border-radius:8px;padding:8px;font:13px Arial}
      #te-support-send{border:0;border-radius:8px;background:#087b50;color:#fff;padding:0 12px;font-weight:700;cursor:pointer}
      #te-support-info{padding:14px;font-size:13px;color:#53675b;line-height:1.5}
      @media(max-width:480px){#te-support-widget{right:12px;bottom:126px}#te-support-panel{bottom:58px}}
    `;
    document.head.appendChild(style);
    const root=document.createElement("div");root.id="te-support-widget";
    root.innerHTML='<section id="te-support-panel" aria-label="Customer support chat"><div id="te-support-head"><span>💬 Teach & Earn Support</span><button id="te-support-close" aria-label="Close">×</button></div><div id="te-support-messages"><div id="te-support-info">Hello! Sign in as a teacher or learner to send our team a message.</div></div><form id="te-support-form" hidden><textarea id="te-support-text" maxlength="2000" placeholder="Type your message…" required></textarea><button id="te-support-send" type="submit">Send</button></form></section><button id="te-support-open" type="button">💬 Contact Support</button>';
    document.body.appendChild(root);
    const panel=root.querySelector("#te-support-panel"),messages=root.querySelector("#te-support-messages"),form=root.querySelector("#te-support-form"),textarea=root.querySelector("#te-support-text");
    const escapeHtml=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
    async function loadMessages(){
      const r=await fetch("/api/support/messages",{credentials:"same-origin",cache:"no-store"});
      const d=await r.json().catch(()=>({}));
      if(r.status===401){messages.innerHTML='<div id="te-support-info">Please <a href="/login.html">sign in</a> as a teacher or learner to send a support message.</div>';form.hidden=true;return;}
      if(!r.ok)throw new Error(d.error||"Unable to load messages.");
      messages.innerHTML=(d.messages||[]).map(m=>'<div class="te-support-bubble '+(m.sender_role==="admin"?"admin":"")+'">'+escapeHtml(m.message)+'<span class="te-support-time">'+(m.sender_role==="admin"?"Support team":"You")+' · '+new Date(m.created_at).toLocaleString()+'</span></div>').join("")||'<div id="te-support-info">Welcome! Send us a message and our team will get back to you here.</div>';
      form.hidden=false;messages.scrollTop=messages.scrollHeight;
    }
    root.querySelector("#te-support-open").addEventListener("click",async()=>{panel.classList.toggle("open");if(panel.classList.contains("open")){try{await loadMessages()}catch(e){messages.textContent=e.message;}}});
    root.querySelector("#te-support-close").addEventListener("click",()=>panel.classList.remove("open"));
    setInterval(()=>{if(panel.classList.contains("open"))loadMessages().catch(()=>{});},10000);
    form.addEventListener("submit",async e=>{e.preventDefault();const message=textarea.value.trim();if(!message)return;const send=root.querySelector("#te-support-send");send.disabled=true;try{const r=await fetch("/api/support/messages",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({message})});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"Unable to send message.");textarea.value="";await loadMessages();}catch(err){messages.insertAdjacentHTML("beforeend",'<div id="te-support-info">'+escapeHtml(err.message)+'</div>');}finally{send.disabled=false;}});
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",addSupportWidget,{once:true});else addSupportWidget();

  function addBackToTopButton() {
    if (document.getElementById("te-back-to-top")) return;
    const style = document.createElement("style");
    style.textContent = `
      #te-back-to-top{position:fixed;right:16px;bottom:86px;z-index:9997;width:42px;height:42px;border:0;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,#087b50,#0b6247);color:#fff;font-size:22px;font-weight:900;line-height:1;box-shadow:0 4px 15px #123d3040;cursor:pointer;opacity:0;visibility:hidden;transform:translateY(8px);transition:opacity .2s,transform .2s,visibility .2s;touch-action:manipulation}
      #te-back-to-top.is-visible{opacity:1;visibility:visible;transform:translateY(0)}
      #te-back-to-top:focus-visible{outline:3px solid #e7b64b;outline-offset:3px}
      @media(max-width:480px){#te-back-to-top{right:12px;bottom:78px;width:40px;height:40px}}
      @media(prefers-reduced-motion:reduce){#te-back-to-top{transition:none}html{scroll-behavior:auto}}
    `;
    document.head.appendChild(style);
    const button = document.createElement("button");
    button.id = "te-back-to-top";
    button.type = "button";
    button.textContent = "↑";
    button.setAttribute("aria-label", "Back to top");
    button.title = "Back to top";
    document.body.appendChild(button);
    const update = () => button.classList.toggle("is-visible", window.scrollY > 280);
    window.addEventListener("scroll", update, { passive: true });
    button.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
    update();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addBackToTopButton, { once: true });
  else addBackToTopButton();

})();
