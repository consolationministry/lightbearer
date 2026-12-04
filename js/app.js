import { getAllHymns } from "./hymn-service.js?v=31";
import { searchHymns, rankHymnResults } from "./search.js";
import { getFavorites, isFavorite, toggleFavorite } from "./favorites.js";
import { addRecent, getRecentNumbers } from "./recent.js";
import { getReadingParts } from "./hymn-reading.js";
import { getMemberContent, servicePlanDayLabel } from "./public-content.js";
import { castProgrammeVote, getProgrammeInteractions } from "./programme-interactions.js";
import { excerptProgrammeDescription, PROGRAMME_DESCRIPTION_COLLAPSE_LIMIT, repairMojibake } from "./programme-feed-utils.js";
import { ACCENT_THEMES, getSettings, saveSettings } from "./settings.js";
import { applyAvailableUpdate, initializeUpdates } from "./updates.js";
import { APP_VERSION } from "./version.js";
import { remainingSplashMs } from "./splash-timing.js";
import { quoteBannerHtml, startQuoteBanner, stopQuoteBanner } from "./quote-banner.js";
import { displayHymnalName } from "./hymnal-labels.js";
import { UPLOADED_HYMN_SOURCE, UPLOADED_YORUBA_HYMN_SOURCE } from "./hymnal-selection.js";
import {
  emptyLiveAudioData,
  loadPublicLiveAudioSegment,
  loadPublicLiveAudioData,
  recordPublicLiveAudioListen,
  submitPublicLiveAudioComment,
  togglePublicLiveAudioReaction,
  sendPublicLiveAudioBurst
} from "./live-audio-public-data.js";
import { createLiveAudioId, subscribeLiveAudioBursts, getLiveAudioVisitorId } from "./live-audio-realtime.js";
import { publicLiveAudioConnectionMessage, publicLiveAudioJoinError, publicLiveAudioNetworkIssue } from "./live-audio-status.js";
import {
  createSavedLiveAudioPlaybackUrl,
  getSavedLiveAudioPrograms,
  removeSavedLiveAudioProgram,
  saveLiveAudioRecordingOffline
} from "./live-audio-offline.js";
import { startLiveAudioListener } from "./live-audio-webrtc.js";
import { beginLiveAudioRefresh, settleLiveAudioRefresh, shouldKeepLiveAudioStallGuard } from "./live-audio-refresh.js";
import {
  mountAudioPlayer,
  prepareAudioPlayer,
  preserveRecordedAudioPlayer,
  isWaitingForLiveAudioSegment,
  getNextLiveAudioSegmentIndex,
  seekAudioPlayer,
  returnToLiveAudio,
  setLiveAudioStream,
  setAudioPlayerVolume,
  stopAudioPlayer,
  toggleAudioMute,
  toggleAudioPlayback
} from "./live-audio-player.js";
import { renderAudioLibraryPage, renderLiveAudioListener, renderLiveAudioPage, updateLiveAudioListener } from "./live-audio-views.js";
import { initAudioLibrary, initEmbeddedSeraphTracks, renderAudioLibrarySection, renderSeraphPlayerPage, startSeraphBannerRotation, getSeraphPlayTrack, fetchTrack, getSharedCatalogTrack, getSharedCatalog, readSeraphPlayMode, writeSeraphPlayMode, seraphStepIndex, seraphSlugAt, SERAPH_PLAY_MODES, mountSeraphFrame, parkSeraphFrame, stopSeraphFrame, getSeraphFrameTrack } from "./audio-library.js";
import { fetchLibraryBooks, fetchBookPages, fetchPageSocial, likeBookPage, commentOnBookPage } from "./library-data.js";

const splashStartedAt = Date.now();
const CHURCH_MOTTO = "Occupy Till I Come";

const header = document.getElementById("brand-header");
const main = document.getElementById("main-content");
const nav = document.getElementById("bottom-nav");
const shell = document.getElementById("app-shell");
const splash = document.getElementById("splash");
const splashMotto = document.querySelector(".splash-motto");
if (splashMotto) splashMotto.textContent = CHURCH_MOTTO;
const toast = document.getElementById("toast");
const updateDialog = document.getElementById("update-dialog");
const updateMessage = document.getElementById("update-message");
const updateVersion = document.getElementById("update-version");
const updateStatus = document.getElementById("update-status");
const updateInstallButton = document.getElementById("update-install");
let seraphEmbeddedController = null;
let seraphPlayerSlug = "";
// Play must work even when the tapped track is beyond the pages already
// streamed into the embedded catalog. Resolve it by slug and cache it so the
// player page never sits on "not in the loaded catalog yet".
const seraphPlayerTrackCache = new Map();
const seraphPlayerPending = new Set();
function loadSeraphPlayerTrack(slug) {
  if (!slug || seraphPlayerTrackCache.has(slug) || seraphPlayerPending.has(slug)) return;
  seraphPlayerPending.add(slug);
  Promise.resolve()
    .then(() => fetchTrack(slug))
    .then((track) => {
      if (track && track.slug) seraphPlayerTrackCache.set(String(track.slug), track);
    })
    .catch(() => {})
    .finally(() => {
      seraphPlayerPending.delete(slug);
      if (state.selectedSeraphTrackSlug === slug && state.view === "listen") render();
    });
}
function lookupSeraphPlayerTrack(slug) {
  if (seraphPlayerTrackCache.has(slug)) return seraphPlayerTrackCache.get(slug);
  // Read the shared catalog store first: it is synchronous and survives the
  // listen page being rebuilt, so the player page opens with the real title and
  // embed instead of flashing "not in the catalog" while a fetch runs.
  try {
    const shared = getSharedCatalogTrack(slug);
    if (shared) { seraphPlayerTrackCache.set(slug, shared); return shared; }
  } catch (_) {}
  try {
    if (seraphEmbeddedController && seraphEmbeddedController.getTrack) {
      const found = seraphEmbeddedController.getTrack(slug);
      if (found) { seraphPlayerTrackCache.set(slug, found); return found; }
    }
  } catch (_) {}
  loadSeraphPlayerTrack(slug);
  return null;
}
let seraphEmbeddedRoot = null;
const state = { hymns: [], publicContent: null, selectedSeraphTrackSlug: "", seraphNowPlaying: null, programmeInteractions: {}, programmeInteractionsAvailable: null, programmeVotesAvailable: null, programmeVotePending: {}, programmeDescriptionsExpanded: {}, programmeSelectedId: null, programmeCategoryFilter: "", serviceSelectedId: null, serviceAimId: null, liveAudioData: emptyLiveAudioData(), savedLiveAudioPrograms: getSavedLiveAudioPrograms(), savingLiveAudioIds: new Set(), liveAudioPlaybackUrl: "", liveAudioOfflinePlayback: false, seraphLibraryQuery: "", seraphPlayerReturnView: "listen", liveAudioOpenToken: 0, liveAudioLoading: false, liveAudioError: "", liveAudioJoinError: null, liveAudioQuery: "", liveAudioCategory: "", liveAudioProgramme: "", selectedLiveAudioProgramId: null, liveAudioStartedAt: null, liveAudioTimer: null, liveAudioPollTimer: null, liveAudioSegmentPollTimer: null, liveAudioSegmentRequest: false, liveAudioSegmentRequestToken: 0, liveAudioRequestToken: 0, liveAudioRequestsInFlight: 0, liveAudioConnectToken: 0, liveAudioListener: null, liveAudioConnecting: false, liveAudioConnectionStatus: "", liveAudioStatusCode: "", liveAudioBroadcastOffline: false, liveAudioHasConnected: false, liveAudioCountRecorded: false, liveAudioEnding: false, liveAudioEndingTimer: null, liveAudioConnectWatchdog: null, liveAudioBurstSub: null, liveAudioBurstProgramId: "", liveAudioListenEventId: "", view: "home", readerReturnView: "home",    libraryBooks: [], libraryLoaded: false, bookDisclaimerVisible: false, bookDisclaimerTimer: null, bookId: null,bookPages: [], bookPagesLoaded: false, bookPageIndex: 0, bookPageSocial: null, bookPageLikedMap: {}, selectedNumber: null, query: "", category: "", searchOpen: false, settings: getSettings(), toastTimer: null };

try { state.query = localStorage.getItem("lightbearer-search") || ""; state.searchOpen = Boolean(state.query); } catch (error) {}

try { state.query = localStorage.getItem("lightbearer-search") || ""; state.searchOpen = Boolean(state.query); } catch (error) {}

const iconPaths = {
  home: '<path d="m3 10 9-7 9 7"/><path d="M5 9v11h14V9M9 20v-6h6v6"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22z"/><path d="M4 5.5v14A2.5 2.5 0 0 1 6.5 17H20M8 7h8M8 10h7"/>',
  heart: '<path d="M20.8 8.8c0 5.3-8.8 11-8.8 11s-8.8-5.7-8.8-11a4.8 4.8 0 0 1 8.8-2.4 4.8 4.8 0 0 1 8.8 2.4Z"/>',
  history: '<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  pin: '<path d="M20 10c0 5.5-8 12-8 12s-8-6.5-8-12a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.8"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1a1.7 1.7 0 1 1-2.4 2.4l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a1.7 1.7 0 1 1-3.4 0v-.2a1.7 1.7 0 0 0-2.9-1.2l-.1.1a1.7 1.7 0 1 1-2.4-2.4l.1-.1a1.7 1.7 0 0 0-1.2-2.9H4a1.7 1.7 0 1 1 0-3.4h.2a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a1.7 1.7 0 1 1 2.4-2.4l.1.1a1.7 1.7 0 0 0 2.9-1.2V2a1.7 1.7 0 1 1 3.4 0v.2a1.7 1.7 0 0 0 2.9 1.2l.1-.1a1.7 1.7 0 1 1 2.4 2.4l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.2a1.7 1.7 0 1 1 0 3.4h-.2a1.7 1.7 0 0 0-1.2 2.9Z"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.2 4.2"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  arrow: '<path d="m15 18-6-6 6-6"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.7 10.7 6.6-4.4M8.7 13.3l6.6 4.4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  sparkle: '<path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3Z"/><path d="m19 15 .9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20.7 14.4A8.8 8.8 0 0 1 9.6 3.3 8.8 8.8 0 1 0 20.7 14.4Z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  radio: '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v10a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5z"/><path d="m7 5 10-3M8 15h8"/><circle cx="8" cy="10" r="1.7"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/><path d="m3 17.5 9 5 9-5"/>',
  forms: '<path d="M7 3h7l4 4v14H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M14 3v5h5"/><path d="M9 12h6M9 16h4"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  play: '<path d="M8 5.4v13.2L19 12z"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>'
};

function icon(name, extraClass) {
  return '<svg class="' + (extraClass || "") + '" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + (iconPaths[name] || "") + '</svg>';
}

function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, function (character) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[character];
  });
}

const ACCENT_PALETTES = {
  blue: { accent: "#1d4ed8", soft: "#dbeafe", deep: "#1e40af" },
  green: { accent: "#15803d", soft: "#dcfce7", deep: "#166534" },
  purple: { accent: "#7c3aed", soft: "#ede9fe", deep: "#5b21b6" },
  rose: { accent: "#be123c", soft: "#ffe4e6", deep: "#9f1239" },
  teal: { accent: "#0f766e", soft: "#ccfbf1", deep: "#115e59" }
};

function applyPreferences() {
  const preference = state.settings.theme;
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = preference === "system" ? (prefersDark ? "dark" : "light") : preference;
  const colors = ACCENT_PALETTES[state.settings.accent] || ACCENT_PALETTES.blue;
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.accent = state.settings.accent;
  document.documentElement.style.setProperty("--accent", colors.accent);
  document.documentElement.style.setProperty("--accent-light", colors.accent);
  document.documentElement.style.setProperty("--accent-dark", colors.deep);
  document.documentElement.style.setProperty("--accent-deep", colors.deep);
  document.documentElement.style.setProperty("--accent-soft", colors.soft);
  document.documentElement.style.setProperty("--purple", colors.accent);
  document.documentElement.style.setProperty("--purple-soft", colors.soft);
  document.documentElement.style.setProperty("--hymn-size", state.settings.fontSize + "px");
  document.documentElement.style.fontSize = (state.settings.fontSize * 16 / 21) + "px";
}

// ------- Now playing bar -----------------------------------------------------
// Shown when a Seraph track is still playing but the member has walked off the
// player page. It does not own the audio: it only points back at the parked
// Seraph document, so opening it again never restarts the track.
let nowPlayingBar = null;

function syncSeraphNowPlaying() {
  if (!nowPlayingBar) {
    nowPlayingBar = document.createElement("div");
    nowPlayingBar.className = "now-playing-bar";
    nowPlayingBar.setAttribute("data-now-playing-bar", "");
    nowPlayingBar.hidden = true;
    document.body.appendChild(nowPlayingBar);
  }
  const track = state.seraphNowPlaying;
  const show = Boolean(track && !state.selectedSeraphTrackSlug);
  nowPlayingBar.hidden = !show;
  document.body.classList.toggle("has-now-playing-bar", show);
  if (!show) return;
  nowPlayingBar.innerHTML = '<span class="now-playing-pulse" aria-hidden="true"></span>' +
    '<span class="now-playing-copy"><span class="now-playing-title">' + escapeHtml(track.title) + '</span><span class="now-playing-sub">Seraph Media \u00b7 still playing</span></span>' +
    '<button class="now-playing-open" type="button" data-action="open-now-playing">Open</button>' +
    '<button class="now-playing-stop" type="button" data-action="stop-now-playing" aria-label="Stop the audio">' + icon("close") + '</button>';
}

function openSeraphNowPlaying() {
  const track = state.seraphNowPlaying;
  if (!track) return;
  state.seraphPlayerReturnView = state.view === "listen" ? "listen" : "audio-library";
  state.view = state.seraphPlayerReturnView;
  seraphPlayerSlug = String(track.slug);
  state.selectedSeraphTrackSlug = String(track.slug);
  render();
  window.scrollTo(0, 0);
}

function stopSeraphNowPlaying() {
  try { stopSeraphFrame(); } catch (_) {}
  state.seraphNowPlaying = null;
  syncSeraphNowPlaying();
  showToast("Playback stopped.");
}

// ------- Hardware back -------------------------------------------------------
// The app used to leave the platform back button to the WebView, which either
// closed Lightbearer or did nothing, because only the hymn reader ever pushed a
// history entry. These routes keep the stack the member actually walked, and
// both the browser's popstate and Capacitor's backButton event unwind it.
const navRoutes = [];
let handlingPopState = false;

function snapshotRoute() {
  return {
    view: state.view,
    seraph: state.selectedSeraphTrackSlug || "",
    live: state.selectedLiveAudioProgramId || null,
    hymn: state.selectedNumber || null,
    book: state.bookId || null,
    bookPage: state.bookPageIndex || 0
  };
}

function routeKey(route) {
  return [route.view, route.seraph, route.live, route.hymn, route.book].join("|");
}

function pushRoute() {
  const route = snapshotRoute();
  const last = navRoutes[navRoutes.length - 1];
  if (last && routeKey(last) === routeKey(route)) return;
  navRoutes.push(route);
  if (navRoutes.length > 40) navRoutes.shift();
}

function restoreRoute(route) {
  if (!route) return;
  state.selectedLiveAudioProgramId = route.live || null;
  state.selectedSeraphTrackSlug = route.seraph || "";
  seraphPlayerSlug = route.seraph || "";
  if (route.view === "reader" && route.hymn) state.selectedNumber = route.hymn;
  if (route.view === "book") {
    state.bookId = route.book || state.bookId;
    state.bookPageIndex = route.bookPage || 0;
  }
  state.view = route.view;
  if (route.view === "reader") state.readerReturnView = "recent";
  render();
  window.scrollTo(0, 0);
}

// Walks back one step. Returns false only when there is nowhere left to go,
// which is the moment the platform back button is allowed to close the app.
function goBackOneStep() {
  if (state.view === "listen" && state.selectedLiveAudioProgramId) {
    leaveLiveAudioProgram();
    return true;
  }
  if (state.selectedSeraphTrackSlug) {
    const backTo = state.seraphPlayerReturnView === "audio-library" ? "audio-library" : "listen";
    state.selectedSeraphTrackSlug = "";
    seraphPlayerSlug = "";
    state.view = backTo;
    render();
    window.scrollTo(0, 0);
    return true;
  }
  if (state.view === "reader") {
    state.view = state.readerReturnView || "recent";
    render();
    window.scrollTo(0, 0);
    return true;
  }
  if (state.view === "book" && (state.bookPageIndex || 0) > 0) {
    state.bookPageIndex = Math.max(0, (state.bookPageIndex || 0) - 1);
    render();
    window.scrollTo(0, 0);
    return true;
  }
  if (navRoutes.length) {
    restoreRoute(navRoutes.pop());
    return true;
  }
  if (state.view !== "home") {
    state.view = "home";
    state.searchOpen = false;
    render();
    window.scrollTo(0, 0);
    return true;
  }
  return false;
}

function handleHardwareBack() {
  let handled = false;
  try { handled = goBackOneStep(); } catch (_) { handled = false; }
  if (handled) {
    // Keep one guard entry so the next back press is ours again instead of
    // dropping the WebView out of the app.
    try { if (window.history && window.history.pushState) window.history.pushState({ lbGuard: true }, "", window.location.href); } catch (_) {}
  }
  return handled;
}

function installHardwareBack() {
  try {
    if (window.history && window.history.replaceState && !window.history.state) {
      window.history.replaceState({ lbRoot: true }, "", window.location.href);
    }
  } catch (_) {}
  window.addEventListener("popstate", function () {
    if (handlingPopState) return;
    handlingPopState = true;
    try { handleHardwareBack(); } finally { handlingPopState = false; }
  });
  // Capacitor's Android back button. Imported lazily so the plain web build
  // never pulls the plugin in; on the web this resolves to a stub and the
  // popstate listener above does the work.
  import("@capacitor/app").then(function (mod) {
    const App = mod && mod.App;
    if (!App || typeof App.addListener !== "function") return;
    App.addListener("backButton", function () {
      if (!handleHardwareBack()) {
        try { App.exitApp(); } catch (_) {}
      }
    });
  }).catch(function () {});
}

function renderHeader() {
  const activeView = state.view === "reader" ? state.readerReturnView : state.view;
  const searchExpanded = state.view === "home" ? state.searchOpen || Boolean(state.query) : false;
  header.innerHTML = '<button class="brand-lockup" type="button" data-action="navigate" data-view="home" aria-label="Go to Home" data-testid="button-brand-home"><img src="./assets/church-logo-placeholder.png" alt="" width="60" height="60"><span><span class="brand-name">C&S Bible Church</span><span class="brand-subtitle">' + CHURCH_MOTTO + '</span></span></button><div class="header-actions"><button class="header-icon-button" type="button" data-action="header-search" aria-label="Search hymns" aria-expanded="' + searchExpanded + '" data-testid="button-header-search">' + icon("search") + '</button></div>';
}

function renderNav() {
  const activeView = state.view === "reader" ? state.readerReturnView : state.view;
  const items = [
    ["home", "Home", "home"],
    ["forms", "Forms", "forms"],
    ["programs", "Programs", "sparkle"],
    ["services", "Services", "calendar"],
    ["library", "Library", "book"],
    ["recent", "Recent", "history"],
    ["settings", "Settings", "settings"],
    ["listen", "Listen", "radio"],
    ["audio-library", "Audio Library", "music"]
  ];
  nav.innerHTML = items.map(function (item) {
    if (item[0] === "forms") return '<a class="nav-item" href="./forms.html" data-testid="nav-forms">' + icon(item[2]) + '<span>Forms</span></a>';
    // "Listen" is the church's own live and recorded audio. "Audio Library"
    // is Seraph Media's catalog only. Two separate pages, two separate icons.
    const view = item[0];
    const selected = activeView === view;
    return '<button class="nav-item" type="button" data-action="navigate" data-view="' + view + '" aria-current="' + (selected ? "page" : "false") + '" data-testid="nav-' + item[0] + '">' + icon(item[2]) + '<span>' + item[1] + '</span></button>';
  }).join("");
}

function renderSearchBar(placeholder) {
  const hint = placeholder || "Search number, title, first line…";
  return '<div class="search-panel"><form class="search-form" role="search" data-search-form><label class="sr-only" for="hymn-search">Search by hymn number, title, keyword, or first line</label>' + icon("search", "search-icon") + '<input id="hymn-search" type="search" inputmode="search" autocomplete="off" value="' + escapeHtml(state.query) + '" placeholder="' + escapeHtml(hint) + '" data-testid="input-hymn-search"><button class="search-submit" type="submit" aria-label="Search hymns" data-testid="button-search-hymns">' + icon("arrowRight") + '</button></form></div>';
}

function renderHomeSearch() {
  if (!state.searchOpen && !state.query) return "";
  return '<div class="home-search-control is-open">' + renderSearchBar() + '<button class="home-search-close" type="button" data-action="close-search" aria-label="Close search" data-testid="button-close-search">' + icon("close") + '</button></div>';
}

function hasEnglishText(hymn) {
  return Array.isArray(hymn.verses_en) && hymn.verses_en.length > 0;
}

function displayHymnNumber(hymn) {
  const label = String(hymn.source_number_label || hymn.source_hymn_number || hymn.hymn_number);
  const match = label.match(/^(\d+)(.*)$/);
  return match ? match[1].padStart(3, "0") + match[2] : label;
}

function currentHymnTitle(hymn) {
  if (state.settings.language === "yoruba" && hymn.title_yoruba) return hymn.title_yoruba;
  return hymn.title_en || hymn.title_yoruba;
}

function titleMarkup(hymn) {
  return hymn.title_en ? '<span lang="en">' + escapeHtml(hymn.title_en) + '</span>' : '<span lang="yo">' + escapeHtml(hymn.title_yoruba) + '</span>';
}

function previewMarkup(hymn) {
  return hymn.first_line_en ? '<span lang="en">' + escapeHtml(hymn.first_line_en) + '</span>' : '<span lang="yo">' + escapeHtml(hymn.first_line_yoruba) + '</span>';
}

function favoriteButton(hymn) {
  const saved = isFavorite(hymn.hymn_number);
  return '<button class="icon-button favorite-toggle ' + (saved ? "is-favorite" : "") + '" type="button" data-action="favorite" data-number="' + hymn.hymn_number + '" aria-label="' + (saved ? "Remove from" : "Add to") + ' favorites: ' + escapeHtml(currentHymnTitle(hymn)) + '" aria-pressed="' + saved + '" data-testid="button-favorite-' + hymn.hymn_number + '">' + icon("heart") + '</button>';
}

function hymnCard(hymn) {
  const number = displayHymnNumber(hymn);
  return '<article class="hymn-card" data-testid="card-hymn-' + hymn.hymn_number + '"><button class="hymn-open" type="button" data-action="open-hymn" data-number="' + hymn.hymn_number + '" aria-label="Open hymn ' + number + ': ' + escapeHtml(currentHymnTitle(hymn)) + '" data-testid="button-open-hymn-' + hymn.hymn_number + '"><span class="hymn-card-top"><span class="hymn-number">' + number + '</span><span class="hymn-details"><h3>' + titleMarkup(hymn) + '</h3><span class="hymn-preview">' + previewMarkup(hymn) + '</span></span></span></button>' + favoriteButton(hymn) + '</article>';
}

function hymnList(hymns, emptyTitle, emptyMessage) {
  if (!hymns.length) {
    return '<section class="empty-state" aria-live="polite"><span class="empty-icon">' + icon("book") + '</span><h2>' + escapeHtml(emptyTitle) + '</h2><p>' + escapeHtml(emptyMessage) + '</p>' + (state.query ? '<button class="button-secondary" type="button" data-action="clear-filters" data-testid="button-clear-filters">Clear search and filters</button>' : '') + '</section>';
  }
  return '<div class="hymn-list" aria-live="polite">' + hymns.map(hymnCard).join("") + '</div>';
}


function pageHeading(title, subtitle) {
  const subtitleMarkup = subtitle ? '<p>' + escapeHtml(subtitle) + '</p>' : "";
  return '<div class="page-heading"><h1>' + escapeHtml(title) + '</h1>' + subtitleMarkup + '</div>';
}

function compareByPrintedNumber(a, b) {
  const pa = Number(a.source_hymn_number || a.hymn_number), pb = Number(b.source_hymn_number || b.hymn_number);
  return pa - pb || Number(a.hymn_number) - Number(b.hymn_number);
}

function languageLabel(language) {
  return { english: "English", yoruba: "Yorùbá" }[language] || "English";
}

function languageToggle() {
  return '<div class="language-toggle" role="tablist" aria-label="Hymn language">' + [{ value: "all", label: "All" }, { value: "english", label: "English" }, { value: "yoruba", label: "Yorùbá" }].map(function (item) {
    return '<button type="button" role="tab" data-action="language" data-language="' + item.value + '" aria-selected="' + (state.settings.language === item.value) + '" aria-pressed="' + (state.settings.language === item.value) + '" data-testid="button-language-' + item.value + '">' + item.label + '</button>';
  }).join("") + '</div>';
}

function inActiveLanguage(hymn) {
  if (state.settings.language === "all") return true;
  if (state.settings.language === "yoruba") return (hymn.verses_yoruba || []).length > 0;
  return (hymn.verses_en || []).length > 0;
}

function renderHome() {
  const activeHymns = state.hymns.filter(inActiveLanguage);
  const matchingHymns = state.query ? rankHymnResults(activeHymns, state.query) : activeHymns.slice().sort(compareByPrintedNumber);
  const visibleHymns = matchingHymns;
  const emptyWord = state.settings.language === "yoruba" ? "Yorùbá hymns" : "hymns";
  let collection;
  if (!visibleHymns.length) {
    collection = '<section class="empty-state home-empty" aria-live="polite"><h2>No matching ' + emptyWord + '</h2><p>Try another number, title, word, or first line.</p><button class="button-secondary" type="button" data-action="clear-home-search" data-testid="button-clear-home-search">Clear search</button></section>';
  } else {
    collection = '<div class="home-hymn-list" aria-live="polite">' + visibleHymns.map(homeHymn).join("") + '</div>';
  }

  // The hymn page keeps its own dark "hymnal" layout: hero, then language chips
  // and the always-visible search, then the numbered hymn cards. Everything is
  // scoped by body.hymn-home-mode so the other views keep the light design.
  const hero = '<header class="hymnal-hero hymn-page-hero"><p class="eyebrow">The hymnal</p><div class="hymn-hero-row"><h1 class="hymn-hero-title"><span class="hymn-hero-title-gold">All</span> hymns</h1><span class="collection-count">' + visibleHymns.length + (visibleHymns.length === 1 ? " hymn" : " hymns") + '</span></div>' + (state.query ? '<p class="hymn-hero-note">Results for “' + escapeHtml(state.query) + '”</p>' : '') + '</header>';
  const sidebar = '<aside class="hymn-sidebar" aria-label="Find a hymn"><div class="sidebar-card"><p class="sidebar-label">Explore the collection</p><div class="home-language">' + languageToggle() + '</div>' + renderSearchBar("Search hymns") + '</div></aside>';
  const reading = '<section class="reading-card" aria-label="Hymn collection">' + collection + '</section>';
  return '<section class="page home-page hymn-page">' + hero + '<div class="home-library-layout">' + sidebar + reading + '</div><button class="hymn-fab" type="button" data-action="navigate" data-view="listen" aria-label="Open Listen" data-testid="button-hymn-listen">' + icon("music") + '</button></section>';
}

function renderHymnLibrary() {
  const results = searchHymns(state.hymns.filter(inActiveLanguage), state.query, "").slice().sort(compareByPrintedNumber);
  const caption = state.query ? "Search results" : "All hymns";
  const emptyTitle = "No matching hymns";
  const emptyMessage = state.query ? "Try another number, title, word, or first line." : "No hymns are available.";
  return '<section class="page">' + pageHeading("Hymn library", "Browse by number, title, keyword, or first line.") + renderSearchBar() + '<div class="results-meta"><span>' + escapeHtml(caption) + '</span><span>' + results.length + (results.length === 1 ? " hymn" : " hymns") + '</span></div>' + hymnList(results, emptyTitle, emptyMessage) + '</section>';
}

function renderFavorites() {
  const ids = new Set(getFavorites());
  const saved = state.hymns.filter(function (hymn) {
    return ids.has(String(hymn.hymn_number));
  });
  const emptyTitle = "No favorites yet";
  const emptyMessage = "Hymns you save appear here.";
  return '<section class="page">' + pageHeading("Favorites", "Your saved hymns stay on this device.") + hymnList(saved, emptyTitle, emptyMessage) + '</section>';
}

function poemSection(label, lyrics, chorus, languageCode, hasMeterPreface, hymnalNote, hymn) {
  // Uploaded collections are imported even when their legacy source number is NULL.
  const source = String(hymn && hymn.source_hymnal || "").trim();
  const imported = Boolean(hymn &&
    ((languageCode === "yo" && source === "Uploaded Yorùbá Hymn Collection") ||
      (languageCode === "en" && source === "Uploaded Hymn Collection")));
  const isYoruba = languageCode === "yo";
  const readingParts = getReadingParts(lyrics, chorus, {
    imported: imported,
    language: isYoruba ? "yoruba" : "english",
    extractEmbeddedEgbe: isYoruba
  });
  if (hymnalNote) readingParts.unshift({ type: "note", text: hymnalNote });
  const partsMarkup = readingParts.map(function (part) {
    if (part.type === "heading" || part.type === "note") {
      return '<div class="verse-block hymnal-note" role="note"><span class="verse-label">Hymnal note</span><p class="verse-text" lang="' + languageCode + '">' + escapeHtml(part.text).replace(/\r?\n/g, "<br>") + '</p></div>';
    }
    if (part.type === "chorus") {
      const chorusLabel = languageCode === "yo" ? "Egbe" : "Chorus";
      return '<div class="chorus-block"><span class="verse-label">' + chorusLabel + '</span><p class="verse-text" lang="' + languageCode + '">' + escapeHtml(part.text).replace(/\r?\n/g, "<br>") + '</p></div>';
    }
    return '<div class="verse-block">' + (part.label ? '<span class="verse-label">' + part.label + '</span>' : '') + '<p class="verse-text" lang="' + languageCode + '">' + escapeHtml(part.text).replace(/\r?\n/g, "<br>") + '</p></div>';
  }).join("");
  return '<section class="language-reading" lang="' + languageCode + '"><h2>' + label + '</h2>' + partsMarkup + '</section>';
}


// ---- Library (books) ----
function renderLibraryPage() {
  const books = state.libraryBooks || [];
  if (!state.libraryLoaded) {
    fetchLibraryBooks().then(function (rows) { state.libraryBooks = rows || []; state.libraryLoaded = true; render(); }).catch(function () { state.libraryBooks = []; state.libraryLoaded = true; render(); });
    return '<section class="page library-page">' + pageHeading("Church Library", "Church books and reading resources.") + '<p class="results-meta">Loading books…</p></section>';
  }
  const selected = books.filter(function (book) { return book.is_public !== true; });
  const categories = Array.from(new Set(selected.map(function (book) { return book.category || "Christian Living"; }))).sort();
  const category = state.libraryCategory || "All categories";
  const filtered = selected.filter(function (book) { return category === "All categories" || (book.category || "Christian Living") === category; });
  const grid = filtered.length ? filtered.map(function (book) {
    const cover = book.front_cover_url || book.cover_url || "";
    return '<article class="library-book-card"><button class="library-book-open" type="button" data-action="open-book" data-book="' + escapeHtml(book.id) + '">' +
      (cover ? '<img src="' + escapeHtml(cover) + '" alt="" loading="lazy">' : '<span class="library-book-placeholder">' + escapeHtml(String(book.title || "Book").slice(0, 1)) + '</span>') +
      '<strong>' + escapeHtml(book.title || "Untitled") + '</strong></button><span class="library-book-author">' + escapeHtml(book.author || book.source_name || "") + '</span></article>';
  }).join("") : '<p class="results-meta">No church books yet.</p>';
  const chips = '<div class="library-category-filter"><button data-action="library-category" data-category="All categories" class="' + (category === "All categories" ? "selected" : "") + '">All</button>' + categories.map(function (item) { return '<button data-action="library-category" data-category="' + escapeHtml(item) + '" class="' + (category === item ? "selected" : "") + '">' + escapeHtml(item) + '</button>'; }).join("") + '</div>';
  return '<section class="page library-page">' + pageHeading("Church Library", "Church books and reading resources.") + chips + '<div class="library-grid">' + grid + '</div></section>';
}


function renderBookReaderPage() {
  const book = (state.libraryBooks || []).find(function (item) { return String(item.id) === String(state.bookId); });
  if (!book) return '<section class="page book-page">' + pageHeading("Library", "") + '<p class="results-meta">Book not found. <button class="link-button" type="button" data-action="navigate" data-view="library">Back to Library</button></p></section>';
  const cover = book.front_cover_url || book.cover_url || "";
  if (cover && !state.bookCoverShown) { state.bookCoverShown = true; }
  const pages = state.bookPages || [];
  if (!state.bookPagesLoaded) {
    fetchBookPages(book.id).then(function (rows) { state.bookPages = rows || []; state.bookPagesLoaded = true; render(); });
    return '<section class="page book-page">' + pageHeading(book.title, book.author || "") + '<p class="results-meta">Loading pages…</p></section>';
  }
  if (!pages.length) return '<section class="page book-page">' + pageHeading(book.title, book.author || "") + '<p class="results-meta">This book has no pages yet.</p></section>';
  const index = Math.min(Math.max(state.bookPageIndex || 0, 0), pages.length - 1);
  const page = pages[index];
  const social = state.bookPageSocial;
  const colored = page.is_colored && /<(img|div|svg|figure)/i.test(page.content || "");
  const bodyHtml = colored ? (page.content || "") : '<p class="book-page-text">' + escapeHtml(page.content || "").replace(/\n/g, "<br>") + '</p>';
  const liked = social && social.liked;
  const notice = book.is_public && state.bookDisclaimerVisible
    ? '<div class="public-book-notice" role="status">This book is not from C&amp;S Bible Church. It was taken from ' + escapeHtml(book.source_name || "the listed source") + '.</div>'
    : "";
  return '<section class="page book-reader-page">' + notice +
    '<header class="book-reader-heading"><button class="icon-button" type="button" data-action="book-back" aria-label="Back to Library">' + icon("arrow") + '</button>' +
    (cover ? '<img class="book-reader-cover" src="' + escapeHtml(cover) + '" alt="Cover of ' + escapeHtml(book.title) + '">' : '') +
    '<div><strong>' + escapeHtml(book.title) + '</strong><span>' + escapeHtml(book.author || "") + '</span></div></header>' +
    '<article class="book-sheet" data-testid="book-page-' + index + '">' +
    '<header class="book-sheet-head"><span class="book-page-title">' + escapeHtml(page.page_title || ("Page " + (index + 1))) + '</span><span class="book-page-number">' + escapeHtml(String(page.page_number || index + 1).padStart(2, "0")) + '</span></header>' +
    '<div class="book-sheet-body">' + bodyHtml + '</div>' +
    '<footer class="book-sheet-foot"><button class="book-turn" type="button" data-action="book-prev"' + (index === 0 ? " disabled" : "") + '>‹ Back</button>' +
    '<span class="book-footer-label">' + escapeHtml(book.title) + ' · ' + (index + 1) + ' of ' + pages.length + '</span>' +
    '<button class="book-turn" type="button" data-action="book-next"' + (index >= pages.length - 1 ? " disabled" : "") + '>Next ›</button></footer>' +
    '</article>' +
    '<div class="book-social"><button class="book-like' + (liked ? " liked" : "") + '" type="button" data-action="book-like" data-testid="book-like">' + (liked ? "👍" : "👍") + ' <span>' + (social ? social.likeCount : 0) + '</span></button>' +
    '<form class="book-comment-form" data-testid="book-comment-form"><input name="comment" type="text" placeholder="Comment on this page…" required><button type="submit">Post</button></form>' +
    '<ul class="book-comments">' + ((social && social.comments) || []).map(function (c) { return '<li><strong>' + escapeHtml(c.author_name || "Reader") + '</strong> ' + escapeHtml(c.comment || "") + '</li>'; }).join("") + '</ul></div>' +
    '</section>';
}

async function loadBookPageSocial() {
  const book = (state.libraryBooks || []).find(function (item) { return String(item.id) === String(state.bookId); });
  const pages = state.bookPages || [];
  const index = Math.min(Math.max(state.bookPageIndex || 0, 0), pages.length - 1);
  if (!book || !pages.length) { state.bookPageSocial = { likeCount: 0, comments: [], liked: false }; return; }
  const page = pages[index];
  const social = await fetchPageSocial(book.id, page.page_number || index + 1);
  social.liked = Boolean(state.bookPageLikedMap && state.bookPageLikedMap[String(book.id) + ":" + (page.page_number || index + 1)]);
  state.bookPageSocial = social;
  render();
}


function openBook(bookId) {
  state.bookId = String(bookId);
  state.bookPages = null;
  state.bookPagesLoaded = false;
  state.bookPageIndex = 0;
  state.bookPageSocial = null;
  state.bookCoverShown = false;
  state.bookDisclaimerVisible = Boolean((state.libraryBooks || []).find(function (book) { return String(book.id) === String(bookId); })?.is_public);
  if (state.bookDisclaimerTimer) window.clearTimeout(state.bookDisclaimerTimer);
  state.bookDisclaimerTimer = state.bookDisclaimerVisible ? window.setTimeout(function () { state.bookDisclaimerVisible = false; if (state.view === "book") render(); }, 1800) : null;
  state.view = "book";
  state.libraryLoaded = true;
  render();
}

function turnBookPage(direction) {
  const pages = state.bookPages || [];
  if (!pages.length) return;
  const next = Math.min(Math.max((state.bookPageIndex || 0) + direction, 0), pages.length - 1);
  if (next === state.bookPageIndex) return;
  state.bookPageIndex = next;
  state.bookPageSocial = null;
  const sheet = document.querySelector(".book-sheet");
  if (sheet) { sheet.classList.add(direction > 0 ? "turning-next" : "turning-prev"); }
  window.setTimeout(function () { render(); loadBookPageSocial(); window.scrollTo({ top: 0, behavior: "smooth" }); }, 180);
}

async function likeCurrentBookPage() {
  const book = (state.libraryBooks || []).find(function (item) { return String(item.id) === String(state.bookId); });
  const pages = state.bookPages || [];
  if (!book || !pages.length) return;
  const index = Math.min(Math.max(state.bookPageIndex || 0, 0), pages.length - 1);
  const page = pages[index];
  const key = String(book.id) + ":" + (page.page_number || index + 1);
  state.bookPageLikedMap = state.bookPageLikedMap || {};
  if (state.bookPageLikedMap[key]) return;
  state.bookPageLikedMap[key] = true;
  try { await likeBookPage(book.id, page.page_number || index + 1); } catch (error) { state.bookPageLikedMap[key] = false; return; }
  loadBookPageSocial();
}

document.addEventListener("submit", function (event) {
  const form = event.target.closest(".book-comment-form");
  if (!form) return;
  event.preventDefault();
  const input = form.querySelector("input[name=comment]");
  const value = String(input && input.value || "").trim();
  if (!value) return;
  const book = (state.libraryBooks || []).find(function (item) { return String(item.id) === String(state.bookId); });
  const pages = state.bookPages || [];
  if (!book || !pages.length) return;
  const index = Math.min(Math.max(state.bookPageIndex || 0, 0), pages.length - 1);
  const page = pages[index];
  commentOnBookPage(book.id, page.page_number || index + 1, value, readLocal("cns-form-email", "") || "Reader").then(function () {
    input.value = "";
    loadBookPageSocial();
  }).catch(function () {});
});

function renderRecentlyViewed() {
  const viewed = getRecentNumbers().map(function (number) {
    return state.hymns.find(function (hymn) { return hymn.hymn_number === number; });
  }).filter(function (hymn) {
    return Boolean(hymn);
  });
  return '<section class="page">' + pageHeading("Recently viewed", "Your hymn history on this device, newest first.") + hymnList(viewed, "No recently viewed hymns", "Open a hymn and it will appear here for quick access.") + '</section>';
}

function publicDate(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(String(value).slice(0, 10))) return "";
  const date = new Date(String(value).slice(0, 10) + "T00:00:00");
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(date);
}

// Short human date like "12 Dec 2026", built from the YYYY-MM-DD value the admin saved.
function programmeShortDate(value) {
  const text = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const year = text.slice(0, 4);
  const monthIndex = Number(text.slice(5, 7)) - 1;
  const day = Number(text.slice(8, 10));
  if (monthIndex < 0 || monthIndex > 11) return "";
  return day + " " + monthNames[monthIndex] + " " + year;
}

function publicStatus(startValue, endValue) {
  const start = String(startValue || "").slice(0, 10);
  const end = String(endValue || startValue || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return "";
  const now = new Date();
  const today = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0")
  ].join("-");
  if (end < today) return "Past";
  if (start > today) return "Upcoming";
  return "Current";
}

function publicStatusBadge(status) {
  if (!status) return "";
  return '<span class="public-content-status status-' + status.toLowerCase() + '">' + escapeHtml(status) + '</span>';
}

function publicPostedDate(value) {
  const timestamp = String(value || "");
  if (!timestamp) return "";
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}

function renderProgrammeInteractions(program) {
  const programId = program && program.id;
  const safeProgramId = escapeHtml(programId);
  const interaction = state.programmeInteractions[programId] || { voteYesCount: 0, voteNoCount: 0, myVote: null };
  const votesAvailable = state.programmeVotesAvailable === true;
  const question = repairMojibake(String(program && program.response_question || "Will you be available for this programme?")).trim();
  const yesLabel = repairMojibake(String(program && program.yes_label || "Yes, I’ll be there")).trim();
  const noLabel = repairMojibake(String(program && program.no_label || "Not this time")).trim();
  const votePending = Boolean(state.programmeVotePending[programId]);
  const disabled = !votesAvailable || votePending;
  const yesCount = votesAvailable ? escapeHtml(Math.max(0, Number(interaction.voteYesCount) || 0)) : "—";
  const noCount = votesAvailable ? escapeHtml(Math.max(0, Number(interaction.voteNoCount) || 0)) : "—";
  const voteStatus = votesAvailable
    ? (interaction.myVote ? "Your response is saved. You can change it any time." : "Choose one response. Votes are anonymous.")
    : (state.programmeInteractionsAvailable === null ? "Loading voting…" : "Voting is temporarily unavailable.");
  return '<section class="programme-interactions" aria-label="Programme voting"><div class="programme-voting"><h3>' + escapeHtml(question) + '</h3><div class="programme-vote-options">' +
    '<button class="programme-vote-button" type="button" data-action="cast-programme-vote" data-choice="yes" data-program-id="' + safeProgramId + '" aria-pressed="' + (interaction.myVote === "yes") + '"' + (disabled ? " disabled" : "") + '><span>' + escapeHtml(yesLabel) + '</span><strong>' + yesCount + '</strong></button>' +
    '<button class="programme-vote-button" type="button" data-action="cast-programme-vote" data-choice="no" data-program-id="' + safeProgramId + '" aria-pressed="' + (interaction.myVote === "no") + '"' + (disabled ? " disabled" : "") + '><span>' + escapeHtml(noLabel) + '</span><strong>' + noCount + '</strong></button>' +
    '</div><p class="programme-vote-status" aria-live="polite">' + escapeHtml(voteStatus) + '</p></div></section>';
}

function programmeCategory(program) {
  return repairMojibake(String(program && program.category || "")).trim();
}

function programmeStatusChip(status) {
  if (!status) return "";
  const tone = status === "Current" ? "is-live" : status === "Past" ? "is-past" : "is-gold";
  return '<span class="programme-chip ' + tone + '">' + escapeHtml(status) + '</span>';
}

// "12 Dec 2026", or "12 to 14 Dec 2026" when the run stays inside one month.
function programmeDateRange(startValue, endValue) {
  const start = String(startValue || "").slice(0, 10);
  const end = String(endValue || "").slice(0, 10);
  const startLabel = programmeShortDate(start);
  const endLabel = programmeShortDate(end);
  if (!startLabel) return "";
  if (!endLabel || end === start) return startLabel;
  if (start.slice(0, 7) === end.slice(0, 7)) return Number(start.slice(8, 10)) + " to " + endLabel;
  return startLabel + " to " + endLabel;
}

// Full date for the detail facts: "Saturday, 12 December 2026".
function programmeLongDate(value) {
  const text = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const date = new Date(text + "T00:00:00");
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(date);
}

// Approved design: the whole card is one straight line of title + an open chevron,
// the flyer sits under it, and nothing else (no per-card church banner, no eyebrow,
// no count pill). The same single church header stays on top of both pages.
function renderProgrammeCard(program, detail) {
  const title = escapeHtml(repairMojibake(program.title || "Untitled programme"));
  const programId = escapeHtml(program.id);
  const category = programmeCategory(program);
  const startValue = String(program.start_date || "").slice(0, 10);
  const endValue = String(program.end_date || "").slice(0, 10);
  const status = publicStatus(program.start_date, program.end_date);
  const range = programmeDateRange(startValue, endValue);
  const flyerSource = typeof program.flyer_data_url === "string"
    && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(program.flyer_data_url)
    && program.flyer_data_url.length <= 1900000
    ? program.flyer_data_url
    : "";
  const flyer = flyerSource
    ? '<img class="public-program-post-flyer" src="' + escapeHtml(flyerSource) + '" alt="Flyer for ' + title + '" loading="lazy">'
    : "";
  const venue = repairMojibake(String(program.venue || "")).trim();
  const minister = repairMojibake(String(program.minister || "")).trim();
  const description = repairMojibake(String(program.description || "")).trim();
  const statusChip = programmeStatusChip(status);
  const categoryMarkup = category
    ? '<button class="programme-chip is-category public-program-post-category" type="button" data-action="filter-programme-category" data-category="' + escapeHtml(category) + '">' + escapeHtml(category) + '</button>'
    : "";
  const dateChip = range
    ? '<span class="programme-chip"><time datetime="' + escapeHtml(startValue) + '">' + escapeHtml(range) + '</time></span>'
    : "";

  if (!detail) {
    const metaDate = range
      ? '<span class="programme-meta-date">' + icon("calendar") + '<time datetime="' + escapeHtml(startValue) + '">' + escapeHtml(range) + '</time></span>'
      : "";
    return '<article class="public-program-post programme-card">' +
      '<div class="programme-card-main">' +
        '<div class="programme-meta-row">' + statusChip + categoryMarkup + metaDate + '</div>' +
        '<button class="programme-open-row" type="button" data-action="open-programme" data-program-id="' + programId + '" aria-label="Open programme: ' + title + '">' +
          '<h2><span class="programme-title-line programme-title-text" title="' + title + '">' + title + '</span></h2>' +
          '<span class="programme-open-cta"><span>Open</span>' + icon("chevron") + '</span>' +
        '</button>' +
        (flyer ? '<div class="programme-card-media">' + flyer + '</div>' : "") +
      '</div>' +
    '</article>';
  }

  // Detail page: one hero (the flyer, or a decorated banner when there is none),
  // then the full-width facts, the description and the existing attendance vote.
  const endLongDate = programmeLongDate(endValue);
  const heroMarkup = '<div class="programme-hero' + (flyer ? "" : " is-plain") + '">' +
    (flyer ? '<img class="programme-hero-photo" src="' + escapeHtml(flyerSource) + '" alt="">' : "") +
    '<div class="programme-hero-scrim"></div>' +
    '<h1 class="programme-hero-title public-program-post-title" id="programme-title">' + title + '</h1>' +
    '<div class="programme-hero-chips">' + statusChip + categoryMarkup + dateChip + '</div>' +
  '</div>';
  const factRow = function (iconName, label, value, note) {
    const empty = !value;
    return '<div class="public-program-detail-row"><dt class="public-program-detail-title">' + icon(iconName) + '<span>' + escapeHtml(label) + '</span></dt>' +
      '<dd class="public-program-detail-value' + (empty ? " is-empty" : "") + '">' + escapeHtml(empty ? "Not listed yet" : value) +
      (!empty && note ? '<small>' + escapeHtml(note) + '</small>' : "") + '</dd></div>';
  };
  const dateNote = endLongDate && endValue !== startValue ? "Ends " + endLongDate : "";
  const facts = '<dl class="public-program-details programme-facts">' +
    factRow("calendar", "Date", programmeLongDate(startValue), dateNote) +
    factRow("pin", "Venue", venue, "") +
    factRow("mic", "Ministers", minister, "") +
  '</dl>';
  const descriptionMarkup = '<p class="programme-section-label">About this programme</p>' +
    '<p class="programme-desc public-program-post-description' + (description ? "" : " is-empty") + '">' +
      escapeHtml(description || "No description has been added for this programme yet.") +
    '</p>';
  return '<article class="public-program-post public-program-post-detail programme-detail" aria-labelledby="programme-title">' + heroMarkup +
    '<div class="programme-detail-body">' + facts + descriptionMarkup + renderProgrammeInteractions(program) + '</div></article>';
}

// The approved card keeps every title on one line: shrink the type until it fits.
function fitProgrammeTitles(root) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll(".programme-title-line").forEach(function (line) {
    line.style.fontSize = "";
    if (!line.clientWidth) return;
    let size = parseFloat(window.getComputedStyle(line).fontSize) || 17;
    const floor = 12;
    let guard = 0;
    while (line.scrollWidth > line.clientWidth && size > floor && guard < 30) {
      size -= 0.5;
      line.style.fontSize = size + "px";
      guard += 1;
    }
  });
}

let programmeTitleFitBound = false;

function scheduleProgrammeTitleFit() {
  if (!programmeTitleFitBound) {
    programmeTitleFitBound = true;
    window.addEventListener("resize", function () {
      if (state.view === "programs") scheduleProgrammeTitleFit();
    });
  }
  const run = function () { try { fitProgrammeTitles(main); } catch (_) {} };
  if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(run);
  else run();
}

// Approved design order: still to come first (soonest first), then what is running
// now, and finished programmes last (most recent first).
function sortPublicProgrammes(programs) {
  const today = new Date().toISOString().slice(0, 10);
  return programs.map(function (program, index) {
    const start = String(program.start_date || "").slice(0, 10);
    const end = String(program.end_date || start).slice(0, 10);
    const bucket = end && end < today ? 2 : start && start > today ? 0 : 1;
    return { program: program, index: index, bucket: bucket, key: bucket === 2 ? end : start };
  }).sort(function (a, b) {
    if (a.bucket !== b.bucket) return a.bucket - b.bucket;
    if (a.key !== b.key) return a.bucket === 2 ? (a.key < b.key ? 1 : -1) : (a.key < b.key ? -1 : 1);
    return a.index - b.index;
  }).map(function (entry) { return entry.program; });
}

function renderPublicPrograms(allPrograms, available) {
  const category = state.programmeCategoryFilter;
  const programs = sortPublicProgrammes(category ? allPrograms.filter(function (program) { return programmeCategory(program) === category; }) : allPrograms);
  if (!programs.length && category) return '<div class="public-content-empty">No programmes in this category yet.</div>';
  if (!programs.length) {
    const message = available ? "No programmes have been posted yet." : "Programme announcements are unavailable right now. Please try again later.";
    return '<div class="public-content-empty">' + escapeHtml(message) + '</div>';
  }
  // Public rows are the snake_case Supabase records, so the card renderer (which reads
  // start_date/end_date/venue/minister) is the only correct markup for this list.
  return '<div class="public-program-list">' + programs.map(function (program) {
    return renderProgrammeCard(program, false);
  }).join("") + '</div>';
}

function renderPublicProgramsPage() {
  const content = state.publicContent || { programs: [], servicePlans: [], programsAvailable: false, servicePlansAvailable: false };
  const programs = Array.isArray(content.programs) ? content.programs : [];
  // Approved design: one header for the whole page (the app's church header). The list page
  // goes straight from it to "Upcoming Programmes" and the full-width cards, and the detail
  // page keeps that same header with a plain back control instead of a second header.
  if (state.programmeSelectedId) {
    const selected = programs.find(function (program) { return String(program.id) === String(state.programmeSelectedId); });
    if (selected) {
      return '<section class="page public-programs-page public-programs-detail-page">' +
        '<div class="programme-back-row"><button class="reader-back public-program-back programme-back" type="button" data-action="close-programme">' + icon("arrow") + 'Upcoming Programmes</button></div>' +
        '<section class="public-content-section" aria-label="Programme post">' + renderProgrammeCard(selected, true) + '</section></section>';
    }
    state.programmeSelectedId = null;
  }
  const category = state.programmeCategoryFilter;
  const filterMarkup = category
    ? '<div class="public-program-filter"><span>Showing <strong>' + escapeHtml(category) + '</strong> programmes</span><button class="text-link" type="button" data-action="clear-programme-category">Show all</button></div>'
    : "";
  const listMarkup = renderPublicPrograms(content.programs, content.programsAvailable);
  return '<section class="page public-programs-page">' +
    '<div class="programme-page-head"><h1>Upcoming <em>Programmes</em></h1></div>' +
    '<section class="public-content-section" aria-label="Programme announcements">' + filterMarkup + listMarkup + '</section></section>';
}

function openServiceAim(planId, hymnId) {
  state.serviceSelectedId = String(planId);
  state.serviceAimId = String(hymnId);
  render();
  window.scrollTo(0, 0);
}

function openServicePlan(planId) {
  state.serviceSelectedId = String(planId);
  state.serviceAimId = null;
  render();
  window.scrollTo(0, 0);
}

function closeServicePlan() {
  state.serviceSelectedId = null;
  state.serviceAimId = null;
  render();
  window.scrollTo(0, 0);
}

function closeServiceAim() {
  state.serviceSelectedId = null;
  state.serviceAimId = null;
  render();
  window.scrollTo(0, 0);
}

function openProgrammePost(programId) {
  state.programmeSelectedId = String(programId);
  render();
  window.scrollTo(0, 0);
}

function closeProgrammePost() {
  state.programmeSelectedId = null;
  render();
  window.scrollTo(0, 0);
}

function showProgrammeCategory(category) {
  state.programmeSelectedId = null;
  state.programmeCategoryFilter = String(category || "");
  render();
  window.scrollTo(0, 0);
}

async function refreshProgrammeInteractions() {
  const programs = state.publicContent && Array.isArray(state.publicContent.programs)
    ? state.publicContent.programs
    : [];
  const result = await getProgrammeInteractions(programs);
  state.programmeInteractions = result.byProgram;
  state.programmeInteractionsAvailable = result.available;
  state.programmeVotesAvailable = result.votesAvailable;
  if (state.view === "programs") render();
}

async function castPublicProgrammeVote(programId, choice) {
  if (state.programmeVotePending[programId]) return;
  state.programmeVotePending[programId] = true;
  if (state.view === "programs") render();
  try {
    const result = await castProgrammeVote(programId, choice);
    const current = state.programmeInteractions[programId] || {};
    state.programmeInteractions[programId] = Object.assign({}, current, {
      myVote: result.myVote,
      voteYesCount: result.voteYesCount,
      voteNoCount: result.voteNoCount
    });
  } catch (error) {
    showToast(error && error.message ? error.message : "Your response could not be saved. Please try again.");
  } finally {
    delete state.programmeVotePending[programId];
    if (state.view === "programs") render();
  }
}

function servicePlanHymns(plan) {
  const ids = Array.isArray(plan && plan.hymn_ids) ? plan.hymn_ids : [];
  return ids.map(function (id) {
    return state.hymns.find(function (hymn) { return hymn.id && String(hymn.id) === String(id); });
  }).filter(Boolean);
}

function servicePlanDateText(plan) {
  const dateValue = String(plan.date || "").slice(0, 10);
  return servicePlanDayLabel(dateValue) || publicDate(dateValue) || "";
}

function renderServiceCard(plan) {
  const dateValue = String(plan.date || "").slice(0, 10);
  const planId = escapeHtml(plan.id);
  const name = escapeHtml(repairMojibake(String(plan.title || "Untitled service")));
  const serviceTitle = escapeHtml(repairMojibake(String(plan.service_title || "")));
  const theme = escapeHtml(repairMojibake(String(plan.theme || "")));
  return '<button type="button" class="public-service-card" data-action="open-service-plan" data-plan-id="' + planId + '"><span class="public-service-day-tag">' + escapeHtml(servicePlanDateText(plan)) + '</span><strong>' + name + '</strong>' +
    (serviceTitle ? '<span>' + serviceTitle + '</span>' : '') +
    '<time datetime="' + escapeHtml(dateValue) + '">' + escapeHtml(publicDate(dateValue)) + '</time>' +
    (theme ? '<span class="public-service-theme">' + theme + '</span>' : '') + '</button>';
}

function renderPublicServicePlans(plans, available) {
  if (!plans.length) {
    const message = available ? "No service plans have been posted yet." : "Service plans are unavailable right now. Please try again later.";
    return '<div class="public-content-empty">' + escapeHtml(message) + '</div>';
  }
  return '<div class="public-service-list">' + plans.map(renderServiceCard).join("") + '</div>';
}

function renderServicePlanDetail(plan) {
  const title = escapeHtml(repairMojibake(String(plan.title || "Untitled service")));
  const aims = servicePlanHymns(plan);
  const hymnMarkup = aims.length
    ? '<ol class="public-service-hymns" aria-label="Hymns for ' + title + '">' + aims.map(function (hymn) {
      return '<li><button type="button" class="public-service-hymn" data-action="open-service-aim" data-plan-id="' + escapeHtml(plan.id) + '" data-hymn-id="' + escapeHtml(hymn.id) + '"><span>' + escapeHtml(displayHymnNumber(hymn)) + '</span>' + escapeHtml(currentHymnTitle(hymn)) + '</button></li>';
    }).join("") + '</ol>'
    : '<p class="public-content-unavailable">No hymns have been added for this service yet.</p>';
  return '<section class="page public-service-detail"><button class="reader-back public-program-back" type="button" data-action="close-service-plan">← Back to services</button><article class="public-service-detail-card">' +
    '<p class="public-service-day-tag">' + escapeHtml(servicePlanDateText(plan)) + '</p><h1>' + title + '</h1>' +
    (plan.service_title ? '<p class="public-service-title">' + escapeHtml(repairMojibake(plan.service_title)) + '</p>' : '') +
    '<p class="public-service-date">' + escapeHtml(publicDate(plan.date)) + '</p>' +
    (plan.theme ? '<p class="public-service-theme">Theme: ' + escapeHtml(repairMojibake(plan.theme)) + '</p>' : '') +
    '<h2>Hymns</h2>' + hymnMarkup + '</article></section>';
}


function renderPublicServicePlansPage() {
  const content = state.publicContent || { programs: [], servicePlans: [], programsAvailable: false, servicePlansAvailable: false };
  if (state.serviceSelectedId) {
    const plan = content.servicePlans.find(function (item) { return String(item.id) === String(state.serviceSelectedId); });
    if (plan && state.serviceAimId) {
      const hymn = servicePlanHymns(plan).find(function (item) { return String(item.id) === String(state.serviceAimId); });
      if (hymn) { state.selectedNumber = Number(hymn.hymn_number); state.readerReturnView = "services"; state.view = "reader"; return renderReader(); }
    }
    if (plan) return renderServicePlanDetail(plan);
    state.serviceSelectedId = null;
    state.serviceAimId = null;
  }
  return '<section class="page public-service-plans-page">' + pageHeading("Service Planner", "Choose a service to see its details and hymns.") +
    '<section class="public-content-section" aria-label="Service plans">' + renderPublicServicePlans(content.servicePlans, content.servicePlansAvailable) + '</section></section>';
}

function homeHymn(hymn) {
  const number = displayHymnNumber(hymn);
  const title = currentHymnTitle(hymn);
  return '<article class="home-hymn" data-testid="home-hymn-' + hymn.hymn_number + '"><header class="home-hymn-heading"><button class="home-hymn-open" type="button" data-action="open-hymn" data-number="' + hymn.hymn_number + '" aria-label="Open hymn ' + number + ': ' + escapeHtml(title) + '"><span class="hymn-number">' + number + '</span><span class="home-hymn-title">' + escapeHtml(title) + '</span><span class="home-hymn-actions" aria-hidden="true"><span class="home-hymn-play">' + icon("play") + '</span><span class="home-hymn-chevron">' + icon("chevron") + '</span></span></button></header></article>';
}

function hymnAdjacent(number, direction) {
  const list = state.hymns.filter(inActiveLanguage).slice().sort(compareByPrintedNumber);
  const index = list.findIndex(function (item) { return Number(item.hymn_number) === Number(number); });
  return list[index + direction] || null;
}

function renderReader() {
  const hymn = state.hymns.find(function (item) { return item.hymn_number === Number(state.selectedNumber); });
  if (!hymn) return '<section class="page">' + pageHeading("Hymn not found", "This number is not in the current collection.") + '<button class="button-secondary" type="button" data-action="back" data-testid="button-reader-back">' + icon("arrow") + ' Back to hymns</button></section>';
  const number = displayHymnNumber(hymn);
  const hasEnglish = state.settings.language !== "yoruba" && (hymn.language || "english") !== "yoruba" && hasEnglishText(hymn);
  const sourceHymnal = String(hymn.source_hymnal || "");
  const isUploadedEnglish = sourceHymnal === UPLOADED_HYMN_SOURCE;
  const isUploadedYoruba = sourceHymnal === UPLOADED_YORUBA_HYMN_SOURCE;
  const sourcePrintedLabel = String(hymn.source_number_label || "").trim();
  const hasVerifiedPrintedNumber = (isUploadedEnglish || isUploadedYoruba) && (/^\d{1,5}$/.test(sourcePrintedLabel) || Number.isInteger(Number(hymn.source_hymn_number)) && Number(hymn.source_hymn_number) > 0);
  const printedNumber = !hasVerifiedPrintedNumber ? null : /^\d{1,5}$/.test(sourcePrintedLabel) ? sourcePrintedLabel : String(hymn.source_hymn_number);
  const showEnglishGospelMeterHeading = sourceHymnal.toLowerCase().includes("ghb") || sourceHymnal.toLowerCase().includes("gospel hymn book");
  const title = hasEnglish
    ? '<span lang="en">' + escapeHtml(hymn.title_en) + '</span>'
    : '<span lang="yo">' + escapeHtml(hymn.title_yoruba) + '</span>';
  const titleText = hasEnglish ? hymn.title_en : hymn.title_yoruba;
  const firstLine = hasEnglish
    ? '<span lang="en">' + escapeHtml(hymn.first_line_en) + '</span>'
    : '<span lang="yo">' + escapeHtml(hymn.first_line_yoruba) + '</span>';
  const descriptionText = hasEnglish ? hymn.description_en : hymn.description_yoruba;
  const descriptionLang = hasEnglish ? "en" : "yo";
  const descriptionMarkup = descriptionText
    ? '<section class="hymn-description" lang="' + descriptionLang + '"><span class="verse-label">Description</span><p class="verse-text" lang="' + descriptionLang + '">' + escapeHtml(descriptionText) + '</p></section>'
    : "";
  const previousHymn = state.hymns.filter(function (item) { return Number(item.hymn_number) < Number(hymn.hymn_number); }).sort(compareByPrintedNumber).pop();
  const nextHymn = state.hymns.filter(function (item) { return Number(item.hymn_number) > Number(hymn.hymn_number); }).sort(compareByPrintedNumber)[0];
  const sections = descriptionMarkup + (hasEnglish
    ? poemSection("English", hymn.verses_en, hymn.chorus_en, "en", showEnglishGospelMeterHeading, "", hymn)
    : poemSection("Yorùbá", hymn.verses_yoruba, hymn.chorus_yoruba, "yo", false, hymn.hymnal_note, hymn));
  const translationNote = "";
  const lyricText = [number + " " + titleText, descriptionText || "", hymn.first_line_en || hymn.first_line_yoruba || "", (hasEnglish ? hymn.verses_en : hymn.verses_yoruba || []).join("\n\n"), hasEnglish ? hymn.chorus_en || "" : hymn.chorus_yoruba || ""].filter(Boolean).join("\n\n");
  return '<section class="page reader-page"><div class="reader-topbar"><button class="reader-back" type="button" data-action="back" data-testid="button-reader-back">' + icon("arrow") + ' Back</button><div class="reader-actions">' + favoriteButton(hymn) + '<button class="icon-button" type="button" data-action="copy-lyrics" data-text="' + escapeHtml(lyricText) + '" aria-label="Copy lyrics">Copy</button></div></div><header class="reader-heading"><div class="reader-edition"><span class="hymn-number">' + number + '</span><span>' + escapeHtml(displayHymnalName(hymn)) + '</span></div><h1>' + title + '</h1><p class="reader-first-line">' + firstLine + '</p></header>' + '<div class="reader-meta"><div class="reading-size" role="group" aria-label="Change hymn text size"><button type="button" data-action="font-decrease" aria-label="Decrease hymn text size" data-testid="button-font-decrease">A−</button><output id="reader-font-size">' + state.settings.fontSize + ' px</output><button type="button" data-action="font-increase" aria-label="Increase hymn text size" data-testid="button-font-increase">A+</button></div></div><div class="hymn-reading">' + translationNote + sections + '</div><footer class="reader-footer"><button class="button-secondary" type="button" data-action="save-text" data-filename="hymn-' + number + '.txt" data-text="' + escapeHtml(lyricText) + '">Save as text</button><button class="button-secondary" type="button" data-action="save-pdf" data-text="' + escapeHtml(lyricText) + '">Save as PDF</button></footer><nav class="reader-pagination" aria-label="Hymn navigation">' + (previousHymn ? '<button class="button-secondary" type="button" data-action="open-hymn" data-number="' + previousHymn.hymn_number + '">Previous</button>' : '<span></span>') + (nextHymn ? '<button class="button-primary" type="button" data-action="open-hymn" data-number="' + nextHymn.hymn_number + '">Next</button>' : '<span></span>') + '</nav></section>';
}

function themeChoice(theme, label, iconName) {
  return '<button class="preference-choice" type="button" data-action="theme" data-theme="' + theme + '" aria-pressed="' + (state.settings.theme === theme) + '" data-testid="button-theme-' + theme + '">' + icon(iconName) + label + '</button>';
}

function hymnText(hymn, language) {
  const useYoruba = language === "yoruba" && Array.isArray(hymn.verses_yoruba) && hymn.verses_yoruba.length;
  const title = useYoruba ? hymn.title_yoruba : hymn.title_en || hymn.title_yoruba;
  const verses = useYoruba ? hymn.verses_yoruba : hymn.verses_en || [];
  const chorus = useYoruba ? hymn.chorus_yoruba : hymn.chorus_en;
  return ["Hymn " + displayHymnNumber(hymn) + " · " + title, useYoruba ? hymn.description_yoruba : hymn.description_en, verses.join("\n\n"), chorus ? (useYoruba ? "Egbe:" : "Chorus:") + "\n" + chorus : ""].filter(Boolean).join("\n\n");
}

async function copyText(text) {
  try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); showToast("Copied to clipboard."); return true; } } catch (error) {}
  const field = document.createElement("textarea"); field.value = text; document.body.appendChild(field); field.select(); const ok = document.execCommand("copy"); field.remove(); showToast(ok ? "Copied to clipboard." : "Could not copy text."); return ok;
}

function downloadText(text, filename, type) {
  const blob = new Blob([text], { type: type || "text/plain;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
}

function renderSettings() {
  const size = state.settings.fontSize;
  const accentLabels = { amber: "Amber" };
  const accentChoices = ACCENT_THEMES.map(function (accent) {
    return '<button class="preference-choice accent-choice" type="button" data-action="accent" data-accent="' + accent + '" aria-pressed="' + (state.settings.accent === accent) + '" data-testid="button-accent-' + accent + '"><span class="color-dot" aria-hidden="true"></span><span>' + accentLabels[accent] + '</span></button>';
  }).join("");
  return '<section class="page">' + pageHeading("Settings", "Make the hymn book comfortable for you.") +
    '<section class="settings-group"><h2>Appearance</h2><p class="settings-description">Choose how the app looks on this device.</p><div class="preference-choices">' + themeChoice("light", "Light", "sun") + themeChoice("dark", "Dark", "moon") + themeChoice("system", "System", "settings") + '</div></section>' +
    '<section class="settings-group"><h2>Accent colour</h2><p class="settings-description">Amber is the Lightbearer accent colour.</p><div class="accent-grid">' + accentChoices + '</div></section>' +
    '<section class="settings-group"><h2>Reading</h2><p class="settings-description">Set your preferred text size. English and Yorùbá hymns appear together in one list.</p><div class="setting-row"><span><strong>Text size</strong><small id="settings-font-value">' + size + ' px</small></span><input class="setting-range" id="settings-font-size" type="range" min="17" max="32" step="1" value="' + size + '" aria-label="Text size across the app" data-testid="input-font-size"></div><p class="verse-text setting-preview" style="--hymn-size:' + size + 'px">The hymn text will use this size.</p></section>' +
    '<div class="settings-actions"><button class="button-primary settings-save" type="button" data-action="save-settings" data-testid="button-save-settings">' + icon("check") + ' Save settings</button></div>' +
    '<section class="settings-group"><h2>About</h2><div class="setting-row"><span><strong>C&S Bible Church</strong><small>Digital hymnal · Version ' + APP_VERSION + '</small></span></div><p class="about-copy">The hymnal lists English and Yorùbá hymns in separate collections, numbered as printed in the book. Printed numbers are preserved, and matching numbers are not treated as translations. See data/SOURCES.md for catalog notes.</p><div class="setting-note" style="margin-top:14px"><strong>Hymn text credit</strong><br>Hymn texts courtesy of Seraph Media C&amp;S Hymnary, <a href="https://seraphmedia.com.ng/" target="_blank" rel="noopener">seraphmedia.com.ng</a>. The app remains free for worship and devotion, and the texts are kept exactly as supplied.</div><div class="setting-note" style="margin-top:14px"><strong>Publishing and attribution</strong><br>Hymns marked Published in the admin workspace appear in the public catalog. Confirm the source attribution and publishing permission before publishing additional material.</div><div class="setting-note" style="margin-top:14px"><strong>Privacy</strong><br>There are no member accounts. Favorites and preferences are saved only in this browser on this device; they are not sent to a server.</div></section></section>';
}

let deferredInstallPrompt=null;
window.addEventListener("beforeinstallprompt",function(event){event.preventDefault();deferredInstallPrompt=event;let button=document.getElementById("install-app");if(!button){button=document.createElement("button");button.id="install-app";button.className="install-app-prompt";button.textContent="Install Lightbearer";document.body.appendChild(button);button.addEventListener("click",async function(){if(deferredInstallPrompt){deferredInstallPrompt.prompt();await deferredInstallPrompt.userChoice;deferredInstallPrompt=null;button.remove();}});}});
if ("serviceWorker" in navigator) window.addEventListener("load", function(){ navigator.serviceWorker.register("./service-worker.js").catch(function(){}); });
let splashChimePlayed = false;
function playSplashChime() {
  if (splashChimePlayed) return;
  const audio = new Audio("./assets/splash-chime.wav");
  audio.volume = 0.6;
  const attempt = audio.play();
  if (attempt && typeof attempt.then === "function") {
    attempt.then(function () { splashChimePlayed = true; }).catch(function () {
      // Mobile browsers block autoplay: play on the first touch or tap instead.
      const unlock = function () {
        document.removeEventListener("pointerdown", unlock);
        document.removeEventListener("touchend", unlock);
        if (!splashChimePlayed) { splashChimePlayed = true; audio.play().catch(function () {}); }
      };
      document.addEventListener("pointerdown", unlock, { once: true });
      document.addEventListener("touchend", unlock, { once: true });
    });
  } else {
    splashChimePlayed = true;
  }
}

function finishSplash() {
  playSplashChime();
  const delay = remainingSplashMs(splashStartedAt);
  window.setTimeout(function () {
    splash.classList.add("is-leaving");
    window.setTimeout(function () { splash.hidden = true; }, 370);
  }, delay);
}

function showToast(message) {
  window.clearTimeout(state.toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toast.classList.remove("is-visible");
  requestAnimationFrame(function () { toast.classList.add("is-visible"); });
  state.toastTimer = window.setTimeout(function () { toast.hidden = true; }, 2800);
}

function getLiveAudioViewData() {
  const programs = state.liveAudioData.programs.slice();
  if (state.selectedLiveAudioProgramId) {
    let index = programs.findIndex(function (program) {
      return program.id === state.selectedLiveAudioProgramId;
    });
    if (index === -1) {
      const savedProgram = state.savedLiveAudioPrograms.find(function (program) {
        return program.id === state.selectedLiveAudioProgramId;
      });
      if (savedProgram) {
        programs.push(savedProgram);
        index = programs.length - 1;
      }
    }
    if (index !== -1 && state.liveAudioPlaybackUrl) {
      programs[index] = Object.assign({}, programs[index], {
        recordingUrl: state.liveAudioPlaybackUrl,
        savedOffline: true
      });
    }
  }
  return Object.assign({}, state.liveAudioData, {
    programs,
    savedPrograms: state.savedLiveAudioPrograms,
    savingProgramIds: state.savingLiveAudioIds
  });
}

function clearSavedAudioPlayback() {
  if (state.liveAudioPlaybackUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(state.liveAudioPlaybackUrl);
  }
  state.liveAudioPlaybackUrl = "";
  state.liveAudioOfflinePlayback = false;
}

function renderInfoPage(view) {
  const pages={books:["Books",""],blog:["Blog","Updates and reflections from C&S Bible Church."],history:["Our history","The story and heritage of C&S Bible Church."],about:["About Lightbearer","A free church hymnal for C&S Bible Church members."],community:["Community","A community feed for church encouragement and updates."],};
  const entry=pages[view]||pages.about;
  const rows=state.hymns.slice(0,8).map(function(h){return '<label class="set-hymn"><input type="checkbox" value="'+escapeHtml(h.hymn_number)+'"> '+escapeHtml(displayHymnNumber(h)+' · '+currentHymnTitle(h))+'</label>';}).join('');
  const body=view==='set'?'<input id="service-set-name" placeholder="Service set name" maxlength="80"><div>'+rows+'</div><button class="button-primary" data-action="save-service-set">Save set</button>':(view==='about'?aboutBody():'<p>'+escapeHtml(entry[1])+'</p>');
  return '<section class="page info-page">'+pageHeading(entry[0],entry[1])+body+'</section>';
}

function aboutBody() {
  return '<div class="about-body">'
    + '<h2>The church</h2><p>C&S Bible Church is a Cherubim and Seraphim church. Lightbearer carries its worship life in English and Yorùbá, so members can reach the hymns of the church on any device, at any service or at home.</p>'
    + '<h2>The app</h2><p>Lightbearer is a free digital hymnal built for C&S Bible Church. It offers the full hymnary in English and Yorùbá, search by number, title or first line, favorites, recently viewed, service hymn sets, and live audio from church programmes. There are no accounts, no ads and no paid features, and your favorites stay on your own device.</p>'
    + '<h2>Forms</h2><p>Church forms and event registrations are available on the Forms page in the menu. Submitted forms receive a registration ID you can keep for reference.</p>'
    + '<h2>Credits and rights</h2><p>Hymn texts courtesy of Seraph Media C&amp;S Hymnary, <a href="https://seraphmedia.com.ng/" target="_blank" rel="noopener">seraphmedia.com.ng</a>. The app remains free for worship and devotion, and the texts are kept exactly as supplied.</p>'
    + '<h2>Follow C&amp;S Bible Church</h2><p><a href="https://www.youtube.com/@consolationmandate2005" target="_blank" rel="noopener">YouTube</a> · <a href="https://www.facebook.com/share/19uL5pnf1Y/" target="_blank" rel="noopener">Facebook</a></p>'
    + '</div>';
}

function render() {
  // The hymn page (view "home") is the only view with the dark hymnal shell,
  // and the hymn reader uses the same shell so the two pages read as one theme.
  document.body.classList.toggle("hymn-home-mode", state.view === "home");
  document.body.classList.toggle("hymn-reader-mode", state.view === "reader");
  // The programmes pages (list + detail) use the same navy + gold shell, with the
  // app's one church header on top and nothing else above the page content.
  document.body.classList.toggle("programmes-mode", state.view === "programs");
  if ((state.view === "listen" || state.view === "audio-library") && state.selectedSeraphTrackSlug && !state.selectedLiveAudioProgramId) {
    const slug = state.selectedSeraphTrackSlug;
    const root = document.getElementById("audio-library-root");
    let track = null, loaded = 0, total = 0;
    try {
      if (seraphEmbeddedController) {
        loaded = seraphEmbeddedController.loaded || 0;
        total = seraphEmbeddedController.total || 0;
      }
    } catch (_) {}
    track = lookupSeraphPlayerTrack(slug);
    main.innerHTML = renderSeraphPlayerPage({ track, trackSlug: slug, loaded, total, backLabel: state.seraphPlayerReturnView === "audio-library" ? "Back to Audio Library" : "Back to Listen" });
    try { startSeraphBannerRotation(main); } catch (_) {}
    document.body.classList.add("audio-seraph-page-mode");
    document.body.classList.remove("audio-library-mode");
    // The player page is still a page of the app: it keeps the brand header and
    // the nine-item bottom nav so a member can leave it the way they arrived.
    applyPreferences();
    renderHeader();
    renderNav();
    // The sound lives in a host outside #main, so re-rendering this page (mode
    // change, Next, a catalog refresh) never reloads Seraph's document and
    // never cuts the track.
    try { mountSeraphFrame(main.querySelector("[data-seraph-frame-slot]")); } catch (_) {}
    state.seraphNowPlaying = { slug: slug, title: (track && track.title) || slug };
    syncSeraphNowPlaying();
    document.title = "Player \u00b7 C&S Bible Church Hymnal";
    return;
  }
  // Any other page: the Seraph document keeps playing from its parked host.
  try { parkSeraphFrame(); } catch (_) {}
  syncSeraphNowPlaying();
  if (state.view === "listen" && state.selectedLiveAudioProgramId && main.querySelector("[data-live-listener-program]") && !state.liveAudioOpening) {
    const data = getLiveAudioViewData();
    const updated = updateLiveAudioListener(main, Object.assign({}, data, { error: state.liveAudioError }), state.selectedLiveAudioProgramId, {
      status: state.liveAudioConnectionStatus,
      connecting: state.liveAudioConnecting,
      connected: Boolean(state.liveAudioListener),
      joinError: state.liveAudioJoinError,
      broadcastOffline: state.liveAudioBroadcastOffline
    });
    if (updated) {
      renderNav();
      return;
    }
  }

  // the Audio Library is its own view ("audio-library"), so it needs the same
  // dark full-bleed shell as the Listen page; without the view in this test the
  // white brand header and light page background stayed on top of the dark grid
  const darkAudioView = state.view === "listen" || state.view === "audio-library";
  document.body.classList.toggle("audio-library-mode", darkAudioView && !state.selectedLiveAudioProgramId && !state.selectedSeraphTrackSlug);
  document.body.classList.toggle("audio-listener-mode", state.view === "listen" && Boolean(state.selectedLiveAudioProgramId));
  document.body.classList.toggle("audio-seraph-page-mode", darkAudioView && Boolean(state.selectedSeraphTrackSlug) && !state.selectedLiveAudioProgramId);
  applyPreferences();
  renderHeader();
  if (state.view === "listen" && state.selectedLiveAudioProgramId &&
      updateLiveAudioListener(main, getLiveAudioViewData(), state.selectedLiveAudioProgramId, {
        status: state.liveAudioConnectionStatus,
        connecting: state.liveAudioConnecting,
        connected: Boolean(state.liveAudioListener),
        joinError: state.liveAudioJoinError,
        broadcastOffline: state.liveAudioBroadcastOffline,
        liveEnded: state.liveAudioStatusCode === "ended" && !state.liveAudioEnding,
        liveEnding: state.liveAudioEnding
      })) {
    renderNav();
    document.title = "Listen · C&S Bible Church Hymnal";
    return;
  }
  const isPreservingLiveAudioPlayer = state.view === "listen" && state.selectedLiveAudioProgramId &&
    (state.liveAudioConnecting || state.liveAudioListener);
  const isPreservingRecordedAudioPlayer = state.view === "listen" && state.selectedLiveAudioProgramId &&
    !state.liveAudioConnecting && !state.liveAudioListener;
  const preservedAudioPlayer = isPreservingLiveAudioPlayer
    ? main.querySelector("[data-live-audio-player]")
    : isPreservingRecordedAudioPlayer
      ? main.querySelector("[data-recorded-audio-player]")
      : null;
  const liveAudioViewData = getLiveAudioViewData();
  if (state.view === "home") main.innerHTML = renderHome();
  else if (["books","blog","history","about","community","set"].includes(state.view)) main.innerHTML=renderInfoPage(state.view);
  else if (state.view === "listen") {
    const listenPage = state.selectedLiveAudioProgramId
      ? renderLiveAudioListener(
        Object.assign({}, liveAudioViewData, { error: state.liveAudioError }),
        state.selectedLiveAudioProgramId,
        {
          status: state.liveAudioConnectionStatus,
          connecting: state.liveAudioConnecting,
          connected: Boolean(state.liveAudioListener),
          offlinePlayback: state.liveAudioOfflinePlayback,
          joinError: state.liveAudioJoinError,
          loading: state.liveAudioLoading && navigator.onLine !== false && !liveAudioViewData.programs.length,
          broadcastOffline: state.liveAudioBroadcastOffline,
          networkError: navigator.onLine === false || Boolean(state.liveAudioError && /network|connection|reach/i.test(state.liveAudioError)),
          liveEnded: state.liveAudioStatusCode === "ended" && !state.liveAudioEnding,
          liveEnding: state.liveAudioEnding,
          opening: Boolean(state.liveAudioOpening),
          previousProgramId: liveAudioNeighbourId(-1),
          nextProgramId: liveAudioNeighbourId(1)
        }
      )
      : renderLiveAudioPage(
        Object.assign({}, liveAudioViewData, { loading: state.liveAudioLoading, error: state.liveAudioError }),
        state.liveAudioQuery,
        state.liveAudioCategory,
        state.liveAudioProgramme
      );
    main.innerHTML = listenPage;
  }
  else if (state.view === "audio-library") main.innerHTML = renderAudioLibraryPage(state.seraphLibraryQuery || "");
  else if (state.view === "programs") {
    main.innerHTML = renderPublicProgramsPage();
    scheduleProgrammeTitleFit();
  }
  else if (state.view === "services") main.innerHTML = renderPublicServicePlansPage();
  else if (state.view === "library") main.innerHTML = renderLibraryPage();
  else if (state.view === "book") main.innerHTML = renderBookReaderPage();
  else if (state.view === "recent") main.innerHTML = renderRecentlyViewed();
  else if (state.view === "settings") main.innerHTML = renderSettings();
  else main.innerHTML = renderReader();
  if (preservedAudioPlayer && preservedAudioPlayer.dataset.audioPlayer === "recorded") {
    preserveRecordedAudioPlayer(preservedAudioPlayer, main);
  } else if (preservedAudioPlayer) {
    const nextAudioPlayer = main.querySelector("[data-live-audio-player]");
    if (nextAudioPlayer) {
      const liveSegments = nextAudioPlayer.dataset.liveAudioSegments;
      nextAudioPlayer.replaceWith(preservedAudioPlayer);
      if (liveSegments !== undefined) preservedAudioPlayer.dataset.liveAudioSegments = liveSegments;
    }
  }
  stopQuoteBanner();
  if (state.view === "home" || state.view === "listen") {
    main.insertAdjacentHTML("afterbegin", quoteBannerHtml());
    startQuoteBanner(main);
  }
  main.querySelectorAll("[data-audio-player]").forEach(function (audio) {
    mountAudioPlayer(audio, audio.closest(".audio-listener-player"));
  });
  // Seraph tracks live inside the listen page's own list, right after the
  // church recordings, and share its search box. One line per render: keep
  // the controller on the current root so the shared search filters them.
  if ((state.view === "listen" && !state.selectedLiveAudioProgramId) || state.view === "audio-library") {
    const seraphRoot = document.getElementById("audio-library-root");
    if (seraphRoot) {
      const query = String(state.view === "audio-library" ? (state.seraphLibraryQuery || "") : (state.liveAudioQuery || ""));
      if (seraphEmbeddedController && seraphEmbeddedRoot !== seraphRoot && typeof seraphEmbeddedController.attach === "function") {
        // New root after a re-render: move the existing controller onto it. No
        // second init, no second store sweep, no second timer.
        seraphEmbeddedRoot = seraphRoot;
        seraphEmbeddedController.attach(seraphRoot, query);
        var movedFilter = String(seraphRoot.dataset.seraphFilter || "");
        if (movedFilter) seraphEmbeddedController.setFilter(movedFilter);
      } else if (seraphRoot.dataset.mounted === "true" && seraphEmbeddedController && seraphEmbeddedRoot === seraphRoot) {
        // Preserve any tapped filter across re-renders: the embedded list is
        // re-rendered on every state change, so seed the query sync from the
        // root's current filter and never clobber an expanded embed player.
        if (seraphRoot.dataset.seraphQuery !== query) seraphEmbeddedController.setQuery(query);
        var currentFilter = String(seraphRoot.dataset.seraphFilter || "");
        if (currentFilter && typeof seraphEmbeddedController.setFilter === "function") {
          seraphEmbeddedController.setFilter(currentFilter);
        }
      } else {
        seraphRoot.dataset.mounted = "true";
        seraphEmbeddedRoot = seraphRoot;
        const controllerPromise = initEmbeddedSeraphTracks(seraphRoot, query);
        // Keep getTrack on the wrapper: the listen page rebuilt its root, so the
        // player page must still resolve a track synchronously from here.
        seraphEmbeddedController = {
          setQuery: function (q) { controllerPromise.then(function (api) { if (api && api.setQuery) api.setQuery(q); }); },
          setFilter: function (f) { controllerPromise.then(function (api) { if (api && api.setFilter) api.setFilter(f); }); },
          refresh: function () { controllerPromise.then(function (api) { if (api && api.refresh) api.refresh(); }); },
          attach: function (nextRoot, nextQuery) { controllerPromise.then(function (api) { if (api && api.attach) api.attach(nextRoot, nextQuery); }); },
          getTrack: function (slug) { try { return getSharedCatalogTrack(slug); } catch (_) { return null; } }
        };
      }
    }
  }
  renderNav();
  document.title = state.view === "reader" ? "Hymn " + String(state.selectedNumber).padStart(2, "0") + " · C&S Bible Church Hymnal" : state.view === "listen" ? "Listen · C&S Bible Church Hymnal" : state.view === "audio-library" ? "Audio Library · C&S Bible Church Hymnal" : "C&S Bible Church Hymnal";
}

function setSettings(changes, persist = true) {
  state.settings = Object.assign({}, state.settings, changes);
  const result = persist ? saveSettings(state.settings) : { settings: state.settings, persisted: true };
  state.settings = result.settings;
  render();
  if (!result.persisted) showToast("Preference changed for now, but browser storage is unavailable.");
}

function saveCurrentSettings() {
  const result = saveSettings(state.settings);
  state.settings = result.settings;
  render();
  showToast(result.persisted ? "Settings saved on this device." : "Settings changed for now, but browser storage is unavailable.");
}

// Back navigation (browser popstate and Android's hardware back button) is
// wired once in installHardwareBack(), called from boot().

function leaveLiveAudioProgram() {
  state.liveAudioOpenToken += 1;
  main.querySelectorAll("[data-audio-player]").forEach(stopAudioPlayer);
  stopLiveAudioConnection();
  stopLiveAudioTimer();
  clearSavedAudioPlayback();
  state.selectedLiveAudioProgramId = null;
  state.liveAudioOpening = false;
  state.liveAudioLoading = false;
  render();
  if (navigator.onLine !== false) void refreshLiveAudioData();
}

function openHymn(number) {
  const hymn = state.hymns.find(function (item) { return item.hymn_number === Number(number); });
  if (!hymn) return;
  pushRoute();
  state.readerReturnView = state.view === "reader" ? state.readerReturnView : state.view;
  state.selectedNumber = hymn.hymn_number;
  state.view = "reader";
  const persisted = addRecent(hymn.hymn_number);
  render();
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
  if (!persisted) showToast("Opened hymn. Browser storage is unavailable, so recent history may not persist.");
}

function navigate(view, category) {
  if (!["home", "listen", "audio-library", "programs", "services", "recent", "settings", "library", "book"].includes(view)) return;
  if (view !== state.view || state.selectedSeraphTrackSlug || state.selectedLiveAudioProgramId) pushRoute();
  if (state.view === "listen" && (view !== "listen" || state.selectedLiveAudioProgramId)) {
    state.liveAudioOpenToken += 1;
    main.querySelectorAll("[data-audio-player]").forEach(stopAudioPlayer);
    stopLiveAudioConnection();
    clearSavedAudioPlayback();
    if (view !== "listen") stopLiveAudioRefresh();
  }
  if (state.view === "listen" && state.selectedLiveAudioProgramId && view === "listen") {
    leaveLiveAudioProgram();
  }
  if (view !== "listen") { state.selectedSeraphTrackSlug = ""; seraphPlayerSlug = ""; }
  state.view = view;
  state.searchOpen = false;
  if (view === "listen") {
    state.selectedSeraphTrackSlug = ""; seraphPlayerSlug = "";
    if (typeof category === "string") state.liveAudioCategory = category;
    state.selectedLiveAudioProgramId = null;
    state.liveAudioLoading = navigator.onLine !== false;
    state.liveAudioError = "";
  }
  if (view === "services") {
    state.serviceSelectedId = null;
    state.serviceAimId = null;
  }
  if (view === "programs") {
    state.programmeSelectedId = null;
    state.programmeCategoryFilter = "";
  }
  render();
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
  if (view === "listen") {
    if (navigator.onLine !== false) {
      // Start the poller first: it cancels any in-flight refresh by bumping the
      // request token, so it must not run after the refresh we just fired.
      startLiveAudioRefresh();
      void refreshLiveAudioData();
    } else {
      stopLiveAudioRefresh();
      state.liveAudioLoading = false;
      render();
    }
  }
}

function stopLiveAudioTimer() {
  if (state.liveAudioTimer) window.clearInterval(state.liveAudioTimer);
  state.liveAudioTimer = null;
  state.liveAudioStartedAt = null;
}

function updateLiveAudioTimer() {
  const label = main.querySelector("[data-audio-listen-timer]");
  if (!label || !state.liveAudioStartedAt) return;
  const elapsed = Math.max(0, Math.floor((Date.now() - state.liveAudioStartedAt) / 1000));
  const minutes = String(Math.floor(elapsed / 60)).padStart(2, "0");
  const seconds = String(elapsed % 60).padStart(2, "0");
  label.textContent = "Listening · " + minutes + ":" + seconds;
}

function beginLiveAudioTimer() {
  stopLiveAudioTimer();
  state.liveAudioStartedAt = Date.now();
  updateLiveAudioTimer();
  state.liveAudioTimer = window.setInterval(updateLiveAudioTimer, 1000);
}

async function refreshLiveAudioData() {
  const requestToken = beginLiveAudioRefresh(state);
  state.liveAudioError = "";
  let loadTimer = null;
  // Hard stall guard. If a refresh is superseded (or the church service simply
  // never answers) the loading flag used to stay true forever, which is exactly
  // the permanent "Loading programmes" the app showed. After 35s the page says
  // what happened instead of spinning.
  const stallGuard = window.setTimeout(function () {
    if (state.view !== "listen" || !state.liveAudioLoading) return;
    state.liveAudioLoading = false;
    if (!state.liveAudioError) state.liveAudioError = "Church audio is taking too long to answer. Check the connection and try again.";
    render();
  }, 35000);
  try {
    const data = await Promise.race([
      loadPublicLiveAudioData(),
      new Promise((_, reject) => {
        loadTimer = window.setTimeout(
          () => reject(new Error("Live Audio could not reach the church service. Check the connection and try again.")),
          30000
        );
      })
    ]);
    if (requestToken !== state.liveAudioRequestToken) return;
    state.liveAudioData = data;
    ensureLiveAudioBurstSubscription();
    if (state.selectedLiveAudioProgramId && state.liveAudioListener) {
      const current = data.programs.find(program => program.id === state.selectedLiveAudioProgramId);
      if (!current || !current.onAir || current.liveSessionId !== state.liveAudioSessionId) {
        state.liveAudioConnectToken += 1;
        const listener = state.liveAudioListener;
        state.liveAudioListener = null;
        state.liveAudioConnecting = false;
        state.liveAudioStatusCode = "ended";
        state.liveAudioConnectionStatus = "This broadcast has ended.";
        beginLiveAudioEnding();
        stopLiveAudioTimer();
        stopAudioPlayer(main.querySelector("[data-live-audio-player]"));
        if (listener) listener.stop().catch(() => {});
      }
    }
  } catch (error) {
    if (requestToken !== state.liveAudioRequestToken) return;
    state.liveAudioError = error && error.message
      ? error.message
      : "Live Audio could not load. Check your connection and try again.";
  } finally {
    if (loadTimer !== null) window.clearTimeout(loadTimer);
    const settled = settleLiveAudioRefresh(state, requestToken);
    if (!shouldKeepLiveAudioStallGuard(settled)) window.clearTimeout(stallGuard);
    if (settled.clearLoading && state.view === "listen") {
      if (state.selectedLiveAudioProgramId && state.liveAudioListener &&
          state.liveAudioStatusCode !== "ended") {
        const program = state.liveAudioData.programs.find(item =>
          item.id === state.selectedLiveAudioProgramId
        );
        const audio = main.querySelector("[data-live-audio-player]");
        if (program && audio) {
          audio.dataset.liveAudioSegments = JSON.stringify(program.liveSegments || []);
          mountAudioPlayer(audio, audio.closest(".audio-listener-player"));
        }
      } else {
        render();
      }
    }
  }
}

async function refreshWaitingLiveAudioSegment() {
  if (state.liveAudioSegmentRequest || state.view !== "listen" ||
      !state.selectedLiveAudioProgramId || !state.liveAudioListener ||
      navigator.onLine === false) return;
  const audio = main.querySelector("[data-live-audio-player]");
  const segmentIndex = getNextLiveAudioSegmentIndex(audio);
  if (segmentIndex === null) return;
  const program = state.liveAudioData.programs.find(item =>
    item.id === state.selectedLiveAudioProgramId
  );
  if (!program || !program.liveSessionId) return;

  state.liveAudioSegmentRequest = true;
  const requestToken = ++state.liveAudioSegmentRequestToken;
  try {
    const segment = await loadPublicLiveAudioSegment(
      program.id,
      program.liveSessionId,
      segmentIndex
    );
    if (requestToken !== state.liveAudioSegmentRequestToken ||
        !segment || state.view !== "listen" || !state.liveAudioListener ||
        state.selectedLiveAudioProgramId !== program.id ||
        main.querySelector("[data-live-audio-player]") !== audio ||
        !isWaitingForLiveAudioSegment(audio)) return;
    const segments = JSON.parse(audio.dataset.liveAudioSegments || "[]");
    if (segments.some(item => Number(item.index) === segment.index)) return;
    segments.push(segment);
    segments.sort((left, right) => Number(left.index) - Number(right.index));
    audio.dataset.liveAudioSegments = JSON.stringify(segments);
    mountAudioPlayer(audio, audio.closest(".audio-listener-player"));
  } catch (error) {
    // Keep the waiting player alive; the next short poll retries this one segment.
  } finally {
    if (requestToken === state.liveAudioSegmentRequestToken) {
      state.liveAudioSegmentRequest = false;
    }
  }
}

function startLiveAudioRefresh() {
  stopLiveAudioRefresh();
  // Safe 5-minute cadence so the church recordings + Seraph catalog are not
  // hammered; realtime bursts still update reactions live in between.
  state.liveAudioPollTimer = window.setInterval(function () {
    if (state.view === "listen" && navigator.onLine !== false) void refreshLiveAudioData();
  }, 300000);
  ensureLiveAudioBurstSubscription();
  state.liveAudioSegmentPollTimer = window.setInterval(function () {
    void refreshWaitingLiveAudioSegment();
  }, 2500);
}

function stopLiveAudioRefresh() {
  if (state.liveAudioBurstSub) { state.liveAudioBurstSub.close(); state.liveAudioBurstSub = null; }
  state.liveAudioBurstProgramId = "";
  if (state.liveAudioPollTimer) window.clearInterval(state.liveAudioPollTimer);
  if (state.liveAudioSegmentPollTimer) window.clearInterval(state.liveAudioSegmentPollTimer);
  state.liveAudioPollTimer = null;
  state.liveAudioSegmentPollTimer = null;
  state.liveAudioSegmentRequest = false;
  state.liveAudioSegmentRequestToken += 1;
  state.liveAudioRequestToken += 1;
}

// Shows a short spinner, then the "programme has ended" banner with save/download.
function beginLiveAudioEnding() {
  state.liveAudioEnding = true;
  if (state.liveAudioEndingTimer) window.clearTimeout(state.liveAudioEndingTimer);
  state.liveAudioEndingTimer = window.setTimeout(function () {
    state.liveAudioEnding = false;
    state.liveAudioEndingTimer = null;
    if (state.view === "listen") render();
  }, 1600);
}

// Keeps one realtime burst subscription for the programme on air; polling stays as the fallback.
function ensureLiveAudioBurstSubscription() {
  const programId = state.view === "listen" ? state.selectedLiveAudioProgramId : null;
  const data = state.liveAudioData;
  const program = programId && data ? data.programs.find(item => item.id === programId) : null;
  const wanted = Boolean(program && program.onAir && program.liveSessionId);
  if (!wanted) {
    if (state.liveAudioBurstSub) { state.liveAudioBurstSub.close(); state.liveAudioBurstSub = null; }
    state.liveAudioBurstProgramId = "";
    return;
  }
  if (state.liveAudioBurstSub && state.liveAudioBurstProgramId === programId) return;
  if (state.liveAudioBurstSub) state.liveAudioBurstSub.close();
  state.liveAudioBurstProgramId = programId;
  const myVisitor = getLiveAudioVisitorId();
  state.liveAudioBurstSub = subscribeLiveAudioBursts(programId, {
    onBurst(burst) {
      // Own reactions already float locally on tap; show everyone else's.
      if (burst.visitorId === myVisitor || state.view !== "listen") return;
      spawnFloatingBurst(burst.reaction);
    }
  });
}

function spawnFloatingBurst(reaction) {
  const page = document.querySelector(".audio-listener-page") || document.body;
  const emoji = { love: "❤️", clap: "👏", fire: "🔥", like: "👍" }[reaction] || "👍";
  const float = document.createElement("span");
  float.className = "audio-float-emoji";
  float.setAttribute("aria-hidden", "true");
  float.textContent = emoji;
  float.style.left = (5 + Math.random() * 90) + "%";
  float.style.top = (10 + Math.random() * 80) + "%";
  float.style.setProperty("--drift", String(Math.round(Math.random() * 60 - 30)) + "px");
  page.appendChild(float);
  window.setTimeout(function () { float.remove(); }, 1400);
}

function stopLiveAudioConnection() {
  state.liveAudioConnectToken += 1;
  const listener = state.liveAudioListener;
  state.liveAudioListener = null;
  state.liveAudioConnecting = false;
  state.liveAudioStatusCode = "";
  state.liveAudioBroadcastOffline = false;
  state.liveAudioHasConnected = false;
  state.liveAudioConnectionStatus = "";
  state.liveAudioJoinError = null;
  state.liveAudioSessionId = "";
  state.liveAudioCountRecorded = false;
  state.liveAudioListenEventId = "";
  stopLiveAudioTimer();
  if (listener) listener.stop().catch(() => {});
}

async function recordCurrentLiveAudioListen(programId, connectToken) {
  if (state.liveAudioCountRecorded || !state.liveAudioListenEventId) return;
  state.liveAudioCountRecorded = true;
  try {
    await recordPublicLiveAudioListen(programId, state.liveAudioListenEventId);
    if (connectToken === state.liveAudioConnectToken) await refreshLiveAudioData();
  } catch (error) {
    state.liveAudioCountRecorded = false;
    if (connectToken === state.liveAudioConnectToken) {
      state.liveAudioConnectionStatus = "Connected, but listener totals could not sync.";
      const status = main.querySelector("[data-live-audio-status]");
      if (status) status.textContent = state.liveAudioConnectionStatus;
    }
  }
}

function getLiveAudioNetworkInfo() {
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  return {
    online: navigator.onLine !== false,
    effectiveType: connection && connection.effectiveType,
    rtt: connection && connection.rtt,
    downlink: connection && connection.downlink
  };
}

function retryLiveAudioProgram(programId) {
  if (state.view !== "listen" || state.selectedLiveAudioProgramId !== programId) return;
  if (navigator.onLine === false) {
    state.liveAudioJoinError = publicLiveAudioNetworkIssue(getLiveAudioNetworkInfo());
    state.liveAudioConnectionStatus = state.liveAudioJoinError.message;
    render();
    return;
  }
  const audio = main.querySelector("[data-live-audio-player]");
  if (audio) stopAudioPlayer(audio);
  stopLiveAudioConnection();
  render();
  void connectLiveAudioProgram(programId);
}

function updateLiveAudioConnectionStatus(connectToken, status) {
  if (connectToken !== state.liveAudioConnectToken) return;
  state.liveAudioStatusCode = status;
  if (status === "reconnecting" || status === "disconnected") state.liveAudioBroadcastOffline = Boolean(state.liveAudioListener || state.liveAudioHasConnected);
  if (status === "live") { state.liveAudioHasConnected = true; state.liveAudioBroadcastOffline = false; }
  if (status === "connected" && state.liveAudioHasConnected) { state.liveAudioBroadcastOffline = false; }
  if (status === "failed") {
    state.liveAudioBroadcastOffline = Boolean(state.liveAudioHasConnected);
    state.liveAudioJoinError = state.liveAudioBroadcastOffline ? null : publicLiveAudioJoinError(new Error(""), getLiveAudioNetworkInfo());
  } else if (status === "reconnecting" || status === "disconnected") {
    state.liveAudioJoinError = state.liveAudioBroadcastOffline ? null : publicLiveAudioNetworkIssue(getLiveAudioNetworkInfo());
  } else {
    state.liveAudioJoinError = null;
  }
  state.liveAudioConnectionStatus = state.liveAudioBroadcastOffline
    ? "Broadcast went offline, will be back soon"
    : state.liveAudioJoinError
      ? state.liveAudioJoinError.message
      : publicLiveAudioConnectionMessage(status);
  const statusNode = main.querySelector("[data-live-audio-status]");
  if (statusNode) statusNode.textContent = state.liveAudioConnectionStatus;

  if (status === "live") {
    clearLiveAudioConnectWatchdog();
    if (!state.liveAudioStartedAt) beginLiveAudioTimer();
    state.liveAudioHasConnected = true;
    if (state.liveAudioListener) void recordCurrentLiveAudioListen(state.selectedLiveAudioProgramId, connectToken);
  } else if (status === "ended") {
    clearLiveAudioConnectWatchdog();
    state.liveAudioConnectToken += 1;
    const listener = state.liveAudioListener;
    state.liveAudioListener = null;
    state.liveAudioConnecting = false;
    stopLiveAudioTimer();
    stopAudioPlayer(main.querySelector("[data-live-audio-player]"));
    if (listener) listener.stop().catch(() => {});
    beginLiveAudioEnding();
    render();
    void refreshLiveAudioData();
    return;
  }
  if (status === "failed" && state.liveAudioHasConnected) {
    const failedListener = state.liveAudioListener;
    state.liveAudioListener = null;
    state.liveAudioConnecting = false;
    if (failedListener) failedListener.stop().catch(() => {});
    if (state.view === "listen" && state.selectedLiveAudioProgramId) {
      const retryProgramId = state.selectedLiveAudioProgramId;
      window.setTimeout(() => {
        if (state.view === "listen" && state.selectedLiveAudioProgramId === retryProgramId && !state.liveAudioListener) void connectLiveAudioProgram(retryProgramId);
      }, 500);
    }
  }
  if (state.view === "listen") render();
}

// A connect attempt that never reaches "live" (blocked ICE, silent network
// drop, dead session) used to leave the player saying "loading" forever with
// no error. Fail it visibly so the listener always gets a status and a retry.
const LIVE_AUDIO_CONNECT_TIMEOUT_MS = 25000;
function ensureLiveAudioConnectWatchdog(connectToken) {
  clearLiveAudioConnectWatchdog();
  state.liveAudioConnectWatchdog = setTimeout(() => {
    state.liveAudioConnectWatchdog = null;
    if (connectToken !== state.liveAudioConnectToken) return;
    if (!state.liveAudioConnecting) return;
    const stalled = state.liveAudioListener;
    state.liveAudioListener = null;
    state.liveAudioConnecting = false;
    state.liveAudioStatusCode = "failed";
    state.liveAudioJoinError = publicLiveAudioJoinError(new Error("The live stream did not start in time."), getLiveAudioNetworkInfo());
    state.liveAudioConnectionStatus = state.liveAudioJoinError.message;
    if (stalled) stalled.stop().catch(() => {});
    if (state.view === "listen") render();
  }, LIVE_AUDIO_CONNECT_TIMEOUT_MS);
}
function clearLiveAudioConnectWatchdog() {
  if (state.liveAudioConnectWatchdog) { clearTimeout(state.liveAudioConnectWatchdog); state.liveAudioConnectWatchdog = null; }
}

async function connectLiveAudioProgram(programId) {
  if (state.liveAudioConnecting || state.liveAudioListener) return;
  const program = state.liveAudioData.programs.find(item => item.id === programId);
  if (!program || !program.onAir || !program.liveSessionId) {
    if (state.liveAudioHasConnected) {
      state.liveAudioBroadcastOffline = true;
      state.liveAudioConnectionStatus = "Broadcast went offline, will be back soon";
      render();
      window.setTimeout(() => {
        if (state.view === "listen" && state.selectedLiveAudioProgramId === programId && state.liveAudioBroadcastOffline) {
          void refreshLiveAudioData().then(() => {
            const refreshed = state.liveAudioData.programs.find(item => item.id === programId);
            if (refreshed && refreshed.onAir && refreshed.liveSessionId && !state.liveAudioListener) void connectLiveAudioProgram(programId);
            else if (state.liveAudioBroadcastOffline) window.setTimeout(() => {
              if (state.view === "listen" && state.selectedLiveAudioProgramId === programId && state.liveAudioBroadcastOffline) void connectLiveAudioProgram(programId);
            }, 2000);
          }).catch(() => {});
        }
      }, 2000);
      return;
    }
    showToast("This programme is no longer live. Refresh Listen to see the current broadcast.");
    void refreshLiveAudioData();
    return;
  }

  const audioElement = main.querySelector("[data-live-audio-player]");
  if (audioElement) {
    audioElement.setAttribute("playsinline", "");
    audioElement.muted = false;
    const gesturePlayback = audioElement.play();
    if (gesturePlayback && typeof gesturePlayback.catch === "function") gesturePlayback.catch(() => {});
  }
  const connectToken = ++state.liveAudioConnectToken;
  state.liveAudioBroadcastOffline = false;
  clearLiveAudioConnectWatchdog();
  state.liveAudioConnecting = true;
  state.liveAudioJoinError = null;
  state.liveAudioConnectionStatus = publicLiveAudioConnectionMessage("connecting");
  state.liveAudioStatusCode = "connecting";
  state.liveAudioCountRecorded = false;
  state.liveAudioListenEventId = createLiveAudioId();
  render();
  ensureLiveAudioConnectWatchdog(connectToken);
  const activeAudioElement = audioElement || main.querySelector("[data-live-audio-player]");
  if (!activeAudioElement) {
    state.liveAudioConnecting = false;
    state.liveAudioStatusCode = "failed";
    state.liveAudioJoinError = publicLiveAudioJoinError(new Error("The live player could not be opened."), getLiveAudioNetworkInfo());
    state.liveAudioConnectionStatus = state.liveAudioJoinError.message;
    render();
    return;
  }
  activeAudioElement.setAttribute("playsinline", "");
  activeAudioElement.muted = false;
  void activeAudioElement.play().catch(() => {});
  void prepareAudioPlayer(activeAudioElement);

  try {
    const listener = await startLiveAudioListener({
      programId: program.id,
      sessionId: program.liveSessionId,
      audioElement: activeAudioElement,
      onStream: stream => setLiveAudioStream(activeAudioElement, stream),
      onStatus: status => updateLiveAudioConnectionStatus(connectToken, status)
    });
    if (connectToken !== state.liveAudioConnectToken || state.view !== "listen" ||
        state.selectedLiveAudioProgramId !== program.id || state.liveAudioStatusCode === "ended" ||
        state.liveAudioStatusCode === "failed") {
      await listener.stop();
      return;
    }
    state.liveAudioListener = listener;
    state.liveAudioSessionId = program.liveSessionId;
    state.liveAudioConnecting = false;
    if (state.liveAudioStatusCode === "live") {
      void recordCurrentLiveAudioListen(program.id, connectToken);
    }
    render();
  } catch (error) {
    if (connectToken !== state.liveAudioConnectToken) return;
    state.liveAudioConnecting = false;
    state.liveAudioStatusCode = "failed";
    state.liveAudioJoinError = publicLiveAudioJoinError(error, getLiveAudioNetworkInfo());
    state.liveAudioConnectionStatus = state.liveAudioJoinError.message;
    const statusNode = main.querySelector("[data-live-audio-status]");
    if (statusNode) statusNode.textContent = state.liveAudioConnectionStatus;
    render();
  }
}

function spawnFloatingReaction(target) {
  const page = document.querySelector(".audio-listener-page");
  if (!page || !target) return;
  const emoji = target.dataset.emoji || "👍";
  const float = document.createElement("span");
  float.className = "audio-float-emoji";
  float.setAttribute("aria-hidden", "true");
  float.textContent = emoji;
  const rect = target.getBoundingClientRect();
  const pageRect = page.getBoundingClientRect();
  float.style.left = (rect.left - pageRect.left + rect.width / 2 + (Math.random() * 40 - 20)) + "px";
  float.style.top = (rect.top - pageRect.top) + "px";
  float.style.setProperty("--drift", String(Math.round(Math.random() * 60 - 30)) + "px");
  page.appendChild(float);
  window.setTimeout(function () { float.remove(); }, 1400);
}

async function handleLiveAudioReaction(programId, reaction, target) {
  if (reaction !== "like") {
    spawnFloatingReaction(target);
    try {
      await sendPublicLiveAudioBurst(programId, reaction);
    } catch (error) {
      showToast(error && error.message ? error.message : "The reaction could not be sent.");
    }
    return;
  }
  try {
    await togglePublicLiveAudioReaction(programId, reaction);
    await refreshLiveAudioData();
  } catch (error) {
    showToast(error && error.message ? error.message : "The reaction could not be saved.");
  }
}

async function handleLiveAudioComment(form) {
  const programId = form.dataset.programId;
  const input = form.elements.comment;
  try {
    await submitPublicLiveAudioComment(programId, input.value);
    await refreshLiveAudioData();
    showToast("Comment shared with listeners.");
  } catch (error) {
    showToast(error && error.message ? error.message : "Comment could not be saved.");
  }
}

async function saveLiveAudioForOffline(programId) {
  const program = state.liveAudioData.programs.find(function (item) {
    return item.id === programId && item.status === "published";
  });
  if (!program) {
    showToast("Refresh the programme list before saving this recording.");
    return;
  }
  state.savingLiveAudioIds.add(programId);
  render();
  try {
    await saveLiveAudioRecordingOffline(program);
    state.savedLiveAudioPrograms = getSavedLiveAudioPrograms();
    showToast("Recording saved on this device for offline listening.");
  } catch (error) {
    showToast(error && error.message ? error.message : "The recording could not be saved.");
  } finally {
    state.savingLiveAudioIds.delete(programId);
    render();
  }
}

async function removeLiveAudioFromOffline(programId) {
  try {
    state.savedLiveAudioPrograms = await removeSavedLiveAudioProgram(programId);
    render();
    showToast("Recording removed from this device.");
  } catch (error) {
    showToast(error && error.message ? error.message : "The saved recording could not be removed.");
  }
}

function liveAudioNeighbourId(direction) {
  const list = state.liveAudioData && Array.isArray(state.liveAudioData.programs) ? state.liveAudioData.programs : [];
  const index = list.findIndex(function (item) { return item.id === state.selectedLiveAudioProgramId; });
  const neighbour = index >= 0 ? list[index + direction] : null;
  return neighbour ? neighbour.id : "";
}

async function openLiveAudioProgram(programId) {
  const program = state.liveAudioData.programs.find(function (item) {
    return item.id === programId;
  }) || state.savedLiveAudioPrograms.find(function (item) {
    return item.id === programId;
  });
  if (!program) return;

  const openToken = ++state.liveAudioOpenToken;
  main.querySelectorAll("[data-audio-player]").forEach(stopAudioPlayer);
  stopLiveAudioConnection();
  clearSavedAudioPlayback();
  state.selectedLiveAudioProgramId = programId;
  state.view = "listen";
  stopLiveAudioTimer();
  state.liveAudioOpening = Boolean(program.onAir && program.liveSessionId);
  if (state.liveAudioOpening) {
    window.setTimeout(function () {
      if (state.liveAudioOpening && state.selectedLiveAudioProgramId === programId) {
        state.liveAudioOpening = false;
        if (state.view === "listen") render();
      }
    }, 1400);
  }
  render();
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });

  const isSaved = state.savedLiveAudioPrograms.some(function (item) {
    return item.id === programId;
  });
  if (!program.onAir && isSaved) {
    try {
      const playbackUrl = await createSavedLiveAudioPlaybackUrl(programId);
      if (openToken !== state.liveAudioOpenToken || state.view !== "listen" ||
          state.selectedLiveAudioProgramId !== programId) {
        if (playbackUrl) URL.revokeObjectURL(playbackUrl);
        return;
      }
      if (playbackUrl) {
        state.liveAudioPlaybackUrl = playbackUrl;
        state.liveAudioOfflinePlayback = true;
        render();
      } else if (!program.recordingUrl) {
        showToast("This saved audio is missing from device storage. Reconnect and save it again.");
      }
    } catch (error) {
      showToast("The saved recording could not be opened from device storage.");
    }
  }
  if (program.onAir && program.liveSessionId) {
    void connectLiveAudioProgram(programId);
  }
}

function updateSearch(value, selectionStart, selectionEnd) {
  state.query = value;
  try { localStorage.setItem("lightbearer-search", value); } catch (error) {}
  if (state.view !== "home") state.view = "home";
  state.searchOpen = true;
  render();
  const input = document.getElementById("hymn-search");
  if (input) {
    input.focus({ preventScroll: true });
    if (typeof input.setSelectionRange === "function") input.setSelectionRange(selectionStart, selectionEnd);
  }
}

function adjustFont(delta) {
  const nextSize = Math.max(17, Math.min(32, state.settings.fontSize + delta));
  if (nextSize !== state.settings.fontSize) setSettings({ fontSize: nextSize });
}


function showUpdateNotice(update) {
  updateDialog.dataset.updateKind = update.kind;
  updateDialog.dataset.releaseUrl = update.releaseUrl || "";
  updateVersion.textContent = update.version ? "Version " + update.version : "";
  updateMessage.textContent = update.message || update.kind === "android"
    ? "Download the Android update now. Android will ask you to confirm installation before replacing this app."
    : "A newer offline-ready version of the hymnal is ready to install.";
  updateInstallButton.textContent = update.kind === "android" ? "Download & install" : "Install update";
  updateInstallButton.disabled = false;
  updateStatus.hidden = true;
  updateStatus.textContent = "";
  if (!updateDialog.open) updateDialog.showModal();
}

async function installAvailableUpdate() {
  updateInstallButton.disabled = true;
  updateStatus.hidden = false;
  updateStatus.textContent = "Preparing the update…";
  try {
    const result = await applyAvailableUpdate(function (message) {
      updateStatus.textContent = message;
    });
    if (result && result.releaseUrl) {
      window.open(result.releaseUrl, "_blank", "noopener,noreferrer");
      updateDialog.close();
    } else if (result && result.reload) {
      updateStatus.textContent = "Restarting with the new version…";
    } else {
      updateStatus.textContent = "The installer is ready. Follow the Android prompts to finish.";
    }
  } catch (error) {
    updateInstallButton.disabled = false;
    updateStatus.textContent = error && error.message
      ? error.message
      : "The update could not be downloaded. Check your connection and try again.";
  }
}

// A programme share link is the site address plus ?program=<id>.
function buildProgrammeShareLink(programId) {
  const link = new URL(window.location.href);
  link.search = "";
  link.hash = "";
  link.searchParams.set("program", String(programId));
  return link.toString();
}

// When someone opens a programme link, read the id from the address bar.
function getProgrammeIdFromLink() {
  return new URLSearchParams(window.location.search).get("program");
}

async function shareLiveAudioProgram(programId) {
  const program = state.liveAudioData.programs.find(item => item.id === programId && item.status === "published");
  if (!program) return;
  // Build a link to THIS programme only, e.g. https://site/hymnals/?program=abc
  const shareData = {
    title: program.title,
    text: "Listen to " + program.title + " from C&S Bible Church.",
    url: buildProgrammeShareLink(program.id)
  };
  try {
    if (navigator.share) {
      await navigator.share(shareData);
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(shareData.text + " " + shareData.url);
      showToast("Programme details copied to clipboard.");
    } else {
      showToast("Sharing is not available on this device.");
    }
  } catch (error) {
    if (error && error.name === "AbortError") return;
    showToast("Could not share this programme.");
  }
}

window.addEventListener("offline", function () {
  if (state.view !== "listen" || !state.selectedLiveAudioProgramId ||
      (!state.liveAudioConnecting && !state.liveAudioListener)) return;
  state.liveAudioJoinError = publicLiveAudioNetworkIssue({ online: false });
  state.liveAudioConnectionStatus = state.liveAudioJoinError.message;
  render();
});

window.addEventListener("online", function () {
  if (state.view !== "listen" || !state.liveAudioJoinError ||
      state.liveAudioJoinError.kind !== "network") return;
  state.liveAudioJoinError = {
    kind: "network",
    message: "Your connection is back online. Tap Retry to rejoin the live broadcast."
  };
  state.liveAudioConnectionStatus = state.liveAudioJoinError.message;
  render();
});

try {
  const _openSeraphPlayer = (slug) => {
    if (!slug) return;
    pushRoute();
    state.seraphPlayerReturnView = state.view === "audio-library" ? "audio-library" : "listen";
    seraphPlayerSlug = String(slug);
    state.view = state.seraphPlayerReturnView;
    state.selectedSeraphTrackSlug = String(slug);
    render();
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  };
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("seraph:open-player", (e) => _openSeraphPlayer(e && e.detail && e.detail.slug));
  }
} catch (_) {}

document.addEventListener("click", function (event) {
  const target = event.target.closest("[data-action]");
  if (!target) {
    return;
  }
  const action = target.dataset.action;
  if (action === "dismiss-update") updateDialog.close();
  else if (action === "open-now-playing") openSeraphNowPlaying();
  else if (action === "stop-now-playing") stopSeraphNowPlaying();
  else if (action === "install-update") installAvailableUpdate();
  else if (action === "save-settings") saveCurrentSettings();
  else if (action === "navigate") navigate(target.dataset.view, target.dataset.category);
  else if (action === "back-to-live-audio") {
    state.selectedSeraphTrackSlug = "";
    seraphPlayerSlug = "";
    const backTo = state.seraphPlayerReturnView === "audio-library" ? "audio-library" : "listen";
    navigate(backTo, backTo === "listen" ? state.liveAudioCategory : "");
  }
  else if (action === "seraph-mode") {
    // Modes set what Next does. Seraph's official embed is cross-origin with no
    // player API and no end-of-track event, so Lightbearer cannot auto-advance
    // or command playback inside it. Switching mode must not reload the iframe
    // (that would stop the sound), so this only updates state and the Next
    // button in place.
    const page = target.closest("[data-seraph-player-page]");
    const mode = writeSeraphPlayMode(target.dataset.mode || "");
    const buttons = page ? Array.prototype.slice.call(page.querySelectorAll('[data-action="seraph-mode"]')) : [];
    buttons.forEach(function (button) {
      const on = button.dataset.mode === mode;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-pressed", on ? "true" : "false");
    });
    if (page) {
      page.setAttribute("data-seraph-play-mode", mode);
      const hint = page.querySelector("[data-seraph-mode-hint]");
      const meta = SERAPH_PLAY_MODES.filter(function (item) { return item.id === mode; })[0];
      if (hint && meta) hint.textContent = meta.hint;
      const index = Number(page.dataset.seraphIndex);
      const count = Number(page.dataset.seraphCount);
      const stepIndex = seraphStepIndex(mode, index, count);
      const slug = stepIndex >= 0 ? seraphSlugAt(stepIndex) : "";
      const nextButton = page.querySelector('[data-action="seraph-next"]');
      if (nextButton) {
        const label = mode === "repeat-one" ? "Replay" : "Next";
        nextButton.dataset.slug = slug;
        nextButton.dataset.label = label;
        nextButton.disabled = !slug;
        nextButton.setAttribute("aria-disabled", slug ? "false" : "true");
        nextButton.setAttribute("aria-label", slug ? (mode === "repeat-one" ? "Replay this track" : "Play the next track") : "No more tracks in this mode");
        const text = nextButton.querySelector("span");
        if (text) text.textContent = label;
      }
      page.setAttribute("data-seraph-next-slug", slug);
    }
  }
  else if (action === "seraph-next") {
    const slug = target.dataset.slug;
    if (slug) window.dispatchEvent(new CustomEvent("seraph:open-player", { detail: { slug } }));
  }
  else if (action === "seraph-like") {
    const slug = String(target.dataset.slug || "");
    const key = "lightbearer-seraph-likes";
    let likes = [];
    try { const raw = localStorage.getItem(key); likes = raw ? JSON.parse(raw) : []; } catch (_) { likes = []; }
    if (!Array.isArray(likes)) likes = [];
    const at = likes.indexOf(slug);
    if (at >= 0) { likes.splice(at, 1); } else if (slug) { likes.push(slug); }
    try { localStorage.setItem(key, JSON.stringify(likes)); } catch (_) {}
    const on = likes.indexOf(slug) >= 0;
    target.classList.toggle("is-on", on);
    target.setAttribute("aria-pressed", on ? "true" : "false");
    target.setAttribute("aria-label", on ? "Remove from favourites" : "Save to favourites");
    const heart = target.querySelector("svg");
    if (heart) heart.setAttribute("fill", on ? "currentColor" : "none");
  }
  else if (action === "seraph-share") {
    // Seraph tracks share the Seraph Media page; church audio shares the app.
    const url = target.dataset.url || "https://www.seraphmedia.com.ng/";
    const title = target.dataset.title ? target.dataset.title + " - Seraph Media" : "Audio on Seraph Media";
    if (navigator.share) {
      navigator.share({ title, text: title, url }).catch(function () {});
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () {
        if (typeof showToast === "function") showToast("Link copied");
      }).catch(function () { window.open(url, "_blank", "noopener"); });
    } else {
      window.open(url, "_blank", "noopener");
    }
  }
  else if (action === "open-book") openBook(target.dataset.book);
  else if (action === "book-back") navigate("library");
  else if (action === "book-prev") turnBookPage(-1);
  else if (action === "book-next") turnBookPage(1);
  else if (action === "book-like") likeCurrentBookPage();
  else if (action === "language") setSettings({ language: target.dataset.language });
  else if (action === "header-search") {
      if (state.view === "home") {
      state.searchOpen = state.query ? true : !state.searchOpen;
    } else {
      state.view = "home";
      state.searchOpen = true;
    }
    render();
    const input = document.getElementById("hymn-search");
    if (input) input.focus();
  } else if (action === "close-search" || action === "clear-home-search") {
    state.query = "";
    try { localStorage.removeItem("lightbearer-search"); } catch (error) {}
    state.searchOpen = false;
    render();
  } else if (action === "open-hymn") openHymn(target.dataset.number);
  else if (action === "filter-live-audio") {
    state.liveAudioCategory = target.dataset.category || "";
    render();
    const selectedFilter = Array.from(main.querySelectorAll('[data-action="filter-live-audio"]')).find(function (button) { return button.dataset.category === state.liveAudioCategory; });
    if (selectedFilter) selectedFilter.focus({ preventScroll: true });
  } else if (action === "open-live-audio") {
    state.selectedSeraphTrackSlug = ""; seraphPlayerSlug = "";
    void openLiveAudioProgram(target.dataset.programId);
  } else if (action === "save-live-audio") {
    void saveLiveAudioForOffline(target.dataset.programId);
  } else if (action === "remove-saved-live-audio") {
    void removeLiveAudioFromOffline(target.dataset.programId);
  } else if (action === "connect-live-audio") {
    void connectLiveAudioProgram(target.dataset.programId);
  } else if (action === "retry-live-audio") {
    retryLiveAudioProgram(target.dataset.programId);
  } else if (action === "disconnect-live-audio") {
    stopLiveAudioConnection();
    state.liveAudioConnectionStatus = "Listening stopped.";
    render();
  } else if (action === "back-to-live-audio") {
    state.selectedSeraphTrackSlug = ""; seraphPlayerSlug = "";
    leaveLiveAudioProgram();
  } else if (action === "share-live-audio") {
    void shareLiveAudioProgram(target.dataset.programId);
  } else if (action === "toggle-audio-playback") {
    const audio = main.querySelector('[data-audio-player="' + target.dataset.playerType + '"]');
    void toggleAudioPlayback(audio).catch(function () {
      showToast("Audio could not start. Check your connection and try again.");
    });
  } else if (action === "return-to-live-audio") {
    returnToLiveAudio(main.querySelector('[data-audio-player="live"]'));
  } else if (action === "switch-audio-program") {
    const neighbourId = liveAudioNeighbourId(Number(target.dataset.direction || 0));
    if (neighbourId) void openLiveAudioProgram(neighbourId);
  } else if (action === "toggle-audio-mute") {
    toggleAudioMute(main.querySelector('[data-audio-player="' + target.dataset.playerType + '"]'));
  } else if (action === "audio-reaction") {
    void handleLiveAudioReaction(target.dataset.programId, target.dataset.reaction, target);
  }
  else if (action === "toggle-programme-description") {
    const programId = target.dataset.programId;
    state.programmeDescriptionsExpanded[programId] = !state.programmeDescriptionsExpanded[programId];
    render();
    const descriptionButtons = Array.from(main.querySelectorAll('[data-action="toggle-programme-description"]'));
    const nextButton = descriptionButtons.find(function (button) { return button.dataset.programId === programId; });
    if (nextButton) nextButton.focus();
  }
  else if (action === "open-service-plan") openServicePlan(target.dataset.planId);
  else if (action === "close-service-plan") closeServicePlan();
  else if (action === "open-service-aim") openServiceAim(target.dataset.planId, target.dataset.hymnId);
  else if (action === "close-service-aim") closeServiceAim();
  else if (action === "open-programme") openProgrammePost(target.dataset.programId);
  else if (action === "close-programme") closeProgrammePost();
  else if (action === "filter-programme-category") showProgrammeCategory(target.dataset.category);
  else if (action === "clear-programme-category") showProgrammeCategory("");
  else if (action === "cast-programme-vote") castPublicProgrammeVote(target.dataset.programId, target.dataset.choice);
  else if (action === "back") {
    if (state.view === "reader" && window.history && window.history.state && window.history.state.hymnReader) {
      window.history.back();
      return;
    }
    state.view = state.readerReturnView;
    render();
    window.scrollTo(0, 0);
  } else if (action === "favorite") {
    const result = toggleFavorite(target.dataset.number);
    render();
    showToast(result.isFavorite ? "Added to Favorites." : "Removed from Favorites.");
    if (!result.persisted) showToast("Favorite changed for now, but browser storage is unavailable.");
  }
  else if (action === "clear-filters") {
    state.query = "";
    render();
  } else if (action === "font-increase") adjustFont(1);
  else if (action === "font-decrease") adjustFont(-1);
  else if (action === "theme") setSettings({ theme: target.dataset.theme }, state.view !== "settings");
  else if (action === "accent") setSettings({ accent: target.dataset.accent }, state.view !== "settings");
  else if (action === "copy-lyrics") void copyText(target.dataset.text || "");
  else if (action === "share-channel") {
    const hymn = state.hymns.find(function (item) { return item.hymn_number === Number(target.dataset.number); });
    if (hymn) { const text = hymnText(hymn, state.settings.language); const url = window.location.href; const base = target.dataset.channel === "whatsapp" ? "https://wa.me/?text=" : target.dataset.channel === "telegram" ? "https://t.me/share/url?url=" + encodeURIComponent(url) + "&text=" : "https://www.facebook.com/sharer/sharer.php?u=" + encodeURIComponent(url) + "&quote="; window.open(base + (target.dataset.channel === "telegram" ? encodeURIComponent(text) : encodeURIComponent(text + "\n" + url)), "_blank", "noopener"); }
  }
  else if (action === "save-text") downloadText(target.dataset.text || "", target.dataset.filename || "hymn.txt");
  else if (action === "save-pdf") { window.print(); }
  else if (action === "toggle-theme") setSettings({ theme: state.settings.theme === "dark" ? "light" : "dark" });
});

document.addEventListener("keydown", function (event) {
});

document.addEventListener("input", function (event) {
  if (event.target.matches("[data-audio-seek]")) {
    if (event.target.dataset.audioSeek !== "live") {
      seekAudioPlayer(main.querySelector('[data-audio-player="' + event.target.dataset.audioSeek + '"]'), event.target.value);
    }
  } else if (event.target.matches("[data-audio-volume]")) {
    setAudioPlayerVolume(main.querySelector('[data-audio-player="' + event.target.dataset.audioVolume + '"]'), event.target.value);
  } else if (event.target.matches("[data-seraph-library-input]")) {
    // Audio Library has its own search. Only the Seraph grid re-renders, so the
    // field keeps focus while 3,876 cards filter down.
    state.seraphLibraryQuery = event.target.value;
    try { if (seraphEmbeddedController) seraphEmbeddedController.setQuery(event.target.value); } catch (_) {}
  } else if (event.target.matches("[data-live-audio-search]")) {
    state.liveAudioQuery = event.target.value;
    // one search for the whole list: also narrow the Seraph tracks below the
    // church recordings, without refetching anything
    try { if (seraphEmbeddedController) seraphEmbeddedController.setQuery(event.target.value); } catch (_) {}
    render();
    const input = document.getElementById("live-audio-search");
    if (input) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    }
  } else if (event.target.id === "hymn-search") {
    const start = event.target.selectionStart == null ? event.target.value.length : event.target.selectionStart;
    const end = event.target.selectionEnd == null ? event.target.value.length : event.target.selectionEnd;
    updateSearch(event.target.value, start, end);
  } else if (event.target.id === "settings-font-size") {
    const size = Number(event.target.value);
    state.settings = Object.assign({}, state.settings, { fontSize: size });
    applyPreferences();
    const label = document.getElementById("settings-font-value");
    const preview = main.querySelector(".setting-preview");
    if (label) label.textContent = size + " px";
    if (preview) preview.style.setProperty("--hymn-size", size + "px");
  }
});

document.addEventListener("change", function (event) {
  if (event.target.matches("[data-live-audio-category]")) {
    state.liveAudioCategory = event.target.value;
    render();
    return;
  }
  if (!event.target.matches("[data-live-audio-programme]")) return;
  state.liveAudioProgramme = event.target.value;
  render();
  const programmeSelect = document.getElementById("live-audio-programme");
  if (programmeSelect) programmeSelect.focus({ preventScroll: true });
});

document.addEventListener("submit", function (event) {
  if (event.target.matches("[data-audio-comment-form]")) {
    event.preventDefault();
    void handleLiveAudioComment(event.target);
  } else if (event.target.matches("[data-search-form]")) {
    event.preventDefault();
    if (state.view !== "home") state.view = "home";
    render();
    window.scrollTo(0, 0);
  }
});

if ("serviceWorker" in navigator) window.addEventListener("load", function(){navigator.serviceWorker.register("./service-worker.js").catch(function(){});});

if ("serviceWorker" in navigator) window.addEventListener("load", function(){navigator.serviceWorker.register("./service-worker.js").catch(function(){});});

if (window.matchMedia) {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", function () { if (state.settings.theme === "system") applyPreferences(); });
}

window.addEventListener("online", function () {
  if (state.view !== "listen") return;
  state.liveAudioError = "";
  startLiveAudioRefresh();
  void refreshLiveAudioData();
});

async function openProgrammeFromLink() {
  const programId = getProgrammeIdFromLink();
  if (!programId) return;
  // Never let the deep-link load hang: give the refresh a bounded wait, then
  // fall through to a clear message instead of an endless loading state.
  let timer = null;
  const limit = new Promise(function (resolve) {
    timer = window.setTimeout(resolve, 12000);
  });
  try {
    await Promise.race([refreshLiveAudioData(), limit]);
  } catch (error) {
    showToast("Could not load this programme. Check the connection and try again.");
    return;
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
  const programs = (state.liveAudioData && state.liveAudioData.programs) || [];
  const exists = programs.some(function (item) { return item.id === programId; });
  if (exists) {
    void openLiveAudioProgram(programId);
  } else {
    showToast("This programme link is no longer available.");
  }
}

async function boot() {
  installHardwareBack();
  try {
    const results = await Promise.all([getAllHymns(), getMemberContent()]);
    state.hymns = results[0];
    state.publicContent = results[1];
    render();
    refreshProgrammeInteractions();
    shell.hidden = false;
    finishSplash();
    initializeUpdates({ onAvailable: showUpdateNotice });
    await openProgrammeFromLink();
  } catch (error) {
    shell.hidden = false;
    header.innerHTML = "";
    main.innerHTML = '<section class="page empty-state" role="alert"><h1>Hymns could not be loaded</h1><p>Refresh this page to try again.</p></section>';
    nav.innerHTML = "";
    finishSplash();
  }
}

boot();

// The Seraph catalog is deliberately NOT fetched here. Wale's rule: the app
// loads all of it, but only while the Audio Library page is open. Opening the
// library mounts #audio-library-root, and initEmbeddedSeraphTracks() runs the
// whole sweep with a spinner and percentage; leaving the page stops it. Nothing
// preloads Seraph from home, Listen, the hymn reader or Forms.
