const $=id=>document.getElementById(id);
let purpose="login",phone="",token=localStorage.getItem("unified_token")||"",me=null,paymentMethods=[];
const api=async(path,options={})=>{const headers={"Content-Type":"application/json",...(options.headers||{})};if(token)headers.Authorization="Bearer "+token;const r=await fetch("/platform"+path,{credentials:"same-origin",...options,headers});const data=await r.json().catch(()=>({error:"Server response বুঝতে সমস্যা হয়েছে"}));if(!r.ok)throw new Error(data.error||"Request failed");return data};
function message(id,s,ok=false){$(id).textContent=s;$(id).style.color=ok?"#75d8a7":"#f3c77a"}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function setAuthPurpose(next){purpose=next==="register"?"register":"login";document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x.dataset.purpose===purpose));$("name-wrap").classList.toggle("hidden",purpose!=="register");message("auth-message","");}
document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>setAuthPurpose(b.dataset.purpose)));
if(new URLSearchParams(location.search).get("mode")==="register")setAuthPurpose("register");
$("request-form").addEventListener("submit",async e=>{e.preventDefault();phone=$("phone").value.trim();try{await api("/api/auth/request-otp",{method:"POST",body:JSON.stringify({phone,purpose,name:$("name").value.trim()})});$("request-form").classList.add("hidden");$("verify-form").classList.remove("hidden");message("auth-message","OTP queue-তে যুক্ত হয়েছে। WhatsApp-এ কোড এলে লিখুন।",true)}catch(err){message("auth-message",err.message)}});
$("verify-form").addEventListener("submit",async e=>{e.preventDefault();try{const r=await api("/api/auth/verify-otp",{method:"POST",body:JSON.stringify({phone,purpose,name:$("name").value.trim(),code:$("otp").value.trim()})});token=r.token||"";if(token)localStorage.setItem("unified_token",token);await showDashboard()}catch(err){message("auth-message",err.message)}});
$("back").onclick=()=>{$("verify-form").classList.add("hidden");$("request-form").classList.remove("hidden");$("otp").value="";message("auth-message","")};
$("logout").onclick=async()=>{try{await api("/api/auth/logout",{method:"POST",body:"{}"})}catch(e){}token="";me=null;localStorage.removeItem("unified_token");$("dashboard-view").classList.add("hidden");$("service-view").classList.add("hidden");$("platform-nav").classList.add("hidden");$("auth-view").classList.remove("hidden");$("logout").classList.add("hidden");setAuthPurpose("login");history.replaceState(null,"",location.pathname)};
async function showDashboard(){try{const r=await api("/api/me");me=r.user;$("auth-view").classList.add("hidden");$("dashboard-view").classList.remove("hidden");$("platform-nav").classList.remove("hidden");$("logout").classList.remove("hidden");$("user-name").textContent=me.name;$("user-phone").textContent=me.phone;$("balance").textContent="৳"+me.balanceBdt.toFixed(2);await Promise.all([loadServices(),loadLedger(),loadPayments(),loadTopups()]);if(me.role==="admin")await loadAdmin();applyLocation()}catch(e){$("logout").click();message("auth-message",e.message)}}
async function loadServices(){const pair=await Promise.all([api("/api/services"),api("/api/services/health")]);const r=pair[0],health=Object.fromEntries(pair[1].services.map(x=>[x.code,x]));$("services").innerHTML=r.services.map(s=>{const h=health[s.code]||{};return '<article class="service"><div class="service-icon">'+(s.code==="make"?"M":s.code==="react-parser"?"R":"D")+'</div><h3>'+esc(s.name)+'</h3><p>'+esc(s.description)+'</p><div class="price">'+(s.enabled?"সক্রিয়":"সাময়িক বন্ধ")+' · ৳'+s.priceBdt.toFixed(2)+'</div><div class="service-status '+(h.reachable?"positive":"negative")+'">'+(h.reachable?"সার্ভার অনলাইন":"সার্ভার সংযোগ নেই")+'</div></article>'}).join("")}
async function loadLedger(){const r=await api("/api/wallet/ledger");$("ledger").innerHTML=r.transactions.length?r.transactions.map(t=>'<div class="ledger-row"><div>'+esc(t.reason)+'<small>'+new Date(t.created_at*1000).toLocaleString("bn-BD")+'</small></div><b class="'+(t.direction==="credit"?"positive":"negative")+'">'+(t.direction==="credit"?"+":"−")+'৳'+(t.amount_paisa/100).toFixed(2)+'</b></div>').join(""):'<div class="ledger-row muted">এখনো কোনো লেনদেন নেই</div>'}
async function loadPayments(){
 const r=await api("/api/payments/methods");paymentMethods=r.methods;
 if(!paymentMethods.length){$("payment-methods").textContent="এখন কোনো পেমেন্ট মাধ্যম চালু নেই";return}
 if(!paymentMethods.some(m=>m.code===$("topup-method").value))$("topup-method").value=paymentMethods[0].code;
 const selected=paymentMethods.find(m=>m.code===$("topup-method").value)||paymentMethods[0];
 $("payment-method-tabs").innerHTML=paymentMethods.map(m=>'<button type="button" class="payment-tab '+(m.code===selected.code?'active':'')+'" data-method="'+esc(m.code)+'">'+esc(m.label)+'</button>').join("");
 $("payment-method-tabs").querySelectorAll("[data-method]").forEach(b=>b.onclick=()=>{$("topup-method").value=b.dataset.method;renderPaymentMethod()});
 renderPaymentMethod();
}
function renderPaymentMethod(){
 const m=paymentMethods.find(x=>x.code===$("topup-method").value)||paymentMethods[0];if(!m)return;
 $("topup-method").value=m.code;
 $("payment-method-tabs").querySelectorAll("[data-method]").forEach(b=>b.classList.toggle("active",b.dataset.method===m.code));
 const hasQR=Boolean(m.qr_path)&&(m.code==="bkash_merchant"||m.code==="bkash_personal");
 $("payment-methods").innerHTML='<div class="payment-account"><span class="payment-badge">'+esc(m.label)+'</span><strong class="payment-number">'+esc(m.account_number)+'</strong><div class="payment-type">'+esc(m.account_type||"Personal")+'</div><button type="button" class="copy-number" id="copy-payment-number">নম্বর কপি করুন</button>'+(hasQR?'<div class="qr-frame"><div class="qr-brand">'+(m.code==="bkash_merchant"?'বিকাশ':'বিকাশ')+'</div><b>BANGLA QR</b><img src="'+esc(m.qr_path)+'?v='+encodeURIComponent(m.qr_path)+'" alt="'+esc(m.label)+' Original QR"><div class="qr-number">'+esc(m.account_number)+'</div></div><small class="qr-hint">QR স্ক্যান করে টাকা পাঠান</small>':'<div class="manual-payment-note"><b>ম্যানুয়াল পেমেন্ট</b><p>আপনার পেমেন্ট অ্যাপ থেকে নম্বরটি ব্যবহার করে Send Money করুন। এরপর Transaction ID লিখে জমা দিন।</p></div>')+'</div>';
 $("copy-payment-number").onclick=async()=>{try{await navigator.clipboard.writeText(m.account_number);message("topup-message","পেমেন্ট নম্বর কপি হয়েছে।",true)}catch(e){message("topup-message","নম্বর: "+m.account_number)}};
}

async function loadTopups(){const r=await api("/api/topups/mine");$("my-topups").innerHTML=r.topups.length?r.topups.map(t=>'<div class="ledger-row"><div>৳'+(t.amount_paisa/100).toFixed(2)+' · '+esc(t.method)+'<small>TrxID: '+esc(t.reference)+' · '+new Date(t.created_at*1000).toLocaleString("bn-BD")+'</small></div><b>'+esc(t.status)+'</b></div>').join(""):'<div class="ledger-row muted">কোনো Top-up Request নেই</div>'}
$("topup-form").addEventListener("submit",async e=>{e.preventDefault();try{await api("/api/topups",{method:"POST",body:JSON.stringify({method:$("topup-method").value,amountPaisa:Math.round(Number($("topup-amount").value)*100),reference:$("topup-reference").value.trim()})});$("topup-form").reset();message("topup-message","Request জমা হয়েছে। Admin যাচাইয়ের পর টাকা যোগ হবে।",true);await loadTopups()}catch(err){message("topup-message",err.message)}});
async function loadAdmin(){ $("admin-panel").classList.remove("hidden");const [u,t,s,r,p]=await Promise.all([api("/api/admin/users"),api("/api/admin/topups"),api("/api/services"),api("/api/admin/reports"),api("/api/admin/payments/methods")]);$("users-list").innerHTML='<b>মোট User: '+u.users.filter(x=>x.role==="user").length+'</b>'+u.users.map(x=>'<div class="user-row"><b>'+esc(x.name)+'</b> · '+esc(x.phone)+'<small>'+x.role+' · ৳'+x.balanceBdt.toFixed(2)+' · '+x.status+'</small>'+(x.role==="user"?'<button data-user-history="'+x.id+'">Transaction History</button> <button data-user-status="'+x.id+'" data-status="'+(x.status==="active"?"suspended":"active")+'">'+(x.status==="active"?"Suspend":"Activate")+'</button> <button data-user-remove="'+x.id+'">Remove</button><div id="history-'+x.id+'"></div>':'')+'</div>').join("");$("users-list").querySelectorAll("[data-user-history]").forEach(b=>b.onclick=async()=>{const id=b.dataset.userHistory,box=$("history-"+id);if(box.dataset.loaded){box.innerHTML="";box.dataset.loaded="";return}const h=await api("/api/admin/users/"+id+"/ledger");box.innerHTML=h.transactions.map(t=>'<small>'+esc(t.reason)+' · '+(t.direction==="credit"?"+":"−")+'৳'+(t.amount_paisa/100).toFixed(2)+' · '+new Date(t.created_at*1000).toLocaleString("bn-BD")+'</small>').join("")||"লেনদেন নেই";box.dataset.loaded="1"});$("users-list").querySelectorAll("[data-user-status]").forEach(b=>b.onclick=async()=>{await api("/api/admin/users/status",{method:"POST",body:JSON.stringify({userId:Number(b.dataset.userStatus),status:b.dataset.status})});await loadAdmin()});$("users-list").querySelectorAll("[data-user-remove]").forEach(b=>b.onclick=async()=>{if(confirm("এই User-কে Remove/Suspend করবেন?")){await api("/api/admin/users/"+b.dataset.userRemove,{method:"DELETE"});await loadAdmin()}});const pending=t.topups.filter(x=>x.status==="pending");$("topups-admin").innerHTML=pending.length?pending.map(x=>'<div class="user-row"><b>'+esc(x.name)+' · '+esc(x.phone)+'</b><small>৳'+(x.amount_paisa/100).toFixed(2)+' · '+esc(x.method)+' · TrxID: '+esc(x.reference)+'</small><button data-topup="'+esc(x.id)+'" data-decision="approve">Approve</button> <button data-topup="'+esc(x.id)+'" data-decision="reject">Reject</button></div>').join(""):'কোনো Pending Request নেই';$("topups-admin").querySelectorAll("[data-topup]").forEach(b=>b.onclick=async()=>{if(confirm("Top-up "+b.dataset.decision+" করবেন?")){await api("/api/admin/topups/review",{method:"POST",body:JSON.stringify({id:b.dataset.topup,decision:b.dataset.decision})});await loadAdmin();await showDashboard()}});$("payment-admin").innerHTML=p.methods.map(m=>'<div class="service-price-row" style="grid-template-columns:1fr 1fr 90px"><div>'+esc(m.label)+'<small>'+esc(m.qr_path||"QR নেই")+'</small>'+(m.code==="bkash_merchant"||m.code==="bkash_personal"?'<input type="file" accept="image/png,image/jpeg,image/webp" data-qrfile="'+esc(m.code)+'"><small>Original bKash QR · Permanent Save</small>':'<small>Manual payment · QR upload নয়</small>')+'</div><input data-pnum="'+esc(m.code)+'" value="'+esc(m.account_number)+'"><label><input type="checkbox" data-penable="'+esc(m.code)+'" '+(m.enabled?"checked":"")+'> Enabled</label><button data-psave="'+esc(m.code)+'">Save</button>'+(m.code==="bkash_merchant"||m.code==="bkash_personal"?'<button data-qrsave="'+esc(m.code)+'">Upload QR</button>':'')+'</div>').join("");$("payment-admin").querySelectorAll("[data-psave]").forEach(b=>b.onclick=async()=>{const code=b.dataset.psave;await api("/api/admin/payments/method",{method:"POST",body:JSON.stringify({code,accountNumber:$("payment-admin").querySelector('[data-pnum="'+code+'"]').value,accountType:p.methods.find(x=>x.code===code)?.account_type||"",qrPath:mPath(code),enabled:$("payment-admin").querySelector('[data-penable="'+code+'"]').checked})});await loadAdmin();await loadPayments()});$("payment-admin").querySelectorAll("[data-qrsave]").forEach(b=>b.onclick=async()=>{const code=b.dataset.qrsave,file=$("payment-admin").querySelector('[data-qrfile="'+code+'"]').files[0];if(!file){alert("Original QR image নির্বাচন করুন");return}const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file)});await api("/api/admin/payments/qr",{method:"POST",body:JSON.stringify({code,dataUrl})});await loadAdmin();await loadPayments()});function mPath(code){return p.methods.find(x=>x.code===code)?.qr_path||""} $("service-admin").innerHTML=s.services.map(x=>'<div class="service-price-row"><span>'+esc(x.name)+'</span><input type="number" min="0" step="0.01" data-price="'+x.code+'" value="'+(x.priceBdt).toFixed(2)+'"><button data-save="'+x.code+'">Save</button></div>').join("");$("service-admin").querySelectorAll("button[data-save]").forEach(b=>b.onclick=async()=>{const code=b.dataset.save,input=$("service-admin").querySelector('[data-price="'+code+'"]');await api("/api/admin/services/"+code,{method:"PATCH",body:JSON.stringify({pricePaisa:Math.round(Number(input.value)*100),enabled:true})});await loadServices()});$("usage-report").innerHTML='<b>মোট User: '+r.users.users+' · Active: '+r.users.active+'</b><br><b>মোট সফল ব্যবহার: '+r.totalUsage.uses+'</b> · মোট চার্জ: ৳'+(r.totalUsage.amount_paisa/100).toFixed(2)+r.usage.map(x=>'<div class="user-row">'+esc(x.name)+' · '+esc(x.phone)+'<small>'+esc(x.service_code)+' · '+x.uses+' বার · ৳'+(x.amount_paisa/100).toFixed(2)+'</small></div>').join("")}
$("credit-form").addEventListener("submit",async e=>{e.preventDefault();try{await api("/api/admin/wallet/credit",{method:"POST",body:JSON.stringify({phone:$("credit-phone").value,amountPaisa:Math.round(Number($("credit-amount").value)*100)})});$("credit-form").reset();await showDashboard()}catch(err){alert(err.message)}});
if(token)showDashboard();else (async()=>{try{const r=await api("/api/me");me=r.user;await showDashboard()}catch(e){/* No valid remembered session: show Login/Register. */}})();

const PLATFORM_SERVICES = {
  make: { title: "Make Server", description: "BDRIS PDF ও Make সার্ভিস", path: "/platform/services/make/", price: 4 },
  "react-parser": { title: "React Parser V59", description: "BDRIS React Parser ও Form Processing", path: "/platform/services/react-parser/", price: 5 },
  "data-store": { title: "Data Store", description: "কেন্দ্রীয় ডাটা ও Dashboard সংযোগ", path: "", price: 0 }
};

async function loadServices() {
  const r = await api("/api/services");
  const stored = Object.fromEntries(r.services.map(s => [s.code, s]));
  $("services").innerHTML = Object.entries(PLATFORM_SERVICES).map(([code, item]) => {
    const enabled = code !== "data-store" && Boolean(stored[code]?.enabled);
    const icon = code === "make" ? "M" : code === "react-parser" ? "R" : "D";
    const label = code === "data-store" ? "আলাদা Login থাকার কারণে আপাতত ব্যবহার বন্ধ থাকবে।" : (enabled ? "সম্পূর্ণ সার্ভিস খুলুন" : "সাময়িক বন্ধ");
    const action = enabled
      ? '<button type="button" class="service service-clickable" data-service="' + code + '"><span class="service-icon">' + icon + '</span><h3>' + esc(item.title) + '</h3><p>' + esc(item.description) + '</p><div class="price">প্রতি সফল কাজের চার্জ · ৳' + item.price + '</div><div class="service-status positive">' + label + ' →</div></button>'
      : '<article class="service service-disabled"><span class="service-icon">' + icon + '</span><h3>' + esc(item.title) + '</h3><p>' + esc(item.description) + '</p><div class="service-status negative">' + label + '</div></article>';
    return action;
  }).join("");
  $("services").querySelectorAll("[data-service]").forEach(button => {
    button.addEventListener("click", () => openService(button.dataset.service, true));
  });
}

function setActiveNavigation(view) {
  document.querySelectorAll("[data-platform-view]").forEach(button => {
    button.classList.toggle("active", button.dataset.platformView === view);
  });
}

function openHome(push = true) {
  $("service-view").classList.add("hidden");
  $("dashboard-home").classList.remove("hidden");
  setActiveNavigation("home");
  if (push) history.pushState({ view: "home" }, "", location.pathname);
}

function openWallet(push = true) {
  $("service-view").classList.add("hidden");
  $("dashboard-home").classList.remove("hidden");
  setActiveNavigation("wallet");
  if (push) history.pushState({ view: "wallet" }, "", location.pathname + "#wallet");
  $("wallet-section").scrollIntoView({ behavior: "smooth", block: "start" });
}

function openService(code, push = true) {
  const item = PLATFORM_SERVICES[code];
  if (!item || !item.path || code === "data-store") return;
  $("dashboard-home").classList.add("hidden");
  $("service-view").classList.remove("hidden");
  $("service-title").textContent = item.title;
  setActiveNavigation(code);
  const localGateway = ["127.0.0.1", "localhost"].includes(location.hostname)
    ? location.protocol + "//" + location.hostname + ":3401"
    : "";
  const target = localGateway + item.path;
  const frame = $("service-frame");
  if (frame.getAttribute("src") !== target) {
    if (frame.getAttribute("src")) {
      try { frame.contentWindow.location.replace(target); }
      catch (error) { frame.src = target; }
    } else frame.src = target;
  }
  if (push) history.pushState({ view: code }, "", location.pathname + "#service=" + code);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function applyLocation() {
  const hash = location.hash.replace(/^#/, "");
  if (hash === "wallet") return openWallet(false);
  const match = hash.match(/^service=(make|react-parser)$/);
  if (match) return openService(match[1], false);
  return openHome(false);
}

document.querySelectorAll("[data-platform-view]").forEach(button => {
  button.addEventListener("click", () => {
    const view = button.dataset.platformView;
    if (view === "home") openHome(true);
    else if (view === "wallet") openWallet(true);
    else openService(view, true);
  });
});
$("service-back").addEventListener("click", () => openHome(true));
$("service-reload").addEventListener("click", () => {
  const frame = $("service-frame");
  if (frame.src) frame.src = frame.src;
});
window.addEventListener("popstate", applyLocation);
window.addEventListener("hashchange", applyLocation);
