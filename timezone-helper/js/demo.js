// The website's working copy of the app: highlight text on the page, choose Convert, and the app's popup opens on it.
// The popup follows Popup.Fill and Popup.Arrange in src/App.cs, so it behaves like the real one.
(function () {
  "use strict";
  const TP = window.TimeParser;

  // Menu label | Windows zone id, as in the app
  const CHOICES = [
    "Eastern (US)|Eastern Standard Time", "Central (US)|Central Standard Time", "Mountain (US)|Mountain Standard Time",
    "Pacific (US)|Pacific Standard Time", "UTC|UTC", "London|GMT Standard Time", "Central Europe|Romance Standard Time",
    "India|India Standard Time", "China|China Standard Time", "Singapore|Singapore Standard Time",
    "Japan|Tokyo Standard Time", "Sydney|AUS Eastern Standard Time"
  ];
  const OWN_UI = ".tzh-popup, .tzh-menu, .tzh-dialog, .tzh-toast, .tzh-pill";

  function el(tag, props, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  // ---- Settings. The app keeps these in TimezoneHelper.ini; the demo keeps them in this browser. ------------------

  const settings = (function () { try { return JSON.parse(localStorage.getItem("tzh-demo")) || {}; } catch (e) { return {}; } })();
  const get = (key, fallback) => settings[key] || fallback;
  function set(key, value) {
    settings[key] = value;
    try { localStorage.setItem("tzh-demo", JSON.stringify(settings)); } catch (e) { /* private browsing: applies until the tab closes */ }
  }

  // ---- The reader's timezone: the one picked in the demo, or whatever this device is set to -----------------------

  const device = TP.forIana(new Intl.DateTimeFormat().resolvedOptions().timeZone);
  const use24 = !new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12;
  const dateParts = new Intl.DateTimeFormat().formatToParts(new Date()).map(p => p.type);
  TP.settings.dayFirst = dateParts.indexOf("day") < dateParts.indexOf("month");

  const homeZone = () => TP.zoneById(get("timezone", "")) || device;

  function zoneName(tz) {
    const row = CHOICES.find(c => c.endsWith("|" + tz.id));
    if (row) return row.split("|")[0];
    if (tz !== device && tz.displayName) return tz.displayName.replace(/^\(UTC[^)]*\)\s*/, "");
    try { return new Intl.DateTimeFormat("en-US", { timeZone: tz.iana, timeZoneName: "longGeneric" }).formatToParts(new Date()).find(p => p.type === "timeZoneName").value; }
    catch (e) { return tz.iana; }
  }

  // A choice is a menu name or a Windows zone id.
  function zoneFor(choice) {
    if (!choice) return null;
    const row = CHOICES.find(c => c.startsWith(choice + "|"));
    if (row) return TP.fromId(row.split("|")[1], choice);
    const tz = TP.zoneById(choice);
    return tz ? TP.fromId(choice, zoneName(tz)) : null;
  }
  const nameOf = choice => { const z = zoneFor(choice); return z ? z.written : choice; };

  function zoneChanged() {
    refreshLabels();
    if (popup) fill();
    document.dispatchEvent(new Event("tzh:change"));
  }

  // ---- What the popup says about a piece of text ------------------------------------------------------------------

  function read(source, override) {
    const local = homeZone(), assumed = get("assume", "");
    const text = source.length > 50000 ? source.slice(0, 50000) : source;
    let r = TP.convert(text, Date.now(), local, override == null ? null : zoneFor(override), null, use24);
    const missing = r.missingZone;
    if (missing && zoneFor(assumed) != null) r = TP.convert(text, Date.now(), local, null, zoneFor(assumed), use24);

    const notes = r.notes.slice();
    const empty = text.trim().length === 0, nothing = r.converted === 0 && !r.missingZone;
    if (missing) notes.unshift(r.missingZone
      ? "No timezone in the text. Choose one under \"Read as\"."
      : "No timezone in the text, so " + nameOf(assumed) + " was assumed.");
    return {
      empty, nothing, missing, notes,
      converted: r.converted,
      title: empty ? "No highlighted text found" : nothing ? "No times found in the highlighted text" : "Your time: " + zoneName(local) + " \u25BE",
      text: empty ? "Highlight some text on this page first. Or copy some, then choose Use clipboard." : nothing ? shorten(text) : r.text,
      highlights: empty || nothing ? [] : r.highlights,
      readAs: "Read as: " + (override != null ? nameOf(override) : !missing ? "as written" : r.missingZone ? "choose a timezone" : nameOf(assumed)) + " \u25BE"
    };
  }

  function shorten(s) {
    s = s.trim();
    return s.length > 300 ? s.slice(0, 300) + "…" : s;
  }

  // Puts text into a node with the converted times in bold.
  function paint(node, text, highlights) {
    node.textContent = "";
    let pos = 0;
    for (const h of highlights) {
      node.append(text.slice(pos, h.start), el("b", { textContent: text.substr(h.start, h.length) }));
      pos = h.start + h.length;
    }
    node.append(text.slice(pos));
  }

  // ---- Popup ------------------------------------------------------------------------------------------------------

  let popup = null;

  // anchor is where the mouse pointer would be, in page coordinates.
  function open(source, anchor) {
    closePopup();
    closeMenu();
    hidePill();
    const title = el("button", { className: "tzh-title", type: "button" });
    const box = el("div", { className: "tzh-box" }), notes = el("div", { className: "tzh-notes" });
    const readAs = el("button", { className: "tzh-link", type: "button" }), action = el("button", { className: "tzh-link", type: "button" });
    const node = el("div", { className: "tzh-popup" }, title, box, notes, el("div", { className: "tzh-foot" }, readAs, action));
    node.setAttribute("role", "dialog");
    node.setAttribute("aria-label", "Timezone Helper");
    node.tabIndex = -1;
    document.body.append(node);
    popup = { node, title, box, notes, readAs, action, source, override: null, anchor: anchor || pointerAnchor(), state: null };

    title.onclick = () => showMenu(homeMenu(), title);
    readAs.onclick = () => showMenu(readAsMenu(), readAs);
    action.onclick = act;
    fill();
    node.focus({ preventScroll: true });   // Tab then reaches its three links
  }

  function closePopup() {
    if (!popup) return false;
    popup.node.remove();
    popup = null;
    return true;
  }

  function fill() {
    const p = popup, s = p.state = read(p.source, p.override);
    p.title.textContent = s.title;
    p.title.disabled = s.empty || s.nothing;
    paint(p.box, s.text, s.highlights);
    p.notes.textContent = s.notes.join("\n");
    p.notes.hidden = s.notes.length === 0;
    p.readAs.textContent = s.readAs;
    p.readAs.hidden = s.empty || s.nothing;
    p.action.textContent = s.empty ? "Use clipboard" : "Copy";
    p.action.hidden = !(s.empty || s.converted > 0);
    arrange();
  }

  // Just below and right of the pointer, or above it when there is no room, as the app does on screen.
  function arrange() {
    const n = popup.node, a = popup.anchor;
    n.style.left = n.style.top = "0px";
    const width = n.offsetWidth, height = n.offsetHeight;
    const left = window.scrollX, top = window.scrollY, right = left + document.documentElement.clientWidth, bottom = top + window.innerHeight;
    let y = a.y + 18;
    if (y + height > bottom - 8) y = a.y - height - 12;
    n.style.left = Math.max(left + 8, Math.min(a.x + 12, right - width - 8)) + "px";
    n.style.top = Math.max(top + 8, y) + "px";
  }

  async function act() {
    const p = popup;
    if (p.state.empty) {
      try { p.source = await navigator.clipboard.readText(); fill(); }
      catch (e) { p.action.textContent = "Your browser kept the clipboard private"; }
      return;
    }
    let copied = true;
    try { await navigator.clipboard.writeText(p.state.text); }
    catch (e) { copied = copyTheOldWay(p.state.text); }
    p.action.textContent = copied ? "Copied" : "Clipboard busy, try again";
  }

  // For browsers that keep the clipboard from scripts: copy from a hidden text box, then put the selection back.
  function copyTheOldWay(text) {
    const sel = window.getSelection(), kept = [], focused = document.activeElement;
    for (let i = 0; i < sel.rangeCount; i++) kept.push(sel.getRangeAt(i));
    const box = el("textarea", { value: text, readOnly: true, className: "tzh-offscreen" });
    document.body.append(box);
    box.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { /* not allowed either */ }
    box.remove();
    sel.removeAllRanges();
    for (const range of kept) sel.addRange(range);
    if (focused && focused.focus) focused.focus({ preventScroll: true });
    return ok;
  }

  // ---- Menus ------------------------------------------------------------------------------------------------------

  let menu = null, menuOwner = null, toggledOff = null;

  function closeMenu() {
    if (!menu) return false;
    menu.remove();
    menu = null;
    return true;
  }

  // items: { label, checked, action } or { separator: true }. Opens under the button that owns it.
  function showMenu(items, owner) {
    if (toggledOff === owner) { toggledOff = null; return; }   // this press closed the owner's own menu
    closeMenu();
    const node = el("div", { className: "tzh-menu" });
    node.setAttribute("role", "menu");
    for (const item of items) {
      if (item.separator) { node.append(el("hr", {})); continue; }
      const row = el("button", { type: "button" }, el("span", { className: "tzh-check", textContent: item.checked ? "\u2713" : "" }), el("span", { textContent: item.label }));
      row.setAttribute("role", item.checked == null ? "menuitem" : "menuitemcheckbox");
      if (item.checked != null) row.setAttribute("aria-checked", String(!!item.checked));
      row.onclick = () => { closeMenu(); item.action(); };
      row.onkeydown = e => {
        const rows = [...node.querySelectorAll("button")], i = rows.indexOf(row);
        if (e.key === "ArrowDown") rows[(i + 1) % rows.length].focus();
        else if (e.key === "ArrowUp") rows[(i + rows.length - 1) % rows.length].focus();
        else return;
        e.preventDefault();
      };
      node.append(row);
    }
    document.body.append(node);
    menu = node;
    menuOwner = owner;
    const r = owner.getBoundingClientRect();
    node.style.left = Math.max(8, Math.min(r.left, document.documentElement.clientWidth - node.offsetWidth - 8)) + "px";
    node.style.top = Math.max(8, Math.min(r.bottom + 2, window.innerHeight - node.offsetHeight - 8)) + "px";
    node.querySelector("button").focus({ preventScroll: true });
  }

  function homeMenu() {
    const picked = TP.zoneById(get("timezone", ""));
    const choose = id => { set("timezone", id); zoneChanged(); };
    const items = [{ label: "Same as this device (" + zoneName(device) + ")", checked: !picked, action: () => choose("") }, { separator: true }];
    let listed = !picked;
    for (const row of CHOICES) {
      const c = row.split("|"), on = !!picked && picked.id === c[1];
      listed = listed || on;
      items.push({ label: c[0], checked: on, action: () => choose(c[1]) });
    }
    if (!listed) items.push({ label: zoneName(picked), checked: true, action: () => choose(picked.id) });
    items.push({ separator: true }, { label: "Other...", action: () => pickZone("Choose your timezone", homeZone().id, choose) });
    return items;
  }

  function readAsMenu() {
    const p = popup, missing = p.state.missing;
    const use = choice => {
      p.override = choice;
      if (missing) set("assume", choice);   // remembered for the next text with no timezone
      if (popup === p) fill();
      document.dispatchEvent(new Event("tzh:change"));
    };
    const items = missing ? [] : [{ label: "As written", action: () => { p.override = null; if (popup === p) fill(); } }];
    for (const row of CHOICES) { const name = row.split("|")[0]; items.push({ label: name, action: () => use(name) }); }
    items.push({ separator: true }, {
      label: "Other...",
      action: () => { const now = zoneFor(p.override); pickZone("Read times as", now && now.tz ? now.tz.id : null, use); }
    });
    return items;
  }

  // Shows every Windows timezone, as the app's "Other..." window does.
  function pickZone(title, current, done) {
    const list = el("select", { size: 12 });
    list.setAttribute("aria-label", title);
    for (const tz of TP.zones) list.append(el("option", { value: tz.id, textContent: tz.displayName, selected: tz.id === current }));
    const ok = el("button", { type: "submit", textContent: "OK", className: "tzh-ok" }), cancel = el("button", { type: "button", textContent: "Cancel" });
    const form = el("form", { method: "dialog" }, el("h2", { textContent: title }), list, el("div", { className: "tzh-buttons" }, ok, cancel));
    const dialog = el("dialog", { className: "tzh-dialog" }, form);
    cancel.onclick = () => dialog.close("cancel");
    list.ondblclick = () => dialog.close("default");
    dialog.onclose = () => {
      dialog.remove();
      if (dialog.returnValue !== "cancel" && list.value) done(list.value);
    };
    document.body.append(dialog);
    dialog.showModal();
    list.focus();
  }

  // ---- Notices -----------------------------------------------------------------------------------------------------

  const toasts = el("div", { className: "tzh-toasts" });
  let toastTimer = 0;

  function notify(title, text) {
    const toast = el("div", { className: "tzh-toast" }, el("strong", { textContent: title }), el("span", { textContent: text }));
    toast.setAttribute("role", "status");
    toasts.replaceChildren(toast);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.remove(), 6000);
  }

  // ---- Reading the highlighted text -------------------------------------------------------------------------------

  let pointer = null, selecting = false, pillTimer = 0;

  function selectedText() {
    const field = document.activeElement;
    if (field && (field.tagName === "TEXTAREA" || field.tagName === "INPUT") && typeof field.selectionStart === "number") {
      const s = field.value.substring(field.selectionStart, field.selectionEnd);
      if (s) return s;
    }
    return String(window.getSelection());
  }

  function selectionEnd() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    const rects = sel.getRangeAt(0).getClientRects();
    return rects.length ? rects[rects.length - 1] : null;
  }

  function pointerAnchor() {
    if (pointer) return pointer;
    const r = selectionEnd();
    if (r) return { x: r.right + window.scrollX - 12, y: r.bottom + window.scrollY - 12 };
    return { x: window.scrollX + document.documentElement.clientWidth / 2 - 140, y: window.scrollY + window.innerHeight / 3 };
  }

  // The app's default hotkey works here too, for anyone who tries it. The pages don't mention it.
  window.addEventListener("keydown", e => {
    if (e.key === "Escape") { if (!closeMenu()) closePopup(); return; }
    if (e.repeat || e.code !== "KeyT" || !e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey) return;
    e.preventDefault();
    open(selectedText(), pointerAnchor());
  }, true);

  document.addEventListener("pointermove", e => { if (e.pointerType === "mouse") pointer = { x: e.pageX, y: e.pageY }; });

  // Clicking elsewhere closes the popup, unless that click only closed a menu.
  document.addEventListener("pointerdown", e => {
    selecting = true;
    toggledOff = null;
    if (e.target.closest(".tzh-menu")) return;
    if (menu) {
      if (menuOwner.contains(e.target)) toggledOff = menuOwner;
      closeMenu();
      return;
    }
    if (popup && !e.target.closest(".tzh-popup, .tzh-dialog")) closePopup();
  }, true);
  document.addEventListener("pointerup", () => { selecting = false; queuePill(); });

  // The Convert button that appears beside highlighted text. On the page it stands in for the app's hotkey.
  const pill = el("button", { className: "tzh-pill", type: "button", hidden: true, textContent: "Convert" });
  pill.onpointerdown = e => e.preventDefault();   // keep the selection
  pill.onclick = () => { const r = pill.getBoundingClientRect(); open(selectedText(), { x: r.left + window.scrollX - 12, y: r.top + window.scrollY - 18 }); };

  function hidePill() { pill.hidden = true; }
  function queuePill() { clearTimeout(pillTimer); pillTimer = setTimeout(showPill, 250); }
  function showPill() {
    const sel = window.getSelection(), r = selectionEnd();
    const start = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
    if (selecting || popup || menu || !r || !String(sel).trim() || (start && start.closest(OWN_UI))) { hidePill(); return; }
    pill.hidden = false;
    const maxX = window.scrollX + document.documentElement.clientWidth - pill.offsetWidth - 8;
    pill.style.left = Math.max(window.scrollX + 8, Math.min(r.right + window.scrollX - 20, maxX)) + "px";
    pill.style.top = r.bottom + window.scrollY + 8 + "px";
  }
  document.addEventListener("selectionchange", queuePill);

  // ---- Text on the page that follows the settings ------------------------------------------------------------------

  // <span data-zone-name> is the reader's timezone in words; <button data-zone-picker> also opens the menu to change it.
  function refreshLabels() {
    for (const node of document.querySelectorAll("[data-zone-name]")) node.textContent = zoneName(homeZone());
    for (const node of document.querySelectorAll("[data-zone-picker]")) node.textContent = zoneName(homeZone()) + " \u25BE";
  }

  // <p data-convert="Friday 10pm PST"> shows that text converted for the reader, and follows their timezone.
  function refreshExamples() {
    for (const node of document.querySelectorAll("[data-convert]")) {
      const s = read(node.dataset.convert, null);
      paint(node, s.text, s.highlights);
    }
    for (const input of document.querySelectorAll("[data-live-output]")) showLive(input);
  }

  // <textarea data-live-output="#id"> converts as you type into that element.
  function showLive(input) {
    const out = document.querySelector(input.dataset.liveOutput), s = read(input.value, null);
    const body = el("p", { className: "live-text" });
    paint(body, s.text, s.highlights);
    out.replaceChildren(el("p", { className: "live-title", textContent: s.empty ? "Type or paste something above" : s.title.replace(" \u25BE", "") }));
    if (!s.empty) out.append(body);
    if (s.notes.length) out.append(el("p", { className: "live-notes", textContent: s.notes.join("\n") }));
  }

  // <span data-date="friday long"> is the coming Friday, so the samples never show a date in the past.
  // "friday-4" is four days before that Friday. Styles: long, iso, day (of the month), monthyear.
  function fillDates() {
    const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    for (const node of document.querySelectorAll("[data-date]")) {
      const [when, style] = node.dataset.date.split(" "), part = /^([a-z]+)([+-]\d+)?$/.exec(when), d = new Date();
      d.setHours(12, 0, 0, 0);
      const ahead = part[1] === "today" ? 0 : part[1] === "tomorrow" ? 1 : (days.indexOf(part[1]) - d.getDay() + 6) % 7 + 1;
      d.setDate(d.getDate() + ahead + Number(part[2] || 0));
      const iso = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
      node.textContent = style === "iso" ? iso : style === "day" ? String(d.getDate())
        : d.toLocaleDateString("en-US", style === "monthyear" ? { month: "long", year: "numeric" } : { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    }
  }

  // Highlights a sample and converts it, as if the visitor had done both.
  function openFor(target) {
    const range = document.createRange(), sel = window.getSelection();
    range.selectNodeContents(target);
    sel.removeAllRanges();
    sel.addRange(range);
    const r = selectionEnd() || target.getBoundingClientRect();
    open(String(sel), { x: r.left + window.scrollX, y: r.bottom + window.scrollY - 6 });
    popup.node.scrollIntoView({ block: "nearest" });
  }

  function start() {
    document.body.append(toasts, pill);
    fillDates();
    refreshLabels();
    refreshExamples();
    document.addEventListener("tzh:change", refreshExamples);
    document.addEventListener("input", e => { if (e.target.matches("[data-live-output]")) showLive(e.target); });
    document.addEventListener("click", e => {
      const sample = e.target.closest("[data-convert-target]"), picker = e.target.closest("[data-zone-picker]"), soon = e.target.closest("[data-soon]");
      if (sample) openFor(document.querySelector(sample.dataset.convertTarget));
      if (picker) showMenu(homeMenu(), picker);
      if (soon) { e.preventDefault(); notify("Not open yet", soon.dataset.soon); }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
