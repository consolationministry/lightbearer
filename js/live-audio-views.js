import { liveAudioCounts, liveAudioReactionSelected } from "./live-audio-data.js";
import { publicLiveAudioConnectionMessage } from "./live-audio-status.js";

function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, function (character) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[character];
  });
}

function radioIcon(className) {
  return '<svg class="' + (className || "") + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v10a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5z"/><path d="m7 5 10-3M8 10h.01M12 10h.01M16 10h.01M8 15h8"/><circle cx="8" cy="15" r="1.8"/></svg>';
}

function formattedDate(value) {
  if (!value) return "";
  const date = new Date(value.length === 10 ? value + "T12:00:00" : value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(date);
}

function formattedTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
}

function mediaMarkup(program, className) {
  if (program.imageUrl) {
    return '<div class="' + className + '"><img src="' + escapeHtml(program.imageUrl) + '" alt="" loading="lazy"></div>';
  }
  return '<div class="' + className + '"><span class="audio-program-card-placeholder">' + radioIcon() + '</span></div>';
}

function programMeta(program) {
  const items = [];
  if (program.speaker) items.push("<span>" + escapeHtml(program.speaker) + "</span>");
  if (program.date) items.push("<span>" + escapeHtml(formattedDate(program.date)) + "</span>");
  if (program.venue) items.push("<span>" + escapeHtml(program.venue) + "</span>");
  if (program.onAir && program.listenCount) items.push("<span>" + escapeHtml(program.listenCount) + " listening</span>");
  return items.length ? '<div class="audio-program-meta">' + items.join("") + "</div>" : "";
}

function programCard(program, isLive) {
  return '<article class="audio-program-card" data-testid="audio-program-' + escapeHtml(program.id) + '">' +
    mediaMarkup(program, "audio-program-card-media") +
    (isLive ? '<span class="live-audio-badge is-live">On air</span>' : "") +
    '<div class="audio-program-card-body"><span class="audio-program-meta"><span>' + escapeHtml(program.category) + "</span></span>" +
    '<h3>' + escapeHtml(program.title) + "</h3>" + programMeta(program) +
    '<button class="' + (isLive ? "button-primary" : "button-secondary") + '" type="button" data-action="open-live-audio" data-program-id="' + escapeHtml(program.id) + '">' +
    (isLive ? "Listen now" : "View program") + "</button></div></article>";
}

function emptyState(title, message) {
  return '<div class="audio-empty-state">' + radioIcon() + "<h3>" + escapeHtml(title) + "</h3><p>" + escapeHtml(message) + "</p></div>";
}

function audioLibraryArtwork(program, className) {
  if (program && program.imageUrl) {
    return '<div class="' + className + '"><img src="' + escapeHtml(program.imageUrl) + '" alt="" loading="lazy"></div>';
  }
  return '<div class="' + className + ' audio-library-art-placeholder"><span class="audio-library-art-glow"></span><img src="./assets/church-logo-placeholder.png" alt="" loading="lazy"></div>';
}

function audioLibrarySaveControl(program, data, isSaved, isSavedFilter) {
  const isSaving = data.savingProgramIds && data.savingProgramIds.has(program.id);
  if (isSaved && isSavedFilter) {
    return '<button class="audio-library-save audio-library-remove-save" type="button" data-action="remove-saved-live-audio" data-program-id="' + escapeHtml(program.id) + '">Remove</button>';
  }
  if (isSaved) return '<span class="audio-library-saved-mark" aria-label="Saved for offline listening">Saved</span>';
  if (!program.recordingUrl || !program.recordingPath) return "";
  return '<button class="audio-library-save" type="button" data-action="save-live-audio" data-program-id="' + escapeHtml(program.id) + '"' +
    (isSaving ? " disabled" : "") + ' aria-label="' + (isSaving ? "Saving " : "Save ") + escapeHtml(program.title) + ' for offline listening">' +
    (isSaving ? "Saving…" : "Save") + '</button>';
}

function audioLibraryProgramRow(program, data, isSaved, isSavedFilter) {
  const isLive = Boolean(program.onAir && program.liveSessionId);
  const meta = [program.speaker, program.date ? formattedDate(program.date) : "", program.venue]
    .filter(Boolean);
  if (isLive && program.listenCount) meta.push(program.listenCount + " listening");
  return '<article class="audio-library-row" data-testid="audio-program-' + escapeHtml(program.id) + '">' +
    audioLibraryArtwork(program, "audio-library-row-art") +
    '<div class="audio-library-row-body"><div class="audio-library-row-copy"><div class="audio-library-row-kicker"><span>' + escapeHtml(program.category) + '</span>' +
    (isLive ? '<span class="audio-library-live-label"><i></i> Live</span>' : program.recordingUrl || isSaved ? '<span class="audio-library-recorded-label">' + (isSaved ? "Saved offline" : "Recorded") + '</span>' : "") + '</div>' +
    '<h3>' + escapeHtml(program.title) + '</h3>' +
    (meta.length ? '<p class="audio-library-row-meta">' + meta.map(escapeHtml).join(' <span aria-hidden="true">·</span> ') + '</p>' : "") +
    '</div><div class="audio-library-row-actions">' + audioLibrarySaveControl(program, data, isSaved, isSavedFilter) +
    '<button class="audio-library-row-play" type="button" data-action="open-live-audio" data-program-id="' + escapeHtml(program.id) + '" aria-label="' + (isLive ? "Listen to " : program.recordingUrl || isSaved ? "Listen to recording of " : "Open ") + escapeHtml(program.title) + '">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 9 6-9 6z"/></svg></button></div></div></article>';
}

const AUDIO_WAVE_BAR_COUNT = 96;

// Deterministic, smooth pseudo-audio envelope: quiet passages stay short, loud
// passages reach tall bars. Same shape every render, so bars never jump.
function audioWaveformHeights(count) {
  const total = count || AUDIO_WAVE_BAR_COUNT;
  const heights = [];
  let seed = 1103515245;
  for (let index = 0; index < total; index += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = (seed / 4294967295);
    const phrase = 0.5 + 0.5 * Math.sin(index / 9.5) * Math.cos(index / 23.0);
    const swell = 0.5 + 0.5 * Math.sin(index / 3.1 + 1.7);
    const quietGap = (index % 31 > 26) ? 0.25 : 1;
    const level = (0.18 + 0.82 * (0.45 * phrase + 0.35 * swell + 0.2 * noise)) * quietGap;
    heights.push(Math.max(6, Math.min(100, Math.round(level * 100))));
  }
  return heights;
}

function audioWaveformBars() {
  return audioWaveformHeights(AUDIO_WAVE_BAR_COUNT).map(function (height, index) {
    return '<span style="--i:' + index + ';height:' + height + '%"></span>';
  }).join("");
}

function publicStreamOfflineSaved(data) {
  return Array.isArray(data.savedPrograms) ? data.savedPrograms : [];
}

function liveEndedBanner(program) {
  const canSave = Boolean(program.recordingUrl && program.recordingPath);
  const saveButton = canSave
    ? '<button type="button" class="audio-live-ended-save" data-action="save-live-audio" data-program-id="' + escapeHtml(program.id) + '">Save / download recording</button>'
    : '<span class="audio-live-ended-pending">The recording is still being prepared. Check back shortly.</span>';
  return '<div class="audio-live-ended-banner" role="status" aria-live="polite">' +
    '<span class="audio-live-ended-icon" aria-hidden="true">■</span>' +
    '<div><strong>This programme has ended</strong>' +
    '<span>' + escapeHtml(program.title) + ' is no longer streaming. Thank you for listening.</span>' +
    '<div class="audio-live-ended-actions">' + saveButton + '</div></div></div>';
}

function liveEndingSpinner() {
  return '<div class="audio-live-ending" role="status" aria-live="polite"><span class="audio-stream-loading-ring" aria-hidden="true"></span><p>Wrapping up the broadcast…</p></div>';
}

function audioPlayerButton(playerType, action, label, icon) {
  return '<button class="audio-player-control audio-player-' + action + '" type="button" data-action="' + action + '" data-player-type="' + playerType + '" aria-label="' + label + '">' +
    '<span data-audio-control-icon aria-hidden="true">' + icon + '</span></button>';
}

export function renderLiveAudioPage(data, query, category, programmeFilter) {
  const isLiveFilter = category === "__live__";
  const isSavedFilter = category === "__saved__";
  const savedPrograms = Array.isArray(data.savedPrograms) ? data.savedPrograms : [];
  const savedProgramIds = new Set(savedPrograms.map(function (program) { return program.id; }));
  const publishedPrograms = data.programs.filter(function (program) { return program.status === "published"; });
  const allPrograms = isSavedFilter ? savedPrograms : publishedPrograms;
  const now = Date.now();
  const isUpcoming = function (program) {
    const startsAt = new Date(program.date || "").getTime();
    return !program.onAir && Number.isFinite(startsAt) && startsAt >= now;
  };
  const livePrograms = allPrograms.filter(function (program) { return program.onAir && program.liveSessionId; });
  const upcomingPrograms = allPrograms.filter(isUpcoming).sort(function (a, b) { return new Date(a.date).getTime() - new Date(b.date).getTime(); });
  const pastPrograms = allPrograms.filter(function (program) { return !program.onAir && !isUpcoming(program) && (program.recordingUrl || savedProgramIds.has(program.id)); });
  const programs = isLiveFilter ? livePrograms.concat(upcomingPrograms) : isSavedFilter ? savedPrograms : pastPrograms;
  const normalizedQuery = String(query || "").trim().toLocaleLowerCase();
  const selectedCategory = isLiveFilter || isSavedFilter ? "" : String(category || "");
  // Programme dropdown only narrows church recordings. Seraph tracks always
  // stay in the same list below them, filtered by the shared search.
  const selectedProgramme = isLiveFilter || isSavedFilter ? "" : String(programmeFilter || "");
  const programmeOptions = !isLiveFilter && !isSavedFilter
    ? Array.from(new Set(programs.map(function (program) { return String(program.category || ""); })))
      .filter(function (item) { return item && item.toLocaleLowerCase() !== "live"; })
      .sort(function (a, b) { return a.localeCompare(b); })
    : [];
  const formalPrograms = programs.filter(function (program) {
    const matchesQuery = !normalizedQuery || (program.title + " " + program.category + " " + program.speaker + " " + program.description).toLocaleLowerCase().includes(normalizedQuery);
    const matchesCategory = !selectedCategory || program.category === selectedCategory;
    const matchesProgramme = !selectedProgramme || program.category === selectedProgramme;
    return matchesQuery && matchesCategory && matchesProgramme;
  });
  const categoryOptions = Array.from(new Set(programs.map(function (program) { return program.category; })))
    .filter(function (item) { return item.toLocaleLowerCase() !== "live"; })
    .sort(function (a, b) { return a.localeCompare(b); });
  const filterMarkup = "";
  const feature = isSavedFilter || isLiveFilter ? null : formalPrograms[0] || null;
  const waveformHeights = [22, 40, 28, 61, 38, 76, 31, 53, 88, 45, 68, 36, 96, 55, 73, 41, 83, 33, 62, 26, 49, 19, 37, 17];
  const waveform = waveformHeights.map(function (height) { return '<span style="height:' + height + '%"></span>'; }).join("");
  const featureMarkup = isSavedFilter || isLiveFilter
    ? ""
    : feature
    ? '<section class="audio-library-feature" aria-label="' + (livePrograms.length ? "Live programme" : "Featured programme") + '">' +
      audioLibraryArtwork(feature, "audio-library-feature-art") +
      '<div class="audio-library-feature-copy"><div class="audio-library-feature-status">' +
      (feature.onAir && feature.liveSessionId ? '<span class="audio-library-live-pill"><i></i> LIVE</span>' : feature.recordingUrl ? '<span class="audio-library-feature-pill">RECORDED BROADCAST</span>' : '<span class="audio-library-feature-pill">FEATURED PROGRAMME</span>') +
      '<span class="audio-library-church-label">C&S Bible Church</span></div>' +
      '<h1>' + escapeHtml(feature.title) + '</h1>' +
      '<p class="audio-library-feature-subtitle">' + escapeHtml(feature.speaker || "Worship · Word · Fellowship") + '</p>' +
      '<div class="audio-library-feature-meta">' + (feature.date ? '<span>' + escapeHtml(formattedDate(feature.date)) + '</span>' : "") +
      (feature.venue ? '<span>' + escapeHtml(feature.venue) + '</span>' : "") + '</div>' +
      '<div class="audio-library-feature-controls"><button class="audio-library-feature-play" type="button" data-action="open-live-audio" data-program-id="' + escapeHtml(feature.id) + '">' +
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m8 5 12 7-12 7z"/></svg>' + (feature.onAir && feature.liveSessionId ? "Listen now" : feature.recordingUrl ? "Play recording" : "Open programme") + '</button>' +
      '<div class="audio-library-waveform" aria-hidden="true">' + waveform + '</div>' +
      (feature.onAir && feature.listenCount ? '<span class="audio-library-listener-count">' + escapeHtml(feature.listenCount) + ' listening</span>' : "") +
      '</div></div></section>'
    : '<section class="audio-library-feature audio-library-feature-empty" aria-label="Church audio library">' +
      audioLibraryArtwork(null, "audio-library-feature-art") +
      '<div class="audio-library-feature-copy"><span class="audio-library-feature-pill">CHURCH AUDIO</span><h1>Listen together, wherever you are.</h1>' +
      '<p class="audio-library-feature-subtitle">Published services and programmes from C&S Bible Church will appear here.</p>' +
      '<div class="audio-library-feature-controls"><div class="audio-library-waveform" aria-hidden="true">' + waveform + '</div></div></div></section>';
  // One list, church recordings first. In the default view the Seraph tracks
  // continue directly after the church rows in the same list, below the same
  // single search. Programme dropdown only narrows church recordings.
  const showSeraphInList = !isLiveFilter && !isSavedFilter;
  const rowPrograms = formalPrograms;
  const liveRows = isLiveFilter ? formalPrograms.filter(function (program) { return program.onAir && program.liveSessionId; }) : [];
  const upcomingRows = isLiveFilter ? formalPrograms.filter(isUpcoming) : [];
  const seraphSlot = showSeraphInList
    ? '<div id="audio-library-root" class="audio-library-seraph-slot" data-seraph-slot="grid" data-seraph-query="' + escapeHtml(query) + '" aria-label="Seraph Media audio"></div>'
    : "";
  const listContent = isLiveFilter
    ? ((liveRows.length ? '<div class="audio-library-list">' + liveRows.map(function (program) { return audioLibraryProgramRow(program, data, savedProgramIds.has(program.id), false); }).join("") + '</div>' : "") + (upcomingRows.length ? '<h3 class="audio-library-upcoming-heading">Upcoming</h3><div class="audio-library-list" aria-live="polite">' + upcomingRows.map(function (program) { return audioLibraryProgramRow(program, data, savedProgramIds.has(program.id), false); }).join("") + '</div>' : "") || '<div class="audio-library-empty"><h3>No live or upcoming programmes</h3><p>Scheduled programmes and live broadcasts will appear here.</p></div>')
    : rowPrograms.length
    ? '<div class="audio-library-list" aria-live="polite">' + rowPrograms.map(function (program) {
      return audioLibraryProgramRow(program, data, savedProgramIds.has(program.id), isSavedFilter);
    }).join("") + seraphSlot + '</div>'
    : '<div class="audio-library-empty" aria-live="polite"><span class="audio-library-empty-icon">' + radioIcon() + '</span><h3>' +
      (data.loading && !isSavedFilter ? "Loading programmes" : programs.length ? "No programmes match" : isSavedFilter ? "No saved programmes yet" : isLiveFilter ? "No live or upcoming programmes" : "No recordings yet") + '</h3><p>' +
      (data.loading && !isSavedFilter ? "Checking for current broadcasts and published programmes…" : isSavedFilter ? "Save a recording to keep it on this device for offline listening." : isLiveFilter ? "Scheduled programmes and live broadcasts will appear here." : rowPrograms.length || livePrograms.length ? "Try another title or category." : "Past recordings will appear here once a programme has ended.") + '</p></div>' + (showSeraphInList ? '<div class="audio-library-list" aria-live="polite">' + seraphSlot + '</div>' : "");
  const libraryLoadingOverlay = data.loading
    ? '<p class="audio-library-loading" role="status" aria-live="polite">Loading…</p>'
    : "";
  return '<section class="page live-audio-page audio-library-page">' + libraryLoadingOverlay +
    '<header class="audio-library-header"><div class="audio-library-header-inner">' +
    '<button class="audio-library-brand" type="button" data-action="navigate" data-view="home" aria-label="Go to Home"><img src="./assets/church-logo-placeholder.png" alt="" width="48" height="48"><span><strong>C&S Bible Church</strong><small>Audio Stream</small></span></button>' +
    '<div class="audio-library-header-actions"><a class="audio-library-header-icon" href="#live-audio-search" aria-label="Jump to programme search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.2 4.2"/></svg></a>' +
    '<button class="audio-library-header-icon" type="button" data-action="navigate" data-view="programs" aria-label="Upcoming programmes"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg></button>' +
    '<button class="audio-library-avatar" type="button" data-action="navigate" data-view="settings" aria-label="Open profile and settings">C</button></div></div></header>' +
    '<div class="audio-library-content">' + (data.error && !isSavedFilter ? '<p class="audio-service-error" role="alert">' + escapeHtml(data.error) + '</p>' : "") +
    featureMarkup +
    '<section class="audio-library-section" aria-labelledby="audio-library-heading"><div class="audio-library-section-heading"><div><p class="audio-library-overline">CHURCH AUDIO</p><h2 id="audio-library-heading">' + (isSavedFilter ? "Saved" : isLiveFilter ? "Live and upcoming" : "Past recordings") + '</h2></div><span class="audio-library-program-count">' + formalPrograms.length + '</span></div>' +
    (isLiveFilter || isSavedFilter ? "" :
    '<div class="audio-library-programme-wrap"><label class="sr-only" for="live-audio-programme">Programme</label><select class="audio-library-programme" id="live-audio-programme" data-live-audio-programme><option value="">All programmes</option>' +
    programmeOptions.map(function (option) { return '<option value="' + escapeHtml(option) + '"' + (option === selectedProgramme ? " selected" : "") + ">" + escapeHtml(option) + "</option>"; }).join("") +
    '</select></div>') +
    '<div class="audio-library-search-wrap"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.2 4.2"/></svg><label class="sr-only" for="live-audio-search">Search programmes</label><input class="audio-library-search" id="live-audio-search" type="search" value="' + escapeHtml(query) + '" placeholder="Search audio, ministers…" data-live-audio-search></div>' +
    listContent +
    '</section></div>' +
    '<nav class="audio-library-bottom-nav" aria-label="Church audio navigation">' +
    '<button class="audio-library-nav-button" type="button" data-action="navigate" data-view="home"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/></svg><span>Home</span></button>' +
    '<button class="audio-library-nav-button" type="button" data-action="navigate" data-view="home"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22z"/><path d="M4 5.5v14A2.5 2.5 0 0 1 6.5 17H20"/></svg><span>Library</span></button>' +
    '<button class="audio-library-nav-button audio-library-nav-live' + (isLiveFilter ? ' is-active' : '') + '" type="button" data-action="navigate" data-view="listen" data-category="__live__"' + (isLiveFilter ? ' aria-current="page"' : '') + '><span class="audio-library-nav-play"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m8 5 12 7-12 7z"/></svg></span><span>Listing</span></button>' +
    '<button class="audio-library-nav-button audio-library-nav-listen' + (!isLiveFilter ? ' is-active' : '') + '" type="button" data-action="navigate" data-view="listen" data-category=""' + (!isLiveFilter ? ' aria-current="page"' : '') + '><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 9 6-9 6z"/></svg><span>Audio Library</span></button>' +
    '<button class="audio-library-nav-button" type="button" data-action="navigate" data-view="programs"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg><span>Programmes</span></button>' +
    '<button class="audio-library-nav-button" type="button" data-action="navigate" data-view="settings"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg><span>Profile</span></button>' +
    '</nav></section>';
}

export function renderLiveAudioListener(data, programId, options) {
  const opts = options || {};
  const program = data.programs.find(function (item) { return item.id === programId && item.status === "published"; });
  const header = '<header class="audio-listener-header"><button class="audio-listener-back" type="button" data-action="back-to-live-audio" aria-label="Back to programme library"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>' +
    '<span class="audio-listener-now" aria-hidden="true">NOW PLAYING</span><div class="audio-listener-brand"><img src="./assets/church-logo-placeholder.png" alt="" width="42" height="42"><span><strong>C&S Bible Church</strong><small>Audio Stream</small></span></div>' +
    '<button class="audio-listener-header-profile" type="button" data-action="navigate" data-view="settings" aria-label="Open profile and settings"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg></button></header>';
  if (!program) {
    return '<section class="page audio-listener-page">' + header + '<div class="audio-listener-content">' +
      emptyState("Programme not found", "It may have been removed or saved as a draft.") + '</div></section>';
  }
  const counts = liveAudioCounts(data, program.id);
  const comments = data.comments.filter(function (comment) { return comment.programId === program.id; }).slice(-12).reverse();
  const isLive = program.onAir && Boolean(program.liveSessionId);
  const joinError = opts.joinError && typeof opts.joinError.message === "string" ? opts.joinError : null;
  const joinStatus = opts.status || (opts.connecting ? "connecting" : "connected");
  const showJoinOverlay = (isLive || opts.broadcastOffline) && (joinError || opts.connecting || opts.broadcastOffline ||
    ["connecting", "connected", "reconnecting", "disconnected"].includes(joinStatus));
  const retryingOffline = Boolean(opts.broadcastOffline);
  const joinOverlay = showJoinOverlay
    ? '<div class="audio-live-join-overlay" role="' + (joinError ? "alert" : "status") + '" aria-live="' + (joinError ? "assertive" : "polite") + '">' +
      '<div class="audio-live-join-panel">' +
      (joinError
        ? '<span class="audio-live-join-error-mark" aria-hidden="true">!</span>'
        : '<span class="audio-stream-loading-ring" aria-hidden="true"></span>') +
      (retryingOffline ? '<p class="audio-live-join-message">Broadcast went offline, will be back soon</p>' :
        joinError ? '<p class="audio-live-join-message">' + escapeHtml(joinError.message) + '</p>' : '<span class="sr-only">Audio reconnecting</span>') +
      (joinError
        ? '<button class="audio-live-join-retry" type="button" data-action="retry-live-audio" data-program-id="' + escapeHtml(program.id) + '">' +
          (joinError.kind === "network" ? "Retry connection" : "Try again") + '</button>'
        : "") +
      '</div></div>'
    : "";
  const savedProgramIds = new Set((data.savedPrograms || []).map(function (item) { return item.id; }));
  const isSavedOffline = savedProgramIds.has(program.id);
  const offlinePlayback = Boolean(opts.offlinePlayback);
  const listenerCount = Math.max(0, Number(program.listenCount) || 0);
  const recordingDuration = Number(program.recordingDurationSeconds);
  const recordingDurationSeconds = Number.isFinite(recordingDuration) && recordingDuration > 0
    ? recordingDuration
    : 0;
  const liveSegments = (Array.isArray(program.liveSegments) ? program.liveSegments : [])
    .filter(function (segment) { return segment && segment.url; })
    .map(function (segment) {
      return {
        index: Number(segment.index),
        durationSeconds: Number(segment.durationSeconds),
        url: String(segment.url)
      };
    });
  const meta = [program.date ? formattedDate(program.date) : "", program.venue].filter(Boolean).map(escapeHtml);
  const artwork = program.imageUrl
    ? '<div class="audio-listener-art audio-listener-square audio-listener-disc"><img class="audio-listener-disc-image" src="' + escapeHtml(program.imageUrl) + '" alt="" loading="eager"></div>'
    : '<div class="audio-listener-art audio-listener-art-empty audio-listener-square audio-listener-disc"><span class="audio-listener-art-placeholder">' + radioIcon() + '</span></div>';
  const skipBackIcon = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M11 18V6l-8.5 6zM19.5 18V6L11 12z"/></svg>';
  const skipForwardIcon = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6z"/></svg>';
  const skipButton = function (playerType, direction, label, icon) {
    const neighbour = direction < 0 ? opts.previousProgramId : opts.nextProgramId;
    return '<button class="audio-listener-skip" type="button" aria-label="' + label + '"' +
      (neighbour ? ' data-action="switch-audio-program" data-direction="' + direction + '"' : " disabled") + '>' + icon + '</button>';
  };
  const bigPlayButton = function (playerType, label, icon) {
    return '<button class="audio-player-control audio-player-toggle-audio-playback audio-listener-play" type="button" data-action="toggle-audio-playback" data-player-type="' + playerType + '" aria-label="' + label + '"><span data-audio-control-icon aria-hidden="true">' + icon + '</span></button>';
  };
  const muteButton = function (playerType) {
    return '<button class="audio-player-control audio-player-toggle-audio-mute audio-listener-mute" type="button" data-action="toggle-audio-mute" data-player-type="' + playerType + '" aria-label="Mute audio"><span data-audio-control-icon aria-hidden="true">◖))</span></button>';
  };
  const volumeControl = function (playerType, label) {
    return '<label class="audio-player-volume"><span class="sr-only">Volume</span><input type="range" min="0" max="100" step="1" value="100" data-audio-volume="' + playerType + '" aria-label="' + label + '"></label>';
  };
  const timesRow = function (playerType, middle) {
    return '<div class="audio-listener-times"><output class="audio-listener-time" data-audio-current-time="' + playerType + '">0:00</output>' + (middle || "") +
      '<output class="audio-listener-time" data-audio-duration="' + playerType + '">--:--</output></div>';
  };
  const endedNotice = opts.liveEnding && !isLive ? liveEndingSpinner() : (opts.liveEnded && !isLive ? liveEndedBanner(program) : "");
  const openingOverlay = opts.opening && isLive
    ? '<div class="audio-stream-loading-overlay" role="status" aria-live="polite"><div class="audio-stream-loading-panel"><span class="audio-stream-loading-ring" aria-hidden="true"></span><p>searching for the stream</p></div></div>'
    : "";
  const player = isLive
    ? '<section class="audio-player audio-listener-player" aria-label="Live audio player"><div class="audio-listener-player-heading"><span class="audio-listener-player-live"><i></i> LIVE AUDIO</span><span class="audio-listener-player-caption">' +
      ("Live broadcast audio") + '</span></div>' +
      '<audio class="audio-listener-audio-source" autoplay playsinline muted="false" preload="none" data-live-audio-player data-audio-player="live" data-live-audio-segments="' + escapeHtml(JSON.stringify(liveSegments)) + '" aria-hidden="true" tabindex="-1" aria-label="Listen to ' + escapeHtml(program.title) + '"></audio>' +
      '<div class="audio-listener-controls" data-audio-player-controls="live">' +
      '<div class="audio-listener-waveform" data-audio-waveform="live" data-audio-waveform-seek role="img" aria-label="Live waveform and rewind timeline">' + audioWaveformBars() + '</div>' +
      '<input class="audio-listener-seek" type="range" min="0" max="1000" step="1" value="1000" data-audio-seek="live" aria-label="Rewind live broadcast" disabled>' +
      timesRow("live", '<span class="audio-listener-timer" data-audio-listen-timer aria-live="polite"></span>') +
      '<div class="audio-listener-transport">' + skipButton("live", -1, "Previous programme", skipBackIcon) +
      bigPlayButton("live", "Pause live audio", "Ⅱ") + skipButton("live", 1, "Next programme", skipForwardIcon) + '</div>' +
      '<div class="audio-listener-secondary"><button class="audio-player-live-return" type="button" data-action="return-to-live-audio" aria-label="Return to live audio" hidden>LIVE</button>' +
      muteButton("live") + volumeControl("live", "Live audio volume") + '</div>' +
      '</div>' +
      '<p class="audio-player-note" data-live-audio-status aria-live="polite"><span class="sr-only">Live audio status</span></p>' +
      '</section>'
    : program.recordingUrl
      ? '<section class="audio-player audio-listener-player" aria-label="Recorded audio player"><div class="audio-listener-player-heading"><span class="audio-listener-recorded">RECORDED BROADCAST</span><span class="audio-listener-player-caption">Listen to the full service</span></div>' +
        '<audio class="audio-listener-audio-source" crossorigin="anonymous" playsinline preload="metadata" data-recorded-audio-player data-audio-player="recorded" data-recording-duration-seconds="' + recordingDurationSeconds + '" src="' + escapeHtml(program.recordingUrl) + '" aria-hidden="true" tabindex="-1" aria-label="Play recording of ' + escapeHtml(program.title) + '"></audio>' +
        '<div class="audio-listener-controls" data-audio-player-controls="recorded">' +
        '<div class="audio-listener-waveform" data-audio-waveform="recorded" data-audio-waveform-seek role="img" aria-label="Recording waveform; highlighted bars show playback progress">' + audioWaveformBars() + '</div>' +
        '<input class="audio-listener-seek" type="range" min="0" max="1000" step="1" value="0" data-audio-seek="recorded" aria-label="Seek through recording" disabled>' +
        timesRow("recorded") +
        '<div class="audio-listener-transport">' + skipButton("recorded", -1, "Previous programme", skipBackIcon) +
        bigPlayButton("recorded", "Play recording", "▶") + skipButton("recorded", 1, "Next programme", skipForwardIcon) + '</div>' +
        '<div class="audio-listener-secondary">' + muteButton("recorded") + volumeControl("recorded", "Recording volume") + '</div>' +
        '</div><p class="audio-player-note" data-audio-player-status="recorded">' + (offlinePlayback ? "Saved on this device · available offline." : "This recording was published by the church.") + '</p></section>'
      : '<section class="audio-player audio-listener-player"><p class="audio-player-note">This programme is not live right now. Return to the library to see when the next broadcast begins.</p></section>';
  const pills = offlinePlayback
    ? ""
    : '<div class="audio-listener-pills" role="group" aria-label="Programme actions">' +
      (program.recordingUrl && program.recordingPath && !isSavedOffline
        ? '<button class="audio-pill" type="button" data-action="save-live-audio" data-program-id="' + escapeHtml(program.id) + '"' + (data.savingProgramIds && data.savingProgramIds.has(program.id) ? " disabled" : "") + '>Save / download</button>'
        : isSavedOffline
        ? '<span class="audio-pill audio-pill-static">Saved for offline</span>'
        : "") +
      '<button class="audio-pill audio-like-button" type="button" data-action="audio-reaction" data-reaction="like" data-program-id="' + escapeHtml(program.id) + '" aria-pressed="' + liveAudioReactionSelected(data, program.id, "like") + '"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 9h4v12H2zM8 21V9.5l4.2-6.9c.4-.7 1.4-.6 1.7.2.3.6.2 1.3-.1 1.9L13 9h6.4c1.2 0 2.1 1.1 1.9 2.3l-1.3 7.6c-.2 1.3-1.3 2.2-2.6 2.2H8z"/></svg><span>Like</span><span class="audio-reaction-count">' + counts.like + '</span></button>' +
      '</div>';
  const commentList = comments.length
    ? '<ul class="audio-comment-list" aria-live="polite">' + comments.map(function (comment) {
      return '<li class="audio-comment"><span class="audio-comment-avatar" aria-hidden="true">•</span><div class="audio-comment-message"><div class="audio-comment-byline"><span>Listener</span><time datetime="' + escapeHtml(comment.createdAt) + '">' + escapeHtml(formattedTime(comment.createdAt)) + '</time></div><p>' + escapeHtml(comment.body) + '</p></div></li>';
    }).join("") + '</ul>'
    : '<p class="audio-comment-empty">Be the first to leave a comment.</p>';
  const interactions = offlinePlayback
    ? '<p class="audio-offline-interactions-note">Comments and reactions need an internet connection. Your saved recording is playing from this device.</p>'
    : '<div class="audio-reactions" aria-label="Reactions">' +
      '<button class="audio-reaction-button audio-burst-button" type="button" data-action="audio-reaction" data-reaction="love" data-emoji="❤️" data-program-id="' + escapeHtml(program.id) + '" aria-label="Send love reaction"><span class="audio-reaction-emoji">❤️</span></button>' +
      '<button class="audio-reaction-button audio-burst-button" type="button" data-action="audio-reaction" data-reaction="clap" data-emoji="👏" data-program-id="' + escapeHtml(program.id) + '" aria-label="Send clap reaction"><span class="audio-reaction-emoji">👏</span></button>' +
      '<button class="audio-reaction-button audio-burst-button" type="button" data-action="audio-reaction" data-reaction="fire" data-emoji="🔥" data-program-id="' + escapeHtml(program.id) + '" aria-label="Send fire reaction"><span class="audio-reaction-emoji">🔥</span></button></div>' +
      '<section class="audio-comments" aria-labelledby="audio-comments-heading"><div class="audio-comments-heading"><div><span class="audio-comments-live-dot"></span><h2 id="audio-comments-heading">Live Comments</h2></div>' +
      '<span class="audio-comment-watchers">' + (isLive ? listenerCount + ' watching' : 'Programme comments') + '</span></div>' +
      '<form class="audio-comment-form" data-audio-comment-form data-program-id="' + escapeHtml(program.id) + '"><label class="sr-only" for="audio-comment-input">Your anonymous comment</label>' +
      '<textarea id="audio-comment-input" name="comment" rows="1" maxlength="280" required placeholder="Type a message…"></textarea>' +
      '<button class="button-primary audio-comment-send" type="submit" aria-label="Post comment"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3.4 20.4 21 12 3.4 3.6 3 10l12 2-12 2z"/></svg></button></form>' +
      commentList + '</section>';
  const badge = isLive ? '<span class="live-audio-badge is-live">On air</span>' : '<span class="live-audio-badge">Published programme</span>';
  const libraryLoading = opts.loading
    ? '<p class="audio-library-loading" role="status" aria-live="polite">Loading…</p>'
    : "";
  const networkError = opts.networkError
    ? '<div class="audio-stream-network-error" role="alert"><strong>Network error</strong><p>We could not reach the stream. Check your connection, or listen to programmes saved on this device.</p>' +
      '<div class="audio-stream-network-actions"><button type="button" class="audio-live-join-retry" data-action="retry-live-audio" data-program-id="' + escapeHtml(program.id) + '">Try again</button>' +
      '<button type="button" class="audio-pill" data-action="navigate" data-view="listen" data-category="__saved__">View saved programmes offline</button></div></div>'
    : "";
  return '<section class="page audio-listener-page" data-live-listener-program="' + escapeHtml(program.id) + '">' + header + openingOverlay + joinOverlay + libraryLoading + '<div class="audio-listener-content">' +
    (data.error ? '<p class="audio-service-error" role="alert">' + escapeHtml(data.error) + '</p>' : "") + networkError + endedNotice + '<article class="audio-listener-card">' + artwork +
    '<div class="audio-listener-art-overlay">' +
    (isLive ? '<span class="audio-listener-live-badge"><i></i> LIVE</span><span class="audio-listener-viewers"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-4.2 0-7 2.1-7 4.5V21h14v-2.5c0-2.4-2.8-4.5-7-4.5Z"/></svg>' + listenerCount + '</span>' : '<span class="audio-listener-featured-badge">PUBLISHED PROGRAMME</span>') +
    '</div><div class="audio-listener-body">' +
    '<p class="audio-listener-speaker">' + escapeHtml(program.speaker || "C&S Bible Church") + '</p>' +
    '<div class="audio-listener-title-row"><h1>' + escapeHtml(program.title) + '</h1>' + badge + '</div>' +
    (meta.length || program.category ? '<div class="audio-listener-details">' + (program.category ? '<span class="audio-listener-category">' + escapeHtml(program.category) + '</span>' : "") +
      meta.map(function (item) { return '<span>' + item + '</span>'; }).join("") + '</div>' : "") +
    pills + player + (program.description ? '<p class="audio-listener-description">' + escapeHtml(program.description) + '</p>' : "") +
    interactions + '</div></article>' + (offlinePlayback ? "" : '<p class="audio-preview-notice">Comments and reactions are shared with other listeners. Comments are public and anonymous; avoid sharing private information.</p>') + '</div></section>';
}

export function updateLiveAudioListener(root, data, programId, options) {
  if (!root || !data || !Array.isArray(data.programs)) return false;
  const page = root.querySelector("[data-live-listener-program]");
  if (!page || page.dataset.liveListenerProgram !== String(programId)) return false;
  const program = data.programs.find(item => item.id === programId && item.status === "published");
  if (!program) return false;
  const opts = options || {};
  const isLive = Boolean(program.onAir && program.liveSessionId);
  const joinError = opts.joinError && typeof opts.joinError.message === "string" ? opts.joinError : null;
  const status = opts.status || (opts.connecting ? "connecting" : "connected");
  const retryingOffline = Boolean(opts.broadcastOffline);
  const show = (isLive || retryingOffline) && (joinError || opts.connecting || retryingOffline || ["connecting", "connected", "reconnecting", "disconnected"].includes(status));
  let overlay = page.querySelector(".audio-live-join-overlay");
  if (show && !overlay) {
    overlay = document.createElement("div");
    overlay.className = "audio-live-join-overlay";
    page.prepend(overlay);
  }
  if (overlay && !show) overlay.remove();
  if (overlay) {
    overlay.setAttribute("role", joinError ? "alert" : "status");
    overlay.setAttribute("aria-live", joinError ? "assertive" : "polite");
    let panel = overlay.querySelector(".audio-live-join-panel");
    if (!panel) {
      panel = document.createElement("div");
      panel.className = "audio-live-join-panel";
      overlay.appendChild(panel);
    }
    const message = retryingOffline ? "Broadcast went offline, will be back soon" : joinError ? joinError.message : "";
    const currentMessage = panel.querySelector(".audio-live-join-message");
    if (currentMessage && currentMessage.textContent !== message) currentMessage.textContent = message;
    if (joinError) {
      let mark = panel.querySelector(".audio-live-join-error-mark");
      if (!mark) { mark = document.createElement("span"); mark.className = "audio-live-join-error-mark"; mark.setAttribute("aria-hidden", "true"); panel.prepend(mark); }
      mark.textContent = "!";
      let retry = panel.querySelector(".audio-live-join-retry");
      if (!retry) { retry = document.createElement("button"); retry.className = "audio-live-join-retry"; retry.type = "button"; retry.dataset.action = "retry-live-audio"; panel.appendChild(retry); }
      retry.dataset.programId = String(program.id);
      retry.textContent = joinError.kind === "network" ? "Retry connection" : "Try again";
      if (!currentMessage) { const p = document.createElement("p"); p.className = "audio-live-join-message"; p.textContent = message; retry.before(p); }
      panel.querySelector(".audio-stream-loading-ring")?.remove();
    } else {
      panel.querySelector(".audio-live-join-error-mark")?.remove();
      panel.querySelector(".audio-live-join-retry")?.remove();
      if (!panel.querySelector(".audio-stream-loading-ring")) {
        const ring = document.createElement("span"); ring.className = "audio-stream-loading-ring"; ring.setAttribute("aria-hidden", "true"); panel.prepend(ring);
      }
      if (message && !currentMessage) { const p = document.createElement("p"); p.className = "audio-live-join-message"; p.textContent = message; panel.appendChild(p); }
      if (!message && currentMessage) currentMessage.remove();
    }
  }
  const count = Math.max(0, Number(program.listenCount) || 0);
  const viewers = page.querySelector(".audio-listener-viewers");
  if (viewers) viewers.lastChild.textContent = String(count);
  const watchers = page.querySelector(".audio-comment-watchers");
  if (watchers && isLive) watchers.textContent = count + " watching";
  const liveStatus = page.querySelector("[data-live-audio-status]");
  if (liveStatus) liveStatus.textContent = "";
  const audio = page.querySelector("[data-live-audio-player]");
  if (audio) {
    audio.muted = false;
    const segments = (program.liveSegments || []).filter(item => item && item.url);
    const serialized = JSON.stringify(segments);
    if (audio.dataset.liveAudioSegments !== serialized) audio.dataset.liveAudioSegments = serialized;
  }
  return true;
}
