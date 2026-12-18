// Contacts web app: Firebase Realtime Database se live juda hua.
// Laptop par chal raha sync agent isi data ko Excel ke saath barabar rakhta hai.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getDatabase, ref, onValue, set, update, remove, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-database.js";
import { firebaseConfig } from "./config.js";

const $ = (id) => document.getElementById(id);
const NUMBER_RE = /^[0-9+() -]{0,25}$/;
const ONLINE_MS = 150000; // laptop ki aakhri heartbeat itne time ke andar ho to "online"

let auth = null;
let db = null;
let rows = [];
let byId = new Map();
let prevKeys = null;
let editing = null; // { id, original: {name, number, country} }
let agentInfo = null;
let serverOffset = 0;
let webOnline = true;
let unsubs = [];
let offlineTimer = null;

// ---------------- helpers ----------------
function toast(msg, isErr = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = "show" + (isErr ? " err" : "");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.className = ""; }, 3500);
}

function newId() {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return "c" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() + serverOffset - ms) / 1000));
  if (s < 45) return "abhi";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min pehle`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ghante pehle`;
  return `${Math.round(h / 24)} din pehle`;
}

function cleanForm() {
  const rec = {
    name: $("name").value.trim(),
    number: $("number").value.trim(),
    country: $("country").value.trim(),
  };
  if (!rec.name) return [null, "Name zaroori hai"];
  if (rec.name.length > 100) return [null, "Name 100 characters tak"];
  if (!NUMBER_RE.test(rec.number)) return [null, "Number mein sirf digits, +, -, space aur ( ) (max 25)"];
  if (rec.country.length > 60) return [null, "Country 60 characters tak"];
  return [rec, null];
}

function dbErrorText(err) {
  const code = String((err && (err.code || err.message)) || "");
  if (code.toUpperCase().includes("PERMISSION")) return "Permission nahi hai (allowedUsers check karo)";
  return code || "Kuch galat hua";
}

// ---------------- start ----------------
if (!firebaseConfig.apiKey || firebaseConfig.apiKey.includes("PASTE")) {
  $("setupMsg").hidden = false;
} else {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getDatabase(app);
  onAuthStateChanged(auth, (user) => {
    unsubs.forEach((u) => u());
    unsubs = [];
    if (user) showApp(user);
    else showLogin();
  });
  setInterval(() => { drawLaptop(); drawTable(); }, 30000);
}

// ---------------- login ----------------
const LOGIN_ERRORS = {
  "auth/invalid-credential": "Email ya password galat hai",
  "auth/invalid-login-credentials": "Email ya password galat hai",
  "auth/wrong-password": "Password galat hai",
  "auth/user-not-found": "Ye email registered nahi hai",
  "auth/invalid-email": "Email sahi format mein likho",
  "auth/too-many-requests": "Bahut galat koshishen, thodi der baad try karo",
  "auth/network-request-failed": "Internet nahi hai",
  "auth/user-disabled": "Ye account band hai",
};

function showLogin() {
  $("loginView").hidden = false;
  $("appView").hidden = true;
  $("hright").hidden = true;
  $("password").value = "";
}

$("loginForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!auth) return;
  const btn = $("loginBtn");
  btn.disabled = true;
  $("loginErr").textContent = "";
  try {
    await signInWithEmailAndPassword(auth, $("email").value.trim(), $("password").value);
  } catch (err) {
    $("loginErr").textContent = LOGIN_ERRORS[err.code] || `Login nahi hua (${err.code || err.message})`;
  } finally {
    btn.disabled = false;
  }
});

$("resetBtn").addEventListener("click", async () => {
  if (!auth) return;
  const email = $("email").value.trim();
  if (!email) { $("loginErr").textContent = "Pehle upar apna email likho"; return; }
  try {
    await sendPasswordResetEmail(auth, email);
    $("loginErr").textContent = "";
    toast("Password reset ka link email par bhej diya");
  } catch (err) {
    $("loginErr").textContent = LOGIN_ERRORS[err.code] || `Nahi bheja ja saka (${err.code || err.message})`;
  }
});

$("logoutBtn").addEventListener("click", () => { if (auth) signOut(auth); });

// ---------------- app ----------------
function showApp(user) {
  $("loginView").hidden = true;
  $("appView").hidden = false;
  $("hright").hidden = false;
  $("userEmail").textContent = user.email || "";
  $("denied").hidden = true;
  prevKeys = null;
  resetForm();

  unsubs.push(onValue(ref(db, "contacts"), (snap) => {
    $("denied").hidden = true;
    const val = snap.val() || {};
    const list = Object.entries(val)
      .filter(([, v]) => v && typeof v === "object")
      .map(([id, v]) => ({
        id,
        name: String(v.name ?? ""),
        number: String(v.number ?? ""),
        country: String(v.country ?? ""),
        updatedAt: Number(v.updatedAt) || 0,
        updatedBy: String(v.updatedBy ?? ""),
      }));
    list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    render(list);
  }, () => {
    $("denied").hidden = false;
    $("denied").textContent = "Is account ko data dekhne ki permission nahi hai. Firebase > Realtime Database > " +
      `Data > allowedUsers mein ye UID add karo: ${user.uid}`;
    render([]);
  }));

  unsubs.push(onValue(ref(db, "agent"), (snap) => { agentInfo = snap.val(); drawLaptop(); }, () => {}));
  unsubs.push(onValue(ref(db, ".info/serverTimeOffset"), (snap) => { serverOffset = Number(snap.val()) || 0; }));
  unsubs.push(onValue(ref(db, ".info/connected"), (snap) => {
    webOnline = snap.val() === true;
    clearTimeout(offlineTimer);
    if (webOnline) $("netPill").hidden = true;
    else offlineTimer = setTimeout(() => { $("netPill").hidden = webOnline; }, 3000);
  }));
}

function drawLaptop() {
  const pill = $("laptopPill");
  const note = $("laptopNote");
  const last = agentInfo ? Number(agentInfo.lastSeen) : 0;
  const online = last && (Date.now() + serverOffset - last) < ONLINE_MS;
  if (online) {
    pill.className = "pill on";
    pill.textContent = agentInfo.excelOpen ? "Laptop online \u00b7 Excel khula" : "Laptop online";
    note.textContent = "Laptop online hai: yahan ka badlav kuch second mein Excel mein pahunch jayega.";
  } else {
    pill.className = "pill warn";
    pill.textContent = "Laptop offline";
    note.textContent = last
      ? `Laptop ${ago(last)} se offline hai. Yahan ke badlav cloud mein safe hain, laptop on hote hi Excel mein aa jayenge.`
      : "Laptop sync abhi tak chala nahi hai. Yahan ke badlav cloud mein safe rahenge.";
  }
  pill.title = (agentInfo && agentInfo.status) || "";
}

const keyOf = (r) => `${r.id}|${r.name}|${r.number}|${r.country}`;

function render(list) {
  const changed = new Set();
  if (prevKeys) for (const r of list) if (!prevKeys.has(keyOf(r))) changed.add(r.id);
  prevKeys = new Set(list.map(keyOf));
  rows = list;
  byId = new Map(list.map((r) => [r.id, r]));
  drawTable(changed);
}

function cell(text, cls) {
  const td = document.createElement("td");
  td.textContent = text;
  if (cls) td.className = cls;
  return td;
}

function drawTable(changed = new Set()) {
  const q = $("search").value.trim().toLowerCase();
  const list = q ? rows.filter((r) => `${r.name} ${r.number} ${r.country}`.toLowerCase().includes(q)) : rows;
  const tb = $("tbody");
  tb.textContent = "";
  $("count").textContent = rows.length;
  if (!list.length) {
    const tr = document.createElement("tr");
    const td = cell(rows.length ? "Search se koi match nahi mila." : "Abhi koi contact nahi hai. Upar se add karo ya Excel mein likho.", "empty");
    td.colSpan = 5;
    tr.appendChild(td);
    tb.appendChild(tr);
    return;
  }
  for (const r of list) {
    const tr = document.createElement("tr");
    if (editing && editing.id === r.id) tr.classList.add("editing");
    if (changed.has(r.id)) tr.classList.add("flash");
    const who = r.updatedBy === "laptop" ? "Excel" : r.updatedBy === "web" ? "Web" : r.updatedBy;
    tr.append(cell(r.name), cell(r.number), cell(r.country),
      cell(r.updatedAt ? `${who} \u00b7 ${ago(r.updatedAt)}` : who, "meta"));
    const act = document.createElement("td");
    act.className = "actions";
    const eb = document.createElement("button");
    eb.type = "button"; eb.className = "ghost"; eb.textContent = "Edit";
    eb.onclick = () => startEdit(r);
    const db_ = document.createElement("button");
    db_.type = "button"; db_.className = "danger"; db_.textContent = "Delete";
    db_.onclick = () => removeRow(r);
    act.append(eb, db_);
    tr.appendChild(act);
    tb.appendChild(tr);
  }
}

function startEdit(r) {
  editing = { id: r.id, original: { name: r.name, number: r.number, country: r.country } };
  $("name").value = r.name;
  $("number").value = r.number;
  $("country").value = r.country;
  $("saveBtn").textContent = "Update";
  $("cancelBtn").hidden = false;
  $("name").focus();
  drawTable();
}

function resetForm() {
  editing = null;
  $("form").reset();
  $("saveBtn").textContent = "Add";
  $("cancelBtn").hidden = true;
  drawTable();
}

function savedMsg() {
  return webOnline ? "Save ho gaya, laptop online ho to Excel mein bhi pahunch jayega"
                   : "Save ho gaya; internet aate hi cloud mein jayega";
}

$("form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  if (!db) return;
  const [rec, error] = cleanForm();
  if (error) { toast(error, true); return; }
  const payload = { ...rec, updatedAt: serverTimestamp(), updatedBy: "web" };

  if (editing) {
    const now = byId.get(editing.id);
    if (!now) { toast("Ye contact delete ho chuka hai", true); resetForm(); return; }
    const o = editing.original;
    if (now.name !== o.name || now.number !== o.number || now.country !== o.country) {
      if (!confirm("Ye contact abhi kahin aur (Excel ya doosre device) se badla gaya hai. Phir bhi apna version save karein?")) return;
    }
    update(ref(db, `contacts/${editing.id}`), payload).catch((e) => toast(`Save nahi hua: ${dbErrorText(e)}`, true));
  } else {
    set(ref(db, `contacts/${newId()}`), payload).catch((e) => toast(`Save nahi hua: ${dbErrorText(e)}`, true));
  }
  toast(savedMsg());
  resetForm();
});

function removeRow(r) {
  if (!confirm(`"${r.name}" ko delete karein? Excel se bhi hat jayega.`)) return;
  remove(ref(db, `contacts/${r.id}`)).catch((e) => toast(`Delete nahi hua: ${dbErrorText(e)}`, true));
  if (editing && editing.id === r.id) resetForm();
  toast("Delete ho gaya");
}

$("cancelBtn").onclick = resetForm;
$("search").oninput = () => drawTable();
