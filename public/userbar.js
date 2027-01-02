(function () {
  "use strict";

  async function showSignedInName() {
    try {
      let data = null;
      if (!data || !data.user) return;

      const displayName = String(data.user.full_name || "").trim();
      if (!displayName || document.getElementById("te-userbar")) return;

      const style = document.createElement("style");
      style.textContent = `#te-userbar{display:flex;align-items:center;justify-content:flex-start;gap:7px;flex-wrap:nowrap;padding:9px 12px;box-sizing:border-box;background:#f0f8f3;color:#06452f;font:600 12px Arial,sans-serif;border-bottom:1px solid #d9e9df;z-index:9999}#te-support-widget{position:fixed;right:14px;bottom:16px;z-index:9998;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Arial,sans-serif;color:#17382f}
#te-support-open{border:1px solid #ffffff55;border-radius:22px;background:#087b50;color:#fff;padding:8px 11px;font-weight:750;font-size:11px;letter-spacing:0;box-shadow:0 3px 10px #0b543c30;cursor:pointer;transition:background .18s,box-shadow .18s;opacity:.92}
#te-support-open:hover{background:#066744;box-shadow:0 4px 12px #0b543c35;opacity:1}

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
@media(max-width:480px){#te-support-widget{right:10px;bottom:12px}#te-support-open{padding:7px 10px;font-size:10px}#te-support-panel{bottom:48px;width:calc(100vw - 24px);height:min(590px,78vh)}}`;
      document.head.appendChild(style);

      const bar = document.createElement("div");
      bar.id = "te-userbar";
      bar.setAttribute("role", "status");
      bar.setAttribute("aria-label", "Signed-in user");

      const name = document.createElement("strong");
      name.textContent = displayName;

      const avatar = document.createElement("span");
      avatar.setAttribute("role", "img");
      avatar.setAttribute("aria-label", displayName + " profile avatar");
      avatar.textContent = (displayName.charAt(0) || "U").toUpperCase();
      avatar.style.cssText = "width:38px;height:38px;border-radius:50%;display:inline-grid;place-items:center;flex:0 0 38px;overflow:hidden;border:3px solid #e7b64b;background:linear-gradient(135deg,#087b50,#06452f 68%,#e7b64b);color:#fff;font:800 14px Arial,sans-serif;box-shadow:0 3px 10px #06452f22";
      try {
        const profileResponse = await fetch("/api/profile/basic", { credentials:"same-origin", cache:"no-store", headers:{"Accept":"application/json"} });
        if (profileResponse.ok) {
          const profileData = await profileResponse.json();
          const photo = profileData && profileData.profile && profileData.profile.profile_photo;
          if (photo) {
            const image = document.createElement("img");
            image.src = photo;
            image.alt = "";
            image.setAttribute("aria-hidden", "true");
            image.style.cssText = "width:100%;height:100%;object-fit:cover;border-radius:50%";
            image.onerror = () => { image.remove(); };
            avatar.textContent = "";
            avatar.appendChild(image);
          }
        }
      } catch (_) {}
      bar.append(avatar, name);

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

  // Mentorship runs independently of the Support widget and userbar rendering.
  async function loadTutorMentorship() {
    if (document.getElementById("teMentorFab") || document.querySelector("script[data-te-mentorship]")) return;
    for (const delay of [0, 600, 1400]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      try {
        const response = await fetch("/api/me", {
          method: "GET", credentials: "same-origin", cache: "no-store",
          headers: { "Accept": "application/json" }
        });
        if (!response.ok) continue;
        const data = await response.json();
        if (!data || !data.loggedIn || !data.user) continue;
        const role = String(data.user.role || data.user.account_type || data.user.user_type ||
          data.user.accountType || data.user.userRole || data.user.type || "")
          .trim().toLowerCase().replace(/\\s+/g, "");
        if (!["tutor", "teacher", "tutors", "teachers"].includes(role)) return;
        if (document.getElementById("teMentorFab") || document.querySelector("script[data-te-mentorship]")) return;
        const script = document.createElement("script");
        script.src = "/mentorship.js?v=20261228-independent";
        script.dataset.teMentorship = "1";
        script.onerror = () => { delete script.dataset.teMentorship; script.remove(); };
        document.head.appendChild(script);
        return;
      } catch (error) {
        console.warn("Mentorship access check retry:", error);
      }
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", loadTutorMentorship, { once: true });
  } else {
    loadTutorMentorship();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", showSignedInName, { once: true });
  } else {
    showSignedInName();
  }

  function addPageNavigation() {
    if (document.getElementById("te-page-navigation") || document.getElementById("adminRefreshPage") || document.body.classList.contains("admin-page")) return;
    const style = document.createElement("style");
    style.textContent = "#te-page-navigation{position:fixed;left:10px;top:10px;z-index:9997;display:flex;gap:6px;align-items:center}#te-page-navigation a,#te-page-navigation button{border:1px solid #e7b64b;border-radius:999px;background:#fff;color:#06452f;padding:8px 11px;font:800 11px Arial,sans-serif;text-decoration:none;box-shadow:0 3px 12px #06452f20;cursor:pointer}#te-page-navigation button{background:#eaf6ef;border-color:#b8d9c5}@media(max-width:480px){#te-page-navigation{top:8px;left:8px}#te-page-navigation a,#te-page-navigation button{padding:7px 9px;font-size:10px}}";
    document.head.appendChild(style);
    const nav = document.createElement("nav");
    nav.id = "te-page-navigation";
    nav.setAttribute("aria-label", "Page navigation");
    const home = document.createElement("a");
    home.href = "/";
    home.textContent = "⌂ Home";
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.textContent = "↻ Refresh";
    refresh.addEventListener("click", () => location.reload());
    nav.append(home, refresh);
    document.body.appendChild(nav);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addPageNavigation, { once: true }); else addPageNavigation();

  function addSupportWidget() {
    if (document.getElementById("te-support-widget") || document.getElementById("adminSupportFloat")) return;
    const style = document.createElement("style");
    style.textContent = `
      #te-support-widget{position:fixed;right:14px;bottom:16px;z-index:9998;font-family:Arial,sans-serif}
      #te-support-open{position:relative;border:2px solid #fff;border-radius:28px;background:linear-gradient(120deg,#087b50,#06452f);color:#fff;padding:13px 19px;font-weight:800;font-size:14px;letter-spacing:.2px;box-shadow:0 8px 26px #06452f55,0 0 0 3px #e7b64b88;cursor:grab;opacity:1;touch-action:none;user-select:none;-webkit-user-select:none;animation:teSupportFloat 2.8s ease-in-out infinite}
      #te-support-open.dragging{cursor:grabbing;animation:none;}\n      @keyframes teSupportFloat{0%,100%{transform:translateY(0);box-shadow:0 8px 26px #06452f55,0 0 0 3px #e7b64b88}50%{transform:translateY(-3px);box-shadow:0 11px 30px #06452f66,0 0 0 5px #e7b64b55}}\n      #te-support-open.has-unread{animation:teSupportUnread 1.5s ease-in-out infinite}\n      @keyframes teSupportUnread{0%,100%{box-shadow:0 8px 26px #06452f55,0 0 0 3px #e7b64b88}50%{box-shadow:0 8px 30px #e7474777,0 0 0 7px #e7474733}}\n      #te-support-open:hover{filter:brightness(1.07);transform:translateY(-1px)}\n      #te-support-unread{display:none;position:absolute;top:-7px;right:-7px;min-width:21px;height:21px;padding:0 6px;border:2px solid #fff;border-radius:20px;background:#e74747;color:#fff;font:800 11px/17px Arial,sans-serif;text-align:center;box-shadow:0 2px 8px #0003}\n      #te-support-unread.visible{display:block}
      #te-support-panel{display:none;position:absolute;right:0;bottom:76px;width:min(410px,calc(100vw - 36px));height:min(620px,80vh);max-height:calc(100dvh - 112px);background:#fff;border:2px solid #e7b64b;border-radius:22px;box-shadow:0 24px 70px #071f18a8,0 0 0 4px #e7b64b55,0 0 0 8px #087b501c;overflow:hidden;color:#18372b;isolation:isolate}
      #te-support-panel.open{display:flex;flex-direction:column}
      #te-support-head{background:linear-gradient(120deg,#073f32,#087b58 58%,#315e9a);color:#fff;padding:16px 17px;display:flex;justify-content:space-between;align-items:center;font-weight:800}
      #te-support-close{background:transparent;color:white;border:0;font-size:22px;cursor:pointer}
      #te-support-messages{padding:12px;overflow:auto;flex:1;display:flex;flex-direction:column;gap:8px;background:#f7faf8}
      .te-support-bubble{max-width:88%;padding:9px 11px;border-radius:12px;background:#e7eee9;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.4;align-self:flex-start}
      .te-support-bubble.admin{background:linear-gradient(135deg,#e8f8ef,#edf1ff);color:#214638;border:1px solid #d5e9dd;box-shadow:0 3px 12px #183b2c0c;align-self:flex-end;border-radius:15px 15px 5px 15px;font-weight:400;font-size:12px;line-height:1.5;padding:11px 13px}
      .te-support-bubble.admin.unread{font-weight:650;border-color:#b8dec8;background:linear-gradient(135deg,#ddf7e8,#e9edff)}
      .te-support-bubble.admin a{color:#087b50;font-weight:600;text-decoration:underline;text-underline-offset:2px}
      @keyframes teSupportNoticeGlow{from{box-shadow:0 3px 10px #087b5010}to{box-shadow:0 4px 13px #087b5020}}\n      @media(prefers-reduced-motion:reduce){.te-support-bubble.admin{animation:none}}\n      .te-support-time{display:block;font-size:10px;color:#64766b;margin-top:4px}
      #te-support-form{display:flex;gap:7px;padding:10px;border-top:1px solid #e4ece6}
      #te-support-text{min-width:0;flex:1;resize:none;height:54px;border:1px solid #cbd9cf;border-radius:8px;padding:8px;font:13px Arial}
      #te-support-send{border:0;border-radius:8px;background:#087b50;color:#fff;padding:0 12px;font-weight:700;cursor:pointer}
      #te-support-info{padding:14px;font-size:13px;color:#53675b;line-height:1.5}
      @media(max-width:600px){#te-support-widget{right:16px;bottom:max(16px,env(safe-area-inset-bottom))}#te-support-open{padding:11px 15px;font-size:13px;border-radius:22px}#te-support-panel{right:0;bottom:62px;width:calc(100vw - 32px);height:min(68dvh,560px);min-height:300px;max-height:calc(100dvh - 94px);border-width:2px;border-radius:20px;box-shadow:0 22px 60px #071f18b8,0 0 0 4px #e7b64b66,0 0 0 8px #087b5020}#te-support-head{padding:9px 11px;font-size:12px}#te-support-close{font-size:19px;padding:2px 7px}#te-support-messages{padding:8px;gap:6px}.te-support-bubble{max-width:92%;padding:7px 9px;font-size:11px;line-height:1.35}.te-support-bubble.admin{font-size:12px;line-height:1.4;padding:9px 10px;border-width:1px;border-radius:12px 12px 4px 12px}.te-support-time{font-size:9px;margin-top:3px}#te-support-form{gap:6px;padding:7px}#te-support-text{height:42px;max-height:76px;padding:7px 8px;font-size:12px}#te-support-send{height:36px;padding:0 10px;font-size:11px}#te-support-info{padding:9px;font-size:11px;line-height:1.4}}
    `;
    document.head.appendChild(style);
    const root=document.createElement("div");root.id="te-support-widget";
    root.innerHTML='<section id="te-support-panel" aria-label="Customer support chat"><div id="te-support-head"><span>💬 Teach & Earn Support</span><button id="te-support-close" aria-label="Close">×</button></div><div id="te-support-messages"><div id="te-support-info">Hello! Sign in as a teacher or learner to send our team a message.</div></div><form id="te-support-form" hidden><textarea id="te-support-text" maxlength="2000" placeholder="Type your message…" required></textarea><button id="te-support-send" type="submit">Send</button></form></section><button id="te-support-open" type="button" aria-label="Open support chat" title="Contact Support">💬 Support <span id="te-support-unread" aria-live="polite"></span></button>';
    document.body.appendChild(root);
    const supportButton=root.querySelector("#te-support-open");
    const positionKey="te-support-widget-position-v1";
    try {
      const saved=JSON.parse(localStorage.getItem(positionKey)||"null");
      if(saved&&Number.isFinite(saved.right)&&Number.isFinite(saved.bottom)){
        root.style.right=Math.max(0,Math.min(window.innerWidth-root.offsetWidth,saved.right))+"px";
        root.style.bottom=Math.max(0,Math.min(window.innerHeight-root.offsetHeight,saved.bottom))+"px";
      }
    } catch (_) {}
    let drag=null, dragged=false;
    supportButton.addEventListener("pointerdown",e=>{
      if(e.button!==undefined&&e.button!==0)return;
      const rect=root.getBoundingClientRect();
      drag={pointerId:e.pointerId,startX:e.clientX,startY:e.clientY,left:rect.left,top:rect.top};
      dragged=false;
      supportButton.setPointerCapture(e.pointerId);
    });
    supportButton.addEventListener("pointermove",e=>{
      if(!drag||e.pointerId!==drag.pointerId)return;
      const dx=e.clientX-drag.startX,dy=e.clientY-drag.startY;
      if(Math.abs(dx)+Math.abs(dy)>5)dragged=true;
      if(!dragged)return;
      const width=root.offsetWidth,height=root.offsetHeight;
      const left=Math.max(0,Math.min(window.innerWidth-width,drag.left+dx));
      const top=Math.max(0,Math.min(window.innerHeight-height,drag.top+dy));
      root.style.left=left+"px";root.style.top=top+"px";
      root.style.right="auto";root.style.bottom="auto";
      supportButton.classList.add("dragging");
    });
    const finishSupportDrag=e=>{
      if(!drag||e.pointerId!==drag.pointerId)return;
      if(dragged){
        const rect=root.getBoundingClientRect();
        const right=Math.max(0,window.innerWidth-rect.right);
        const bottom=Math.max(0,window.innerHeight-rect.bottom);
        root.style.left="auto";root.style.top="auto";
        root.style.right=right+"px";root.style.bottom=bottom+"px";
        try{localStorage.setItem(positionKey,JSON.stringify({right,bottom}));}catch(_){}
      }
      drag=null;
      supportButton.classList.remove("dragging");
    };
    supportButton.addEventListener("pointerup",finishSupportDrag);
    supportButton.addEventListener("pointercancel",finishSupportDrag);
    supportButton.addEventListener("click",e=>{if(dragged){e.preventDefault();e.stopImmediatePropagation();dragged=false;}},true);
    window.addEventListener("resize",()=>{
      const rect=root.getBoundingClientRect();
      const left=Math.max(0,Math.min(window.innerWidth-root.offsetWidth,rect.left));
      const top=Math.max(0,Math.min(window.innerHeight-root.offsetHeight,rect.top));
      root.style.left="auto";root.style.top="auto";
      root.style.right=Math.max(0,window.innerWidth-left-root.offsetWidth)+"px";
      root.style.bottom=Math.max(0,window.innerHeight-top-root.offsetHeight)+"px";
    });
    const panel=root.querySelector("#te-support-panel"),messages=root.querySelector("#te-support-messages"),form=root.querySelector("#te-support-form"),textarea=root.querySelector("#te-support-text");
    const escapeHtml=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
    async function refreshUnreadCount(){
      try{
        const r=await fetch("/api/support/unread-count",{credentials:"same-origin",cache:"no-store"});
        if(!r.ok)return;
        const d=await r.json();
        const count=Math.max(0,Number(d.unreadCount)||0);
        const badge=root.querySelector("#te-support-unread");
        badge.textContent=count>99?"99+":String(count);
        badge.classList.toggle("visible",count>0);
        root.querySelector("#te-support-open").setAttribute("aria-label",count?("Open support chat, "+count+" unread messages"):"Open support chat");
      }catch(_error){}
    }
    async function loadMessages(){
      const r=await fetch("/api/support/messages",{credentials:"same-origin",cache:"no-store"});
      const d=await r.json().catch(()=>({}));
      if(r.status===401){messages.innerHTML='<div id="te-support-info">Please <a href="/login.html">sign in</a> as a teacher or learner to send a support message.</div>';form.hidden=true;return;}
      if(!r.ok)throw new Error(d.error||"Unable to load messages.");
      messages.innerHTML=(d.messages||[]).map(m=>{
        const safe=escapeHtml(m.message).replace(/(\/dashboard\.html\?openRequest=\d+#teacherRequestsPanel)/g,'<a href="$1">Open learner request →</a>');
        const unread=m.sender_role==="admin"&&!m.read_at?" unread":"";
        return '<div class="te-support-bubble '+(m.sender_role==="admin"?"admin"+unread:"")+'">'+safe+'<span class="te-support-time">'+(m.sender_role==="admin"?"Support team":"You")+' · '+new Date(m.created_at).toLocaleString()+(m.sender_role==="user"?(m.read_at?" · ✓✓ Read by support":" · ✓ Sent") : "")+'</span></div>';
      }).join("")||'<div id="te-support-info">Welcome! Send us a message and our team will get back to you here.</div>';
      form.hidden=false;messages.scrollTop=messages.scrollHeight;
    }
    root.querySelector("#te-support-open").addEventListener("click",async()=>{panel.classList.toggle("open");if(panel.classList.contains("open")){try{await loadMessages()}catch(e){messages.textContent=e.message;}}});
    root.querySelector("#te-support-close").addEventListener("click",()=>panel.classList.remove("open"));
    refreshUnreadCount();
    setInterval(()=>{refreshUnreadCount();if(panel.classList.contains("open"))loadMessages().catch(()=>{});},10000);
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


  // Make the single native admin Support shortcut draggable on touch and desktop.
  function makeAdminSupportMovable() {
    const button = document.getElementById("adminSupportFloat");
    if (!button || button.dataset.dragEnabled === "1") return;
    button.dataset.dragEnabled = "1";
    const key = "teaen-admin-support-position-v1";
    button.style.touchAction = "none";
    button.style.cursor = "grab";
    button.style.userSelect = "none";
    button.style.webkitUserSelect = "none";
    button.style.transition = "box-shadow .18s";
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "null");
      if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
        const left = Math.max(0, Math.min(window.innerWidth - button.offsetWidth, saved.left));
        const top = Math.max(0, Math.min(window.innerHeight - button.offsetHeight, saved.top));
        button.style.left = left + "px";
        button.style.top = top + "px";
        button.style.right = "auto";
        button.style.bottom = "auto";
      }
    } catch (_) {}
    let drag = null;
    let moved = false;
    button.addEventListener("pointerdown", event => {
      if (event.button !== undefined && event.button !== 0) return;
      const rect = button.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
      moved = false;
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener("pointermove", event => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 6) moved = true;
      if (!moved) return;
      const left = Math.max(0, Math.min(window.innerWidth - button.offsetWidth, drag.left + dx));
      const top = Math.max(0, Math.min(window.innerHeight - button.offsetHeight, drag.top + dy));
      button.style.left = left + "px";
      button.style.top = top + "px";
      button.style.right = "auto";
      button.style.bottom = "auto";
      button.style.cursor = "grabbing";
      button.style.boxShadow = "0 10px 28px #102a4355,0 0 0 3px #e7b64b88";
    });
    const finish = event => {
      if (!drag || event.pointerId !== drag.id) return;
      if (moved) {
        const rect = button.getBoundingClientRect();
        try { localStorage.setItem(key, JSON.stringify({ left: rect.left, top: rect.top })); } catch (_) {}
      }
      drag = null;
      button.style.cursor = "grab";
      button.style.boxShadow = "";
    };
    button.addEventListener("pointerup", finish);
    button.addEventListener("pointercancel", finish);
    button.addEventListener("click", event => {
      if (moved) {
        event.preventDefault();
        event.stopImmediatePropagation();
        moved = false;
      }
    }, true);
    window.addEventListener("resize", () => {
      const rect = button.getBoundingClientRect();
      const left = Math.max(0, Math.min(window.innerWidth - button.offsetWidth, rect.left));
      const top = Math.max(0, Math.min(window.innerHeight - button.offsetHeight, rect.top));
      button.style.left = left + "px";
      button.style.top = top + "px";
      button.style.right = "auto";
      button.style.bottom = "auto";
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", makeAdminSupportMovable, { once: true });
  else makeAdminSupportMovable();



  // Poll and display in-app lesson notifications with learner response controls.
  function addLessonNotifications() {
    if (document.getElementById("te-notification-widget")) return;
    const style=document.createElement("style");
    style.textContent=`
      #te-notification-widget{position:fixed;top:max(12px,env(safe-area-inset-top));right:14px;z-index:10050;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Arial,sans-serif;color:#17382f}
      #te-notification-toggle{position:relative;display:flex;align-items:center;gap:0;min-width:42px;min-height:42px;justify-content:center;border:1px solid #cfe3d6;border-radius:24px;background:linear-gradient(135deg,#fff,#f1faf4);color:#06452f;padding:7px;font-size:20px;font-weight:800;letter-spacing:.1px;box-shadow:0 5px 18px #123d3025,0 0 0 2px #fff;cursor:grab;backdrop-filter:blur(12px);touch-action:none;user-select:none;-webkit-user-select:none}
      #te-notification-toggle:before{content:none;width:0;height:0;border-radius:50%;background:#087b50;box-shadow:0 0 0 3px #087b501c}
      #te-notification-toggle:hover{border-color:#8fc9a6;box-shadow:0 8px 22px #123d3028}
      #te-notification-toggle:focus-visible,#te-notification-panel button:focus-visible{outline:3px solid #e7b64b;outline-offset:3px}
      #te-notification-count{display:none;min-width:19px;height:19px;padding:0 5px;border-radius:20px;background:#e04444;color:#fff;font-size:10px;font-weight:850;line-height:19px;text-align:center;box-shadow:0 0 0 2px #fff}
      #te-notification-count.visible{display:inline-block}
      #te-notification-panel{display:none;position:absolute;right:0;top:48px;width:min(390px,calc(100vw - 28px));max-height:min(70vh,580px);overflow:auto;background:#fff;border:1px solid #d7e8dd;border-radius:17px;box-shadow:0 18px 52px #102f2940;overscroll-behavior:contain;scrollbar-width:thin}
      #te-notification-panel.open{display:block;animation:teNoticeIn .18s ease-out}
      @keyframes teNoticeIn{from{opacity:0;transform:translateY(-5px)}to{opacity:1;transform:translateY(0)}}
      #te-notification-heading{position:sticky;top:0;z-index:2;padding:12px 14px;background:linear-gradient(110deg,#06452f,#087b50 72%,#176b78);color:#fff;font-size:12px;font-weight:850;letter-spacing:.15px;box-shadow:0 3px 12px #06452f20}
      #te-notification-list{padding:6px;background:linear-gradient(180deg,#f5faf7,#fff 120px)}
      .te-notice-item{position:relative;margin:5px 1px;padding:10px 12px;border:1px solid #e4eee7;border-radius:11px;background:#fff;font-size:12px;line-height:1.45;box-shadow:0 2px 7px #17382f08}
      .te-notice-item.unread{background:#effaf3;border-color:#b5dec4;box-shadow:inset 3px 0 #087b50,0 3px 9px #087b500d}
      .te-notice-item strong{display:block;margin-bottom:3px;color:#17382f;font-size:12px;font-weight:800}
      .te-notice-item:not(.unread) strong{font-weight:650}
      .te-notice-person{display:flex;align-items:center;gap:8px;margin-bottom:7px;color:#06452f;font-weight:750}
      .te-notice-avatar{width:32px;height:32px;flex:0 0 32px;border-radius:50%;object-fit:cover;border:2px solid #e7b64b;background:#e8f3ec}
      .te-notice-actions{display:flex;gap:7px;margin-top:9px}
      .te-notice-actions button{min-height:36px;border:0;border-radius:9px;padding:8px 12px;font-size:11px;font-weight:800;cursor:pointer;touch-action:manipulation}
      .te-notice-accept{background:linear-gradient(110deg,#087b50,#066744);color:#fff;box-shadow:0 3px 9px #087b5026}
      .te-notice-decline{background:#f2f5f3;color:#53645a;border:1px solid #e0e9e2!important}
      .te-notice-actions button:disabled{opacity:.55;cursor:wait}
      .te-notice-status{margin-top:7px;font-size:11px;color:#087b50;font-weight:750}
      #te-notification-empty{padding:23px 16px;text-align:center;color:#718078;font-size:12px}
      @media(max-width:480px){#te-notification-widget{top:max(8px,env(safe-area-inset-top));right:8px}#te-notification-toggle{min-height:36px;padding:6px;font-size:20px;gap:0;min-width:40px;min-height:40px}#te-notification-panel{top:43px;width:min(360px,calc(100vw - 16px));max-height:min(66vh,520px);border-radius:14px}.te-notice-item{padding:9px 10px;margin:4px 1px;font-size:11px}.te-notice-item strong{font-size:11px}.te-notice-actions button{flex:1;min-height:40px;padding:8px 7px}#te-notification-heading{padding:10px 12px;font-size:12px}}
      @media(prefers-reduced-motion:reduce){#te-notification-panel.open{animation:none}#te-notification-toggle,.te-notice-actions button{transition:none}}
    `;
    document.head.appendChild(style);
    const root=document.createElement("div");root.id="te-notification-widget";
    root.innerHTML='<button id="te-notification-toggle" type="button" aria-expanded="false" aria-label="Open notifications" title="Notifications">🔔<span id="te-notification-count" aria-live="polite"></span></button><section id="te-notification-panel" aria-label="Notifications"><div id="te-notification-heading">Your notifications</div><div id="te-notification-list"><div id="te-notification-empty">Loading notifications…</div></div></section>';
    document.body.appendChild(root);
    const toggle=root.querySelector("#te-notification-toggle"),panel=root.querySelector("#te-notification-panel"),list=root.querySelector("#te-notification-list"),badge=root.querySelector("#te-notification-count");
    // The bell can be dragged on touch or desktop; its position is saved on this device.
    const positionKey="te-notification-widget-position-v1";
    try{
      const saved=JSON.parse(localStorage.getItem(positionKey)||"null");
      if(saved&&Number.isFinite(saved.left)&&Number.isFinite(saved.top)){
        root.style.left=Math.max(0,Math.min(window.innerWidth-toggle.offsetWidth,saved.left))+"px";
        root.style.top=Math.max(0,Math.min(window.innerHeight-toggle.offsetHeight,saved.top))+"px";
        root.style.right="auto";
      }
    }catch(_){}
    let noticeDrag=null,noticeMoved=false;
    toggle.addEventListener("pointerdown",event=>{
      if(event.button!==undefined&&event.button!==0)return;
      const rect=root.getBoundingClientRect();
      noticeDrag={id:event.pointerId,x:event.clientX,y:event.clientY,left:rect.left,top:rect.top};
      noticeMoved=false;
      toggle.setPointerCapture(event.pointerId);
    });
    toggle.addEventListener("pointermove",event=>{
      if(!noticeDrag||event.pointerId!==noticeDrag.id)return;
      const dx=event.clientX-noticeDrag.x,dy=event.clientY-noticeDrag.y;
      if(Math.abs(dx)+Math.abs(dy)>6)noticeMoved=true;
      if(!noticeMoved)return;
      const left=Math.max(0,Math.min(window.innerWidth-toggle.offsetWidth,noticeDrag.left+dx));
      const top=Math.max(0,Math.min(window.innerHeight-toggle.offsetHeight,noticeDrag.top+dy));
      root.style.left=left+"px";root.style.top=top+"px";root.style.right="auto";
      toggle.style.cursor="grabbing";
    });
    const finishNoticeDrag=event=>{
      if(!noticeDrag||event.pointerId!==noticeDrag.id)return;
      if(noticeMoved){
        const rect=root.getBoundingClientRect();
        try{localStorage.setItem(positionKey,JSON.stringify({left:rect.left,top:rect.top}));}catch(_){}
      }
      noticeDrag=null;toggle.style.cursor="grab";
    };
    toggle.addEventListener("pointerup",finishNoticeDrag);
    toggle.addEventListener("pointercancel",finishNoticeDrag);
    toggle.addEventListener("click",event=>{
      if(noticeMoved){event.preventDefault();event.stopImmediatePropagation();noticeMoved=false;}
    },true);
    window.addEventListener("resize",()=>{
      const rect=root.getBoundingClientRect();
      const left=Math.max(0,Math.min(window.innerWidth-toggle.offsetWidth,rect.left));
      const top=Math.max(0,Math.min(window.innerHeight-toggle.offsetHeight,rect.top));
      root.style.left=left+"px";root.style.top=top+"px";root.style.right="auto";
    });
    const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
    const safePhoto=value=>{const v=String(value||"");return /^(https?:\/\/|\/)/i.test(v)?v:"";};
    let notifications=[];
    function render(){
      const unread=notifications.filter(n=>!n.is_read).length;
      badge.textContent=unread>99?"99+":String(unread);badge.classList.toggle("visible",unread>0);
      if(!notifications.length){list.innerHTML='<div id="te-notification-empty">You have no notifications yet.</div>';return;}
      list.innerHTML=notifications.map(n=>{
        const pending=n.notification_type==="lesson_schedule_request"&&n.session_status==="pending";
        const marketplaceSource=n.notification_type==="marketplace_tutor_invitation"?"registered":(n.notification_type==="learner_offer"?"real":"");
        const marketplacePending=!!marketplaceSource&&n.marketplace_request_status==="pending";
        const marketplaceAccepted=!!marketplaceSource&&n.marketplace_request_status==="accepted"&&n.classroom_request_id;
        const photo=safePhoto(n.teacher_photo);
        const person=pending?'<div class="te-notice-person">'+(photo?'<img class="te-notice-avatar" src="'+esc(photo)+'" alt="">':"")+'<span>'+esc(n.teacher_name||"Your teacher")+'</span></div>':"";
        const when=n.proposed_start_at?new Date(n.proposed_start_at).toLocaleString():new Date(n.created_at).toLocaleString();
        const actions=pending?'<div class="te-notice-actions"><button class="te-notice-accept" data-action="accept" data-session="'+esc(n.related_id)+'">Accept time</button><button class="te-notice-decline" data-action="decline" data-session="'+esc(n.related_id)+'">Decline</button></div>':(marketplacePending?'<div class="te-notice-actions"><button class="te-notice-accept" data-action="accept" data-source="'+marketplaceSource+'" data-request="'+esc(n.related_id)+'">Accept teaching request</button><button class="te-notice-decline" data-action="decline" data-source="'+marketplaceSource+'" data-request="'+esc(n.related_id)+'">Decline</button></div>':"");
        return '<article class="te-notice-item '+(!n.is_read?"unread":"")+'" data-notice="'+esc(n.id)+'">'+person+'<strong>'+esc(n.title)+'</strong><div>'+esc(n.message)+'</div>'+(pending?'<div><b>Proposed time:</b> '+esc(when)+'</div>':"")+(marketplaceAccepted?'<a class="te-notice-open" href="/classroom.html?requestId='+encodeURIComponent(n.classroom_request_id)+'">Open classroom</a>':"")+'<div class="te-notice-status" aria-live="polite"></div>'+actions+'</article>';
      }).join("");
    }
    async function load(){
      try{
        const response=await fetch("/api/notifications",{credentials:"same-origin",cache:"no-store",headers:{"Accept":"application/json"}});
        if(response.status===401){root.remove();style.remove();return;}
        if(!response.ok)return;
        const data=await response.json();notifications=Array.isArray(data.notifications)?data.notifications:[];
        render();
      }catch(_){}
    }
    toggle.addEventListener("click",()=>{const open=!panel.classList.contains("open");panel.classList.toggle("open",open);toggle.setAttribute("aria-expanded",String(open));if(open)load();});
    document.addEventListener("click",event=>{if(!root.contains(event.target)){panel.classList.remove("open");toggle.setAttribute("aria-expanded","false");}});
    list.addEventListener("click",async event=>{
      const actionButton=event.target.closest("button[data-action]"),article=event.target.closest("[data-notice]");
      if(actionButton){
        const sessionId=actionButton.dataset.session,action=actionButton.dataset.action,buttons=actionButton.parentElement.querySelectorAll("button"),status=article.querySelector(".te-notice-status");
        buttons.forEach(b=>b.disabled=true);
        try{
          if(actionButton.dataset.source){
            const response=await fetch("/api/learner/marketplace-requests/"+encodeURIComponent(actionButton.dataset.source)+"/"+encodeURIComponent(actionButton.dataset.request)+"/response",{method:"PATCH",credentials:"same-origin",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({action})});
            const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"Unable to respond to this teaching request.");
            status.textContent=data.message||"Your response has been saved.";
            await fetch("/api/notifications/"+encodeURIComponent(article.dataset.notice)+"/read",{method:"PATCH",credentials:"same-origin"});
            await load();
            return;
          }
          const response=await fetch("/api/learner/class-sessions/"+encodeURIComponent(sessionId),{method:"PATCH",credentials:"same-origin",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({action})});
          const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"Unable to respond to this class time.");
          status.textContent=data.message||(action==="accept"?"Class time accepted.":"Class time declined.");
          const notice=notifications.find(n=>String(n.related_id)===String(sessionId)&&n.notification_type==="lesson_schedule_request");
          if(notice){notice.is_read=true;notice.session_status=action==="accept"?"scheduled":"declined";}
          await fetch("/api/notifications/"+encodeURIComponent(article.dataset.notice)+"/read",{method:"PATCH",credentials:"same-origin"});
          await load();
        }catch(error){status.textContent=error.message;buttons.forEach(b=>b.disabled=false);}
        return;
      }
      if(article)fetch("/api/notifications/"+encodeURIComponent(article.dataset.notice)+"/read",{method:"PATCH",credentials:"same-origin"}).then(load).catch(()=>{});
    });
    load();window.setInterval(load,10000);
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",addLessonNotifications,{once:true});
  else addLessonNotifications();

})();
