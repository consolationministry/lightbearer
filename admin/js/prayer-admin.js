import { supabaseRequest } from "./supabase-client.js?v=33";
import { initializeAdminAuth } from "./admin-auth.js?v=33";
import { prayerRequestDeletePath, prayerRequestDetail } from "./prayer-inbox-view.js?v=2";
import {
  PRAYER_RANGE_PRESETS,
  buildPrayerExportTable,
  filterPrayerRows,
  formatDate,
  prayerExportStem,
  prayerExportTitle,
  prayerRowView,
  rangeDescription,
  resolveRange,
  summarizePrayerRequests
} from "./prayer-request-model.js?v=1";
import {
  PRAYER_EXPORT_FORMATS,
  buildPrayerExport,
  downloadPrayerFile,
  prayerFileType,
  prayerHtml,
  printPrayerHtml
} from "./prayer-export.js?v=1";

const LIST_QUERY = "rest/v1/prayer_requests?select=*&order=created_at.desc&limit=500";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function listChipLabel(preset) {
  const found = PRAYER_RANGE_PRESETS.find(entry => entry.id === preset);
  return found ? found.label : "All time";
}

function contactLabel(view) {
  if (view.email) return "Email";
  if (view.phone) return "Phone";
  return "No contact";
}

function excerpt(text, limit) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= (limit || 96)) return clean;
  return clean.slice(0, limit || 96).replace(/[\s,.;:]+\S*$/, "") + "…";
}

function whoText(view) {
  return view.name || view.email || view.phone || "Anonymous";
}

export async function renderPrayerRequests() {
  const content = document.getElementById("admin-content");
  if (!content) return;
  content.replaceChildren();

  const heading = el("div", "page-heading");
  const headingText = document.createElement("div");
  headingText.append(
    el("h1", "", "Prayer Requests"),
    el("p", "", "Private requests submitted through the church website. Only signed-in administrators can read them.")
  );
  const actions = el("div", "pr-actions");
  const refreshButton = el("button", "button button-secondary", "Refresh");
  refreshButton.type = "button";
  const exportButton = el("button", "button button-primary", "Export & print");
  exportButton.type = "button";
  exportButton.disabled = true;
  actions.append(refreshButton, exportButton);
  heading.append(headingText, actions);
  content.append(heading);

  const statsSection = el("section", "pr-stats");
  statsSection.setAttribute("aria-label", "Prayer request totals");
  const panel = el("section", "panel pr-panel");
  const panelHeader = el("header", "panel-header");
  const panelTitle = document.createElement("div");
  const listTitle = el("h2", "", "Recent requests");
  const listSummary = el("p", "", "Loading prayer requests…");
  listTitle.id = "pr-list-title";
  panelTitle.append(listTitle, listSummary);
  const filters = el("div", "pr-filters");
  filters.setAttribute("role", "group");
  filters.setAttribute("aria-label", "Filter prayer requests by date");
  const chips = PRAYER_RANGE_PRESETS.filter(entry => entry.id !== "custom").map(entry => {
    const chip = el("button", "pr-chip", entry.label);
    chip.type = "button";
    chip.dataset.preset = entry.id;
    chip.setAttribute("aria-pressed", entry.id === "all" ? "true" : "false");
    if (entry.id === "all") chip.classList.add("is-active");
    filters.append(chip);
    return chip;
  });
  panelHeader.append(panelTitle, filters);
  const panelBody = el("div", "panel-body");
  const toolbar = el("div", "pr-toolbar");
  const searchLabel = el("label", "pr-search");
  searchLabel.setAttribute("for", "pr-search-input");
  const searchInput = document.createElement("input");
  searchInput.id = "pr-search-input";
  searchInput.type = "search";
  searchInput.placeholder = "Search a request or contact";
  searchInput.autocomplete = "off";
  searchLabel.append(searchInput);
  const status = el("p", "pr-status", "Checking administrator access…");
  status.id = "pr-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  toolbar.append(searchLabel, status);
  const tableWrap = el("div", "table-wrap");
  const table = el("table", "pr-table");
  table.setAttribute("aria-labelledby", "pr-list-title");
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  [["Submitted by", ""], ["Request", "pr-col-request"], ["Received", "pr-col-date"], ["", "pr-col-open"]].forEach(([label, className]) => {
    const th = el("th", className, label);
    th.scope = "col";
    headRow.append(th);
  });
  thead.append(headRow);
  const tbody = document.createElement("tbody");
  table.append(thead, tbody);
  tableWrap.append(table);
  const empty = el("div", "pr-empty");
  empty.hidden = true;
  panelBody.append(toolbar, tableWrap, empty);
  panel.append(panelHeader, panelBody);
  content.append(statsSection, panel);

  const state = { rows: [], preset: "all", query: "", loading: false, openId: "" };

  exportButton.addEventListener("click", () => {
    if (!state.rows.length) {
      status.textContent = "There are no prayer requests to export yet.";
      return;
    }
    openExportDialog(state, status);
  });
  refreshButton.addEventListener("click", () => load());
  chips.forEach(chip => chip.addEventListener("click", () => {
    state.preset = chip.dataset.preset;
    chips.forEach(other => {
      const active = other === chip;
      other.classList.toggle("is-active", active);
      other.setAttribute("aria-pressed", active ? "true" : "false");
    });
    renderTable();
  }));
  searchInput.addEventListener("input", () => {
    state.query = searchInput.value.trim().toLowerCase();
    renderTable();
  });

  function renderStats() {
    const counts = summarizePrayerRequests(state.rows);
    const cards = [
      ["Total requests", counts.total, counts.total === 1 ? "request on record" : "requests on record"],
      ["Today", counts.day, "since midnight"],
      ["This week", counts.week, "since Monday"],
      ["This month", counts.month, counts.year + " in total this year"]
    ];
    statsSection.replaceChildren();
    cards.forEach(([label, value, hint]) => {
      const card = el("article", "pr-stat");
      const top = el("div", "pr-stat-top");
      top.append(el("span", "pr-stat-label", label));
      card.append(top, el("p", "pr-stat-value", String(value)), el("p", "pr-stat-hint", hint));
      statsSection.append(card);
    });
  }

  function visibleRows() {
    const range = resolveRange(state.preset);
    const ranged = filterPrayerRows(state.rows, range);
    if (!state.query) return ranged;
    return ranged.filter(row => {
      const view = prayerRowView(row);
      return [view.name, view.contact, view.request].join(" ").toLowerCase().includes(state.query);
    });
  }

  function renderTable() {
    const rows = visibleRows();
    const total = state.rows.length;
    listSummary.textContent = rows.length + (rows.length === 1 ? " request" : " requests") +
      (state.preset === "all" ? "" : " · " + listChipLabel(state.preset)) +
      (total !== rows.length ? " · " + total + " on record" : "");
    tableWrap.hidden = rows.length === 0;
    empty.hidden = rows.length !== 0;
    if (!rows.length) {
      empty.replaceChildren(
        el("h3", "", state.query ? "No request matches that search" : "No prayer requests in this period"),
        el("p", "", state.query ? "Try a different name, email, phone number or phrase." : "Choose another date filter, or share the prayer form link with the church.")
      );
    }
    tbody.replaceChildren();
    rows.forEach(row => {
      const view = prayerRowView(row);
      const tr = document.createElement("tr");
      tr.tabIndex = 0;
      tr.setAttribute("role", "button");
      tr.setAttribute("aria-label", "Open prayer request from " + whoText(view));
      tr.dataset.id = view.id;
      const who = document.createElement("td");
      who.dataset.label = "Submitted by";
      const whoInner = el("div", "pr-who");
      whoInner.append(el("strong", "", view.name || view.contact || "Contact not provided"));
      if (view.name && view.contact) whoInner.append(el("span", "pr-contact", view.contact));
      const tag = el("span", "pr-tag", contactLabel(view));
      if (view.email) tag.classList.add("pr-tag-email");
      else if (view.phone) tag.classList.add("pr-tag-phone");
      whoInner.append(tag);
      who.append(whoInner);
      const body = el("td", "pr-col-request");
      body.dataset.label = "Request";
      body.append(el("span", "pr-excerpt", excerpt(view.request)));
      const when = el("td", "pr-col-date");
      when.dataset.label = "Received";
      when.append(el("time", "", view.received));
      const open = el("td", "pr-col-open");
      open.append(el("span", "pr-chevron", "›"));
      tr.append(who, body, when, open);
      const activate = () => openDetail(view.id);
      tr.addEventListener("click", activate);
      tr.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          activate();
        }
      });
      tbody.append(tr);
    });
  }

  function openDetail(id) {
    const row = state.rows.find(item => String(item.id) === String(id));
    if (!row) return;
    const view = prayerRowView(row);
    const overlay = el("div", "pr-overlay");
    const drawer = el("section", "pr-drawer");
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-modal", "true");
    drawer.setAttribute("aria-labelledby", "pr-detail-title");
    const head = el("header", "pr-drawer-head");
    const headText = document.createElement("div");
    const title = el("h2", "", view.name || view.contact || "Prayer request");
    title.id = "pr-detail-title";
    headText.append(title, el("p", "", view.received));
    const close = el("button", "pr-close", "✕");
    close.type = "button";
    close.setAttribute("aria-label", "Close prayer request");
    head.append(headText, close);
    const body = el("div", "pr-drawer-body");
    const meta = el("dl", "pr-meta");
    const detail = prayerRequestDetail(row);
    [["Contact", detail.contact || "Not provided"], ["Received", detail.received], ["Request ID", detail.id]].forEach(([key, value]) => {
      meta.append(el("dt", "", key), el("dd", "", value));
    });
    const text = el("p", "pr-request-text", detail.request || "This request has no message body.");
    body.append(meta, text);
    const foot = el("footer", "pr-drawer-foot");
    const copy = el("button", "button button-secondary", "Copy request");
    copy.type = "button";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(detail.request);
        copy.textContent = "Copied";
      } catch (error) {
        copy.textContent = "Copy unavailable";
      }
    });
    const fullPage = el("a", "button button-secondary", "Open full page");
    fullPage.href = "./prayer-detail.html?id=" + encodeURIComponent(detail.id);
    const remove = el("button", "button button-danger", "Delete request");
    remove.type = "button";
    remove.addEventListener("click", async () => {
      if (!window.confirm("Delete this prayer request? This cannot be undone.")) return;
      remove.disabled = true;
      status.textContent = "Deleting prayer request…";
      try {
        const deleted = await supabaseRequest(prayerRequestDeletePath(detail.id), { method: "DELETE", prefer: "return=representation" });
        if (!Array.isArray(deleted) || !deleted.some(item => String(item.id) === detail.id)) {
          throw new Error("The prayer request was not deleted. Refresh and try again.");
        }
        state.rows = state.rows.filter(item => String(item.id) !== detail.id);
        closeDrawer();
        renderStats();
        renderTable();
        status.textContent = "Prayer request deleted.";
      } catch (error) {
        status.textContent = error && error.message ? error.message : "Prayer request could not be deleted.";
        remove.disabled = false;
      }
    });
    foot.append(copy, fullPage, remove);
    drawer.append(head, body, foot);
    overlay.append(drawer);
    document.body.append(overlay);
    document.body.classList.add("pr-scroll-lock");
    const previousFocus = document.activeElement;
    close.focus();

    function onKey(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDrawer();
      }
      if (event.key === "Tab") {
        const focusable = drawer.querySelectorAll("button, a[href]");
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    function closeDrawer() {
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("pr-scroll-lock");
      overlay.remove();
      if (previousFocus && typeof previousFocus.focus === "function") previousFocus.focus();
    }
    overlay.addEventListener("click", event => {
      if (event.target === overlay) closeDrawer();
    });
    close.addEventListener("click", closeDrawer);
    document.addEventListener("keydown", onKey);
  }

  async function load() {
    if (state.loading) return;
    state.loading = true;
    refreshButton.disabled = true;
    status.textContent = "Loading prayer requests…";
    try {
      const rows = await supabaseRequest(LIST_QUERY);
      if (!Array.isArray(rows)) throw new Error("Prayer requests could not be loaded.");
      state.rows = rows;
      status.textContent = "";
      exportButton.disabled = rows.length === 0;
      renderStats();
      renderTable();
    } catch (error) {
      status.textContent = error && error.code === "NOT_CONFIGURED"
        ? "Configure Supabase in admin/config.js before opening requests."
        : "Prayer requests could not be loaded. Confirm an administrator is signed in and the prayer requests migration is applied.";
      state.rows = [];
      renderStats();
      tbody.replaceChildren();
      tableWrap.hidden = true;
      empty.hidden = false;
      empty.replaceChildren(el("h3", "", "Requests are unavailable"), el("p", "", "Check the connection, then use Refresh."));
      listSummary.textContent = "Requests could not be loaded.";
    } finally {
      state.loading = false;
      refreshButton.disabled = false;
    }
  }

  const auth = await initializeAdminAuth();
  if (!auth.authenticated) {
    status.textContent = auth.configured
      ? "Sign in with an approved administrator account to view prayer requests."
      : "Configure Supabase in admin/config.js before opening requests.";
    listSummary.textContent = "Sign in to load prayer requests.";
    return;
  }
  await load();
}

function openExportDialog(state, status) {
  const overlay = el("div", "pr-overlay pr-overlay-center");
  const modal = el("section", "pr-modal");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "pr-export-title");

  const head = el("header", "pr-modal-head");
  const headText = document.createElement("div");
  const title = el("h2", "", "Export & print prayer requests");
  title.id = "pr-export-title";
  headText.append(title, el("p", "", "Choose the period first. The preview updates before anything downloads."));
  const close = el("button", "pr-close", "✕");
  close.type = "button";
  close.setAttribute("aria-label", "Close export");
  head.append(headText, close);

  const body = el("div", "pr-modal-body");

  const rangeBlock = document.createElement("fieldset");
  rangeBlock.className = "pr-range";
  const legend = document.createElement("legend");
  legend.textContent = "Which period?";
  const rangeGrid = el("div", "pr-range-grid");
  const options = [
    ["day", "Today", "Requests from today"],
    ["week", "This week", "Monday to now"],
    ["month", "This month", "1st to now"],
    ["year", "This year", "January to now"],
    ["all", "All time", "Everything on record"],
    ["custom", "Custom dates", "Pick a start and end date"]
  ];
  const customBlock = el("div", "pr-custom");
  const fromWrap = el("label", "pr-field");
  fromWrap.append(el("span", "", "From"));
  const fromInput = document.createElement("input");
  fromInput.type = "date";
  fromWrap.append(fromInput);
  const toWrap = el("label", "pr-field");
  toWrap.append(el("span", "", "To"));
  const toInput = document.createElement("input");
  toInput.type = "date";
  toWrap.append(toInput);
  customBlock.append(fromWrap, toWrap);
  customBlock.hidden = true;

  const state2 = { preset: PRAYER_RANGE_PRESETS.some(entry => entry.id === state.preset) ? state.preset : "all", includeContact: true, includeDate: true };

  const radios = options.map(([id, label, hint]) => {
    const option = el("label", "pr-range-option");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "pr-export-range";
    input.value = id;
    input.checked = state2.preset === id;
    option.append(input, el("strong", "", label), el("span", "", hint));
    option.classList.toggle("is-active", input.checked);
    input.addEventListener("change", () => {
      state2.preset = id;
      rangeGrid.querySelectorAll(".pr-range-option").forEach(node => node.classList.toggle("is-active", node.querySelector("input").checked));
      customBlock.hidden = id !== "custom";
      if (id === "custom" && !fromInput.value) {
        const today = new Date();
        const pad = part => String(part).padStart(2, "0");
        const value = today.getFullYear() + "-" + pad(today.getMonth() + 1) + "-" + pad(today.getDate());
        fromInput.value = value;
        toInput.value = value;
      }
      refresh();
    });
    rangeGrid.append(option);
    return input;
  });
  if (state2.preset === "custom") customBlock.hidden = false;
  rangeBlock.append(legend, rangeGrid, customBlock);

  const optionsBlock = el("div", "pr-export-options");
  const contactToggle = document.createElement("label");
  const contactInput = document.createElement("input");
  contactInput.type = "checkbox";
  contactInput.checked = true;
  contactToggle.append(contactInput, el("span", "", "Include submitted contact details (name, email or phone as sent)"));
  const dateToggle = document.createElement("label");
  const dateInput = document.createElement("input");
  dateInput.type = "checkbox";
  dateInput.checked = true;
  dateToggle.append(dateInput, el("span", "", "Include the date each request was submitted"));
  optionsBlock.append(contactToggle, dateToggle);
  contactInput.addEventListener("change", () => {
    state2.includeContact = contactInput.checked;
    refresh();
  });
  dateInput.addEventListener("change", () => {
    state2.includeDate = dateInput.checked;
    refresh();
  });

  const previewBlock = el("section", "pr-preview");
  const previewHead = el("div", "pr-preview-head");
  const previewTitle = el("h3", "", "Preview");
  const previewCount = el("p", "", "");
  previewHead.append(previewTitle, previewCount);
  const previewScroll = el("div", "pr-preview-scroll");
  const previewTable = document.createElement("table");
  previewTable.className = "pr-preview-table";
  previewScroll.append(previewTable);
  const previewNote = el("p", "pr-note", "");
  previewBlock.append(previewHead, previewScroll, previewNote);

  const formatsBlock = document.createElement("section");
  formatsBlock.className = "pr-formats";
  const formatsTitle = el("h3", "", "Download or print");
  const formatGrid = el("div", "pr-format-grid");
  const formatNote = el("p", "pr-note", "Every button produces a real file of that type. Legacy Word .doc is not offered because browsers cannot write it reliably; the Word button downloads a .docx that Word and Google Docs open.");

  formatsBlock.append(formatsTitle, formatGrid, formatNote);

  body.append(rangeBlock, optionsBlock, previewBlock, formatsBlock);
  const foot = el("footer", "pr-modal-foot");
  const printButton = el("button", "button button-secondary", "Print preview");
  printButton.type = "button";
  const cancelButton = el("button", "button button-secondary", "Close");
  cancelButton.type = "button";
  foot.append(printButton, cancelButton);
  modal.append(head, body, foot);
  overlay.append(modal);

  let currentTable = { headers: [], rows: [], count: 0 };
  let currentRange = resolveRange(state2.preset);

  function computedRange() {
    return resolveRange(state2.preset, { custom: { start: fromInput.value, end: toInput.value } });
  }

  function refresh() {
    const range = computedRange();
    currentRange = range;
    if (range.invalid) {
      previewCount.textContent = "Choose a start date";
      previewTable.replaceChildren();
      previewNote.textContent = "Pick a start date for the custom range.";
      formatGrid.querySelectorAll("button").forEach(button => { button.disabled = true; });
      printButton.disabled = true;
      return;
    }
    const rows = filterPrayerRows(state.rows, range);
    currentTable = buildPrayerExportTable(rows, { includeContact: state2.includeContact, includeDate: state2.includeDate });
    previewCount.textContent = currentTable.count + (currentTable.count === 1 ? " request · " : " requests · ") + rangeDescription(range);
    previewTable.replaceChildren();
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    currentTable.headers.forEach(header => {
      const th = el("th", "", header);
      th.scope = "col";
      headRow.append(th);
    });
    thead.append(headRow);
    const tbody = document.createElement("tbody");
    const shown = currentTable.rows.slice(0, 8);
    shown.forEach(row => {
      const tr = document.createElement("tr");
      row.forEach((cell, index) => {
        const td = el("td", index === 2 ? "pr-preview-request" : "", cell || "");
        tr.append(td);
      });
      tbody.append(tr);
    });
    if (!shown.length) {
      const tr = document.createElement("tr");
      const td = el("td", "pr-preview-empty", "No prayer requests in this period.");
      td.colSpan = Math.max(1, currentTable.headers.length);
      tr.append(td);
      tbody.append(tr);
    }
    previewTable.append(thead, tbody);
    const contactColumns = currentTable.headers.filter(header => /^(name|email|phone)$/i.test(header));
    const parts = [];
    if (state2.includeContact) {
      parts.push(contactColumns.length
        ? "Contact columns included: " + contactColumns.join(", ") + "."
        : "No contact details were submitted for these requests.");
      parts.push("The public form asks for a prayer request plus one contact field (email or phone), so that is exactly what the contact column carries. A separate name is only added when the submission actually has one.");
    } else {
      parts.push("Contact details are excluded from this export.");
    }
    if (!state2.includeDate) parts.push("The submission date is excluded.");
    if (currentTable.count > shown.length) parts.push("The preview shows the first " + shown.length + "; the download includes all " + currentTable.count + ".");
    previewNote.textContent = parts.join(" ");
    const empty = currentTable.count === 0;
    formatGrid.querySelectorAll("button").forEach(button => { button.disabled = empty; });
    printButton.disabled = empty;
  }

  function meta() {
    return {
      title: prayerExportTitle(currentRange),
      generatedAt: formatDate(new Date()),
      range: currentRange
    };
  }

  function closeDialog() {
    document.removeEventListener("keydown", onKey);
    document.body.classList.remove("pr-scroll-lock");
    overlay.remove();
    status.textContent = "Prayer requests ready.";
  }
  function onKey(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeDialog();
    }
  }

  PRAYER_EXPORT_FORMATS.forEach(format => {
    const button = el("button", "pr-format");
    button.type = "button";
    button.dataset.format = format.id;
    button.append(el("strong", "", format.label), el("span", "", format.detail));
    button.addEventListener("click", async () => {
      const label = button.querySelector("strong");
      const original = label.textContent;
      button.disabled = true;
      label.textContent = "Preparing…";
      try {
        const blob = await buildPrayerExport(format.id, currentTable, meta());
        const type = prayerFileType(format.id);
        downloadPrayerFile(blob, prayerExportStem(currentRange) + "." + type.extension);
        status.textContent = format.label + " download started (" + currentTable.count + " requests).";
        label.textContent = "Downloaded";
        setTimeout(() => { label.textContent = original; }, 2500);
      } catch (error) {
        status.textContent = (error && error.message) ? error.message : "That export could not be prepared.";
        label.textContent = original;
      } finally {
        button.disabled = false;
      }
    });
    formatGrid.append(button);
  });

  printButton.addEventListener("click", () => {
    if (!currentTable.count) return;
    printPrayerHtml(prayerHtml(currentTable, meta()));
  });
  cancelButton.addEventListener("click", closeDialog);
  close.addEventListener("click", closeDialog);
  overlay.addEventListener("click", event => {
    if (event.target === overlay) closeDialog();
  });
  fromInput.addEventListener("change", refresh);
  toInput.addEventListener("change", refresh);

  document.body.append(overlay);
  document.body.classList.add("pr-scroll-lock");
  document.addEventListener("keydown", onKey);
  refresh();
  const checked = radios.find(input => input.checked);
  if (checked) checked.focus();
}
