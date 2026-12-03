import {
  deleteAdminLiveAudioProgram,
  endAdminLiveAudioProgram,
  loadAdminLiveAudioInteractions,
  loadAdminLiveAudioBursts,
  loadAdminLiveAudioData,
  saveAdminLiveAudioCategories,
  saveAdminLiveAudioProgram,
  setAdminLiveAudioStatus,
  startAdminLiveAudioProgram,
  uploadAdminLiveAudioSegment,
  uploadAdminLiveAudioRecording,
  uploadAdminLiveAudioImage,
  uploadAdminLiveAudioFile
} from "./live-audio-admin-data.js?v=2";

// Audio file the admin picked in the details form. It uploads when the form is saved.
let pendingAudioFile = null;
import { createLiveAudioId, subscribeLiveAudioBursts } from "../../js/live-audio-realtime.js";
import { startLiveAudioRecording } from "../../js/live-audio-recording.js?v=4";
import { AUDIO_CONTROL_SPECS, AUDIO_PRESETS, createLiveAudioMicEngine, DEFAULT_AUDIO_SETTINGS, suggestRecordingGain, startLiveAudioPublisher } from "../../js/live-audio-webrtc.js?v=7";
import { buildWaveformBars, getWaveformDisplayGain, scaleWaveformBars } from "./live-audio-waveform.js";
import { deleteLocalRecording, getLocalRecording, listLocalRecordings, saveLocalRecording } from "./offline-recording-store.js";
import { exportLiveAudioProgram, exportLiveRecordingSnapshot, isExportableChurchRecording } from "./live-audio-export.js?v=3";

let activeTab = "programs";
let editingId = null;
let wizardStep = 1;
let cachedData = null;
let loadingPromise = null;
let loadError = "";
let activeMicEngine = null;
let activeMicFrame = null;
let offlineRecorder = null;
let offlineRecordingStartedAt = null;
let offlineRecordingPreviewUrl = "";
let offlineRecordingBusy = false;
let offlineSaveLastError = "";
let offlineSavePhase = "";
let waveformDisplayGain = 1;
let activeBroadcaster = null;
let activeBroadcastId = null;
let activeRecording = null;
let activeRecordingSessionId = null;
let activeBroadcastRecordingEnabled = false;
let pendingRecordingChoiceId = null;
let pendingDraftPublishId = null;
let pendingBroadcastFinalization = null;
let endingBroadcastId = null;
let unloadWarningHandler = null;
let audioSettings = Object.assign({}, DEFAULT_AUDIO_SETTINGS);
// Which capture profile the mic chain uses, for the live listener stream and
// for anything recorded (offline or during a broadcast). "music" (default)
// keeps instruments and a speaker's full band: no browser echo cancellation, no
// speech noise suppression, stereo when available, gentle dynamics. "voice" is
// the old talker-only cleanup for a single speaking voice.
const CAPTURE_PROFILE_STORAGE_KEY = "lightbearer-record-capture-profile";
function storedCaptureProfile() {
  try {
    const saved = globalThis.localStorage && localStorage.getItem(CAPTURE_PROFILE_STORAGE_KEY);
    return saved === "voice" ? "voice" : "music";
  } catch (error) {
    return "music";
  }
}
let recordingCaptureProfile = storedCaptureProfile();
function setRecordingCaptureProfile(profile) {
  recordingCaptureProfile = profile === "voice" ? "voice" : "music";
  try {
    if (globalThis.localStorage) localStorage.setItem(CAPTURE_PROFILE_STORAGE_KEY, recordingCaptureProfile);
  } catch (error) {}
  return recordingCaptureProfile;
}
let activeMicMuted = false;
let activeListenerCount = 0;
let activeSignalStatus = "connecting";
let reconnectNoticeTimer = null;
let activeNetworkStatus = { level: 0, label: "Checking", connectedListeners: 0, listenerCount: 0, weakListeners: 0, route: "—" };
let networkAlertKey = "";
let networkToastTimer = null;
let studioInteractions = null;
let activeMixerTab = "eq";
let studioBurstCursor = null;
let studioBurstTimer = null;
let studioBurstSub = null;
const FEED_EMOJI = { love: "❤️", clap: "👏", fire: "🔥", like: "👍" };
let studioInteractionsError = "";
let studioRefreshTimer = null;
let studioClockTimer = null;
let studioVisible = false;
let availableMicrophones = [];
let selectedMicrophoneId = "";
let microphoneScanPending = false;

function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  })[character]);
}

function toast(message) {
  const node = document.getElementById("admin-toast");
  if (!node) return;
  node.textContent = message;
  node.hidden = false;
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => { node.hidden = true; }, 4200);
}

function syncBeforeUnloadWarning() {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  const pendingRecording = pendingBroadcastFinalization &&
    pendingBroadcastFinalization.recording &&
    !pendingBroadcastFinalization.recordingUploaded &&
    pendingBroadcastFinalization.phase !== "complete";
  const shouldWarn = Boolean(activeBroadcaster || endingBroadcastId || pendingRecording);
  if (shouldWarn && !unloadWarningHandler) {
    unloadWarningHandler = event => {
      event.preventDefault();
      event.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", unloadWarningHandler);
  } else if (!shouldWarn && unloadWarningHandler) {
    window.removeEventListener("beforeunload", unloadWarningHandler);
    unloadWarningHandler = null;
  }
}

function formatDate(value) {
  if (!value) return "Date not set";
  const parsed = new Date(value.length === 10 ? value + "T12:00:00" : value);
  if (Number.isNaN(parsed.getTime())) return "Date not set";
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(parsed);
}

function formatElapsed(value) {
  const startedAt = new Date(value || "").getTime();
  if (!Number.isFinite(startedAt)) return "00:00:00";
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [hours, minutes, seconds % 60].map(part => String(part).padStart(2, "0")).join(":");
}

function formatClock(value) {
  const date = new Date(value || "");
  if (Number.isNaN(date.getTime())) return "Recently";
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
}

function safeImageUrl(value) {
  try {
    const parsed = new URL(String(value || "").trim());
    return parsed.protocol === "https:" ? parsed.href : "";
  } catch (error) {
    return "";
  }
}

function studioConnectionLabel() {
  if (activeSignalStatus === "connected") return "Audio room connected";
  if (activeSignalStatus === "reconnecting" || activeSignalStatus === "disconnected") return "Reconnecting live audio";
  return "Connecting audio room";
}

function showNetworkToast(title, message, key) {
  const toastNode = document.querySelector("[data-network-toast]");
  if (!toastNode || !studioVisible) return;
  if (networkAlertKey === key) return;
  networkAlertKey = key;
  const titleNode = toastNode.querySelector("[data-network-toast-title]");
  const messageNode = toastNode.querySelector("[data-network-toast-message]");
  if (titleNode) titleNode.textContent = title;
  if (messageNode) messageNode.textContent = message;
  toastNode.hidden = false;
  if (networkToastTimer !== null) window.clearTimeout(networkToastTimer);
  networkToastTimer = window.setTimeout(() => {
    toastNode.hidden = true;
    networkToastTimer = null;
  }, 5200);
}

function updateStudioNetworkStatus(status) {
  activeNetworkStatus = Object.assign({}, activeNetworkStatus, status || {});
  const meter = document.querySelector("[data-network-meter]");
  const label = document.querySelector("[data-network-label]");
  const route = document.querySelector("[data-network-route]");
  const level = Math.max(0, Math.min(5, Number(activeNetworkStatus.level) || 0));
  const labelText = activeNetworkStatus.label || "Checking";
  if (meter) {
    meter.dataset.level = String(level);
    meter.setAttribute("aria-label", "Network quality: " + labelText);
  }
  if (label) label.textContent = labelText;
  if (route) {
    const connected = Number(activeNetworkStatus.connectedListeners) || 0;
    route.textContent = connected
      ? (activeNetworkStatus.route || "Route —") + " · " + connected + (connected === 1 ? " listener" : " listeners")
      : labelText === "Waiting for listeners" ? "No listeners yet" : activeSignalStatus === "reconnecting" ? "Reconnecting…" : "Measuring";
  }

  const weakListeners = Number(activeNetworkStatus.weakListeners) || 0;
  if (level > 0 && level <= 2) {
    showNetworkToast(
      "Network " + labelText.toLowerCase(),
      weakListeners
        ? weakListeners + (weakListeners === 1 ? " listener has" : " listeners have") + " a weak connection. Reconnecting automatically."
        : "Audio may pause briefly. The connection is retrying automatically.",
      "quality-" + level + "-" + weakListeners
    );
  } else if (weakListeners > 0) {
    showNetworkToast(
      "Some listeners have a weak network",
      weakListeners + (weakListeners === 1 ? " listener is" : " listeners are") + " reconnecting.",
      "weak-listeners-" + weakListeners
    );
  } else if (level >= 3 || labelText === "Waiting for listeners") {
    networkAlertKey = "";
  }
}

function renderStudioComments(comments) {
  if (!Array.isArray(comments) || !comments.length) {
    return '<div class="audio-studio-chat-empty"><span aria-hidden="true">✦</span><strong>No listener comments yet</strong><p>New comments will appear here while you’re live.</p></div>';
  }
  return comments.map(comment =>
    '<article class="audio-studio-comment"><span class="audio-studio-comment-avatar" aria-hidden="true">L</span><div class="audio-studio-comment-body">' +
    '<div class="audio-studio-comment-meta"><strong>Listener</strong><time datetime="' + escapeHtml(comment.createdAt) + '">' +
    escapeHtml(formatClock(comment.createdAt)) + '</time></div><p>' + escapeHtml(comment.body) + "</p></div></article>"
  ).join("");
}

function icon(name) {
  const paths = {
    radio: '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v10a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5z"/><path d="m7 5 10-3M8 15h8"/><circle cx="8" cy="10" r="1.7"/>',
    back: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
    mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/>',
    wifi: '<path d="M5 12.55a11 11 0 0 1 14.08 0M8.5 16.1a5.5 5.5 0 0 1 7 0M12 20h.01"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    shield: '<path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/>',
    speaker: '<path d="M4 10v4h4l5 4V6l-5 4H4Z"/><path d="M17 9a5 5 0 0 1 0 6M19 6a9 9 0 0 1 0 12"/>',
    edit: '<path d="m15 5 4 4M4 20l4-.8L19 8a2.1 2.1 0 0 0-3-3L5 16l-1 4Z"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M5 7l1 14h12l1-14M9 7V4h6v3"/>'
  };
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[name] || "") + "</svg>";
}

function tabButton(id, label) {
  return '<button class="audio-admin-tab' + (activeTab === id ? " is-active" : "") +
    '" type="button" data-action="audio-admin-tab" data-tab="' + id + '" aria-pressed="' + (activeTab === id) + '">' + label + "</button>";
}

function refreshAdminData() {
  if (loadingPromise) return loadingPromise;
  loadError = "";
  let timeoutId;
  loadingPromise = Promise.race([
    loadAdminLiveAudioData(),
    new Promise((resolve, reject) => { timeoutId = setTimeout(() => reject(new Error("Live Audio timed out while connecting to the broadcast service. Check the API response and try again.")), 15000); })
  ]).then(data => {
    cachedData = data;
    loadError = "";
    return data;
  }).catch(error => {
    loadError = error && error.message ? error.message : "Live Audio setup could not be loaded.";
    throw error;
  }).finally(() => {
    clearTimeout(timeoutId);
    loadingPromise = null;
    rerender();
  });
  return loadingPromise;
}

export function ensureLiveAudioAdminLoaded() {
  return refreshAdminData();
}

function renderStats(data) {
  const stats = data.stats || {};
  const cards = [
    ["Total broadcasts", Number(stats.total_broadcasts) || 0],
    ["Listener sessions", Number(stats.total_listeners) || 0],
    ["Reactions", Number(stats.total_likes) || 0],
    ["Comments", Number(stats.total_comments) || 0]
  ];
  return '<section class="stats-grid audio-admin-stats" aria-label="Live Audio statistics">' + cards.map(card =>
    '<article class="stat-card"><div class="stat-head"><span class="stat-label">' + card[0] +
    '</span><span class="audio-admin-stat-icon">' + icon("radio") + '</span></div><p class="stat-value">' +
    card[1] + '</p><p class="stat-hint">Shared web broadcast data</p></article>'
  ).join("") + "</section>";
}

function renderProgramRows(data) {
  const programs = data.programs.filter(program =>
    activeTab === "drafts" ? program.status === "draft" :
      activeTab === "published" ? program.status === "published" : true
  );
  if (!programs.length) {
    const title = activeTab === "drafts" ? "No drafts yet" :
      activeTab === "published" ? "No published broadcasts yet" : "No broadcasts yet";
    return '<div class="audio-admin-empty">' + icon("radio") + "<h2>" + title +
      '</h2><p>Choose Go live to add programme details, test the microphone, then start the web broadcast.</p></div>';
  }
  return '<div class="audio-admin-table-wrap"><table class="audio-admin-table"><thead><tr>' +
    '<th scope="col">Broadcast</th><th scope="col">Category</th><th scope="col">Status</th>' +
    '<th scope="col">Date</th><th scope="col">Actions</th></tr></thead><tbody>' +
    programs.map(program => {
      const status = program.onAir
        ? '<span class="status-pill status-published">Live now</span>'
        : '<span class="status-pill ' + (program.status === "published" ? "status-published" : "status-draft") + '">' +
          (program.status === "published" ? "Published" : "Draft") + "</span>";
      return '<tr><td><strong>' + escapeHtml(program.title) + '</strong><small>' +
        escapeHtml(program.speaker || "Minister not set") + "</small></td><td>" +
        escapeHtml(program.category) + "</td><td>" + status + "</td><td>" +
        escapeHtml(formatDate(program.date)) + '</td><td><div class="audio-admin-actions">' +
        '<button class="button button-secondary" type="button" data-action="audio-admin-edit" data-id="' +
        escapeHtml(program.id) + '">' + icon("edit") + " Edit</button>" +
        (program.onAir
          ? '<button class="button button-secondary audio-admin-stop" type="button" data-action="audio-admin-stop-live" data-id="' + escapeHtml(program.id) + '">End broadcast</button>'
          : '<button class="button button-primary" type="button" data-action="audio-admin-go-live" data-id="' + escapeHtml(program.id) + '">Go live</button>') +
        (program.status === "draft"
          ? '<button class="button button-secondary" type="button" data-action="audio-admin-publish" data-id="' + escapeHtml(program.id) + '">Publish</button>'
          : "") +
        (program.status === "published" && isExportableChurchRecording(program)
          ? '<button class="button button-secondary" type="button" data-action="audio-admin-export-programme" data-id="' +
            escapeHtml(program.id) + '" aria-label="Export ' + escapeHtml(program.title) + ' audio">Export</button>'
          : "") +
        '<button class="button button-secondary audio-admin-delete" type="button" data-action="audio-admin-delete" data-id="' +
        escapeHtml(program.id) + '" aria-label="Delete ' + escapeHtml(program.title) + '">' + icon("trash") + "</button>" +
        "</div></td></tr>";
    }).join("") + "</tbody></table></div>";
}

function renderBroadcastActionDialog() {
  if (pendingBroadcastFinalization) {
    const finalization = pendingBroadcastFinalization;
    const title = escapeHtml(finalization.title || "Broadcast");
    let heading = "Broadcast ended";
    let message = "";
    let actions = "";
    let status = "";

    if (finalization.phase === "ending") {
      heading = "Finishing your broadcast";
      message = "The stream is stopping and the recording is being finalized. Keep this page open.";
      status = '<span class="audio-finalize-spinner" aria-hidden="true"></span>';
    } else if (finalization.phase === "choice") {
      message = '“' + title + '” is off air and saved as a draft. It will stay off the public Listen page until you choose to publish the complete recording.';
      actions = '<button class="button button-secondary" type="button" data-action="audio-admin-discard-recording">Keep draft without recording</button>' +
        '<button class="button button-secondary" type="button" data-action="audio-admin-keep-draft">Save privately as draft</button>' +
        '<button class="button button-primary" type="button" data-action="audio-admin-publish-ended">Upload &amp; publish</button>';
    } else if (finalization.phase === "uploading") {
      heading = "Uploading the complete recording";
      message = '“' + title + '” remains unpublished while its full recording uploads. Do not refresh or close this page until upload is complete.';
      status = '<span class="audio-finalize-spinner" aria-hidden="true"></span>';
    } else if (finalization.phase === "saving-draft") {
      heading = "Saving the recording privately";
      message = '“' + title + '” is being saved as a draft. Its full recording will stay private and will not appear on the public Listen page.';
      status = '<span class="audio-finalize-spinner" aria-hidden="true"></span>';
    } else if (finalization.phase === "draft-complete") {
      heading = "Private draft saved";
      message = 'The complete recording of “' + title + '” is saved privately. You can publish it later from Drafts.';
      actions = '<button class="button button-primary" type="button" data-action="audio-admin-complete-finalization">Complete</button>';
    } else if (finalization.phase === "complete") {
      heading = "Recording published";
      message = 'The complete recording of “' + title + '” is uploaded and now available on the public Listen page.';
      actions = '<button class="button button-primary" type="button" data-action="audio-admin-complete-finalization">Complete</button>';
    } else if (finalization.phase === "error" && finalization.errorStage === "ending") {
      heading = "Broadcast stopped — retry save";
      message = "The stream has stopped, but the programme could not yet be marked as ended. It has not been published.";
      actions = '<button class="button button-primary" type="button" data-action="audio-admin-retry-end">Retry</button>';
    } else if (finalization.phase === "error" && finalization.errorStage === "draft") {
      heading = "Private draft save did not complete";
      message = "The programme remains unpublished. Retry to save the complete recording privately.";
      actions = (!finalization.recordingUploaded
        ? '<button class="button button-secondary" type="button" data-action="audio-admin-discard-recording">Keep draft without recording</button>'
        : "") +
        '<button class="button button-primary" type="button" data-action="audio-admin-keep-draft">Retry private save</button>';
    } else if (finalization.phase === "error") {
      heading = "Upload did not complete";
      message = "The programme remains a draft and is hidden from the public Listen page. Keep this page open if you want to retry without losing the recording.";
      actions = '<button class="button button-secondary" type="button" data-action="audio-admin-keep-draft">Save privately as draft</button>' +
        '<button class="button button-primary" type="button" data-action="audio-admin-publish-ended">' +
        (finalization.recordingUploaded ? "Retry publishing" : "Retry upload & publish") + '</button>';
    } else {
      heading = "Broadcast saved as a draft";
      message = finalization.error
        ? "The broadcast ended, but no complete recording is available to publish. " + escapeHtml(finalization.error)
        : "The broadcast ended without a complete recording, so it remains a draft and is not visible on the public Listen page.";
      actions = '<button class="button button-primary" type="button" data-action="audio-admin-complete-finalization">Complete</button>';
    }

    const warning = finalization.recording && !finalization.recordingUploaded &&
      finalization.phase !== "complete" && finalization.phase !== "ending"
      ? '<div class="audio-finalize-warning"><strong>Keep this page open.</strong> Refreshing or closing it before the upload completes can discard the recording.</div>'
      : "";
    return '<div class="audio-finalize-backdrop"><section class="audio-finalize-dialog" role="dialog" aria-modal="true" aria-labelledby="audio-finalize-title">' +
      '<span class="audio-finalize-kicker">LIVE AUDIO · BROADCAST ENDED</span><h2 id="audio-finalize-title">' + heading + '</h2>' +
      '<p>' + message + '</p>' + (finalization.error && finalization.phase === "error"
        ? '<p class="audio-finalize-error" role="alert">' + escapeHtml(finalization.error) + '</p>' : "") +
      status + warning + (actions ? '<div class="audio-finalize-actions">' + actions + '</div>' : "") + '</section></div>';
  }

  if (pendingRecordingChoiceId) {
    return '<div class="audio-finalize-backdrop"><section class="audio-finalize-dialog" role="dialog" aria-modal="true" aria-labelledby="audio-recording-choice-title">' +
      '<span class="audio-finalize-kicker">LIVE AUDIO · READY TO GO LIVE</span><h2 id="audio-recording-choice-title">Record this broadcast?</h2>' +
      '<p>Recording starts with the live broadcast. You can publish it after the complete audio has uploaded, or keep the ended programme as a draft.</p>' +
      '<div class="audio-finalize-actions"><button class="button button-secondary" type="button" data-action="audio-admin-cancel-live-start">Cancel</button>' +
      '<button class="button button-secondary" type="button" data-action="audio-admin-live-without-recording">Go live without recording</button>' +
      '<button class="button button-primary" type="button" data-action="audio-admin-live-with-recording">Go live &amp; record</button></div></section></div>';
  }

  if (pendingDraftPublishId) {
    const program = cachedData && cachedData.programs.find(item => item.id === pendingDraftPublishId);
    const title = escapeHtml(program ? program.title : "this broadcast");
    return '<div class="audio-finalize-backdrop"><section class="audio-finalize-dialog" role="dialog" aria-modal="true" aria-labelledby="audio-draft-publish-title">' +
      '<span class="audio-finalize-kicker">LIVE AUDIO · DRAFT</span><h2 id="audio-draft-publish-title">Publish this broadcast?</h2>' +
      '<p>“' + title + '” will be visible on the public Listen page.</p>' +
      '<div class="audio-finalize-actions"><button class="button button-secondary" type="button" data-action="audio-admin-cancel-draft-publish">Cancel</button>' +
      '<button class="button button-primary" type="button" data-action="audio-admin-confirm-draft-publish">Publish</button></div></section></div>';
  }
  return "";
}

function renderProgramDetails(data) {
  const existing = data.programs.find(program => program.id === editingId);
  const item = existing || { title: "", speaker: "", category: data.categories[0] || "Other", imageUrl: "", description: "", venue: "", date: "" };
  const categories = data.categories.map(category =>
    '<option value="' + escapeHtml(category) + '"' + (category === item.category ? " selected" : "") + ">" + escapeHtml(category) + "</option>"
  ).join("");
  const image = item.imageUrl
    ? '<img data-preview-image src="' + escapeHtml(item.imageUrl) + '" alt="" loading="lazy">'
    : '<img data-preview-image src="" alt="" hidden>';
  return '<section class="audio-admin-form-wrap audio-broadcast-setup"><div class="audio-broadcast-heading">' +
    '<button class="audio-broadcast-back" type="button" data-action="audio-admin-back">' + icon("back") + "Back to broadcasts</button>" +
    '<div class="audio-broadcast-heading-row"><div><p class="audio-wizard-step">LIVE AUDIO · SETUP</p><h1>' +
    (existing ? "Edit Broadcast" : "Create New Broadcast") +
    '</h1><p>Set up your programme details before testing the microphone.</p></div>' +
    '<div class="audio-broadcast-steps" aria-label="Broadcast setup progress"><span class="is-current"><b>1</b> Details</span><i></i><span><b>2</b> Mic test</span><i></i><span><b>3</b> Go live</span></div></div></div>' +
    '<div class="audio-broadcast-layout"><form class="audio-broadcast-form" id="live-audio-program-form">' +
    '<section class="audio-broadcast-card audio-broadcast-intro-card" aria-label="Broadcast thumbnail and description">' +
    '<div class="audio-thumbnail-column"><label class="audio-broadcast-label" for="audio-image">Broadcast thumbnail</label>' +
    '<div class="audio-thumbnail-preview">' + image + '<div data-preview-placeholder ' + (item.imageUrl ? "hidden" : "") + '><img src="../assets/demo-church-mark.png" alt=""><span>Programme artwork</span></div>' +
    '<span class="audio-preview-badge">DRAFT</span></div>' +
    '<div class="audio-thumbnail-url"><label for="audio-image">Thumbnail image URL</label><input class="form-input" id="audio-image" name="imageUrl" type="url" inputmode="url" placeholder="https://…" value="' + escapeHtml(item.imageUrl) + '">' +
    '<label class="button button-secondary audio-file-picker">Upload image<input type="file" accept="image/jpeg,image/png,image/webp,image/gif" data-audio-image-file hidden></label>' +
    '<small>Upload a JPG, PNG, WebP or GIF file, or paste an HTTPS image address.</small></div></div>' +
    '<div class="audio-broadcast-primary-fields"><div class="admin-field"><label for="audio-title">Broadcast title <span aria-hidden="true">*</span></label>' +
    '<input class="form-input" id="audio-title" name="title" maxlength="120" value="' + escapeHtml(item.title) + '" placeholder="e.g. Sunday Worship Live" required>' +
    '<small class="audio-character-count"><span data-title-count>' + String(item.title.length) + '</span>/120</small></div>' +
    '<div class="admin-field"><label for="audio-description">Description</label><textarea class="form-textarea" id="audio-description" name="description" rows="4" maxlength="500" placeholder="Tell listeners what to expect…">' +
    escapeHtml(item.description) + '</textarea><small class="audio-character-count"><span data-description-count>' + String(item.description.length) + '</span>/500</small></div></div></section>' +
    '<section class="audio-broadcast-card"><h2 class="audio-broadcast-card-title">Broadcast details</h2><div class="audio-broadcast-details-grid">' +
    '<div class="admin-field"><label for="audio-speaker">Minister / Preacher</label><input class="form-input" id="audio-speaker" name="speaker" maxlength="100" value="' + escapeHtml(item.speaker) + '" placeholder="Minister name"></div>' +
    '<div class="admin-field"><label for="audio-venue">Venue / Location</label><input class="form-input" id="audio-venue" name="venue" maxlength="140" value="' + escapeHtml(item.venue) + '" placeholder="Main sanctuary"></div>' +
    '<div class="admin-field"><label for="audio-date">Broadcast date</label><input class="form-input" id="audio-date" name="date" type="date" value="' + escapeHtml(item.date) + '"></div>' +
    '<div class="admin-field"><label for="audio-category">Programme / Service type</label><select class="form-select" id="audio-category" name="category">' + categories + "</select>" +
    '<small class="audio-field-note">This selection is also shown as the programme category.</small></div></div>' +
    '<div class="admin-field audio-audio-file"><label for="audio-file">Full audio recording (optional)</label>' +
    '<input class="form-input" id="audio-file" type="file" accept="audio/webm,audio/ogg,audio/mp4,.webm,.ogg,.m4a" data-audio-file>' +
    '<small class="audio-field-note">Choose a WebM, OGG or M4A file. It uploads when you save this draft.</small></div></section>' +
    '<div class="audio-broadcast-form-footer"><button class="button button-secondary" type="button" data-action="audio-admin-back">Cancel</button>' +
    '<div><button class="button button-secondary" type="submit" data-audio-status="draft">Save draft</button>' +
    '<button class="button button-primary" type="submit" data-audio-next="true">Next: Configure Stream <span aria-hidden="true">›</span></button></div></div></form>' +
    '<aside class="audio-broadcast-aside"><section class="audio-broadcast-preview-card" aria-label="Broadcast preview"><h2>Broadcast Preview</h2>' +
    '<div class="audio-broadcast-cover">' + image.replace("data-preview-image", "data-preview-image-copy") +
    '<div data-preview-placeholder-copy ' + (item.imageUrl ? "hidden" : "") + '><img src="../assets/demo-church-mark.png" alt=""><span>C&S Bible Church</span></div>' +
    '<span class="audio-preview-badge">DRAFT</span><div class="audio-broadcast-cover-title" data-preview-title>' + escapeHtml(item.title || "Your broadcast title") + "</div></div>" +
    '<h3 data-preview-summary-title>' + escapeHtml(item.title || "Your broadcast title") + '</h3><p class="audio-preview-summary-speaker" data-preview-speaker>' +
    escapeHtml(item.speaker || "Minister to be announced") + '</p><div class="audio-preview-tags"><span data-preview-category>' + escapeHtml(item.category || "Other") +
    '</span><span data-preview-status>Draft</span></div><dl class="audio-preview-summary">' +
    '<div><dt>Venue</dt><dd data-preview-venue>' + escapeHtml(item.venue || "Venue not set") + '</dd></div>' +
    '<div><dt>Date</dt><dd data-preview-date>' + escapeHtml(item.date ? formatDate(item.date) : "Date not set") + '</dd></div>' +
    '<div><dt>Programme</dt><dd data-preview-programme>' + escapeHtml(item.category || "Other") + "</dd></div></dl></section>" +
    '<section class="audio-broadcast-tips"><h2>Quick tips</h2><ul><li>Use a clear 16:9 image URL for the thumbnail.</li>' +
    '<li>Keep the title and description easy to scan.</li><li>You can review the microphone before going live.</li></ul></section></aside></div></section>';
}

function updateBroadcastPreview(form) {
  if (!form || !form.querySelector) return;
  const values = Object.fromEntries(new FormData(form).entries());
  const setText = (selector, value, fallback) => {
    const node = document.querySelector(selector);
    if (node) node.textContent = value || fallback;
  };
  const title = String(values.title || "").trim();
  const speaker = String(values.speaker || "").trim();
  const venue = String(values.venue || "").trim();
  const category = String(values.category || "").trim();
  const date = String(values.date || "").trim();
  setText("[data-preview-title]", title, "Your broadcast title");
  setText("[data-preview-summary-title]", title, "Your broadcast title");
  setText("[data-preview-speaker]", speaker, "Minister to be announced");
  setText("[data-preview-venue]", venue, "Venue not set");
  setText("[data-preview-date]", date ? formatDate(date) : "", "Date not set");
  setText("[data-preview-category]", category, "Other");
  setText("[data-preview-programme]", category, "Other");
  const count = document.querySelector("[data-description-count]");
  if (count) count.textContent = String(String(values.description || "").length);
  const titleCount = document.querySelector("[data-title-count]");
  if (titleCount) titleCount.textContent = String(title.length);
  const image = document.querySelector("[data-preview-image]");
  const imageCopy = document.querySelector("[data-preview-image-copy]");
  const placeholder = document.querySelector("[data-preview-placeholder]");
  const placeholderCopy = document.querySelector("[data-preview-placeholder-copy]");
  let safeImageUrl = "";
  try {
    const parsed = new URL(String(values.imageUrl || "").trim());
    if (parsed.protocol === "https:") safeImageUrl = parsed.href;
  } catch (error) {}
  [image, imageCopy].forEach(node => {
    if (!node) return;
    if (safeImageUrl) {
      node.src = safeImageUrl;
      node.hidden = false;
    } else {
      node.removeAttribute("src");
      node.hidden = true;
    }
  });
  [placeholder, placeholderCopy].forEach(node => { if (node) node.hidden = Boolean(safeImageUrl); });
}

const AUDIO_GROUP_TITLES = Object.freeze({
  eq: "Equalizer",
  tone: "Tone & Filter",
  output: "Output & Balance",
  dynamics: "Compressor & Dynamics"
});

function renderAudioPresetButtons() {
  return '<div class="audio-preset-strip" role="group" aria-label="Voice presets"><span class="audio-preset-strip-label">VOICE PRESETS</span><div class="audio-preset-row">' +
    Object.keys(AUDIO_PRESETS).map(function (key) {
      return '<button class="audio-preset-button" type="button" data-action="audio-preset" data-preset="' + key + '">' +
        escapeHtml(AUDIO_PRESETS[key].label) + "</button>";
    }).join("") + '<button class="audio-preset-button" type="button" data-action="audio-reset-settings">Reset all</button></div></div>';
}

function renderAudioMixerControls() {
  const groups = ["eq", "tone", "output", "dynamics"];
  const sections = groups.map(function (group) {
    const controls = AUDIO_CONTROL_SPECS.filter(function (spec) { return spec.group === group; })
      .map(function (spec) {
        const value = Number.isFinite(Number(audioSettings[spec.key])) ? audioSettings[spec.key] : spec.default;
        if (spec.key === "autoVoiceLevel" || spec.key === "noiseGate") {
          return '<label class="audio-control audio-control-toggle" for="audio-control-' + spec.key + '"><span><strong>' +
            spec.label + '</strong><output data-audio-output="' + spec.key + '">' + (value >= 1 ? "On" : "Off") + '</output></span>' +
            '<input id="audio-control-' + spec.key + '" type="checkbox" data-audio-control="' + spec.key + '"' + (value >= 1 ? " checked" : "") + '></label>';
        }
        return rangeControl(spec.key, spec.label, spec.min, spec.max, spec.step, value, spec.unit);
      }).join("");
    return '<section class="audio-mixer-section" data-mixer-section="' + group + '"><h3 class="audio-mixer-heading">' +
      escapeHtml(AUDIO_GROUP_TITLES[group]) + '</h3><div class="audio-mixer-grid">' + controls + "</div></section>";
  }).join("");
  return renderAudioPresetButtons() + '<div class="audio-mixer-sections">' + sections + '</div>';
}

function audioControlUnit(key) {
  const spec = AUDIO_CONTROL_SPECS.find(function (item) { return item.key === key; });
  return spec ? spec.unit : " dB";
}

function applyAudioPreset(name) {
  const preset = AUDIO_PRESETS[name];
  if (!preset) return;
  audioSettings = Object.assign({}, DEFAULT_AUDIO_SETTINGS, preset.values);
  if (activeMicEngine) activeMicEngine.setSettings(audioSettings);
  rerender();
}

function resetAudioSettings() {
  audioSettings = Object.assign({}, DEFAULT_AUDIO_SETTINGS);
  if (activeMicEngine) activeMicEngine.setSettings(audioSettings);
  rerender();
}

function rangeControl(id, label, min, max, step, value, unit) {
  return '<label class="audio-control" for="audio-control-' + id + '"><span><strong>' + label +
    '</strong><output data-audio-output="' + id + '">' + value + unit + '</output></span><input id="audio-control-' +
    id + '" type="range" min="' + min + '" max="' + max + '" step="' + step + '" value="' + value +
    '" data-audio-control="' + id + '"><span class="audio-control-ends"><small>' + min + unit + "</small><small>" + max + unit + "</small></span></label>";
}

function renderHealthRow(label, value, healthy, iconName) {
  return '<div class="audio-health-row"><span class="audio-health-icon">' + icon(iconName) + '</span><span class="audio-health-copy"><strong>' +
    label + '</strong><small>' + value + '</small></span><span class="audio-health-state' +
    (healthy ? " is-healthy" : " is-warning") + '">' + (healthy ? "Ready" : "Check") + "</span></div>";
}

function renderMicrophoneOptions() {
  const options = ['<option value="">System default microphone</option>'];
  availableMicrophones.forEach((device, index) => {
    const label = device.label || "Microphone " + (index + 1);
    options.push('<option value="' + escapeHtml(device.deviceId) + '"' +
      (device.deviceId === selectedMicrophoneId ? " selected" : "") + ">" + escapeHtml(label) + "</option>");
  });
  return options.join("");
}

async function refreshMicrophoneOptions() {
  if (microphoneScanPending || typeof navigator === "undefined" ||
      !navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") return;
  const select = document.querySelector("[data-audio-mic-select]");
  if (!select) return;
  microphoneScanPending = true;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    availableMicrophones = devices.filter(device => device.kind === "audioinput");
    select.innerHTML = renderMicrophoneOptions();
    select.value = selectedMicrophoneId;
  } catch (error) {
    // Device names are optional; the browser's default microphone remains available.
  } finally {
    microphoneScanPending = false;
  }
}


let offlinePendingFile = null;
let offlinePendingBlob = null;
let offlineStage = "details";
let offlineFinish = null;
let localRecordings = [];
let offlineDraft = { title: "", speaker: "", category: "", venue: "", date: "", description: "" };
let offlineClockTimer = null;
let offlineAutoDefaultsApplied = false;

export function describeNoiseReduction(info, gateOn) {
  const parts = [];
  if (info && info.browserSuppression) parts.push("phone/browser noise suppression is on");
  else if (info && info.browserSuppressionKnown) parts.push("this phone/browser did not apply its own noise suppression");
  else parts.push("phone/browser noise suppression could not be confirmed");
  parts.push(gateOn ? "noise gate lowers steady background sound between words" : "noise gate is off");
  return "Noise reduction: " + parts.join("; ") + ". This reduces steady background noise but cannot remove all noise, especially while someone is speaking.";
}

function captureOfflineDraft() {
  const form = typeof document !== "undefined" ? document.getElementById("offline-recording-form") : null;
  if (!form) return;
  const values = Object.fromEntries(new FormData(form).entries());
  ["title", "speaker", "category", "venue", "date", "description"].forEach(key => {
    if (values[key] !== undefined) offlineDraft[key] = String(values[key]);
  });
}

function stopOfflineClock() {
  if (offlineClockTimer) window.clearInterval(offlineClockTimer);
  offlineClockTimer = null;
}

function updateOfflineClock() {
  const node = document.querySelector("[data-offline-duration]");
  if (node && offlineRecordingStartedAt) node.textContent = formatElapsed(offlineRecordingStartedAt);
}

async function openOfflineMicTest() {
  captureOfflineDraft();
  if (!offlineDraft.title.trim()) { toast("Enter a title for the offline recording first."); return; }
  offlineStage = "mictest";
  offlineSaveLastError = "";
  // Recordings of a service default to music capture: auto voice level and the
  // background noise gate are speech tools that pump and chop instruments, so
  // they are only switched on for the talker-only profile. Live defaults are
  // untouched.
  if (!offlineAutoDefaultsApplied) {
    offlineAutoDefaultsApplied = true;
    if (recordingCaptureProfile === "voice") {
      audioSettings = Object.assign({}, audioSettings, { autoVoiceLevel: 1, noiseGate: 1 });
    } else {
      audioSettings = Object.assign({}, audioSettings, { autoVoiceLevel: 0, noiseGate: 0 });
    }
    if (activeMicEngine) activeMicEngine.setSettings(audioSettings);
  }
  rerender();
  await startMicTest();
}

async function startOfflineRecording() {
  if (offlineRecorder) return;
  if (!cachedData) return;
  // Never let a leftover preview element feed the mic while recording:
  // its playback would be re-captured as an echo on the new recording.
  const leftoverPreview = typeof document !== "undefined" ? document.querySelector("[data-offline-preview]") : null;
  if (leftoverPreview) { leftoverPreview.pause(); leftoverPreview.muted = true; }
  captureOfflineDraft();
  const { title, speaker, category, venue, date, description } = offlineDraft;
  const engine = await ensureMicEngine();
  const recorder = startLiveAudioRecording(engine.stream, undefined, { audioBitsPerSecond: 192000 });
  try {
    await createLiveAudioId();
  } catch (e) {}
  offlineRecorder = { recorder, startedAt: new Date().toISOString(), pending: { title, speaker, category, venue, date, description } };
  offlineRecordingStartedAt = Date.now();
  offlineSavePhase = "recording";
  offlineStage = "record";
  activeMicMuted = false;
  rerender();
  stopOfflineClock();
  offlineClockTimer = window.setInterval(updateOfflineClock, 1000);
  if (activeMicEngine) {
    if (activeMicFrame) cancelAnimationFrame(activeMicFrame);
    updateMeter();
  }
}

async function stopOfflineRecording() {
  if (!offlineRecorder) return;
  const meta = offlineRecorder.pending;
  let stopped = null;
  try {
    const result = await offlineRecorder.recorder.stop();
    offlinePendingBlob = result;
    stopped = result;
    offlineRecordingPreviewUrl = URL.createObjectURL(result.blob);
  } catch (error) {
    offlineSaveLastError = error.message || "Recording stopped without audio.";
  }
  if (stopped) {
    const id = createLiveAudioId();
    offlineFinish = { phase: "choice", localId: id, title: meta.title, error: "", stored: false };
    try {
      await saveLocalRecording({ id, blob: stopped.blob, contentType: stopped.contentType || stopped.blob.type, durationSeconds: stopped.durationSeconds, meta, createdAt: new Date().toISOString() });
      offlineFinish.stored = true;
      await refreshLocalRecordings();
    } catch (error) {
      offlineFinish.error = "Could not store a copy on this device: " + (error.message || "storage failed") + ". Keep this page open.";
    }
  }
  offlineRecorder = null;
  offlineSavePhase = "";
  offlineRecordingStartedAt = 0;
  stopOfflineClock();
  offlineStage = "details";
  activeMicMuted = false;
  try { await stopAdminAudioMicTest(); } catch (error) {}
  rerender();
}

async function refreshLocalRecordings() {
  // also called on tab open
  try { localRecordings = await listLocalRecordings(); } catch (error) { localRecordings = []; }
}

function isOnline() { return typeof navigator === "undefined" || navigator.onLine !== false; }

async function uploadLocalRecording(id, status) {
  if (!isOnline()) throw new Error("No internet connection. The recording is safe on this device. Connect to mobile data or Wi-Fi, then try again.");
  const rec = await getLocalRecording(id);
  if (!rec) throw new Error("This recording is no longer stored on this device.");
  const m = rec.meta || {};
  const saved = await saveAdminLiveAudioProgram({ title: m.title, speaker: m.speaker, category: m.category || "Other", venue: m.venue, date: m.date, description: m.description, status: "draft" });
  await uploadAdminLiveAudioRecording(saved.id, createLiveAudioId(), { blob: rec.blob, contentType: rec.contentType, durationSeconds: rec.durationSeconds });
  if (status === "published") await setAdminLiveAudioStatus(saved.id, "published");
  await deleteLocalRecording(id);
  await refreshLocalRecordings();
  cachedData = await loadAdminLiveAudioData();
  return saved;
}

async function runOfflineFinish(status) {
  const f = offlineFinish;
  if (!f) return;
  f.phase = "uploading"; f.error = ""; f.status = status;
  rerender();
  try {
    await uploadLocalRecording(f.localId, status);
    f.phase = status === "published" ? "published" : "draft-saved";
  } catch (error) {
    f.phase = "choice";
    f.error = error.message || "The upload did not complete. The recording is still safe on this device.";
  }
  rerender();
}

function renderOfflineFinishDialog() {
  const f = offlineFinish;
  if (!f) return "";
  const title = escapeHtml(f.title || "Recording");
  const online = isOnline();
  let heading = "Recording finished"; let message = ""; let actions = ""; let status = "";
  if (f.phase === "uploading") {
    heading = f.status === "published" ? "Uploading and publishing" : "Saving privately as draft";
    message = '“' + title + '” is uploading. Keep this page open until it finishes.';
    status = '<span class="audio-finalize-spinner" aria-hidden="true"></span>';
  } else if (f.phase === "published") {
    heading = "Recording published";
    message = '“' + title + '” is uploaded and now on the public Listen page.';
    actions = '<button class="button button-primary" type="button" data-action="audio-offline-finish-close">Complete</button>';
  } else if (f.phase === "draft-saved") {
    heading = "Private draft saved";
    message = '“' + title + '” is saved for admins only. Publish it later from the Recordings tab.';
    actions = '<button class="button button-primary" type="button" data-action="audio-offline-finish-close">Complete</button>';
  } else {
    message = '“' + title + '” was recorded' + (f.stored ? " and is saved on this device." : ".") + (online
      ? " Choose what to do with it."
      : " You are offline: uploading needs internet. Keep it on this device and upload later when data is back.");
    const dis = online ? "" : " disabled";
    actions = '<button class="button button-secondary" type="button" data-action="audio-offline-finish-device">Keep on this device</button>' +
      '<button class="button button-secondary" type="button" data-action="audio-offline-finish-draft"' + dis + '>Save privately as draft</button>' +
      '<button class="button button-primary" type="button" data-action="audio-offline-finish-publish"' + dis + '>Upload &amp; publish</button>';
  }
  return '<div class="audio-finalize-backdrop"><section class="audio-finalize-dialog" role="dialog" aria-modal="true" aria-labelledby="audio-offline-finish-title">' +
    '<span class="audio-finalize-kicker">OFFLINE RECORDING · FINISHED</span><h2 id="audio-offline-finish-title">' + heading + '</h2><p>' + message + '</p>' +
    (f.error ? '<p class="audio-finalize-error" role="alert">' + escapeHtml(f.error) + '</p>' : "") + status +
    (actions ? '<div class="audio-finalize-actions">' + actions + '</div>' : "") + '</section></div>';
}

function renderLocalRecordings() {
  if (!localRecordings.length) return "";
  const online = isOnline();
  return '<section class="audio-admin-form-wrap audio-local-recordings"><h2>Saved on this device</h2>' +
    '<p class="audio-field-note">' + (online ? "These are not uploaded yet." : "You are offline. Uploads need internet; recordings stay safe here until you reconnect.") + '</p>' +
    localRecordings.map(r => {
      const m = r.meta || {}; const dis = online ? "" : " disabled";
      return '<article class="audio-admin-row"><div><strong>' + escapeHtml(m.title || "Recording") + '</strong><small>' + Math.round(r.durationSeconds || 0) + 's · ' + escapeHtml(new Date(r.createdAt).toLocaleString()) + '</small></div>' +
        '<div class="audio-admin-actions"><button class="button button-secondary" type="button" data-action="audio-local-draft" data-id="' + escapeHtml(r.id) + '"' + dis + '>Save as private draft</button>' +
        '<button class="button button-primary" type="button" data-action="audio-local-publish" data-id="' + escapeHtml(r.id) + '"' + dis + '>Upload &amp; publish</button>' +
        '<button class="button button-secondary audio-admin-delete" type="button" data-action="audio-local-delete" data-id="' + escapeHtml(r.id) + '">Delete</button></div></article>';
    }).join("") + '</section>';
}

async function saveOfflineRecording(event) {
  event.preventDefault();
  if (offlineRecorder || offlineRecordingBusy) return;
  const form = event.target;
  const values = Object.fromEntries(new FormData(form).entries());
  const title = String(values.title || "").trim();
  if (!title) { toast("Enter a title for the offline recording."); return; }
  if (!isOnline()) { offlineSaveLastError = "No internet connection. Recordings you make stay saved on this device; upload them when you are back online."; rerender(); return; }
  offlineRecordingBusy = true;
  offlineSaveLastError = "";
  offlineSavePhase = "uploading";
  rerender();
  try {
    const saved = await saveAdminLiveAudioProgram({
      title,
      speaker: String(values.speaker || "").trim(),
      category: String(values.category || "Other"),
      venue: String(values.venue || "").trim(),
      date: String(values.date || ""),
      description: String(values.description || "").trim(),
      status: "draft"
    });
    const blob = offlinePendingBlob;
    if (offlinePendingFile) {
      await uploadAdminLiveAudioFile(saved.id, offlinePendingFile);
    } else if (blob) {
      const sessionId = createLiveAudioId();
      await uploadAdminLiveAudioRecording(saved.id, sessionId, blob);
    } else {
      throw new Error("Record audio or choose a file before saving.");
    }
    offlinePendingFile = null;
    offlinePendingBlob = null;
    if (offlineRecordingPreviewUrl) URL.revokeObjectURL(offlineRecordingPreviewUrl);
    offlineRecordingPreviewUrl = "";
    offlineSavePhase = "";
    offlineDraft = { title: "", speaker: "", category: "", venue: "", date: "", description: "" };
    offlineStage = "details";
    cachedData = await loadAdminLiveAudioData();
    activeTab = "recordings";
    rerender();
    toast("Offline recording saved as a draft. Use the dashboard to publish or export it.");
  } catch (error) {
    offlineSavePhase = "";
    offlineSaveLastError = error.message || "The recording could not be saved.";
  } finally {
    offlineRecordingBusy = false;
    rerender();
  }
}

function renderBroadcastSettings(data) {
  const program = data.programs.find(item => item.id === editingId);
  if (!program) return '<div class="audio-admin-empty"><h2>Programme not found</h2><p>Go back and choose a broadcast again.</p></div>';
  const isLive = program.onAir;
  const browser = typeof navigator === "undefined" ? null : navigator;
  const secure = typeof window !== "undefined" && window.isSecureContext === true;
  const online = browser ? browser.onLine !== false : false;
  const micSupported = Boolean(browser && browser.mediaDevices && typeof browser.mediaDevices.getUserMedia === "function");
  const audioSupported = typeof AudioContext === "function" ||
    (typeof window !== "undefined" && typeof window.webkitAudioContext === "function");
  const webrtcSupported = typeof RTCPeerConnection === "function" ||
    (typeof window !== "undefined" && typeof window.RTCPeerConnection === "function");
  const canGoLive = secure && online && micSupported && audioSupported && webrtcSupported;
  const micReady = Boolean(activeMicEngine || activeBroadcaster);
  const readyToBroadcast = micReady && canGoLive;
  const previewImage = program.imageUrl
    ? '<img class="audio-stream-artwork" src="' + escapeHtml(program.imageUrl) + '" alt="" loading="lazy">'
    : '<div class="audio-stream-artwork-placeholder"><img src="../assets/demo-church-mark.png" alt=""><span>C&S Bible Church</span></div>';
  const liveStatus = isLive
    ? (activeBroadcastId === program.id ? "Broadcast is live. Keep this browser tab open." : "Marked live, but this session is not connected.")
    : activeMicEngine ? "Microphone is working. Audio stays local until you go live." : "Test your microphone before going live.";
  return '<section class="audio-mic-test-page">' +
    '<header class="audio-mic-test-heading"><button class="audio-broadcast-back" type="button" data-action="audio-admin-back-to-details">' +
    icon("back") + "Back to Broadcast Settings</button>" +
    '<div class="audio-mic-test-heading-row"><div class="audio-mic-title"><span class="audio-mic-title-icon">' + icon("mic") + '</span><div>' +
    '<p class="audio-wizard-step">LIVE AUDIO · SETUP</p><h1>Mic &amp; Audio Test</h1><p>Test your microphone and adjust audio before going live.</p></div></div>' +
    '<div class="audio-broadcast-steps audio-mic-progress" aria-label="Broadcast setup progress">' +
    '<span class="is-complete"><b>' + icon("check") + '</b>Settings</span><i></i><span class="is-current"><b>2</b>Mic Test</span>' +
    '<i></i><span><b>3</b>Preview</span><i></i><span><b>4</b>Go Live</span></div></div></header>' +
    '<div class="audio-mic-test-layout"><div class="audio-mic-main">' +
    '<section class="audio-mic-check-card" aria-labelledby="audio-mic-check-title">' +
    '<div class="audio-mic-check-controls"><div class="audio-mic-check-intro"><span class="audio-mic-test-icon">' + icon("mic") + '</span><div>' +
    '<h2 id="audio-mic-check-title">Microphone Test</h2><p>Speak to check your audio input.</p></div></div>' +
    '<div class="audio-mic-status-pill' + (micReady ? " is-ready" : "") + '" data-audio-ready-status>' +
    '<span class="audio-status-dot"></span>' + (micReady ? "Microphone is working" : "Microphone not tested") + '</div>' +
    '<label class="audio-device-select" for="audio-mic-device"><span>Select microphone</span><select id="audio-mic-device" data-audio-mic-select>' +
    renderMicrophoneOptions() + '</select></label>' +
    '<label class="audio-device-select" for="audio-live-capture-profile"><span>Broadcast sound</span><select id="audio-live-capture-profile" data-capture-profile>' +
    '<option value="music"' + (recordingCaptureProfile === "music" ? " selected" : "") + '>Speaker, choir &amp; instruments (stereo, no speech cleanup)</option>' +
    '<option value="voice"' + (recordingCaptureProfile === "voice" ? " selected" : "") + '>Voice only (headphones, browser cleanup)</option></select></label>' +
    '<p class="audio-field-note">' +
    (recordingCaptureProfile === "music"
      ? "This is what listeners hear and what gets recorded: full voice and instrument range in stereo. Keep the mic a little away from the speaker, aim it at the room rather than into a speaker cone, and set Mic level so the peak readout stays around -6 dB."
      : "Voice only sends mono and lets the browser remove room noise and echo; use it for one speaking voice, not for choir or instruments.") + '</p>' +
    '<div class="audio-mic-actions">' + (isLive
      ? '<span class="audio-mic-live-indicator"><i></i>Broadcast is live</span>'
      : '<button class="button button-secondary" type="button" data-action="audio-admin-mic-test">' +
        (activeMicEngine ? "Test Again" : "Test microphone") + '</button><button class="button button-secondary" type="button" data-action="audio-admin-mic-stop" ' +
        (activeMicEngine && !activeBroadcaster ? "" : "hidden") + '>Stop test</button>') + '</div></div>' +
    '<div class="audio-mic-visual"><div class="audio-mic-visual-heading"><strong>Audio Preview</strong><span>Input level only · no local playback</span></div>' +
    '<canvas class="audio-waveform audio-mic-waveform" data-audio-waveform width="760" height="150" aria-label="Live music-style audio waveform" role="img"></canvas>' +
    '<div class="audio-mic-meter" role="meter" aria-label="Microphone input level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span data-audio-mic-level></span></div>' +
    '<p class="audio-mic-status" data-audio-mic-status role="status" aria-live="polite">' + escapeHtml(liveStatus) + '</p>' +
    (isLive ? '<p class="audio-listener-count" data-audio-listener-count>0 listeners connected</p>' : "") + '</div></section>' +
    '<section class="panel audio-mixer-panel"><header class="panel-header"><div><h2>Audio Editing &amp; Effects</h2><p>Adjust the voice signal before it reaches listeners.</p></div></header>' +
    renderAudioMixerControls() +
    '<p class="field-hint">Adjustments are applied to the outgoing broadcast. Pitch shift depends on browser audio-worklet support.</p></section>' +
    '<div class="audio-mic-check-grid"><section class="panel audio-mic-device-check"><header class="panel-header"><div><h2>Audio Device Check</h2><p>Make sure your input and browser are ready.</p></div></header>' +
    '<div class="audio-check-status-grid">' + renderHealthRow("Microphone", micReady ? "Connected" : "Test required", micReady, "mic") +
    renderHealthRow("Audio processing", audioSupported ? "Supported" : "Unavailable", audioSupported, "speaker") +
    renderHealthRow("Connection security", secure ? "HTTPS browser context" : "HTTPS required", secure, "shield") + '</div></section>' +
    '<section class="panel audio-mic-system-check"><header class="panel-header"><div><h2>System Check</h2><p>Live connection requirements.</p></div></header>' +
    '<div class="audio-system-status-list">' + renderHealthRow("Browser network status", online ? "Online" : "Offline", online, "wifi") +
    renderHealthRow("WebRTC audio", webrtcSupported ? "Available" : "Not supported", webrtcSupported, "radio") + '</div>' +
    '<p class="audio-system-note">Some networks may block direct WebRTC audio; a TURN relay may be needed.</p></section></div></div>' +
    '<aside class="audio-mic-side">' +
    '<section class="audio-live-preview-card"><header class="audio-side-heading"><h2>Live Preview</h2><span class="audio-preview-mode"><i></i>' +
    (isLive ? "On Air" : "Preview Mode") + '</span></header><div class="audio-stream-artwork-wrap">' + previewImage +
    '<span class="audio-stream-badge' + (isLive ? " is-live" : "") + '">' + (isLive ? "LIVE" : "PREVIEW") + '</span>' +
    '<div class="audio-stream-artwork-copy"><strong>' + escapeHtml(program.title) + '</strong><span>C&S Bible Church</span></div></div></section>' +
    '<section class="audio-stream-details-card"><header class="audio-side-heading"><h2>Stream Details</h2></header><dl class="audio-stream-details">' +
    '<div><dt>' + icon("radio") + 'Title</dt><dd>' + escapeHtml(program.title) + '</dd></div>' +
    '<div><dt>' + icon("mic") + 'Minister</dt><dd>' + escapeHtml(program.speaker || "Not set") + '</dd></div>' +
    '<div><dt>' + icon("shield") + 'Venue</dt><dd>' + escapeHtml(program.venue || "Not set") + '</dd></div>' +
    '<div><dt>' + icon("check") + 'Date</dt><dd>' + escapeHtml(program.date ? formatDate(program.date) : "Not set") + '</dd></div>' +
    '<div><dt>' + icon("wifi") + 'Category</dt><dd>' + escapeHtml(program.category || "Other") + '</dd></div></dl></section>' +
    '<section class="audio-network-status-card"><header class="audio-side-heading"><h2>Network &amp; Audio Status</h2></header><div class="audio-network-status-list">' +
    renderHealthRow("Browser network status", online ? "Online" : "Offline", online, "wifi") +
    renderHealthRow("Microphone", micReady ? "Input detected" : "Test required", micReady, "mic") +
    renderHealthRow("WebRTC", webrtcSupported ? "Supported" : "Unavailable", webrtcSupported, "radio") + '</div></section>' +
    '<section class="audio-go-live-card"><span class="audio-go-live-mark">' + icon(micReady || isLive ? "check" : "mic") + '</span>' +
    '<h2>' + (isLive ? "You’re Live!" : readyToBroadcast ? "You’re Ready!" : "Ready when you are") + '</h2>' +
    '<p>' + (isLive ? "Listeners can join from the public Listen page." : readyToBroadcast ? "Your microphone is working. Start the broadcast when ready." : "Test your microphone, then start the broadcast.") + '</p>' +
    (isLive
      ? '<button class="button button-secondary audio-admin-stop audio-go-live-button" type="button" data-action="audio-admin-stop-live" data-id="' + escapeHtml(program.id) + '">End Broadcast</button>'
      : '<button class="button button-primary audio-go-live-button" type="button" data-action="audio-admin-go-live-now" data-id="' + escapeHtml(program.id) + '"' + (canGoLive ? "" : " disabled") + '>' + icon("radio") + 'Go Live <span aria-hidden="true">›</span></button>') +
    '<p class="audio-go-live-note">' + (canGoLive ? "Your mic is only sent to listeners after you go live." : "Use HTTPS with an online browser that supports microphone and WebRTC audio.") + '</p></section>' +
    '</aside></div></section>';
}

function renderSettings(data) {
  return '<section class="page-heading"><div><h1>Broadcast settings</h1><p>Manage programme categories for the web audio service.</p></div>' +
    '<button class="button button-secondary audio-admin-back" type="button" data-action="audio-admin-back">' + icon("back") + "Back to broadcasts</button></section>" +
    '<section class="panel audio-admin-settings"><div class="audio-brand-preview"><img src="../assets/church-logo-placeholder.png" alt="" width="58" height="58"><div><strong>C&S Bible Church</strong><span>Occupy Till I Come · Existing app branding</span></div></div>' +
    '<form id="audio-categories-form"><div class="admin-field"><label for="audio-categories">Programme categories</label><textarea class="form-textarea" id="audio-categories" name="categories" rows="5">' +
    escapeHtml(data.categories.join(", ")) + '</textarea><p class="field-hint">Separate categories with commas. Existing broadcasts keep their current category label.</p></div><button class="button button-primary" type="submit">Save categories</button></form></section>';
}

export function renderLiveAudioStudio(program) {
  const imageUrl = safeImageUrl(program.imageUrl);
  const artwork = imageUrl
    ? '<img class="audio-studio-artwork" src="' + escapeHtml(imageUrl) + '" alt="" loading="lazy">'
    : '<img class="audio-studio-artwork audio-studio-artwork-fallback" src="../assets/demo-church-mark.png" alt="" loading="lazy">';
  const interactions = studioInteractions;
  const reactionTotal = interactions
    ? interactions.loveCount + interactions.clapCount + interactions.fireCount
    : null;
  const duration = formatElapsed(program.liveStartedAt);
  const keepOpenMessage = activeBroadcastRecordingEnabled
    ? "Broadcast is live and recording. Keep this page open while streaming."
    : "Broadcast is live. Keep this page open while streaming.";
  return '<section class="audio-live-studio" aria-label="Live Audio control room">' +
    '<header class="audio-studio-header"><div><p class="audio-studio-kicker">ON AIR CONTROL ROOM</p><h1>Live Audio Studio</h1><p>Monitor your microphone and listener activity while the service is live.</p></div>' +
    '<div class="audio-studio-header-actions"><div class="audio-network-meter" data-network-meter data-level="' + String(Math.max(0, Math.min(5, Number(activeNetworkStatus.level) || 0))) + '" role="status" aria-label="Network quality: ' + escapeHtml(activeNetworkStatus.label || "Checking") + '">' +
    '<span class="audio-network-meter-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span class="audio-network-meter-copy"><strong data-network-label>' +
    escapeHtml(activeNetworkStatus.label || "Checking") + '</strong><small data-network-route>' + escapeHtml(activeNetworkStatus.route || "Measuring") + '</small></span></div>' +
    '<button class="button button-secondary" type="button" data-action="audio-admin-back">' + icon("back") + 'Back to broadcasts</button>' +
    '<button class="button audio-studio-end" type="button" data-action="audio-admin-stop-live" data-id="' + escapeHtml(program.id) + '"' +
    (endingBroadcastId === program.id ? " disabled" : "") + '>' +
    (endingBroadcastId === program.id ? "Ending…" : "End broadcast") + '</button></div></header>' +
    '<div class="audio-network-toast" data-network-toast role="alert" aria-live="assertive" hidden><span class="audio-network-toast-icon" aria-hidden="true">!</span><div>' +
    '<strong data-network-toast-title>Network needs attention</strong><p data-network-toast-message>The connection is retrying automatically.</p></div></div>' +
    '<div class="audio-studio-layout"><div class="audio-studio-main">' +
    '<div class="audio-studio-hero-row"><section class="audio-studio-stage" aria-label="Live audio programme"><div class="audio-studio-artwork-wrap">' + artwork + '<div class="audio-studio-artwork-shade"></div>' +
    '<div class="audio-studio-stage-content"><span class="audio-studio-live-pill"><i></i> LIVE</span>' +
    '<p class="audio-studio-church">C&S Bible Church</p><h2>' + escapeHtml(program.title) + '</h2>' +
    '<p class="audio-studio-program-meta">' + escapeHtml(program.speaker || "Minister not set") + " · " + escapeHtml(program.category) + '</p>' +
     '<div class="audio-studio-wave-wrap"><canvas class="audio-waveform audio-studio-waveform" data-audio-waveform width="920" height="124" aria-label="Live music-style audio waveform" role="img"></canvas></div>' +
     '<div class="audio-studio-mic-meter-row"><span class="audio-studio-mic-meter-label">MIC LEVEL</span><div class="audio-mic-meter audio-studio-meter" role="meter" aria-label="Microphone input level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span data-audio-mic-level></span></div></div>' +
    '<div class="audio-studio-stage-footer"><span>Audio-only broadcast · Listen on the public web player</span><span class="audio-studio-connection" role="status"><i></i><span data-studio-connection>' + escapeHtml(studioConnectionLabel()) + '</span></span></div></div></div></section>' +
    '<aside class="audio-studio-chat"><header><div><p class="audio-studio-kicker">LISTENER MESSAGES</p><h2>Live comments</h2></div><span class="audio-studio-chat-count" data-studio-chat-count>' + (interactions ? String(interactions.commentCount) : "—") + '</span></header>' +
    '<p class="audio-studio-chat-subtitle">Recent messages from listeners on the public player.</p><p class="audio-studio-refresh-error" data-studio-refresh-error role="status" hidden></p>' +
    '<div class="audio-studio-chat-list" data-live-comments role="log" aria-live="polite" aria-relevant="additions">' + renderStudioComments(interactions ? interactions.comments : []) + '</div>' +
    '<footer><span class="audio-studio-chat-foot-dot"></span>Updates automatically while you’re live</footer></aside>' +
    '</div>' +
    '<section class="audio-studio-metrics" aria-label="Live broadcast metrics">' +
    '<article class="audio-studio-metric"><span class="audio-studio-metric-icon">◷</span><div><small>STREAM DURATION</small><strong data-studio-duration data-started-at="' + escapeHtml(program.liveStartedAt) + '">' + duration + '</strong></div></article>' +
    '<article class="audio-studio-metric"><span class="audio-studio-metric-icon">◉</span><div><small>CONNECTED LISTENERS</small><strong data-studio-live-listeners>' + String(activeListenerCount) + '</strong></div></article>' +
    '<article class="audio-studio-metric"><span class="audio-studio-metric-icon">♫</span><div><small>TOTAL LISTENS</small><strong data-studio-total-listens>' + (interactions ? String(interactions.listenCount) : "—") + '</strong></div></article>' +
    '<article class="audio-studio-metric"><span class="audio-studio-metric-icon">♡</span><div><small>REACTIONS</small><strong data-studio-reaction-total>' + (reactionTotal === null ? "—" : String(reactionTotal)) + '</strong></div></article></section>' +
    '<div class="audio-studio-workspace"><div class="audio-studio-mixer-col">' +
    '<section class="audio-studio-panel audio-studio-mixer"><header><div><p class="audio-studio-kicker">SOUND MIXER</p><h2>Microphone controls</h2></div><span class="audio-studio-mic-live"><i></i>MIC LIVE</span></header>' +
    renderAudioMixerControls() +
    '<p class="audio-studio-panel-note">Changes apply to the live microphone immediately.</p></section>' +
    '<div class="audio-studio-monitor-row"><section class="audio-studio-panel audio-studio-mic-panel"><header><div><p class="audio-studio-kicker">INPUT MONITOR</p><h2>Microphone level</h2></div></header>' +
    '<p class="audio-mic-status" data-audio-mic-status role="status" aria-live="polite">' + keepOpenMessage + '</p>' +
    '<button class="button audio-studio-mute" type="button" data-action="audio-admin-toggle-mic" data-mic-mute-button aria-pressed="' + String(activeMicMuted) + '">' +
    (activeMicMuted ? "Unmute microphone" : "Mute microphone") + '</button>' +
    (activeBroadcastRecordingEnabled ? '<button class="button button-secondary" type="button" data-action="audio-admin-export-live-recording">Export recording so far</button>' : "") + '</section>' +
    '<section class="audio-studio-reactions" aria-label="Listener reactions"><div class="audio-studio-reaction-heading"><div><p class="audio-studio-kicker">LIVE ENGAGEMENT</p><h2>Listener reactions</h2></div><span>All-time counts</span></div>' +
    '<div class="audio-studio-reaction-feed" data-studio-burst-feed aria-live="polite" aria-label="Live reactions feed"></div>' +
    '<div class="audio-studio-reaction-list">' +
    '<article><span aria-hidden="true">❤️</span><strong data-studio-love-count>' + (interactions ? String(interactions.loveCount) : "—") + '</strong><small>Love</small></article>' +
    '<article><span aria-hidden="true">👏</span><strong data-studio-clap-count>' + (interactions ? String(interactions.clapCount) : "—") + '</strong><small>Claps</small></article>' +
    '<article><span aria-hidden="true">👍</span><strong data-studio-like-count>' + (interactions ? String(interactions.likeCount) : "—") + '</strong><small>Likes</small></article>' +
    '<article><span aria-hidden="true">🔥</span><strong data-studio-fire-count>' + (interactions ? String(interactions.fireCount) : "—") + '</strong><small>Fire</small></article>' +
    '<article><span aria-hidden="true">✉</span><strong data-studio-comment-count>' + (interactions ? String(interactions.commentCount) : "—") + '</strong><small>Comments</small></article></div></section>' +
    '</div></section>';
}


function offlineRecordingUI() {
  if (!offlineRecorder) return "";
  return '<div class="audio-offline-card"><p class="audio-offline-status" role="status">Recording offline - nothing is live. Audio is filtered by the mixer and saved locally until you save it.</p>' +
    '<div class="audio-mic-meter" role="meter" aria-label="Offline recording level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span data-audio-mic-level></span></div>' +
    '<div class="audio-peak-row"><span class="audio-peak-readout" data-audio-peak>peak -</span>' +
    '<span class="audio-clip-warning" data-audio-clip-warning role="alert" hidden>Too hot: lower Mic level or move back from the speaker</span></div></div>';
}

function renderOfflineRecorder(data) {
  const isRecording = Boolean(offlineRecorder);
  const preview = offlineRecordingPreviewUrl
    ? '<div class="audio-offline-preview audio-offline-card audio-offline-echo-safe"><h3>Preview your last recording</h3><audio controls src="' + escapeHtml(offlineRecordingPreviewUrl) + '" data-offline-preview ' + (isRecording ? "muted" : "") + '></audio><p class="audio-field-note audio-offline-echo-note">Keep this preview muted while you record a new one: its playback can be picked up by the microphone and sound like an echo on the new recording.</p></div>'
    : "";
  const bg = '<div class="audio-offline-note audio-offline-warning" role="note"><strong>Keep this tab in front:</strong> browsers pause recording when the tab is hidden. Keep this tab open and visible while recording.</div>';
  return '<section class="audio-offline-page audio-admin-form-wrap"><p class="audio-wizard-step">OFFLINE RECORDING · STEP 1 OF 3</p><h2>Offline Recording Details</h2>' +
    '<p>Record a talk or session without going live. Audio runs through the same voice mixer (bass/EQ, compressor, limiter, auto voice level) before it is captured, so you can test your mic and tune the mixer before and during recording.</p>' + bg +
    '<form id="offline-recording-form">' +
    '<div class="admin-field"><label for="offline-title">Title</label><input class="form-input" id="offline-title" name="title" maxlength="120" value="' + escapeHtml(offlineDraft.title) + '" required placeholder="e.g. Wednesday Bible Study"></div>' +
    '<div class="admin-field"><label for="offline-speaker">Minister / Speaker</label><input class="form-input" id="offline-speaker" name="speaker" maxlength="100" value="' + escapeHtml(offlineDraft.speaker) + '"></div>' +
    '<div class="admin-field"><label for="offline-category">Category</label><select class="form-select" id="offline-category" name="category">' +
    data.categories.map(c => '<option value="' + escapeHtml(c) + '"' + (c === offlineDraft.category ? " selected" : "") + '>' + escapeHtml(c) + '</option>').join("") + '</select></div>' +
    '<div class="admin-field"><label for="offline-venue">Venue</label><input class="form-input" id="offline-venue" name="venue" maxlength="140" value="' + escapeHtml(offlineDraft.venue) + '"></div>' +
    '<div class="admin-field"><label for="offline-date">Date</label><input class="form-input" id="offline-date" name="date" type="date" value="' + escapeHtml(offlineDraft.date) + '"></div>' +
    '<div class="admin-field"><label for="offline-capture-profile">Recording sound</label><select class="form-select" id="offline-capture-profile" data-capture-profile>' +
    '<option value="music"' + (recordingCaptureProfile === "music" ? " selected" : "") + '>Speaker, choir &amp; instruments (clearer music)</option>' +
    '<option value="voice"' + (recordingCaptureProfile === "voice" ? " selected" : "") + '>Voice only (headphones, browser cleanup)</option></select>' +
    '<small class="audio-field-note">' + (recordingCaptureProfile === "music"
      ? "Keeps your full voice and instrument range in stereo at 192 kbps and never lets the recording clip. Browser echo cancellation and speech noise cleanup are off, because they eat sustained instruments; if you record from a speaker, put the mic a little away from it and use headphones on the laptop if you can, otherwise the speaker sound and the room sound will still mix."
      : "Talker-only cleanup: browser echo cancellation and noise suppression are on and the saved file is mono. Use this only when nothing but one voice matters.") + '</small></div>' +
    '<div class="admin-field"><label for="offline-description">Description</label><textarea class="form-textarea" id="offline-description" name="description" rows="3" maxlength="500">' + escapeHtml(offlineDraft.description) + '</textarea></div>' +
    '<div class="admin-field audio-audio-file"><label for="offline-file">Upload a finished audio file instead (optional)</label><input class="form-input" id="offline-file" type="file" accept="audio/webm,audio/ogg,audio/mp4,.webm,.ogg,.m4a" data-offline-file>' +
    '<small class="audio-field-note">Choose a WebM, OGG or M4A file. It uploads to Cloudinary when you save.</small></div>' +
    '<div class="audio-offline-actions">' +
    (isRecording
      ? '<button class="button button-secondary" type="button" data-action="audio-offline-stop">Stop recording</button>'
      : '<button class="button button-primary audio-offline-setup-button" type="button" data-action="audio-offline-setup" ' + (offlineRecordingBusy ? "disabled" : "") + '>' + icon("mic") + 'Set up mic &amp; record</button>') +
    '<button class="button button-primary" type="submit" ' + (isRecording || offlineRecordingBusy ? "disabled" : "") + '>Save recording</button></div>' +
    (offlineSavePhase === "uploading" ? '<p class="audio-offline-status" role="status">Uploading to Cloudinary and saving… keep this tab open.</p>' : "") +
    (offlineSaveLastError ? '<p class="audio-finalize-error" role="alert">' + escapeHtml(offlineSaveLastError) + '</p>' : "") +
    '</form>' + preview +
    '</section>';
}

function offlineSteps(current) {
  const labels = ["Details", "Mic Test", "Record"];
  return '<div class="audio-broadcast-steps audio-mic-progress" aria-label="Offline recording setup progress">' + labels.map((label, index) => {
    const n = index + 1;
    const cls = n < current ? "is-complete" : n === current ? "is-current" : "";
    return '<span class="' + cls + '"><b>' + (n < current ? icon("check") : String(n)) + '</b>' + label + '</span>';
  }).join("<i></i>") + '</div>';
}

function renderOfflineMicTest(data) {
  const browser = typeof navigator === "undefined" ? null : navigator;
  const secure = typeof window === "undefined" ? false : window.isSecureContext !== false;
  const micSupported = Boolean(browser && browser.mediaDevices && typeof browser.mediaDevices.getUserMedia === "function");
  const audioSupported = typeof AudioContext === "function" ||
    (typeof window !== "undefined" && typeof window.webkitAudioContext === "function");
  const canRecord = secure && micSupported && audioSupported && typeof MediaRecorder !== "undefined";
  const micReady = Boolean(activeMicEngine);
  return '<section class="audio-mic-test-page audio-offline-setup">' +
    '<header class="audio-mic-test-heading"><button class="audio-broadcast-back" type="button" data-action="audio-offline-back">' + icon("back") + 'Back to Recording Details</button>' +
    '<div class="audio-mic-test-heading-row"><div class="audio-mic-title"><span class="audio-mic-title-icon">' + icon("mic") + '</span><div>' +
    '<p class="audio-wizard-step">OFFLINE RECORDING · SETUP</p><h1>Mic &amp; Audio Test</h1><p>Test your microphone and adjust audio before recording. Nothing is broadcast.</p></div></div>' +
    offlineSteps(2) + '</div></header>' +
    '<div class="audio-mic-test-layout"><div class="audio-mic-main">' +
    '<section class="audio-mic-check-card"><div class="audio-mic-check-controls"><div class="audio-mic-check-intro"><span class="audio-mic-test-icon">' + icon("mic") + '</span><div>' +
    '<h2>Microphone Test</h2><p>Speak to check your audio input.</p></div></div>' +
    '<div class="audio-mic-status-pill' + (micReady ? " is-ready" : "") + '" data-audio-ready-status><span class="audio-status-dot"></span>' + (micReady ? "Microphone is working" : "Microphone not tested") + '</div>' +
    '<label class="audio-device-select" for="audio-mic-device"><span>Select microphone</span><select id="audio-mic-device" data-audio-mic-select>' + renderMicrophoneOptions() + '</select></label>' +
    '<div class="audio-mic-actions"><button class="button button-secondary" type="button" data-action="audio-admin-mic-test">' + (micReady ? "Test Again" : "Test microphone") + '</button>' +
    '<button class="button button-secondary" type="button" data-action="audio-admin-mic-stop" ' + (micReady ? "" : "hidden") + '>Stop test</button>' +
    '<button class="button button-secondary" type="button" data-action="audio-fit-level" ' + (micReady ? "" : "hidden") + '>Set level for recording</button></div></div>' +
    '<div class="audio-mic-visual"><div class="audio-mic-visual-heading"><strong>Audio Preview</strong><span>Input level only · no local playback</span></div>' +
    '<canvas class="audio-waveform audio-mic-waveform" data-audio-waveform width="760" height="150" aria-label="Live audio waveform" role="img"></canvas>' +
    '<div class="audio-mic-meter" role="meter" aria-label="Microphone input level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span data-audio-mic-level></span></div>' +
    '<div class="audio-peak-row"><span class="audio-peak-readout" data-audio-peak>peak -</span>' +
    '<button class="audio-peak-reset" type="button" data-action="audio-peak-reset">reset peak</button>' +
    '<span class="audio-clip-warning" data-audio-clip-warning role="alert" hidden>Too hot: lower Mic level or move back from the speaker</span></div>' +
    '<p class="audio-mic-status" data-audio-mic-status role="status" aria-live="polite">' + (micReady ? "Microphone is working. Audio stays on this device." : "Test your microphone before recording.") + '</p></div></section>' +
    '<section class="panel audio-mixer-panel"><header class="panel-header"><div><h2>Audio Editing &amp; Effects</h2><p>Adjust the voice signal before it is recorded.</p></div></header>' +
    renderAudioMixerControls() +
    '<p class="field-hint">Adjustments are applied to the offline recording. Pitch shift depends on browser audio-worklet support.</p></section>' +
    '<div class="audio-mic-check-grid"><section class="panel audio-mic-device-check"><header class="panel-header"><div><h2>Audio Device Check</h2><p>Make sure your input and browser are ready.</p></div></header>' +
    '<div class="audio-check-status-grid">' + renderHealthRow("Microphone", micReady ? "Connected" : "Test required", micReady, "mic") +
    renderHealthRow("Audio processing", audioSupported ? "Supported" : "Unavailable", audioSupported, "speaker") +
    renderHealthRow("Connection security", secure ? "HTTPS browser context" : "HTTPS required", secure, "shield") + '</div></section>' +
    '<section class="panel audio-mic-system-check"><header class="panel-header"><div><h2>Recorder Check</h2><p>Offline recording requirements.</p></div></header>' +
    '<div class="audio-system-status-list">' + renderHealthRow("Audio recorder", typeof MediaRecorder !== "undefined" ? "Available" : "Not supported", typeof MediaRecorder !== "undefined", "radio") + '</div>' +
    '<p class="audio-system-note">Keep this tab open and in front while recording.</p></section></div></div>' +
    '<aside class="audio-mic-side"><section class="audio-stream-details-card"><header class="audio-side-heading"><h2>Recording Details</h2></header><dl class="audio-stream-details">' +
    '<div><dt>' + icon("radio") + 'Title</dt><dd>' + escapeHtml(offlineDraft.title || "Not set") + '</dd></div>' +
    '<div><dt>' + icon("mic") + 'Minister</dt><dd>' + escapeHtml(offlineDraft.speaker || "Not set") + '</dd></div>' +
    '<div><dt>' + icon("shield") + 'Venue</dt><dd>' + escapeHtml(offlineDraft.venue || "Not set") + '</dd></div>' +
    '<div><dt>' + icon("check") + 'Date</dt><dd>' + escapeHtml(offlineDraft.date ? formatDate(offlineDraft.date) : "Not set") + '</dd></div>' +
    '<div><dt>' + icon("wifi") + 'Category</dt><dd>' + escapeHtml(offlineDraft.category || "Other") + '</dd></div></dl></section>' +
    '<section class="audio-go-live-card"><span class="audio-go-live-mark">' + icon(micReady ? "check" : "mic") + '</span>' +
    '<h2>' + (micReady && canRecord ? "You’re Ready!" : "Ready when you are") + '</h2>' +
    '<p>' + (micReady ? "Your microphone is working. Start recording when ready." : "Test your microphone, then start recording.") + '</p>' +
    '<button class="button button-primary audio-go-live-button" type="button" data-action="audio-offline-start"' + (canRecord && !offlineRecordingBusy ? "" : " disabled") + '>' + icon("radio") + 'Start Recording <span aria-hidden="true">›</span></button>' +
    '<p class="audio-go-live-note">This is a local recording. It never starts or affects a live broadcast.</p></section></aside></div></section>';
}

function renderOfflineStudio() {
  return '<section class="audio-live-studio audio-offline-studio" aria-label="Offline recording control room">' +
    '<header class="audio-studio-header"><div><p class="audio-studio-kicker">OFFLINE RECORDING · STEP 3 OF 3</p><h1>Recording Studio</h1><p>Monitor your microphone while recording. Nothing is live.</p></div>' +
    '<div class="audio-studio-header-actions"><button class="button audio-studio-end" type="button" data-action="audio-offline-stop">Stop recording</button></div></header>' +
    '<div class="audio-studio-layout"><div class="audio-studio-main"><section class="audio-studio-stage"><div class="audio-studio-artwork-wrap">' +
    '<img class="audio-studio-artwork audio-studio-artwork-fallback" src="../assets/demo-church-mark.png" alt="" loading="lazy"><div class="audio-studio-artwork-shade"></div>' +
    '<div class="audio-studio-stage-content"><span class="audio-studio-live-pill"><i></i> REC</span><p class="audio-studio-church">C&amp;S Bible Church</p>' +
    '<h2>' + escapeHtml(offlineDraft.title) + '</h2><p class="audio-studio-program-meta">' + escapeHtml(offlineDraft.speaker || "Minister not set") + " · " + escapeHtml(offlineDraft.category || "Other") + '</p>' +
    '<div class="audio-studio-wave-wrap"><canvas class="audio-waveform audio-studio-waveform" data-audio-waveform width="920" height="124" aria-label="Recording audio waveform" role="img"></canvas></div>' +
    '<div class="audio-studio-mic-meter-row"><span class="audio-studio-mic-meter-label">MIC LEVEL</span><div class="audio-mic-meter audio-studio-meter" role="meter" aria-label="Microphone input level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span data-audio-mic-level></span></div></div>' +
    '<div class="audio-studio-stage-footer"><span>Offline recording · saved on this device until you save it</span></div></div></div></section>' +
    '<section class="audio-studio-metrics"><article class="audio-studio-metric"><span class="audio-studio-metric-icon">◷</span><div><small>RECORDING TIME</small><strong data-offline-duration>' + formatElapsed(offlineRecordingStartedAt) + '</strong></div></article></section>' +
    '<section class="audio-studio-panel audio-studio-mixer"><header><div><p class="audio-studio-kicker">SOUND MIXER</p><h2>Microphone controls</h2></div><span class="audio-studio-mic-live"><i></i>MIC ON</span></header>' +
    renderAudioMixerControls() + '<p class="audio-studio-panel-note">Changes apply to the recording immediately.</p></section>' +
    '<section class="audio-studio-panel audio-studio-mic-panel"><header><div><p class="audio-studio-kicker">INPUT MONITOR</p><h2>Microphone level</h2></div></header>' +
    '<p class="audio-mic-status" data-audio-mic-status role="status" aria-live="polite">Recording offline. Keep this page open and in front while recording. ' + escapeHtml(activeMicEngine ? describeNoiseReduction(activeMicEngine.noiseInfo, audioSettings.noiseGate >= 1) : "") + '</p>' +
    '<button class="button audio-studio-mute" type="button" data-action="audio-admin-toggle-mic" data-mic-mute-button aria-pressed="' + String(activeMicMuted) + '">' + (activeMicMuted ? "Unmute microphone" : "Mute microphone") + '</button></section>' +
    '</div></div></section>';
}

function renderRecordingsDashboard(data) {
  const recorded = (data.programs || []).filter(pr => pr.recordingPath);
  if (!recorded.length) {
    return '<section><div class="audio-admin-empty">' + icon("radio") + '<h2>No recordings yet</h2><p>Use the Recordings tab to record offline or upload an audio file. Published recordings with audio appear here with publish, edit, delete and export actions.</p></div></section>';
  }
  return '<section><div class="audio-admin-table-wrap"><table class="audio-admin-table"><thead><tr><th scope="col">Recording</th><th scope="col">Category</th><th scope="col">Status</th><th scope="col">Duration</th><th scope="col">Actions</th></tr></thead><tbody>' +
    recorded.map(pr => {
      const secs = Number(pr.recordingDurationSeconds) || 0;
      const dur = secs > 0 ? Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0") : "—";
      const status = pr.onAir
        ? '<span class="status-pill status-published">Live now</span>'
        : '<span class="status-pill ' + (pr.status === "published" ? "status-published" : "status-draft") + '">' + (pr.status === "published" ? "Published" : "Draft") + '</span>';
      return '<tr><td><strong>' + escapeHtml(pr.title) + '</strong><small>' + escapeHtml(pr.speaker || "Minister not set") + '</small></td><td>' + escapeHtml(pr.category) + '</td><td>' + status + '</td><td>' + dur + '</td><td><div class="audio-admin-actions">' +
        '<button class="button button-secondary" type="button" data-action="audio-admin-edit" data-id="' + escapeHtml(pr.id) + '">' + icon("edit") + ' Edit</button>' +
        (pr.status === "draft" ? '<button class="button button-secondary" type="button" data-action="audio-admin-publish" data-id="' + escapeHtml(pr.id) + '">Publish</button>' : "") +
        (pr.status === "published" && isExportableChurchRecording(pr) ? '<button class="button button-secondary" type="button" data-action="audio-admin-export-programme" data-id="' + escapeHtml(pr.id) + '">Export</button>' : "") +
        '<button class="button button-secondary audio-admin-delete" type="button" data-action="audio-admin-delete" data-id="' + escapeHtml(pr.id) + '">' + icon("trash") + '</button>' +
        '</div></td></tr>';
    }).join("") + '</tbody></table></div></section>';
}

const OFFLINE_FALLBACK_DATA = { programs: [], categories: ["Bible Study", "Sunday Service", "Prayer Meeting", "Worship", "Youth Service", "Other"], stats: {} };

function renderLiveAudioContent() {
  if (!cachedData && loadError && activeTab === "recordings") {
    // Broadcast service unreachable (e.g. mobile data off): recording still works locally.
    if (offlineStage === "record" && offlineRecorder) return renderOfflineStudio();
    if (offlineStage === "mictest") return renderOfflineMicTest(OFFLINE_FALLBACK_DATA);
    return '<section class="audio-admin-empty" role="status"><h2>You are offline</h2><p>' + escapeHtml(loadError) + ' You can still record below. Uploading needs internet.</p>' +
      '<button class="button button-secondary" type="button" data-action="audio-admin-retry">Retry connection</button></section>' +
      renderOfflineRecorder(OFFLINE_FALLBACK_DATA) + renderLocalRecordings();
  }
  if (!cachedData) {
    if (!loadingPromise) void refreshAdminData().catch(() => {});
    return '<section class="audio-admin-empty" role="status"><h2>' +
      (loadError ? "Live Audio setup needs attention" : "Loading Live Audio…") + "</h2><p>" +
      escapeHtml(loadError || "Connecting to the church broadcast service.") + "</p>" +
      (loadError ? '<button class="button button-primary" type="button" data-action="audio-admin-retry">Retry</button><button class="button button-secondary" type="button" data-action="audio-offline-open">Record offline instead</button>' : "") + "</section>";
  }
  if (studioVisible && activeBroadcaster && activeBroadcastId) {
    const liveProgram = cachedData.programs.find(program => program.id === activeBroadcastId);
    if (liveProgram) return renderLiveAudioStudio(liveProgram);
  }
  if (wizardStep === 1 && editingId !== null) return renderProgramDetails(cachedData);
  if (wizardStep === 2 && editingId !== null) return renderBroadcastSettings(cachedData);
  if (activeTab === "settings") return renderSettings(cachedData);
  if (activeTab === "recordings") {
    if (offlineStage === "record" && offlineRecorder) return renderOfflineStudio();
    if (offlineStage === "mictest") return renderOfflineMicTest(cachedData);
    return renderOfflineRecorder(cachedData) + renderLocalRecordings() + renderRecordingsDashboard(cachedData);
  }
  const tabs = '<div class="audio-admin-tabs" role="group" aria-label="Filter broadcasts">' +
    tabButton("programs", "All broadcasts") + tabButton("drafts", "Drafts") +
    tabButton("published", "Published") + tabButton("recordings", "Recordings") + tabButton("settings", "Settings") + "</div>";
  const title = activeTab === "drafts" ? "Drafts" : activeTab === "published" ? "Published broadcasts" : "Broadcast management";
  return '<section><div class="page-heading"><div><h1>Live Audio</h1><p>Web-only microphone broadcasts for C&S Bible Church.</p></div>' +
    '<button class="button button-secondary audio-admin-back" type="button" data-action="navigate" data-view="dashboard">' + icon("back") + "Back to admin dashboard</button></div>" +
    renderStats(cachedData) + tabs + '<div class="audio-admin-toolbar"><div><h2>' + title + '</h2><p>Programme details, microphone setup, and WebRTC broadcast control.</p></div>' +
    '<div class="audio-admin-toolbar-actions">' +
    (activeTab === "drafts" ? '<button class="button button-secondary" type="button" data-action="audio-admin-export">Export drafts</button>' : "") +
    '<button class="button button-primary" type="button" data-action="audio-admin-new">' + icon("radio") + "Go live</button></div></div>" +
    (activeBroadcaster ? '<div class="audio-live-admin-banner" role="status"><span class="live-dot"></span><span>Broadcast is live. Keep this browser tab open while streaming.</span><button class="audio-admin-open-studio" type="button" data-action="audio-admin-open-studio">Open control room</button></div>' : "") +
    renderProgramRows(cachedData) + "</section>";
}

function rerender() {
  const content = document.getElementById("admin-content");
  if (content) {
    const shell = content.closest(".admin-shell");
    if (shell) shell.classList.toggle("audio-broadcast-shell",
      (wizardStep === 1 || wizardStep === 2) && editingId !== null || Boolean(activeBroadcaster) ||
      (activeTab === "recordings" && (offlineStage === "mictest" || offlineStage === "record")));
    content.innerHTML = renderLiveAudioAdmin();
    if (wizardStep === 2 && editingId !== null || activeTab === "recordings" && offlineStage === "mictest") void refreshMicrophoneOptions();
  }
  if (activeBroadcaster) {
    const status = document.querySelector("[data-audio-mic-status]");
    if (status) status.textContent = "Broadcast is live.";
  }
}

function updateStudioActivity() {
  const setText = (selector, value) => {
    const node = document.querySelector(selector);
    if (node) node.textContent = String(value);
  };
  if (studioInteractions) {
    setText("[data-studio-total-listens]", studioInteractions.listenCount);
    setText("[data-studio-reaction-total]", studioInteractions.loveCount + studioInteractions.clapCount + studioInteractions.fireCount);
    setText("[data-studio-love-count]", studioInteractions.loveCount);
    setText("[data-studio-clap-count]", studioInteractions.clapCount);
    setText("[data-studio-fire-count]", studioInteractions.fireCount);
    setText("[data-studio-comment-count]", studioInteractions.commentCount);
    setText("[data-studio-chat-count]", studioInteractions.commentCount);
    const comments = document.querySelector("[data-live-comments]");
    if (comments) comments.innerHTML = renderStudioComments(studioInteractions.comments);
  }
  const error = document.querySelector("[data-studio-refresh-error]");
  if (error) {
    error.textContent = studioInteractionsError;
    error.hidden = !studioInteractionsError;
  }
}

async function refreshStudioActivity(programId) {
  if (!programId) return;
  try {
    studioInteractions = await loadAdminLiveAudioInteractions(programId);
    studioInteractionsError = "";
  } catch (error) {
    studioInteractionsError = "Couldn’t refresh listener activity. Showing the last available update.";
  }
  updateStudioActivity();
}

function showStudioBurst(reaction) {
  // Fullscreen layer: bursts float over the whole admin screen, not one panel.
  let layer = document.querySelector("[data-studio-fullscreen-burst]");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "audio-studio-burst-layer";
    layer.setAttribute("data-studio-fullscreen-burst", "");
    layer.setAttribute("aria-hidden", "true");
    document.body.appendChild(layer);
  }
  const float = document.createElement("span");
  float.className = "audio-studio-burst-emoji";
  float.textContent = FEED_EMOJI[reaction] || "👍";
  float.style.left = (5 + Math.random() * 90) + "%";
  float.style.bottom = (4 + Math.random() * 12) + "%";
  float.style.setProperty("--drift", String(Math.round(Math.random() * 80 - 40)) + "px");
  layer.appendChild(float);
  window.setTimeout(function () { float.remove(); }, 2200);
  while (layer.children.length > 80) layer.removeChild(layer.firstChild);
}

// Realtime push for the admin feed. The polling below stays as the fallback.
function subscribeStudioBursts(programId) {
  if (studioBurstSub) studioBurstSub.close();
  studioBurstSub = null;
  if (!programId) return;
  studioBurstSub = subscribeLiveAudioBursts(programId, {
    onBurst(burst) {
      if (burst.id > (studioBurstCursor || 0)) studioBurstCursor = burst.id;
      showStudioBurst(burst.reaction);
    }
  });
}

async function pollStudioBursts(programId) {
  if (!programId) return;
  try {
    const bursts = await loadAdminLiveAudioBursts(programId, studioBurstCursor);
    if (!bursts.length) return;
    studioBurstCursor = bursts[bursts.length - 1].id;
    bursts.forEach(function (burst) { showStudioBurst(burst.reaction); });
  } catch (error) {
    // Burst polling is best effort; the main activity refresh still reports errors.
  }
}

function updateStudioClock() {
  const node = document.querySelector("[data-studio-duration]");
  if (node) node.textContent = formatElapsed(node.dataset.startedAt);
}

function startStudioTimers() {
  studioBurstCursor = null;
  if (studioRefreshTimer) window.clearInterval(studioRefreshTimer);
  if (studioClockTimer) window.clearInterval(studioClockTimer);
  studioRefreshTimer = window.setInterval(() => {
    if (activeBroadcastId) void refreshStudioActivity(activeBroadcastId);
  }, 15000);
  studioClockTimer = window.setInterval(updateStudioClock, 1000);
  if (studioBurstTimer) window.clearInterval(studioBurstTimer);
  studioBurstTimer = window.setInterval(() => {
    if (activeBroadcastId) void pollStudioBursts(activeBroadcastId);
  }, 2000);
  subscribeStudioBursts(activeBroadcastId);
}

function stopStudioTimers() {
  if (studioRefreshTimer) window.clearInterval(studioRefreshTimer);
  if (studioClockTimer) window.clearInterval(studioClockTimer);
  if (studioBurstTimer) window.clearInterval(studioBurstTimer);
  studioBurstTimer = null;
  if (studioBurstSub) studioBurstSub.close();
  studioBurstSub = null;
  studioRefreshTimer = null;
  studioClockTimer = null;
}

// Peak readout for recordings. The bar meter is RMS, which hides overdrive: a
// mix that pins the input can still show a calm 80%. The recorder displays the
// true sample peak so a hot input is visible before and during a take.
let recordingPeakHoldDb = null;
let recordingClipAt = 0;

function resetRecordingPeak() {
  recordingPeakHoldDb = null;
  recordingClipAt = 0;
  const label = document.querySelector("[data-audio-peak]");
  if (label) label.textContent = "peak -";
  const warning = document.querySelector("[data-audio-clip-warning]");
  if (warning) warning.hidden = true;
}

function formatPeakDb(value) {
  if (value == null || !Number.isFinite(Number(value))) return "peak -";
  const peak = Number(value);
  if (peak <= -99) return "silent";
  return "peak " + peak.toFixed(1) + " dBFS";
}

function updatePeakReadout(reading) {
  if (!reading || reading.peakDb == null) return;
  const hold = reading.holdDb == null ? reading.peakDb : reading.holdDb;
  if (recordingPeakHoldDb == null || hold > recordingPeakHoldDb) recordingPeakHoldDb = hold;
  if (reading.clipped) recordingClipAt = Date.now();
  const label = document.querySelector("[data-audio-peak]");
  if (label) label.textContent = formatPeakDb(recordingPeakHoldDb);
  const warning = document.querySelector("[data-audio-clip-warning]");
  if (warning) {
    const hot = recordingPeakHoldDb != null && recordingPeakHoldDb >= -1;
    warning.hidden = !(hot || (recordingClipAt && Date.now() - recordingClipAt < 8000));
  }
}

function syncGainControl(gainDb) {
  const input = document.querySelector('[data-audio-control="gain"]');
  if (!input) return;
  input.value = String(gainDb);
  const output = document.querySelector('[data-audio-output="gain"]');
  if (output) output.value = gainDb + " dB";
}

// One static trim toward a -12 dBFS peak. It is a single calculation from a
// held peak, not a running compressor, so the file keeps its own dynamics.
async function fitRecordingLevel() {
  if (!activeMicEngine) {
    toast("Test the microphone first.");
    return;
  }
  if (typeof activeMicEngine.recordingLevel !== "function") return;
  const reading = activeMicEngine.recordingLevel();
  const peak = reading && (reading.holdDb != null ? reading.holdDb : reading.peakDb);
  const suggestion = suggestRecordingGain({ peakDb: peak, gainDb: audioSettings.gain });
  if (suggestion.reason === "silent") {
    toast("No sound is reaching the mic yet. Sing or speak, then try again.");
    return;
  }
  if (!suggestion.changed) {
    toast(suggestion.reason === "ok"
      ? "Level is already good (" + formatPeakDb(peak) + ")."
      : "Mic level is already at its limit (" + suggestion.gainDb + " dB). Move back from the speaker instead.");
    return;
  }
  audioSettings.gain = suggestion.gainDb;
  if (typeof activeMicEngine.setSettings === "function") activeMicEngine.setSettings(audioSettings);
  syncGainControl(suggestion.gainDb);
  resetRecordingPeak();
  toast("Mic level set to " + suggestion.gainDb + " dB for a -12 dBFS peak. Make the loudest sound again to check.");
}

function updateMeter() {
  if (!activeMicEngine) return;
  const meter = document.querySelector(".audio-mic-meter");
  const level = document.querySelector("[data-audio-mic-level]");
  const canvas = document.querySelector("[data-audio-waveform]");
  const percent = activeMicEngine.level();
  if (meter) meter.setAttribute("aria-valuenow", String(percent));
  if (level) level.style.width = percent + "%";
  updatePeakReadout(activeMicEngine.recordingLevel ? activeMicEngine.recordingLevel() : null);
  if (canvas) {
    const context = canvas.getContext("2d");
    if (!context) {
      activeMicFrame = requestAnimationFrame(updateMeter);
      return;
    }
    const samples = activeMicEngine.waveform();
    const bounds = typeof canvas.getBoundingClientRect === "function"
      ? canvas.getBoundingClientRect()
      : null;
    const pixelRatio = typeof window !== "undefined"
      ? Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1))
      : 1;
    const width = Math.max(1, bounds && bounds.width || canvas.clientWidth || canvas.width / pixelRatio);
    const height = Math.max(1, bounds && bounds.height || canvas.clientHeight || canvas.height / pixelRatio);
    const backingWidth = Math.round(width * pixelRatio);
    const backingHeight = Math.round(height * pixelRatio);
    if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
      canvas.width = backingWidth;
      canvas.height = backingHeight;
    }
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.fillStyle = getComputedStyle(canvas).backgroundColor || "#07172b";
    context.fillRect(0, 0, width, height);

    const inset = Math.min(6, width / 12);
    const plotWidth = Math.max(1, width - inset * 2);
    const center = height / 2;
    const maxBarHeight = Math.max(2, height - 12);
    const gap = Math.max(1, Math.min(3, width / 260));
    const barCount = Math.max(1, Math.floor(plotWidth / (gap + 2)));
    const rawBars = buildWaveformBars(samples, barCount);
    const targetGain = getWaveformDisplayGain(rawBars);
    const gainSpeed = targetGain < waveformDisplayGain ? 0.32 : 0.16;
    waveformDisplayGain += (targetGain - waveformDisplayGain) * gainSpeed;
    // This adaptive gain only changes the display, never the audio sent to listeners.
    const bars = scaleWaveformBars(rawBars, waveformDisplayGain);
    const slotWidth = plotWidth / Math.max(1, bars.length);
    const barWidth = Math.max(1, Math.min(slotWidth - gap, slotWidth * 0.68));
    const waveformGradient = context.createLinearGradient(inset, 0, width - inset, 0);
    waveformGradient.addColorStop(0, "#35d3ff");
    waveformGradient.addColorStop(0.48, "#238bff");
    waveformGradient.addColorStop(1, "#9a78ff");
    context.fillStyle = waveformGradient;
    context.shadowColor = "rgba(40, 145, 255, 0.42)";
    context.shadowBlur = Math.min(7, barWidth * 1.5);
    bars.forEach((peak, index) => {
      const normalizedPeak = Math.pow(Math.max(0, Math.min(1, peak)), 0.8);
      const barHeight = normalizedPeak > 0 ? Math.max(2, normalizedPeak * maxBarHeight) : 0;
      if (barHeight <= 0) return;
      const x = inset + index * slotWidth + (slotWidth - barWidth) / 2;
      context.fillRect(x, center - barHeight / 2, barWidth, barHeight);
    });
    context.shadowBlur = 0;
  }
  activeMicFrame = requestAnimationFrame(updateMeter);
}

function micEngineProfile() {
  // Live broadcasting uses the chosen capture profile too. It used to fall back
  // to the talker chain whenever nothing was being saved, so the stream the
  // congregation hears (not just the file) ran browser echo cancellation and
  // speech noise suppression, which swallow sustained instruments and blur a
  // choir into one muddy voice.
  return recordingCaptureProfile;
}

async function ensureMicEngine(options) {
  const wantedProfile = micEngineProfile(options);
  if (activeMicEngine) {
    // An engine started for a plain mic test is a talker stream. When the same
    // page then records (offline or a broadcast recording), rebuild it with the
    // recording profile so the saved file is not stuck on the voice chain. Only
    // safe before we are live: never swap the mic under an active broadcast.
    const currentProfile = activeMicEngine.captureProfile || "voice";
    const recordingInProgress = Boolean(offlineRecorder);
    if (currentProfile === wantedProfile || activeBroadcaster || recordingInProgress) return activeMicEngine;
    await activeMicEngine.stop();
    activeMicEngine = null;
  }
  // Recording to a file (offline or a live broadcast) uses the chosen capture
  // profile: music capture keeps the full band and gentle dynamics so voices and
  // instruments stay separate, and a final peak limiter guards clipping.
  // The live listener stream uses the same profile, so the fix reaches the
  // stream and not only the saved take.
  activeMicEngine = await createLiveAudioMicEngine({
    settings: audioSettings,
    deviceId: selectedMicrophoneId,
    captureProfile: wantedProfile,
    highQualityCapture: wantedProfile === "music"
  });
  // Show the operator the values actually running. Music capture applies
  // gentler defaults than the voice mixer and never runs auto voice level or the
  // noise gate, so the sliders must not claim otherwise.
  if (typeof activeMicEngine.getSettings === "function") {
    audioSettings = Object.assign({}, audioSettings, activeMicEngine.getSettings());
  }
  const status = document.querySelector("[data-audio-mic-status]");
  if (status) status.textContent = activeMicEngine.pitchAvailable
    ? "Microphone is on. Speak to check your voice and waveform. " + describeNoiseReduction(activeMicEngine.noiseInfo, audioSettings.noiseGate >= 1)
    : (activeMicEngine.captureProfile === "music"
      ? "Microphone is on. Recording sound is speaker and instruments: pitch shift is off and the saved file keeps the full range. " + describeNoiseReduction(activeMicEngine.noiseInfo, false)
      : "Microphone is on. EQ and level work; pitch shift is not supported in this browser.");
  const startButton = document.querySelector('[data-action="audio-admin-mic-test"]');
  const stopButton = document.querySelector('[data-action="audio-admin-mic-stop"]');
  const readyStatus = document.querySelector("[data-audio-ready-status]");
  if (startButton) startButton.hidden = true;
  if (stopButton) stopButton.hidden = false;
  if (readyStatus) {
    readyStatus.classList.add("is-ready");
    readyStatus.innerHTML = '<span class="audio-status-dot"></span>Microphone is working';
  }
  void refreshMicrophoneOptions();
  updateMeter();
  return activeMicEngine;
}

async function startMicTest() {
  try {
    await ensureMicEngine();
    resetRecordingPeak();
  } catch (error) {
    const status = document.querySelector("[data-audio-mic-status]");
    if (status) status.textContent = error.message || "The microphone check could not start.";
    else toast(error.message || "The microphone check could not start.");
  }
}

export async function stopAdminAudioMicTest() {
  if (activeBroadcaster) return;
  if (activeMicFrame) cancelAnimationFrame(activeMicFrame);
  activeMicFrame = null;
  waveformDisplayGain = 1;
  if (activeMicEngine) await activeMicEngine.stop();
  activeMicEngine = null;
  const status = document.querySelector("[data-audio-mic-status]");
  const level = document.querySelector("[data-audio-mic-level]");
  const meter = document.querySelector(".audio-mic-meter");
  const canvas = document.querySelector("[data-audio-waveform]");
  const startButton = document.querySelector('[data-action="audio-admin-mic-test"]');
  const stopButton = document.querySelector('[data-action="audio-admin-mic-stop"]');
  const readyStatus = document.querySelector("[data-audio-ready-status]");
  if (status) status.textContent = "Microphone is off.";
  if (level) level.style.width = "0%";
  if (meter) meter.setAttribute("aria-valuenow", "0");
  if (canvas) canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
  if (startButton) startButton.hidden = false;
  if (stopButton) stopButton.hidden = true;
  if (readyStatus) {
    readyStatus.classList.remove("is-ready");
    readyStatus.innerHTML = '<span class="audio-status-dot"></span>Microphone not tested';
  }
}

function downloadDrafts() {
  const drafts = cachedData.programs.filter(program => program.status === "draft");
  const blob = new Blob([JSON.stringify(drafts, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "lightbearer-audio-drafts.json";
  link.click();
  URL.revokeObjectURL(url);
}

async function beginBroadcast(programId, recordBroadcast) {
  const program = cachedData.programs.find(item => item.id === programId);
  if (!program) throw new Error("Choose a saved programme first.");
  const mic = await ensureMicEngine({ record: Boolean(recordBroadcast) });
  const sessionId = createLiveAudioId();
  activeMicMuted = false;
  activeListenerCount = 0;
  activeSignalStatus = "connecting";
  activeNetworkStatus = { level: 0, label: "Checking", connectedListeners: 0, listenerCount: 0, weakListeners: 0, route: "—" };
  networkAlertKey = "";
  studioInteractions = null;
  studioInteractionsError = "";
  let publisher = null;
  let recorder = null;
  let startedProgram = null;
  try {
    if (recordBroadcast) {
      // Broadcast recording uses the same 192 kbps as offline recordings so
      // speaker/engine audio is not degraded in the saved take. It captures the
      // same processed stream the publisher sends, so the saved take and the
      // live stream cannot drift apart.
      recorder = startLiveAudioRecording(mic.stream, undefined, {
        audioBitsPerSecond: 192000,
        onSegment: segment => uploadAdminLiveAudioSegment(programId, sessionId, segment)
      });
    }
    publisher = await startLiveAudioPublisher({
      programId,
      sessionId,
      stream: mic.stream,
      // Music keeps stereo 128 kbps to the listeners; voice stays mono 64 kbps.
      captureProfile: mic.captureProfile,
      onStatus: status => {
        activeSignalStatus = status;
        const node = document.querySelector("[data-audio-mic-status]");
        if (node && status === "connected") {
          node.textContent = "Connected. Waiting for listeners…";
          if (reconnectNoticeTimer !== null) window.clearTimeout(reconnectNoticeTimer);
          reconnectNoticeTimer = null;
        }
        if (node && (status === "reconnecting" || status === "disconnected") && activeBroadcaster) {
          node.textContent = "Connection dropped. Reconnecting now…";
          if (reconnectNoticeTimer !== null) window.clearTimeout(reconnectNoticeTimer);
          reconnectNoticeTimer = window.setTimeout(() => {
            reconnectNoticeTimer = null;
            if (activeBroadcaster && activeSignalStatus === "connected" && node.isConnected) node.textContent = "Connected. Waiting for listeners…";
          }, 3000);
        }
        const connection = document.querySelector("[data-studio-connection]");
        if (connection) {
          connection.textContent = studioConnectionLabel();
          const wrapper = connection.closest(".audio-studio-connection");
          if (wrapper) wrapper.classList.toggle("is-disconnected", status === "disconnected" || status === "reconnecting");
        }
        if (status === "reconnecting") {
          showNetworkToast("Reconnecting live audio", "The live connection dropped briefly. Reconnecting automatically.", "signaling-reconnecting");
        } else if (status === "connected" && networkAlertKey === "signaling-reconnecting") {
          networkAlertKey = "";
          const warning = document.querySelector("[data-network-toast]");
          if (warning) warning.hidden = true;
        }
      },
      onNetworkStatus: status => updateStudioNetworkStatus(status),
      onListenerCount: count => {
        activeListenerCount = count;
        const node = document.querySelector("[data-audio-listener-count]");
        if (node) node.textContent = count + (count === 1 ? " listener connected" : " listeners connected");
        const studioNode = document.querySelector("[data-studio-live-listeners]");
        if (studioNode) studioNode.textContent = String(count);
      }
    });
    startedProgram = await startAdminLiveAudioProgram(programId, sessionId);
    activeBroadcaster = publisher;
    activeBroadcastId = programId;
    activeRecording = recorder;
    activeRecordingSessionId = sessionId;
    activeBroadcastRecordingEnabled = Boolean(recordBroadcast);
    if (cachedData) {
      cachedData.programs = cachedData.programs.map(item => item.id === programId ? startedProgram : item);
    }
    syncBeforeUnloadWarning();
    try {
      cachedData = await loadAdminLiveAudioData();
    } catch (error) {
      // Keep the confirmed live record already returned by the start request.
    }
    editingId = programId;
    wizardStep = 3;
    studioVisible = true;
    rerender();
    const status = document.querySelector("[data-audio-mic-status]");
    if (status) status.textContent = recordBroadcast
      ? "Broadcast is live and recording. Keep this page open while streaming."
      : "Broadcast is live. Keep this page open while streaming.";
    await refreshStudioActivity(programId);
    startStudioTimers();
    toast("You are live. Listeners can now join from the web Listen page.");
  } catch (error) {
    if (recorder) await recorder.stop().catch(() => {});
    if (publisher) await publisher.stop().catch(() => {});
    if (startedProgram) await endAdminLiveAudioProgram(programId, "draft").catch(() => {});
    activeBroadcaster = null;
    activeBroadcastId = null;
    activeRecording = null;
    activeRecordingSessionId = null;
    activeBroadcastRecordingEnabled = false;
    syncBeforeUnloadWarning();
    activeNetworkStatus = { level: 0, label: "Checking", connectedListeners: 0, listenerCount: 0, weakListeners: 0, route: "—" };
    networkAlertKey = "";
    throw error;
  }
}

async function endBroadcast(programId) {
  if (endingBroadcastId === programId) return false;
  const ownsLiveSession = Boolean(activeBroadcaster && activeBroadcastId === programId);
  if (!ownsLiveSession) {
    await endAdminLiveAudioProgram(programId, "draft");
    cachedData = await loadAdminLiveAudioData();
    editingId = null;
    wizardStep = 1;
    activeTab = "programs";
    studioVisible = false;
    rerender();
    toast("Broadcast ended and kept as a draft because this tab has no complete recording to publish.");
    return true;
  }

  const program = cachedData && cachedData.programs.find(item => item.id === programId);
  const recordingEnabled = activeBroadcastRecordingEnabled;
  const finalization = {
    programId,
    sessionId: activeRecordingSessionId,
    title: program ? program.title : "Broadcast",
    recording: null,
    recordingUploaded: false,
    rewindSegmentError: false,
    phase: "ending",
    error: "",
    errorStage: ""
  };
  pendingBroadcastFinalization = finalization;
  endingBroadcastId = programId;
  syncBeforeUnloadWarning();
  rerender();

  let recordingError = null;
  let streamStopError = null;
  try {
    await activeBroadcaster.stop();
  } catch (error) {
    streamStopError = error;
  }
  if (recordingEnabled && activeRecording) {
    try {
      finalization.recording = await activeRecording.stop();
      finalization.rewindSegmentError = Boolean(
        finalization.recording.segmentErrors && finalization.recording.segmentErrors.length
      );
    } catch (error) {
      recordingError = error;
    }
  } else if (recordingEnabled) {
    recordingError = new Error("The stream did not produce an audio recording.");
  }

  stopStudioTimers();
  activeBroadcaster = null;
  activeBroadcastId = null;
  activeRecording = null;
  activeRecordingSessionId = null;
  activeBroadcastRecordingEnabled = false;
  activeNetworkStatus = { level: 0, label: "Checking", connectedListeners: 0, listenerCount: 0, weakListeners: 0, route: "—" };
  networkAlertKey = "";
  if (networkToastTimer !== null) window.clearTimeout(networkToastTimer);
  networkToastTimer = null;
  studioVisible = false;
  activeMicMuted = false;
  activeListenerCount = 0;
  studioInteractions = null;
  studioInteractionsError = "";
  if (activeMicFrame) cancelAnimationFrame(activeMicFrame);
  activeMicFrame = null;
  if (activeMicEngine) {
    try { await activeMicEngine.stop(); } catch (error) {}
  }
  activeMicEngine = null;

  endingBroadcastId = "";
  finalization.error = recordingError
    ? recordingError.message || "The full recording could not be finalized."
    : streamStopError
      ? streamStopError.message || "The live connection did not stop cleanly."
      : "";
  syncBeforeUnloadWarning();
  rerender();

  try {
    // Hide the ended programme from public listings before the full archive upload begins.
    const endedProgram = await endAdminLiveAudioProgram(programId, "draft");
    if (cachedData && endedProgram) {
      cachedData.programs = cachedData.programs.map(item => item.id === programId ? endedProgram : item);
    }
    finalization.phase = finalization.recording ? "choice" : "no-recording";
  } catch (error) {
    finalization.phase = "error";
    finalization.errorStage = "ending";
    finalization.error = error.message || "The programme could not be marked as ended.";
  }

  try {
    cachedData = await loadAdminLiveAudioData();
  } catch (error) {
    // The finalization dialog remains actionable even if refreshing the admin list fails.
  }
  editingId = null;
  wizardStep = 1;
  activeTab = "programs";
  studioVisible = false;
  syncBeforeUnloadWarning();
  rerender();
  if (finalization.phase === "error") {
    toast("The broadcast stopped, but it could not yet be saved as ended. Retry from the message on screen.");
  } else if (finalization.phase === "no-recording") {
    toast("Broadcast ended and kept as a draft because no complete recording is available.");
  } else if (finalization.rewindSegmentError) {
    toast("Broadcast ended. The full recording is ready; some live rewind segments could not be uploaded.");
  } else {
    toast("Broadcast ended. Choose whether to publish the complete recording.");
  }
  return true;
}

async function publishEndedBroadcast() {
  const finalization = pendingBroadcastFinalization;
  if (!finalization || (!finalization.recording && !finalization.recordingUploaded) ||
      finalization.phase === "uploading") return;
  finalization.phase = "uploading";
  finalization.error = "";
  finalization.errorStage = "";
  syncBeforeUnloadWarning();
  rerender();

  try {
    if (!finalization.recordingUploaded) {
      await uploadAdminLiveAudioRecording(
        finalization.programId,
        finalization.sessionId,
        finalization.recording
      );
      finalization.recordingUploaded = true;
      finalization.recording = null;
    }
    await setAdminLiveAudioStatus(finalization.programId, "published");
    finalization.phase = "complete";
    try {
      cachedData = await loadAdminLiveAudioData();
    } catch (error) {
      // Publishing succeeded; keep the completion state visible if the list refresh fails.
    }
    toast("The complete recording is uploaded and published on the public Listen page.");
  } catch (error) {
    finalization.phase = "error";
    finalization.errorStage = "publish";
    finalization.error = error.message || "The recording could not be uploaded and published.";
  }
  syncBeforeUnloadWarning();
  rerender();
}

async function saveEndedBroadcastAsDraft() {
  const finalization = pendingBroadcastFinalization;
  if (!finalization || (!finalization.recording && !finalization.recordingUploaded) ||
      finalization.phase === "saving-draft") return;
  finalization.phase = "saving-draft";
  finalization.error = "";
  finalization.errorStage = "";
  syncBeforeUnloadWarning();
  rerender();

  try {
    if (!finalization.recordingUploaded) {
      await uploadAdminLiveAudioRecording(
        finalization.programId,
        finalization.sessionId,
        finalization.recording
      );
      finalization.recordingUploaded = true;
      finalization.recording = null;
    }
    await setAdminLiveAudioStatus(finalization.programId, "draft");
    finalization.phase = "draft-complete";
    try {
      cachedData = await loadAdminLiveAudioData();
    } catch (error) {
      // The private draft is saved; keep its completion state visible if refresh fails.
    }
    toast("The complete recording is saved privately as a draft.");
  } catch (error) {
    finalization.phase = "error";
    finalization.errorStage = "draft";
    finalization.error = error.message || "The recording could not be saved privately.";
  }
  syncBeforeUnloadWarning();
  rerender();
}

function completeBroadcastFinalization() {
  pendingBroadcastFinalization = null;
  syncBeforeUnloadWarning();
  rerender();
}

export async function handleLiveAudioAdminAction(button) {
  const action = button.dataset.action;
  if (action === "audio-admin-retry") {
    cachedData = null;
    loadError = "";
    await refreshAdminData().catch(error => toast(error.message));
    return true;
  }
  if (action === "audio-admin-tab") {
    if (offlineRecorder) await stopOfflineRecording();
    offlineStage = "details";
    if (button.dataset.tab === "recordings") await refreshLocalRecordings();
    activeTab = button.dataset.tab;
    editingId = null;
    wizardStep = 1;
    studioVisible = false;
    await stopAdminAudioMicTest();
    rerender();
    return true;
  }
  if (action === "audio-admin-new") {
    editingId = "new";
    wizardStep = 1;
    studioVisible = false;
    await stopAdminAudioMicTest();
    rerender();
    return true;
  }
  if (action === "audio-mixer-tab") {
    activeMixerTab = button.dataset.mixerTab || "eq";
    rerender();
    return true;
  }
  if (action === "audio-preset") {
    applyAudioPreset(button.dataset.preset);
    return true;
  }
  if (action === "audio-reset-settings") {
    resetAudioSettings();
    return true;
  }
  if (action === "audio-admin-edit" || action === "audio-admin-go-live") {
    editingId = button.dataset.id;
    wizardStep = 1;
    studioVisible = false;
    audioSettings = Object.assign({}, DEFAULT_AUDIO_SETTINGS);
    await stopAdminAudioMicTest();
    rerender();
    return true;
  }
  if (action === "audio-admin-back") {
    await stopAdminAudioMicTest();
    editingId = null;
    wizardStep = 1;
    activeTab = "programs";
    studioVisible = false;
    rerender();
    return true;
  }
  if (action === "audio-admin-open-studio") {
    editingId = activeBroadcastId;
    wizardStep = 3;
    studioVisible = Boolean(activeBroadcaster && activeBroadcastId);
    rerender();
    return true;
  }
  if (action === "audio-admin-back-to-details") {
    if (activeBroadcaster) {
      toast("End the live broadcast before changing its details.");
      return true;
    }
    await stopAdminAudioMicTest();
    wizardStep = 1;
    rerender();
    return true;
  }
  if (action === "audio-admin-keep-draft") {
    await saveEndedBroadcastAsDraft();
    return true;
  }
  if (action === "audio-admin-discard-recording") {
    pendingBroadcastFinalization = null;
    syncBeforeUnloadWarning();
    rerender();
    toast("Broadcast kept as a draft without saving its recording.");
    return true;
  }
  if (action === "audio-admin-publish-ended") {
    await publishEndedBroadcast();
    return true;
  }
  if (action === "audio-admin-complete-finalization") {
    completeBroadcastFinalization();
    return true;
  }
  if (action === "audio-admin-retry-end") {
    const finalization = pendingBroadcastFinalization;
    if (!finalization || finalization.errorStage !== "ending") return true;
    finalization.phase = "ending";
    finalization.error = "";
    rerender();
    try {
      const endedProgram = await endAdminLiveAudioProgram(finalization.programId, "draft");
      if (cachedData && endedProgram) {
        cachedData.programs = cachedData.programs.map(item => item.id === finalization.programId ? endedProgram : item);
      }
      finalization.phase = finalization.recording ? "choice" : "no-recording";
      finalization.errorStage = "";
      finalization.error = "";
      try { cachedData = await loadAdminLiveAudioData(); } catch (error) {}
      rerender();
    } catch (error) {
      finalization.phase = "error";
      finalization.error = error.message || "The programme could not be marked as ended.";
      rerender();
    }
    return true;
  }
  if (action === "audio-admin-live-with-recording" || action === "audio-admin-live-without-recording") {
    const programId = pendingRecordingChoiceId;
    pendingRecordingChoiceId = null;
    rerender();
    try {
      await beginBroadcast(programId, action === "audio-admin-live-with-recording");
    } catch (error) {
      toast(error.message || "The broadcast could not start.");
    }
    return true;
  }
  if (action === "audio-admin-cancel-live-start") {
    pendingRecordingChoiceId = null;
    rerender();
    return true;
  }
  if (action === "audio-admin-cancel-draft-publish") {
    pendingDraftPublishId = null;
    rerender();
    return true;
  }
  if (action === "audio-admin-confirm-draft-publish") {
    const programId = pendingDraftPublishId;
    if (!programId) return true;
    try {
      await setAdminLiveAudioStatus(programId, "published");
      cachedData = await loadAdminLiveAudioData();
      pendingDraftPublishId = null;
      rerender();
      toast("Programme published.");
    } catch (error) {
      toast(error.message || "The programme could not be published.");
    }
    return true;
  }
  if (action === "audio-admin-publish") {
    const program = cachedData.programs.find(item => item.id === button.dataset.id);
    if (!program) return true;
    pendingDraftPublishId = program.id;
    rerender();
    return true;
  }
  if (action === "audio-admin-delete") {
    const program = cachedData.programs.find(item => item.id === button.dataset.id);
    if (!program || !window.confirm('Delete "' + program.title + '" and its comments/reactions?')) return true;
    try {
      if (program.onAir && !await endBroadcast(program.id)) return true;
      await deleteAdminLiveAudioProgram(program.id);
      cachedData = await loadAdminLiveAudioData();
      rerender();
      toast("Broadcast deleted.");
    } catch (error) { toast(error.message || "The broadcast could not be deleted."); }
    return true;
  }
  if (action === "audio-admin-export") {
    const drafts = cachedData.programs.filter(program => program.status === "draft");
    if (!drafts.length) toast("There are no drafts to export.");
    else if (window.confirm("Download " + drafts.length + " draft broadcast(s) as JSON?")) downloadDrafts();
    return true;
  }
  if (action === "audio-admin-export-live-recording") {
    if (button.disabled) return true;
    if (!activeRecording || typeof activeRecording.snapshot !== "function") { toast("This broadcast is not being recorded."); return true; }
    button.disabled = true;
    const originalText = button.textContent;
    button.textContent = "Exporting…";
    try {
      const snap = await activeRecording.snapshot();
      const live = cachedData && cachedData.programs.find(item => item.id === activeBroadcastId);
      const result = exportLiveRecordingSnapshot(snap, live && live.title);
      toast("Exported " + result.filename + ". The broadcast is not affected.");
    } catch (error) {
      toast(error.message || "The live audio could not be exported.");
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
    return true;
  }
  if (action === "audio-admin-export-programme") {
    const program = cachedData.programs.find(item => item.id === button.dataset.id);
    if (!program) return true;
    if (button.disabled) return true;
    button.disabled = true;
    const originalText = button.textContent;
    button.textContent = "Exporting…";
    try {
      const result = await exportLiveAudioProgram(program);
      toast(result.fallback
        ? "Export opened for download. Check your downloads folder."
        : "Exported " + result.filename + ".");
    } catch (error) {
      toast(error.message || "The audio could not be exported.");
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
    return true;
  }
  if (action === "audio-admin-mic-test") {
    if (activeMicEngine && !activeBroadcaster) await stopAdminAudioMicTest();
    await startMicTest();
    return true;
  }
  if (action === "audio-admin-mic-stop") {
    await stopAdminAudioMicTest();
    return true;
  }
  if (action === "audio-admin-toggle-mic") {
    activeMicMuted = !activeMicMuted;
    if (activeMicEngine) {
      activeMicEngine.stream.getAudioTracks().forEach(track => { track.enabled = !activeMicMuted; });
    }
    const muteButton = document.querySelector("[data-mic-mute-button]");
    if (muteButton) {
      muteButton.setAttribute("aria-pressed", String(activeMicMuted));
      muteButton.textContent = activeMicMuted ? "Unmute microphone" : "Mute microphone";
    }
    return true;
  }
  if (action === "audio-admin-go-live-now") {
    pendingRecordingChoiceId = button.dataset.id;
    rerender();
    return true;
  }
  if (action === "audio-admin-stop-live") {
    try { await endBroadcast(button.dataset.id); }
    catch (error) { toast(error.message || "The broadcast could not be ended."); }
    return true;
  }
  if (action === "audio-admin-save-draft") {
    if (!editingId || editingId === "new") return true;
    try {
      await setAdminLiveAudioStatus(editingId, "draft");
      cachedData = await loadAdminLiveAudioData();
      editingId = null;
      wizardStep = 1;
      studioVisible = false;
      rerender();
      toast("Draft saved.");
    }    catch (error) { toast(error.message || "Draft could not be saved."); }
    return true;
  }
  if (action === "audio-offline-finish-publish") { await runOfflineFinish("published"); return true; }
  if (action === "audio-offline-finish-draft") { await runOfflineFinish("draft"); return true; }
  if (action === "audio-offline-finish-device") {
    offlineFinish = null; rerender();
    toast("Saved on this device. Upload it from the Recordings tab when you have internet.");
    return true;
  }
  if (action === "audio-offline-finish-close") { offlineFinish = null; rerender(); return true; }
  if (action === "audio-local-publish" || action === "audio-local-draft") {
    const status = action === "audio-local-publish" ? "published" : "draft";
    try {
      await uploadLocalRecording(button.dataset.id, status);
      rerender();
      toast(status === "published" ? "Recording uploaded and published." : "Recording saved as a private draft.");
    } catch (error) { toast(error.message || "The upload did not complete."); }
    return true;
  }
  if (action === "audio-local-delete") {
    if (!window.confirm("Delete this recording from this device? It has not been uploaded.")) return true;
    await deleteLocalRecording(button.dataset.id); await refreshLocalRecordings(); rerender();
    return true;
  }
  if (action === "audio-offline-open") {
    await refreshLocalRecordings();
    activeTab = "recordings"; offlineStage = "details"; rerender();
    return true;
  }
  if (action === "audio-offline-setup") {
    await openOfflineMicTest();
    return true;
  }
  if (action === "audio-fit-level") {
    await fitRecordingLevel();
    return true;
  }
  if (action === "audio-peak-reset") {
    resetRecordingPeak();
    return true;
  }
  if (action === "audio-offline-back") {
    await stopAdminAudioMicTest();
    offlineStage = "details";
    rerender();
    return true;
  }
  if (action === "audio-offline-start") {
    try { await startOfflineRecording(); }
    catch (error) {
      offlineSaveLastError = error.message || "The offline recording could not start.";
      rerender();
    }
    return true;
  }
  if (action === "audio-offline-stop") {
    await stopOfflineRecording();
    return true;
  }
  return false;
}

export async function handleLiveAudioAdminSubmit(event) {
  if (event.target.id === "offline-recording-form") {
    await saveOfflineRecording(event);
    return true;
  }
  if (event.target.id === "live-audio-program-form") {
    event.preventDefault();
    const form = event.target;
    const values = Object.fromEntries(new FormData(form).entries());
    const existing = editingId && editingId !== "new" ? editingId : "";
    const submitter = event.submitter;
    const next = Boolean(submitter && submitter.dataset.audioNext === "true");
    const status = submitter && submitter.dataset.audioStatus === "draft" ? "draft" : "draft";
    try {
      const saved = await saveAdminLiveAudioProgram(Object.assign({}, values, { id: existing, status }));
      if (pendingAudioFile) {
        toast("Uploading audio file…");
        await uploadAdminLiveAudioFile(saved.id, pendingAudioFile);
        pendingAudioFile = null;
      }
      cachedData = await loadAdminLiveAudioData();
      if (next) {
        editingId = saved.id;
        wizardStep = 2;
        audioSettings = Object.assign({}, DEFAULT_AUDIO_SETTINGS);
      } else {
        editingId = null;
        wizardStep = 1;
        activeTab = "drafts";
        toast("Programme saved as a draft.");
      }
      rerender();
    } catch (error) {
      toast(error.message || "Programme details could not be saved.");
    }
    return true;
  }
  if (event.target.id === "audio-categories-form") {
    event.preventDefault();
    const categories = event.target.elements.categories.value.split(",").map(value => value.trim()).filter(Boolean);
    try {
      await saveAdminLiveAudioCategories(categories);
      cachedData = await loadAdminLiveAudioData();
      rerender();
      toast("Broadcast categories saved.");
    } catch (error) {
      toast(error.message || "Categories could not be saved.");
    }
    return true;
  }
  return false;
}

if (typeof document !== "undefined" && document.addEventListener) {
  const updatePreviewFromEvent = event => {
    const form = event.target && event.target.closest && event.target.closest("#live-audio-program-form");
    if (form) updateBroadcastPreview(form);
  };
  document.addEventListener("input", updatePreviewFromEvent);
  document.addEventListener("change", updatePreviewFromEvent);
  document.addEventListener("change", async event => {
    const input = event.target;
    if (!input || !input.matches) return;
    if (input.matches("[data-offline-file]")) {
      offlinePendingFile = input.files && input.files[0] ? input.files[0] : null;
      return;
    }
    if (input.matches("[data-audio-file]")) {
      pendingAudioFile = input.files && input.files[0] ? input.files[0] : null;
      return;
    }
    if (input.matches("[data-capture-profile]")) {
      setRecordingCaptureProfile(input.value);
      // The next mic check, live stream and recording must be built with the new
      // profile, so drop any engine that is not in use right now.
      if (activeMicEngine && !offlineRecorder && !activeBroadcaster) {
        try { await activeMicEngine.stop(); } catch (error) {}
        activeMicEngine = null;
      }
      offlineAutoDefaultsApplied = false;
      toast(recordingCaptureProfile === "music"
        ? "Sound set to speaker and instruments: full band, stereo live stream, no browser speech cleanup."
        : "Sound set to voice only: browser cleanup on, mono live stream.");
      rerender();
      return;
    }
    if (!input.matches("[data-audio-image-file]")) return;
    const file = input.files && input.files[0];
    if (!file) return;
    const form = input.closest("#live-audio-program-form");
    const urlInput = form && form.querySelector("#audio-image");
    try {
      toast("Uploading image…");
      const url = await uploadAdminLiveAudioImage(file);
      if (urlInput) {
        urlInput.value = url;
        updateBroadcastPreview(form);
      }
      toast("Image uploaded. Save the draft to keep it.");
    } catch (error) {
      toast(error.message || "The image could not be uploaded.");
    } finally {
      input.value = "";
    }
  });
  document.addEventListener("input", event => {
    const input = event.target;
    if (!input || !input.matches || !input.matches("[data-audio-control]")) return;
    const key = input.dataset.audioControl;
    if (input.type === "checkbox") {
      audioSettings[key] = input.checked ? 1 : 0;
      const output = document.querySelector('[data-audio-output="' + key + '"]');
      if (output) output.value = input.checked ? "On" : "Off";
    } else {
      audioSettings[key] = Number(input.value);
      const output = document.querySelector('[data-audio-output="' + key + '"]');
      const unit = audioControlUnit(key);
      if (output) output.value = input.value + unit;
    }
    if (activeMicEngine) activeMicEngine.setSettings(audioSettings);
  });
  document.addEventListener("change", async event => {
    const select = event.target;
    if (!select || !select.matches || !select.matches("[data-audio-mic-select]")) return;
    selectedMicrophoneId = select.value;
    if (activeMicEngine && !activeBroadcaster) {
      await stopAdminAudioMicTest();
      await startMicTest();
    }
  });
}

if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("online", () => { if (activeTab === "recordings" || offlineFinish) rerender(); });
  window.addEventListener("offline", () => { if (activeTab === "recordings" || offlineFinish) rerender(); });
}

export function renderLiveAudioAdmin() {
  return renderLiveAudioContent() + renderBroadcastActionDialog() + renderOfflineFinishDialog();
}
