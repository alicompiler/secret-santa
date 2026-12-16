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
let coordinator = false;
let registrationOpen = true;
let drawn = false;
let event = {};
let offices = [];
let people = [];
let exampleMatch;
let busy = false;

function normalizeCode(code) {
  return code.replace(/[ -]/g, "").toUpperCase();
}

// One browser can register several people, so each code keeps its owner's name.
function savedCodes() {
  try {
    const saved = localStorage.getItem(codeKey) || "[]";
    // Older versions stored a single bare code.
    const codes = /^[0-9A-F]{20}$/.test(saved) ? [{ code: saved }] : JSON.parse(saved);
    return Array.isArray(codes) ? codes.filter(entry => /^[0-9A-F]{20}$/.test(entry?.code)) : [];
  } catch {
    return [];
  }
}

function saveCodes(codes) {
  try {
    if (codes.length) localStorage.setItem(codeKey, JSON.stringify(codes));
    else localStorage.removeItem(codeKey);
    return true;
  } catch {
    return false;
  }
}

function rememberCode(code, { name, office }) {
  code = normalizeCode(code);
  // Newest first. Codes that stopped working are forgotten when someone tries them.
  return saveCodes([{ code, name, office }, ...savedCodes().filter(entry => entry.code !== code)]);
}

function forgetCode(code) {
  return saveCodes(savedCodes().filter(entry => entry.code !== normalizeCode(code)));
}

function fillSavedCode() {
  const codes = savedCodes();
  const { saved, code } = reveal.elements;
  saved.replaceChildren(...[
    { label: "اختار اسمك أو اكتب رمزك", code: "" },
    ...codes.map(({ name, office, code }) => ({ label: name ? `${name} — ${office}` : "رمز محفوظ", code }))
  ].map(({ label, code }) => {
    const option = document.createElement("option");
    option.textContent = label;
    option.value = code;
    return option;
  }));
  // With several people saved, never guess whose match to open.
  saved.value = code.value = codes.length === 1 ? codes[0].code : "";
  $("saved-label").hidden = !codes.length;
  $("forget-code").hidden = !saved.value;
  $("lookup-hint").textContent = codes.length > 1
    ? "أكو أكثر من رمز محفوظ بهالمتصفّح. اختار اسمك حتى تشوف منو طلعلك."
    : codes.length
      ? "عبّينا رمزك المحفوظ. اضغط الزر حتى تشوف منو طلعلك."
      : "اكتب الرمز الخاص اللي حصلت عليه من سجّلت حتى تشوف منو طلعلك.";
}

reveal.elements.saved.onchange = () => {
  const { saved, code } = reveal.elements;
  code.value = saved.value;
  code.setCustomValidity("");
  $("forget-code").hidden = !saved.value;
};
reveal.elements.code.addEventListener("input", () => {
  reveal.elements.saved.value = "";
  $("forget-code").hidden = true;
});

$("forget-code").onclick = () => {
  if (!forgetCode(reveal.elements.saved.value)) {
    $("reveal-error").textContent = "ما گدرنا نمسح الرمز. امسح بيانات الموقع من إعدادات المتصفّح.";
    return;
  }
  hideMatch();
  reveal.elements.code.focus();
};

// Browser validation otherwise uses the device language.
const prompts = {
  password: "اكتب كلمة السر.",
  name: "اكتب الاسم الكامل.",
  editName: "اكتب الاسم الكامل.",
  code: "اكتب رمزك الخاص اللي حصلت عليه بالتسجيل.",
  office: "اختار المكتب.",
  confirmWord: "اكتب كلمة: مسح",
  officeList: "اكتب مكتب واحد عالأقل."
};
function watchField(field) {
  field.oninvalid = () => {
    field.setCustomValidity(prompts[field.name || field.id] || "تأكّد من هالخانة.");
  };
  field.oninput = () => {
    const group = field.type === "radio" ? field.form.querySelectorAll(`[name="${field.name}"]`) : [field];
    for (const item of group) item.setCustomValidity("");
  };
  field.form.addEventListener("reset", () => field.setCustomValidity(""));
}
document.querySelectorAll("input, textarea").forEach(watchField);

function renderOffices(list) {
  if (list.join("\n") === offices.join("\n")) return;
  offices = list;
  for (const name of ["office", "editOffice"]) {
    $(name + "-options").replaceChildren(...list.map(office => {
      const label = document.createElement("label");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = name;
      radio.value = office;
      radio.required = true;
      // With one office there is nothing to choose.
      radio.defaultChecked = list.length === 1;
      const text = document.createElement("span");
      text.textContent = office;
      label.append(radio, text);
      return label;
    }));
    $(name + "-options").querySelectorAll("input").forEach(watchField);
  }
}

function samplePeople() {
  return ["نور علي", "عمر سعد", "سارة حسن", "زيد أحمد", "هدى سامي", "علي كريم",
    "ريم عادل", "ياسر خالد", "مريم نبيل", "مصطفى طه", "لينا حيدر", "حسن أمير"]
    .map((name, id) => ({
      id: String(id), name, office: id % 2 ? "العرصات" : "اليرموك",
      wish: ["قهوة وكتب", "نباتات صغيرة", "أي شي حلو!"][id % 3]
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
      // Update the version and its hash together.
      sdk.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js";
      sdk.integrity = "sha384-FwcSWLQVADltHPNUvAcFYVAWQOxfo21+ooyn1d4/w2k41CctUzs4Fn9o3nO11RE7";
      sdk.crossOrigin = "anonymous";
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
  if (error.code === "23505") return "هالاسم مسجّل بنفس المكتب. إذا الاسم متشابه، ضيف اسم الجد. وإذا ضاع رمزك، خلّي المنظّم يحذف اسمك وسجّل من جديد.";
  if (error.code === "23514" && error.message !== "invalid_offices") return "تأكّد من الاسم والمكتب.";
  if (error.code === "invalid_credentials") return "كلمة السر مو صحيحة. جرّب مرّة ثانية.";
  if (error.code === "over_request_rate_limit") return "صارت محاولات هواية. انتظر شوية وجرّب مرّة ثانية.";
  if (error.code === "PGRST301") return "انتهت الجلسة. سجّل دخولك مرّة ثانية.";
  if (error.code === "PGRST202") return "القرعة تحتاج تحديث من المنظّم. بلّغه حتى يحدّث قاعدة البيانات، وبعدين حدّث الصفحة وجرّب مرّة ثانية.";
  switch (error.message) {
    case "setup": return "بعدنا ما ربطنا قاعدة البيانات. هسّه تگدر تجرّب القرعة.";
    case "office_too_small":
    case "too_few": return "نحتاج شخصين عالأقل بكل مكتب مشارك.";
    case "roster_changed": return "القائمة تغيّرت. راجع الأسماء وجرّب مرّة ثانية.";
    case "draw_closed": return "أحد سبقك وسوّى القرعة.";
    case "coordinator_required": return "هذا الشي بس للمنظّم.";
    case "registration_closed": return "التسجيل مسدود. احچي ويه المنظّم.";
    case "not_verified": return "أكو أسماء بعدك ما تأكّدت منها. أشّر عليها أو احذفها قبل القرعة.";
    case "pair_left": return "ما يصير نحذفه، لأن بمكتبه شخصين بس. الغي القرعة وعدّل القائمة.";
    case "office_in_use": return "ما تگدر تشيل مكتب بيه ناس مسجّلين.";
    case "invalid_offices": return "اكتب من مكتب واحد إلى ١٢ مكتب، وكل اسم ٢٤ حرف أو أقل.";
    case "not_drawn": return "القرعة انلغت أو بعدها ما صارت. رمزك يبقى نفسه.";
    case "shared_login_required": return "ادخل بكلمة السر المشتركة.";
    default: return "ما گدرنا نتّصل. تأكّد من الإنترنت وجرّب مرّة ثانية.";
  }
}

async function run(task, output = "work-error") {
  if (busy) return;
  busy = true;
  $("tools-status").textContent = $("results-status").textContent = "";
  $("success").textContent = $("work-error").textContent = $(output).textContent = "";
  document.querySelector("main").setAttribute("aria-busy", "true");
  try {
    await task();
  } catch (error) {
    if (!example && ["roster_changed", "too_few", "office_too_small", "draw_closed",
      "registration_closed", "not_drawn", "not_verified"].includes(error.message)) {
      output = "work-error";
      $("manage").close();
      $("settings").close();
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
  for (const id of ["giver", "recipient", "office", "wish"]) $(id).textContent = "";
  $("wish-box").hidden = true;
  $("lookup").hidden = false;
  reveal.reset();
  $("reveal-error").textContent = "";
  $("forget-code").hidden = $("saved-label").hidden = true;
  if (!example && !$("workshop").hidden && !$("complete").hidden) fillSavedCode();
}

function showLogin() {
  $("workshop").hidden = true;
  example = coordinator = false;
  people = [];
  exampleMatch = null;
  register.reset();
  hideMatch();
  $("confirm").close();
  $("manage").close();
  $("settings").close();
  $("open-settings").hidden = $("event").hidden = true;
  $("people").replaceChildren();
  $("results-list").replaceChildren();
  $("ticket").close();
  $("ticket-code").textContent = "";
  $("login").hidden = false;
  $("login-error").textContent = "";
}

// The example shows the simple screen, without the coordinator's tools.
const DEFAULT_OFFICES = ["اليرموك", "العرصات"];
const managing = () => coordinator && !example;

function participantRow(person) {
  const li = document.createElement("li");
  const name = document.createElement("bdi");
  name.textContent = person.name;
  const office = document.createElement("span");
  office.textContent = person.office;
  const action = document.createElement("button");
  if (managing()) {
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = person.checked;
    check.dataset.id = person.id;
    check.setAttribute("aria-label", "تأكّدت من " + person.name);
    check.onchange = () => {
      const checked = check.checked;
      check.checked = person.checked;
      run(async () => {
        render(await rpc("check", { p_id: person.id, p_checked: checked }));
        $("people").querySelector(`[data-id="${person.id}"]`)?.focus({ preventScroll: true });
      });
    };
    action.textContent = "تعديل";
    action.className = "text";
    action.setAttribute("aria-label", "تعديل " + person.name);
    action.onclick = () => openManage(person);
    li.append(check, name, office, action);
    return li;
  }
  li.append(name, office);
  if (!example) return li;
  action.textContent = "×";
  action.setAttribute("aria-label", "حذف " + person.name);
  action.onclick = () => confirmRemove(person);
  li.append(action);
  return li;
}

// The same name can exist in two offices.
const personLabel = person => `${person.name} — ${person.office}`;

function resultRow(person) {
  const li = document.createElement("li");
  const name = document.createElement("bdi");
  name.textContent = personLabel(person);
  const seen = document.createElement("span");
  seen.textContent = person.seen ? "شاف النتيجة" : "بعده ما شاف";
  if (person.seen) seen.className = "seen";
  const options = document.createElement("button");
  options.textContent = "خيارات";
  options.className = "text";
  options.setAttribute("aria-label", "خيارات " + personLabel(person));
  options.onclick = () => openManage(person);
  li.append(name, seen, options);
  return li;
}

function confirmNewCode(person) {
  confirmAction("code", "نسوّي رمز جديد؟",
    `الرمز القديم مال \u2068${personLabel(person)}\u2069 راح يبطل. دز الرمز الجديد إله بس، لأن اللي عنده الرمز يگدر يشوف النتيجة.`,
    "سوّي رمز", async () => {
      const { workshop, code } = await rpc("new_code", { p_id: person.id });
      render(workshop);
      showTicket(person.name, person.office, code, "هذا الرمز ما ينحفظ هنا. انسخه ودزّه لصاحبه بس.");
    });
}

// Keeps the dialog and everything typed until the save succeeds.
function saveInDialog(id, save) {
  $(id + "-form").onsubmit = event => {
    if (event.submitter && event.submitter.value !== "save") return;
    event.preventDefault();
    run(async () => {
      render(await save());
      $(id).close("saved");
    }, id + "-error");
  };
}

function openManage(person) {
  if (busy) return;
  const dialog = $("manage");
  const fields = $("manage-form").elements;
  fields.editName.value = person.name;
  for (const field of fields) field.setCustomValidity("");
  $("manage-error").textContent = "";
  fields.editWish.value = person.wish || "";
  for (const radio of $("editOffice-options").querySelectorAll("input")) radio.checked = radio.value === person.office;
  // Names and offices are fixed once the draw is done.
  $("manage-title").textContent = drawn ? personLabel(person) : "تعديل مشارك";
  $("manage-fields").hidden = drawn;
  dialog.returnValue = "";
  saveInDialog("manage", () => rpc("edit", {
    p_id: person.id,
    p_name: fields.editName.value.trim().replace(/\s+/g, " "),
    p_office: new FormData($("manage-form")).get("editOffice"),
    p_wish: fields.editWish.value.trim()
  }));
  dialog.onclose = () => {
    dialog.onclose = null;
    if (dialog.returnValue === "code") confirmNewCode(person);
    else if (dialog.returnValue === "remove") confirmRemove(person);
  };
  dialog.showModal();
}

async function copyText(text, status) {
  try {
    await navigator.clipboard.writeText(text);
    $(status).textContent = "انتسخت. الصقها بگروب الشغل.";
  } catch {
    $(status).textContent = "المتصفّح ما سمح بالنسخ.";
  }
}

function listByOffice(roster) {
  return Array.from(officeGroups(roster), ([office, members]) =>
    `${office} (${members.length.toLocaleString("ar-IQ")})\n` + members.map(p => "- " + p.name).join("\n")
  ).join("\n\n");
}

function eventText() {
  const { date, budget, note } = event;
  return [
    date && "موعد تبادل الهدايا: " + new Date(date + "T00:00").toLocaleDateString("ar-IQ",
      { weekday: "long", day: "numeric", month: "long", year: "numeric" }),
    budget && "الميزانية: " + budget,
    note
  ].filter(Boolean).join("\n");
}

$("open-settings").onclick = () => {
  if (busy) return;
  const dialog = $("settings");
  const fields = $("settings-form").elements;
  fields.eventDate.value = event.date || "";
  fields.budget.value = event.budget || "";
  fields.note.value = event.note || "";
  fields.officeList.value = offices.join("\n");
  for (const field of fields) field.setCustomValidity("");
  $("settings-error").textContent = "";
  saveInDialog("settings", () => rpc("save_settings", {
    p_date: fields.eventDate.value || null, p_budget: fields.budget.value,
    p_note: fields.note.value, p_offices: fields.officeList.value.split("\n")
  }));
  dialog.returnValue = "";
  dialog.onclose = () => {
    dialog.onclose = null;
    if (dialog.returnValue === "season") {
      confirmAction("season", "نبدي موسم جديد؟",
        "راح نمسح كل الأسماء والرموز والنتائج نهائياً، ونفتح التسجيل من جديد. المكاتب تبقى. ما تگدر ترجّعها.",
        "امسح وابدي", async () => render(await rpc("new_season")));
    }
  };
  dialog.showModal();
};

$("copy-list").onclick = () => copyText(
  `سيكرت سانتا: المسجّلين\n\n${eventText() ? eventText() + "\n\n" : ""}${listByOffice(people)}\n\nتأكّد إنت اللي سجّلت اسمك وعندك رمزك. إذا أكو غلط أو اسمك ناقص، بلّغ المنظّم.`,
  "tools-status");
$("copy-unseen").onclick = () => copyText(
  `سيكرت سانتا: طلعت النتيجة! هذولة بعدهم ما شافوا منو طلعلهم:\n\n${listByOffice(people.filter(p => !p.seen))}`,
  "results-status");
$("toggle-registration").onclick = () => run(async () =>
  render(await rpc("set_registration", { p_open: !registrationOpen })));
$("refresh-results").onclick = () => run(async () => render(await rpc("workshop")));
$("cancel-draw").onclick = () => confirmAction("cancel", "نلغي القرعة؟",
  "كل النتائج راح تنمسح، حتى اللي شافوها الناس. الأسماء والرموز تبقى، والتسجيل يبقى مسدود لحد ما تفتحه. بلّغ الكل إن القرعة راح تنعاد.",
  "إي، ألغيها", async () => render(await rpc("cancel_draw")));

function confirmRemove(person) {
  const wasDrawn = drawn;
  const description = drawn && !example
    ? `\u2068${personLabel(person)}\u2069 راح ينحذف، واللي چان طالعله راح يطلعله شخص ثاني. باقي النتائج ما تتغيّر. بلّغ الكل يشوفون نتيجتهم مرّة ثانية.`
    : `تريد تحذف \u2068${personLabel(person)}\u2069 من القرعة؟`;
  confirmAction("remove", "نحذف الاسم؟", description, "احذف", async () => {
    const state = example ? { people: people.filter(p => p.id !== person.id) }
      : await rpc("remove", { p_id: person.id, p_drawn: wasDrawn });
    render(state);
  });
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
  people = state.people;
  registrationOpen = state.registration_open !== false;
  drawn = !!state.drawn;
  event = state.event || {};
  renderOffices(state.offices || DEFAULT_OFFICES);
  // Display only. The database enforces who can draw.
  coordinator = example || state.coordinator === true;
  $("workshop").hidden = false;
  $("login").hidden = true;
  $("demo").hidden = !example;
  $("registration-hint").hidden = example;
  $("open-settings").hidden = !managing();
  $("event").textContent = eventText();
  $("event").hidden = !$("event").textContent;
  $("exit").textContent = example ? "اطلع من التجربة" : "تسجيل الخروج";
  $("refresh-list").hidden = example;
  $("open").hidden = !!state.drawn;
  $("complete").hidden = !state.drawn;
  $("register-error").textContent = "";
  if (!state.drawn) return renderRoster();
  $("people").replaceChildren();
  $("follow-up").hidden = !managing();
  if (managing()) {
    const seen = people.filter(p => p.seen).length;
    $("results-list").replaceChildren(...people.map(resultRow));
    $("results-hint").textContent = `${seen.toLocaleString("ar-IQ")} من ${people.length.toLocaleString("ar-IQ")} شافوا نتيجتهم.`;
    $("copy-unseen").hidden = seen === people.length;
  }
  hideMatch();
  register.reset();
  $("again").hidden = !example;
  $("code-label").hidden = reveal.elements.code.disabled = example;
  if (example) $("lookup-hint").textContent = `بهاي التجربة إنت ${people[0].name} من مكتب ${people[0].office}. شوف منو طلعلك!`;
  window.scrollTo(0, 0);
}

function renderRoster() {
  $("people").replaceChildren(...people.map(participantRow));
  $("tools").hidden = !managing();
  $("toggle-registration").textContent = registrationOpen ? "سد التسجيل" : "افتح التسجيل";
  $("copy-list").disabled = !people.length;
  $("checked-count").textContent = `تأكّدت من ${people.filter(p => p.checked).length.toLocaleString("ar-IQ")} من ${people.length.toLocaleString("ar-IQ")}. أشّر على كل شخص تتأكّد منه.`;
  register.hidden = !registrationOpen && !coordinator;
  $("registration-closed").hidden = registrationOpen;
  $("registration-closed").textContent = coordinator
    ? "التسجيل مسدود. بس إنت تگدر تضيف أسماء."
    : "التسجيل انسد. إذا تحتاج تغيير، احچي ويه المنظّم.";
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
  $("draw").hidden = !coordinator;
  $("coordinator-only").hidden = coordinator;
  const unverified = managing() && people.some(p => !p.checked);
  $("draw").disabled = !people.length || singletonOffices.length > 0 || unverified;
  if (singletonOffices.length) {
    $("hint").textContent = singletonOffices.length === 1
      ? `بمكتب ${singletonOffices[0]} أكو شخص واحد بس. ضيف شخص ثاني من نفس المكتب حتى نكدر نسوّي القرعة.`
      : `بهاي المكاتب أكو شخص واحد بس: ${singletonOffices.join("، ")}. نحتاج شخص ثاني بكل واحد حتى نسوّي القرعة.`;
  } else if (unverified) {
    $("hint").textContent = "أشّر على كل الأسماء اللي تأكّدت منها، واحذف الباقي، حتى تگدر تسوّي القرعة.";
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
  const isFinal = kind === "draw" && !example;
  $("draw-warning").hidden = !isFinal;
  const word = $("confirm-form").elements.confirmWord;
  word.value = "";
  word.disabled = $("confirm-word").hidden = kind !== "season";
  dialog.setAttribute("aria-describedby", isFinal ? "draw-warning confirm-text" : "confirm-text");
  dialog.returnValue = "";
  dialog.onclose = () => {
    dialog.onclose = null;
    if (dialog.returnValue === "yes") run(task);
  };
  dialog.showModal();
}

$("toggle-password").onclick = () => togglePassword($("password").type === "password");
login.onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const password = $("password").value;
    const asCoordinator = $("as-coordinator").checked;
    login.reset();
    $("as-coordinator").checked = asCoordinator;
    togglePassword(false);
    const db = await connect();
    const { error } = await db.auth.signInWithPassword({
      email: asCoordinator ? COORDINATOR_EMAIL : SHARED_EMAIL, password
    });
    if (error) throw error;
    login.reset();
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
    const wish = fields.get("wish").trim();
    if (example) {
      if (people.some(p => p.office === office && p.name.toLowerCase() === name.toLowerCase())) {
        throw { code: "23505" };
      }
      render({ people: [{ id: crypto.randomUUID(), name, office, wish }, ...people] });
    } else {
      const { workshop, code } = await rpc("join", { p_name: name, p_office: office, p_wish: wish });
      const storageMessage = rememberCode(code, { name, office })
        ? "حفظنا الرمز مع الاسم بهالمتصفّح."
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
    ? "هاي تجربة بس. بالقرعة الحقيقية بس المنظّم يگدر يسوّيها."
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
      if (!example) {
        forgetCode(code);
        fillSavedCode();
      }
      $("reveal-error").textContent = "ما لگينا هالرمز. تأكّد من رمزك الخاص وجرّب مرّة ثانية.";
      return;
    }
    const giver = example ? people[0] : match.giver;
    if (!example) rememberCode(code, giver);
    $("giver").textContent = `\u2068${giver.name}\u2069، هديّتك تروح لـ`;
    $("recipient").textContent = match.name;
    $("office").textContent = match.office;
    $("wish").textContent = match.wish || "";
    $("wish-box").hidden = !match.wish;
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
