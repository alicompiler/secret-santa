"use strict";

const $ = id => document.getElementById(id);
const login = $("login-form");
const register = $("register");
const reveal = $("reveal");
const configured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
const sessionKey = "secret-santa-auth";
const codeKey = `secret-santa:code:${SUPABASE_URL}`;
let client;
let example = false;
let people = [];
let exampleMatch;
let busy = false;

function normalizeCode(code) {
  return code.replace(/[ -]/g, "").toUpperCase();
}

function savedCode() {
  try {
    const code = localStorage.getItem(codeKey);
    return /^[0-9A-F]{20}$/.test(code) ? code : "";
  } catch {
    return "";
  }
}

function rememberCode(code) {
  try {
    if (code) localStorage.setItem(codeKey, normalizeCode(code));
    else localStorage.removeItem(codeKey);
    return true;
  } catch {
    return false;
  }
}

function fillSavedCode() {
  const code = savedCode();
  reveal.elements.code.value = code;
  $("forget-code").hidden = !code;
  $("lookup-hint").textContent = code
    ? "عبّينا رمزك المحفوظ. اضغط الزر حتى تشوف منو طلعلك."
    : "اكتب الرمز الخاص اللي حصلت عليه من سجّلت حتى تشوف منو طلعلك.";
}

$("forget-code").onclick = () => {
  if (!rememberCode("")) {
    $("reveal-error").textContent = "ما گدرنا نمسح الرمز. امسح بيانات الموقع من إعدادات المتصفّح.";
    return;
  }
  hideMatch();
  reveal.elements.code.focus();
};

// Browser validation otherwise uses the device language.
const prompts = {
  password: "اكتب كلمة السر المشتركة.",
  name: "اكتب الاسم الكامل.",
  code: "اكتب رمزك الخاص اللي حصلت عليه بالتسجيل.",
  removeCode: "اكتب رمز التسجيل حتى تحذف اسمك.",
  office: "اختار المكتب."
};
for (const field of document.querySelectorAll("input")) {
  field.oninvalid = () => {
    field.setCustomValidity(prompts[field.name || field.id]);
  };
  field.oninput = () => {
    if (field.name === "office") {
      for (const radio of register.elements.office) radio.setCustomValidity("");
    } else {
      field.setCustomValidity("");
    }
  };
  field.form.addEventListener("reset", () => field.setCustomValidity(""));
}

function samplePeople() {
  return ["نور علي", "عمر سعد", "سارة حسن", "زيد أحمد", "هدى سامي", "علي كريم",
    "ريم عادل", "ياسر خالد", "مريم نبيل", "مصطفى طه", "لينا حيدر", "حسن أمير"]
    .map((name, id) => ({
      id: String(id), name, office: id % 2 ? "العرصات" : "اليرموك"
    }));
}

function officeGroups(roster) {
  const groups = new Map();
  for (const person of roster) {
    if (!groups.has(person.office)) groups.set(person.office, []);
    groups.get(person.office).push(person);
  }
  return groups;
}

function sampleDraw(roster) {
  let recipient;
  for (const ring of officeGroups(roster).values()) {
    if (ring.length < 2) throw new Error("office_too_small");
    for (let i = ring.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ring[i], ring[j]] = [ring[j], ring[i]];
    }
    const index = ring.indexOf(roster[0]);
    if (index !== -1) recipient = ring[(index + 1) % ring.length];
  }
  return recipient;
}

async function connect() {
  if (!configured) throw new Error("setup");
  if (client) return client;
  if (!window.supabase) {
    await new Promise((resolve, reject) => {
      const sdk = document.createElement("script");
      sdk.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
      sdk.onload = resolve;
      sdk.onerror = () => reject(new Error("network"));
      document.head.append(sdk);
    });
  }
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { storage: sessionStorage, storageKey: sessionKey, detectSessionInUrl: false }
  });
  client.auth.onAuthStateChange(event => {
    if (event === "SIGNED_OUT" && !example && !$("workshop").hidden) showLogin();
  });
  return client;
}

async function rpc(name, args) {
  const { data, error } = await client.rpc("santa_" + name, args);
  if (error) throw error;
  return data;
}

function message(error) {
  if (error.code === "23505") return "هالاسم مسجّل بنفس المكتب. إذا الاسم متشابه، ضيف اسم الجد.";
  if (error.code === "23514") return "تأكّد من الاسم والمكتب.";
  if (error.code === "invalid_credentials") return "كلمة السر مو صحيحة. جرّب مرّة ثانية.";
  if (error.code === "over_request_rate_limit") return "صارت محاولات هواية. انتظر شوية وجرّب مرّة ثانية.";
  if (error.code === "PGRST301") return "انتهت الجلسة. سجّل دخولك مرّة ثانية.";
  if (error.code === "PGRST202") return "القرعة تحتاج تحديث من المنظّم. بلّغه حتى يحدّث قاعدة البيانات، وبعدين حدّث الصفحة وجرّب مرّة ثانية.";
  switch (error.message) {
    case "setup": return "بعدنا ما ربطنا قاعدة البيانات. هسّه تگدر تجرّب القرعة.";
    case "invalid_code": return "هذا الرمز ما يطابق الاسم. تأكّد من رمزك الخاص.";
    case "office_too_small":
    case "too_few": return "نحتاج شخصين عالأقل بكل مكتب مشارك.";
    case "roster_changed": return "القائمة تغيّرت. راجع الأسماء قبل ما تسوّي القرعة.";
    case "draw_closed": return "أحد سبقك وسوّى القرعة.";
    case "shared_login_required": return "ادخل بكلمة السر المشتركة.";
    default: return "ما گدرنا نتّصل. تأكّد من الإنترنت وجرّب مرّة ثانية.";
  }
}

async function run(task, output = "work-error") {
  if (busy) return;
  busy = true;
  $("success").textContent = $("work-error").textContent = $(output).textContent = "";
  document.querySelector("main").setAttribute("aria-busy", "true");
  try {
    await task();
  } catch (error) {
    if (!example && ["roster_changed", "too_few", "office_too_small", "draw_closed"].includes(error.message)) {
      output = "work-error";
      try { render(await rpc("workshop")); } catch (refreshError) { error = refreshError; }
    }
    if (error.code === "PGRST301" || error.message === "shared_login_required") {
      showLogin();
      output = "login-error";
    }
    if (!$("login").hidden) output = "login-error";
    $(output).textContent = message(error);
    $(output).scrollIntoView({ block: "nearest" });
  } finally {
    busy = false;
    document.querySelector("main").removeAttribute("aria-busy");
  }
}

function togglePassword(visible) {
  $("password").type = visible ? "text" : "password";
  $("toggle-password").setAttribute("aria-label", visible ? "إخفاء كلمة السر" : "إظهار كلمة السر");
}

function hideMatch() {
  $("match").hidden = true;
  $("recipient").textContent = $("office").textContent = "";
  $("lookup").hidden = false;
  reveal.reset();
  $("reveal-error").textContent = "";
  $("forget-code").hidden = true;
  if (!example && !$("workshop").hidden && !$("complete").hidden) fillSavedCode();
}

function showLogin() {
  $("workshop").hidden = true;
  example = false;
  people = [];
  exampleMatch = null;
  register.reset();
  hideMatch();
  $("confirm").close();
  $("people").replaceChildren();
  $("ticket").close();
  $("ticket-code").textContent = "";
  $("login").hidden = false;
  $("login-error").textContent = "";
}

function participantRow(person) {
  const li = document.createElement("li");
  const name = document.createElement("bdi");
  name.textContent = person.name;
  const office = document.createElement("span");
  office.textContent = person.office;
  const remove = document.createElement("button");
  remove.textContent = "×";
  remove.setAttribute("aria-label", "حذف " + person.name);
  remove.onclick = () => confirmAction("remove", "نحذف الاسم؟", `تريد تحذف \u2068${person.name}\u2069 من القرعة؟`, "احذف", async code => {
    const state = example ? { people: people.filter(p => p.id !== person.id) }
      : await rpc("remove", { p_id: person.id, p_code: code });
    if (!example && savedCode() === normalizeCode(code)) rememberCode("");
    render(state);
  });
  li.append(name, office, remove);
  return li;
}

function showTicket(name, office, code, storageMessage) {
  $("ticket-name").textContent = name + " — " + office;
  $("ticket-storage").textContent = storageMessage;
  $("ticket-code").textContent = code.match(/.{1,4}/g).join("-");
  $("copy-status").textContent = "";
  $("ticket").showModal();
}

$("ticket").onclose = () => {
  $("ticket-code").textContent = $("ticket-name").textContent = "";
};
$("copy-code").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("ticket-code").textContent);
    $("copy-status").textContent = "نسخنا الرمز. احفظه بمكان آمن.";
  } catch {
    $("copy-status").textContent = "حدّد الرمز وانسخه بيدك.";
  }
};

function render(state) {
  people = state.drawn && !example ? [] : state.people;
  $("workshop").hidden = false;
  $("login").hidden = true;
  $("demo").hidden = !example;
  $("registration-hint").hidden = example;
  $("exit").textContent = example ? "اطلع من التجربة" : "تسجيل الخروج";
  $("refresh-list").hidden = example;
  $("open").hidden = !!state.drawn;
  $("complete").hidden = !state.drawn;
  $("register-error").textContent = "";
  if (!state.drawn) return renderRoster();
  $("people").replaceChildren();
  hideMatch();
  register.reset();
  $("again").hidden = !example;
  $("code-label").hidden = reveal.elements.code.disabled = example;
  if (example) $("lookup-hint").textContent = `بهاي التجربة إنت ${people[0].name} من مكتب ${people[0].office}. شوف منو طلعلك!`;
  window.scrollTo(0, 0);
}

function renderRoster() {
  $("people").replaceChildren(...people.map(participantRow));
  $("count").textContent = people.length.toLocaleString("ar-IQ");
  const groups = officeGroups(people);
  const singletonOffices = [];
  $("office-counts").replaceChildren(...Array.from(groups, ([office, members]) => {
    const badge = document.createElement("span");
    badge.textContent = office + " · " + members.length.toLocaleString("ar-IQ");
    if (members.length === 1) {
      singletonOffices.push(office);
      badge.className = "error";
    }
    return badge;
  }));
  $("draw").disabled = !people.length || singletonOffices.length > 0;
  if (singletonOffices.length) {
    $("hint").textContent = singletonOffices.length === 1
      ? `بمكتب ${singletonOffices[0]} أكو شخص واحد بس. ضيف شخص ثاني من نفس المكتب حتى نكدر نسوّي القرعة.`
      : "بكل مكتب أكو شخص واحد بس. نحتاج شخص ثاني بكل مكتب حتى نسوّي القرعة.";
  } else {
    $("hint").textContent = people.length
      ? "كل واحد ينطي هدية وياخذ هدية من نفس مكتبه، ومحد يطلع له اسمه."
      : "نحتاج شخصين عالأقل بكل مكتب مشارك.";
  }
}

function confirmAction(kind, title, description, action, task) {
  if (busy) return;
  $("confirm-title").textContent = title;
  $("confirm-text").textContent = description;
  $("confirm-action").textContent = action;
  const dialog = $("confirm");
  const form = dialog.querySelector("form");
  const isFinal = kind === "draw" && !example;
  $("draw-warning").hidden = !isFinal;
  dialog.setAttribute("aria-describedby", isFinal ? "draw-warning confirm-text" : "confirm-text");
  $("remove-label").hidden = form.elements.removeCode.disabled = kind !== "remove" || example;
  dialog.returnValue = "";
  dialog.onclose = () => {
    const code = form.elements.removeCode.value.trim();
    form.reset();
    dialog.onclose = null;
    if (dialog.returnValue === "yes") run(() => task(code));
  };
  dialog.showModal();
}

$("toggle-password").onclick = () => togglePassword($("password").type === "password");
login.onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const password = $("password").value;
    login.reset();
    togglePassword(false);
    const db = await connect();
    const { error } = await db.auth.signInWithPassword({ email: SHARED_EMAIL, password });
    if (error) throw error;
    render(await rpc("workshop"));
  }, "login-error");
};

$("try").onclick = () => run(() => {
  example = true;
  login.reset();
  togglePassword(false);
  render({ people: samplePeople() });
  window.scrollTo(0, 0);
});

$("exit").onclick = () => run(async () => {
  if (!example) {
    const { error } = await client.auth.signOut({ scope: "local" });
    if (error) throw error;
  }
  showLogin();
});

$("refresh-list").onclick = () => run(async () => render(await rpc("workshop")));

register.onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const fields = new FormData(register);
    const name = fields.get("name").trim().replace(/\s+/g, " ");
    const office = fields.get("office");
    if (example) {
      if (people.some(p => p.office === office && p.name.toLowerCase() === name.toLowerCase())) {
        throw { code: "23505" };
      }
      render({ people: [{ id: crypto.randomUUID(), name, office }, ...people] });
    } else {
      const { workshop, code } = await rpc("join", { p_name: name, p_office: office });
      const storageMessage = rememberCode(code)
        ? "حفظنا رمزك بهالمتصفّح. بعد القرعة راح ينعبي تلقائياً."
        : "المتصفّح ما سمح بحفظ الرمز. انسخه قبل ما تسدّ النافذة.";
      render(workshop);
      showTicket(name, office, code, storageMessage);
    }
    register.reset();
    $("success").textContent = `أضفنا \u2068${name}\u2069 للقرعة!`;
  }, "register-error");
};

$("draw").onclick = () => {
  const count = people.length.toLocaleString("ar-IQ");
  const explanation = example
    ? "هاي تجربة بس. بالقرعة الحقيقية القرار نهائي وما تگدر تعيدها."
    : "تأكّد من الأسماء والمكاتب قبل ما تكمّل. كل واحد يشوف بس منو طلعله برمزه الخاص.";
  confirmAction("draw", example ? "نجرّب القرعة؟" : "متأكّد تريد تسوّي القرعة؟",
    `عدد المشاركين ${count}. كل مكتب إله قرعته الخاصة. ${explanation}`,
    example ? "إي، نجرّب" : "إي، متأكّد", async () => {
      if (example) {
        exampleMatch = sampleDraw(people);
        render({ people, drawn: true });
      } else {
        render(await rpc("confirm_draw", { p_ids: people.map(p => p.id) }));
      }
    });
};

reveal.onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const code = reveal.elements.code.value.trim();
    const match = example ? exampleMatch : await rpc("my_match", { p_code: code });
    reveal.reset();
    if (!match) {
      if (!example && savedCode() === normalizeCode(code)) rememberCode("");
      if (!example) fillSavedCode();
      $("reveal-error").textContent = "ما لگينا هالرمز. تأكّد من رمزك الخاص وجرّب مرّة ثانية.";
      return;
    }
    if (!example) rememberCode(code);
    $("recipient").textContent = match.name;
    $("office").textContent = match.office;
    $("lookup").hidden = true;
    $("match").hidden = false;
    $("hide").focus({ preventScroll: true });
  }, "reveal-error");
};
$("hide").onclick = hideMatch;
$("again").onclick = () => {
  exampleMatch = null;
  hideMatch();
  render({ people });
  window.scrollTo(0, 0);
};

for (let i = 0; i < 58; i++) {
  const flake = document.createElement("i");
  const size = 2 + Math.random() * 5;
  flake.style.cssText = `width:${size}px;height:${size}px;left:${Math.random() * 105}%;opacity:${.25 + Math.random() * .65};animation-duration:${24 - size * 2}s;animation-delay:-${Math.random() * 25}s`;
  document.querySelector(".snowflakes").append(flake);
}

if (configured && sessionStorage.getItem(sessionKey)) {
  run(async () => {
    const db = await connect();
    const { data, error } = await db.auth.getSession();
    if (error) throw error;
    if (data.session) render(await rpc("workshop"));
  }, "login-error");
}
