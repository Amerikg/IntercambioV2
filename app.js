const config = window.INTERCAMBIO_CONFIG ?? {};
const libraryAvailable = Boolean(window.supabase?.createClient);
const configured = libraryAvailable && Boolean(config.supabaseUrl && config.supabaseAnonKey);
const db = configured ? window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey) : null;
const el = Object.fromEntries([
  "configWarning", "authPanel", "appPanel", "authForm", "emailInput", "authSubmitButton",
  "codeForm", "codeInput", "changeEmailButton", "authMessage", "accountEmail", "signOutButton",
  "adminTab", "welcomeMessage", "rosterCard", "rosterList", "rosterMessage", "drawStatus",
  "unlinkedPanel", "registrationForm", "registrationName", "registrationMessage",
  "refreshRegistrationButton", "participantPanel", "myName", "attendanceStatus",
  "assignmentCard", "revealButton", "revealStage", "revealLabel", "confetti", "revealHint",
  "recipientName", "wishlistForm", "tastesInput", "wishlistInput", "wishlistMessage",
  "wishlistGuestMessage", "wishlistBoard", "adminStatus", "refreshAdminButton", "authorizeButton",
  "createDrawButton", "adminRoster", "registrationRequests", "addParticipantTitle", "addParticipantForm", "newName",
  "adminMessage", "globalMessage",
].map((id) => [id, document.getElementById(id)]));

let currentUser = null;
let participants = [];
let myParticipant = null;
let settings = null;
let wishes = [];
let myAssignment = null;
let adminRoster = [];
let availableNames = [];
let registrationRequest = null;
let registrationRequests = [];
let isAdmin = false;
let refreshRunning = false;
let refreshQueued = false;
let revealing = false;
const REVEAL_KEY_PREFIX = "intercambio-revelado-";

function showMessage(target, text, isError = false) {
  target.textContent = text;
  target.classList.toggle("message-error", isError);
}

function showError(error, target = el.globalMessage) {
  console.error(error);
  showMessage(target, error.message || "Ocurrió un error. Intenta de nuevo.", true);
}

function setView(viewId) {
  document.querySelectorAll(".view").forEach((view) => {
    view.hidden = view.id !== viewId;
  });
  document.querySelectorAll(".tab-button").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === viewId);
  });
}

function attendanceInfo(person) {
  if (person.excluded_at) return { icon: "✗", text: "No asistirá", className: "status-no" };
  if (person.attendance_confirmed_at) return { icon: "✓", text: "Asistirá", className: "status-yes" };
  return { icon: "…", text: "Sin respuesta", className: "status-pending" };
}

async function callAndRefresh(name, args, target) {
  try {
    const { error } = await db.rpc(name, args);
    if (error) throw error;
    showMessage(target, "");
    await refresh();
  } catch (error) {
    showError(error, target);
  }
}

function attendanceButton(label, active, disabled, action) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `attend-button${active ? " is-active" : ""}`;
  button.textContent = label;
  button.disabled = disabled;
  button.setAttribute("aria-pressed", String(active));
  button.addEventListener("click", action);
  return button;
}

function renderRoster() {
  el.rosterCard.hidden = !myParticipant && !isAdmin;
  el.rosterList.replaceChildren();
  participants.forEach((person) => {
    const item = document.createElement("li");
    item.className = "roster-item";
    const name = document.createElement("strong");
    name.textContent = person.name;
    const status = document.createElement("span");
    status.className = "roster-status";
    if (myParticipant?.id === person.id) {
      const question = document.createElement("span");
      question.className = "attend-question";
      question.textContent = "¿Asistirás?";
      status.append(question);
      for (const [label, attending, active] of [
        ["✓ Sí", true, Boolean(person.attendance_confirmed_at)],
        ["✗ No", false, Boolean(person.excluded_at)],
      ]) {
        status.append(attendanceButton(label, active, Boolean(settings?.draw_authorized), () =>
          callAndRefresh("hermana_set_attendance", { p_attending: attending }, el.rosterMessage)));
      }
    } else {
      const info = attendanceInfo(person);
      status.classList.add(info.className);
      status.textContent = `${info.icon} ${info.text}`;
    }
    item.append(name, status);
    el.rosterList.append(item);
  });
}

function linkifyText(text) {
  const fragment = document.createDocumentFragment();
  const urlRegex = /https?:\/\/[^\s<>"']+/gi;
  let lastIndex = 0;
  let match;
  while ((match = urlRegex.exec(text)) !== null) {
    let url = match[0].replace(/[.,!?;:]+$/, "");
    while (url.endsWith(")") && (url.match(/\)/g) || []).length > (url.match(/\(/g) || []).length) {
      url = url.slice(0, -1);
    }
    if (!/^https?:\/\/[^/.:?#\s]+/i.test(url)) continue;
    fragment.append(text.substring(lastIndex, match.index));
    const link = document.createElement("a");
    link.href = url;
    link.textContent = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    fragment.append(link);
    lastIndex = match.index + url.length;
  }
  fragment.append(text.substring(lastIndex));
  return fragment;
}

function renderWishlists() {
  el.wishlistBoard.replaceChildren();
  participants.filter((person) => !person.excluded_at).forEach((person) => {
    const wish = wishes.find((entry) => entry.participant_id === person.id);
    const card = document.createElement("article");
    card.className = "wish-card";
    const title = document.createElement("h3");
    title.textContent = person.name;
    card.append(title);
    for (const [label, text] of [["Le gusta", wish?.tastes], ["Ideas para regalar", wish?.wishlist]]) {
      const heading = document.createElement("h4");
      heading.textContent = label;
      const content = document.createElement("p");
      content.append(text?.trim() ? linkifyText(text.trim()) : "Todavía no agregó ideas.");
      card.append(heading, content);
    }
    el.wishlistBoard.append(card);
  });
  el.wishlistForm.hidden = !myParticipant || Boolean(myParticipant.excluded_at);
  el.wishlistGuestMessage.hidden = !el.wishlistForm.hidden;
  el.wishlistGuestMessage.textContent = "El tablero está disponible para los integrantes vinculados y activos del intercambio.";
  if (!el.wishlistForm.hidden) {
    const ownWish = wishes.find((entry) => entry.participant_id === myParticipant.id);
    el.tastesInput.value = ownWish?.tastes ?? "";
    el.wishlistInput.value = ownWish?.wishlist ?? "";
  }
}

function renderAdmin() {
  el.adminTab.hidden = !isAdmin;
  if (!isAdmin) return;
  const eligible = adminRoster.filter((person) => !person.excluded_at);
  const pending = eligible.filter((person) => !person.attendance_confirmed_at);
  const confirmed = eligible.length - pending.length;
  const unlinked = eligible.filter((person) => person.attendance_confirmed_at && !person.user_id);
  const locked = Boolean(settings?.draw_authorized || settings?.draw_created);
  el.adminStatus.textContent = settings?.draw_created
    ? "El sorteo ya se realizó. Cada participante puede consultar únicamente su propio resultado."
    : `${confirmed} de ${eligible.length} integrantes confirmaron. ${unlinked.length} asistentes sin cuenta vinculada.`;
  el.authorizeButton.hidden = locked || pending.length > 0 || confirmed < 2 || unlinked.length > 0;
  el.createDrawButton.hidden = !settings?.draw_authorized || settings?.draw_created;
  el.addParticipantTitle.hidden = locked;
  el.addParticipantForm.hidden = locked;
  el.adminRoster.replaceChildren();
  if (!adminRoster.length) {
    const empty = document.createElement("li");
    empty.textContent = "No hay integrantes registrados.";
    el.adminRoster.append(empty);
  }
  adminRoster.forEach((person) => {
    const item = document.createElement("li");
    item.className = "roster-item";
    const text = document.createElement("span");
    const info = attendanceInfo(person);
    text.textContent = `${person.name} · ${person.email ?? "Sin cuenta vinculada"} · ${info.icon} ${info.text}`;
    item.append(text);
    if (!locked) {
      for (const [label, attending, active] of [
        ["✓ Sí", true, Boolean(person.attendance_confirmed_at)],
        ["✗ No", false, Boolean(person.excluded_at)],
      ]) {
        item.append(attendanceButton(label, active, false, () =>
          callAndRefresh("hermana_admin_set_attendance", {
            p_participant_id: person.id, p_attending: attending,
          }, el.adminMessage)));
      }
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "text-button";
      remove.textContent = "Eliminar";
      remove.addEventListener("click", () => {
        if (window.confirm(`¿Eliminar a ${person.name} del intercambio?`)) {
          callAndRefresh("hermana_admin_remove_participant", { p_participant_id: person.id }, el.adminMessage);
        }
      });
      item.append(remove);
    }
    el.adminRoster.append(item);
  });
  el.registrationRequests.replaceChildren();
  if (!registrationRequests.length) {
    const empty = document.createElement("li");
    empty.textContent = "No hay solicitudes pendientes.";
    el.registrationRequests.append(empty);
  }
  registrationRequests.forEach((request) => {
    const item = document.createElement("li");
    item.className = "claim-item";
    const text = document.createElement("span");
    text.textContent = `${request.name} · ${request.email}`;
    item.append(text);
    for (const [label, approve] of [["Aprobar", true], ["Rechazar", false]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = approve ? "button button-dark" : "text-button";
      button.textContent = label;
      button.addEventListener("click", () => callAndRefresh("hermana_admin_resolve_registration", {
        p_request_id: request.id, p_approve: approve,
      }, el.adminMessage));
      item.append(button);
    }
    el.registrationRequests.append(item);
  });
}

function renderRegistration() {
  el.unlinkedPanel.hidden = Boolean(myParticipant);
  if (myParticipant) return;
  el.registrationName.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = availableNames.length ? "Elige tu nombre" : "No hay nombres disponibles";
  el.registrationName.append(placeholder);
  availableNames.forEach((person) => {
    const option = document.createElement("option");
    option.value = person.id;
    option.textContent = person.name;
    el.registrationName.append(option);
  });
  el.registrationForm.hidden = Boolean(registrationRequest) || availableNames.length === 0;
  el.registrationMessage.textContent = registrationRequest
    ? `Tu solicitud para ${registrationRequest.name} está pendiente de aprobación.`
    : availableNames.length ? "" : "No hay nombres disponibles. Contacta a una administradora.";
}

function renderRevealState() {
  if (revealing || !myAssignment) return;
  const revealed = localStorage.getItem(REVEAL_KEY_PREFIX + myParticipant.id) === "1";
  el.revealButton.hidden = revealed;
  el.revealStage.hidden = !revealed;
  el.revealHint.hidden = !revealed;
  if (revealed) {
    el.revealLabel.textContent = "Te toca regalarle a";
    el.recipientName.textContent = myAssignment.recipientName;
    el.recipientName.classList.add("is-final");
  }
}

function render() {
  const authenticated = Boolean(currentUser);
  el.authPanel.hidden = authenticated || !configured;
  el.appPanel.hidden = !authenticated;
  if (!authenticated) return;
  el.accountEmail.textContent = currentUser.email ?? "";
  el.welcomeMessage.textContent = myParticipant
    ? `Hola, ${myParticipant.name}. Responde si asistirás y revisa el tablero de regalos.`
    : isAdmin ? "Administra la lista, las confirmaciones y el sorteo."
      : "Solicita tu nombre para participar en el intercambio.";
  el.participantPanel.hidden = !myParticipant;
  if (myParticipant) {
    el.myName.textContent = myParticipant.name;
    el.attendanceStatus.textContent = myParticipant.excluded_at
      ? "No participas en el sorteo. Si es un error, cambia tu respuesta en Inicio."
      : myParticipant.attendance_confirmed_at ? "Tu asistencia está confirmada."
        : "Responde en Inicio si asistirás.";
    el.assignmentCard.hidden = !myAssignment;
    renderRevealState();
  }
  el.drawStatus.textContent = myAssignment ? "El sorteo ya se realizó."
    : settings?.draw_created ? "El sorteo ya se realizó. No tienes una asignación."
      : settings?.draw_authorized ? "El sorteo está autorizado."
        : "El sorteo se habilitará cuando todos respondan y administración lo autorice.";
  renderRoster();
  renderWishlists();
  renderAdmin();
  renderRegistration();
}

async function loadAll() {
  if (!configured) {
    el.configWarning.hidden = false;
    el.configWarning.textContent = libraryAvailable
      ? "Falta configurar Supabase. Sigue los pasos de configuración del README para conectar la aplicación."
      : "No se pudo cargar la biblioteca de Supabase. Revisa tu conexión a internet e inténtalo de nuevo.";
    return;
  }
  const { data: sessionData, error: sessionError } = await db.auth.getSession();
  if (sessionError) throw sessionError;
  currentUser = sessionData.session?.user ?? null;
  participants = [];
  myParticipant = null;
  settings = null;
  wishes = [];
  myAssignment = null;
  adminRoster = [];
  availableNames = [];
  registrationRequest = null;
  registrationRequests = [];
  isAdmin = false;
  if (!currentUser) {
    render();
    return;
  }
  const [adminResult, ownResult] = await Promise.all([
    db.from("hermana_admin_users").select("user_id").eq("user_id", currentUser.id).maybeSingle(),
    db.rpc("hermana_claim_current_participant"),
  ]);
  if (adminResult.error) throw adminResult.error;
  if (ownResult.error) throw ownResult.error;
  isAdmin = Boolean(adminResult.data);
  const ownId = ownResult.data;
  if (!ownId) {
    const [namesResult, requestResult] = await Promise.all([
      db.rpc("hermana_available_names"),
      db.rpc("hermana_my_registration_request"),
    ]);
    if (namesResult.error) throw namesResult.error;
    if (requestResult.error) throw requestResult.error;
    availableNames = namesResult.data ?? [];
    registrationRequest = requestResult.data?.[0] ?? null;
  }
  if (!ownId && !isAdmin) {
    render();
    return;
  }
  const [rosterResult, settingsResult, wishesResult, assignmentResult, adminRosterResult, requestsResult] = await Promise.all([
    db.from("hermana_participants").select("id,name,active,attendance_confirmed_at,excluded_at").eq("active", true).order("name"),
    db.from("hermana_app_settings").select("draw_authorized,draw_created").eq("id", true).single(),
    db.from("hermana_wishlists").select("participant_id,tastes,wishlist,updated_at"),
    db.from("hermana_assignments").select("giver_id,recipient_id").maybeSingle(),
    isAdmin ? db.rpc("hermana_admin_roster") : Promise.resolve({ data: [], error: null }),
    isAdmin ? db.rpc("hermana_admin_registration_requests") : Promise.resolve({ data: [], error: null }),
  ]);
  for (const result of [rosterResult, settingsResult, wishesResult, assignmentResult, adminRosterResult, requestsResult]) {
    if (result.error) throw result.error;
  }
  participants = rosterResult.data ?? [];
  myParticipant = participants.find((person) => person.id === ownId) ?? null;
  settings = settingsResult.data;
  wishes = wishesResult.data ?? [];
  adminRoster = adminRosterResult.data ?? [];
  registrationRequests = requestsResult.data ?? [];
  if (assignmentResult.data) {
    if (assignmentResult.data.giver_id !== ownId) throw new Error("La asignación recibida no pertenece a esta cuenta.");
    const recipient = participants.find((person) => person.id === assignmentResult.data.recipient_id);
    if (!recipient) throw new Error("No se encontró el destinatario de tu asignación.");
    myAssignment = { ...assignmentResult.data, recipientName: recipient.name };
  }
  render();
}

async function refresh() {
  if (refreshRunning) {
    refreshQueued = true;
    return;
  }
  refreshRunning = true;
  try {
    do {
      refreshQueued = false;
      try {
        await loadAll();
      } catch (error) {
        showError(error);
      }
    } while (refreshQueued);
  } finally {
    refreshRunning = false;
  }
}

function launchConfetti() {
  const colors = ["#a64b44", "#214e3c", "#d9a441", "#f2d7a6", "#6f9f82"];
  el.confetti.replaceChildren();
  for (let index = 0; index < 36; index += 1) {
    const piece = document.createElement("i");
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.background = colors[index % colors.length];
    piece.style.animationDelay = `${Math.random() * 0.4}s`;
    piece.style.setProperty("--drift", `${Math.round(Math.random() * 120 - 60)}px`);
    el.confetti.append(piece);
  }
  window.setTimeout(() => el.confetti.replaceChildren(), 3500);
}

el.revealButton.addEventListener("click", async () => {
  if (!myAssignment || revealing) return;
  revealing = true;
  el.revealButton.hidden = true;
  el.revealStage.hidden = false;
  el.revealHint.hidden = true;
  el.revealLabel.textContent = "Sorteando…";
  el.recipientName.classList.remove("is-final");
  el.recipientName.classList.add("is-spinning");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pool = participants.filter((person) => person.id !== myParticipant.id && !person.excluded_at).map((person) => person.name);
  const steps = reduceMotion || !pool.length ? 0 : 26;
  for (let step = 0; step < steps; step += 1) {
    el.recipientName.textContent = pool[Math.floor(Math.random() * pool.length)];
    await new Promise((resolve) => window.setTimeout(resolve, 60 + step * step * 0.9));
  }
  el.recipientName.classList.remove("is-spinning");
  el.recipientName.textContent = myAssignment.recipientName;
  el.recipientName.classList.add("is-final");
  el.revealLabel.textContent = "Te toca regalarle a";
  el.revealHint.hidden = false;
  if (!reduceMotion) launchConfetti();
  localStorage.setItem(REVEAL_KEY_PREFIX + myParticipant.id, "1");
  revealing = false;
});

el.authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  el.authSubmitButton.disabled = true;
  showMessage(el.authMessage, "Enviando código…");
  try {
    const { error } = await db.auth.signInWithOtp({ email: el.emailInput.value.trim() });
    if (error) throw error;
    el.authForm.hidden = true;
    el.codeForm.hidden = false;
    el.codeInput.focus();
    showMessage(el.authMessage, "Revisa tu correo e ingresa el código que recibiste.");
  } catch (error) {
    showError(error, el.authMessage);
  } finally {
    el.authSubmitButton.disabled = false;
  }
});

el.codeForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  showMessage(el.authMessage, "Verificando…");
  try {
    const { error } = await db.auth.verifyOtp({
      email: el.emailInput.value.trim(), token: el.codeInput.value.trim(), type: "email",
    });
    if (error) throw error;
    el.codeForm.reset();
    showMessage(el.authMessage, "");
  } catch (error) {
    showError(error, el.authMessage);
  }
});

el.changeEmailButton.addEventListener("click", () => {
  el.authForm.hidden = false;
  el.codeForm.hidden = true;
  el.codeForm.reset();
  showMessage(el.authMessage, "");
  el.emailInput.focus();
});

async function signOut() {
  try {
    const { error } = await db.auth.signOut();
    if (error) throw error;
    el.authForm.reset();
    el.codeForm.reset();
    el.authForm.hidden = false;
    el.codeForm.hidden = true;
    showMessage(el.authMessage, "");
    showMessage(el.globalMessage, "");
    setView("homeView");
    await refresh();
  } catch (error) {
    showError(error);
  }
}
el.signOutButton.addEventListener("click", signOut);
el.refreshRegistrationButton.addEventListener("click", refresh);
el.registrationForm.addEventListener("submit", (event) => {
  event.preventDefault();
  callAndRefresh("hermana_request_registration", {
    p_participant_id: el.registrationName.value,
  }, el.registrationMessage);
});
document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => setView(button.dataset.view)));
document.querySelectorAll("[data-go]").forEach((button) => button.addEventListener("click", () => setView(button.dataset.go)));

el.wishlistForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!myParticipant) return;
  showMessage(el.wishlistMessage, "Guardando…");
  try {
    const { error } = await db.from("hermana_wishlists").upsert({
      participant_id: myParticipant.id,
      tastes: el.tastesInput.value.trim(),
      wishlist: el.wishlistInput.value.trim(),
      updated_at: new Date().toISOString(),
    });
    if (error) throw error;
    showMessage(el.wishlistMessage, "Tus ideas quedaron guardadas.");
    await refresh();
  } catch (error) {
    showError(error, el.wishlistMessage);
  }
});
el.refreshAdminButton.addEventListener("click", refresh);
el.authorizeButton.addEventListener("click", () => {
  if (window.confirm("Al autorizar, ya no se podrán cambiar participantes ni confirmaciones. ¿Continuar?")) {
    callAndRefresh("hermana_authorize_draw", {}, el.adminMessage);
  }
});
el.createDrawButton.addEventListener("click", () => {
  if (window.confirm("El sorteo no se podrá cambiar después. ¿Quieres continuar?")) {
    callAndRefresh("hermana_create_draw", {}, el.adminMessage);
  }
});
el.addParticipantForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  showMessage(el.adminMessage, "Agregando integrante…");
  try {
    const { error } = await db.rpc("hermana_admin_add_name", {
      p_name: el.newName.value.trim(),
    });
    if (error) throw error;
    el.addParticipantForm.reset();
    showMessage(el.adminMessage, "Integrante agregado.");
    await refresh();
  } catch (error) {
    showError(error, el.adminMessage);
  }
});

if (configured) db.auth.onAuthStateChange(() => window.setTimeout(refresh, 0));
refresh();
