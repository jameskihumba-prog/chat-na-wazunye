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

  function addSupportWidget() {
    if (document.getElementById("te-support-widget")) return;
    const style = document.createElement("style");
    style.textContent = `
      #te-support-widget{position:fixed;right:20px;bottom:20px;z-index:9998;font-family:Arial,sans-serif}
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
      @media(max-width:480px){#te-support-widget{right:12px;bottom:12px}#te-support-panel{bottom:58px}}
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

})();
