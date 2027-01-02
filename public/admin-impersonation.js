(async function(){
  try{
    const r=await fetch("/api/me",{credentials:"same-origin",cache:"no-store"});
    if(!r.ok)return;
    const data=await r.json();
    if(!data.user||!data.user.admin_viewing)return;
    const bar=document.createElement("aside");
    bar.setAttribute("role","status");
    bar.style.cssText="position:fixed;top:0;left:0;right:0;z-index:2147483000;background:#7a2c12;color:#fff;padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:10px;box-shadow:0 3px 12px #0003;font:600 12px Arial,sans-serif";
    const label=document.createElement("span");
    label.textContent="ADMIN SUPPORT VIEW · You are viewing a "+(String(data.user.role||"account").toLowerCase()==="tutor"?"tuitor":"learner")+" account. Admin controls are paused.";
    const button=document.createElement("button");
    button.type="button";button.textContent="Return to Admin";
    button.style.cssText="background:#fff;color:#06452f;border:0;border-radius:8px;padding:9px 12px;font-weight:800;white-space:nowrap";
    button.addEventListener("click",async()=>{
      button.disabled=true;button.textContent="Returning…";
      try{const response=await fetch("/api/admin/stop-impersonation",{method:"POST",credentials:"same-origin",headers:{"Accept":"application/json","Content-Type":"application/json"},body:"{}"});const result=await response.json();if(!response.ok)throw new Error(result.error||"Unable to return to admin.");location.href=result.redirectTo||"/admin.html";}
      catch(error){button.disabled=false;button.textContent="Return to Admin";alert(error.message);}
    });
    bar.append(label,button);
    document.body.prepend(bar);
    document.body.style.paddingTop="58px";
  }catch(error){console.warn("Admin support-view banner:",error);}
})();