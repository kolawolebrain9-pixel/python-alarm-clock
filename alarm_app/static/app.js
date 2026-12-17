(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  const SVG = {
    sun: '<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>',
    moon: '<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
    x: '<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    trash: '<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    edit: '<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
    play: '<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
  };

  const BUILTIN_TONES = [
    { value: "classic_bell", label: "Classic Bell" },
    { value: "warm_marimba", label: "Warm Marimba" },
    { value: "digital_pulse", label: "Digital Pulse" },
    { value: "soft_dawn", label: "Soft Dawn" },
  ];

  const state = {
    use24h: localStorage.getItem("takt_24h") !== "0",
    alarms: [],
    sounds: [],
    worldCities: [],
    activeRing: null,
  };

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.add("hidden"), 2800);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
    return data;
  }

  // ── Analog Dial Ticks ───────────────────────────────────────────────────

  (function buildDialTicks() {
    const g = $("#dial-ticks");
    let svg = "";
    for (let i = 0; i < 60; i++) {
      const ang = (i * 6 * Math.PI) / 180;
      const isMajor = i % 5 === 0;
      const r1 = isMajor ? 80 : 85;
      const r2 = 90;
      const x1 = 100 + r1 * Math.sin(ang);
      const y1 = 100 - r1 * Math.cos(ang);
      const x2 = 100 + r2 * Math.sin(ang);
      const y2 = 100 - r2 * Math.cos(ang);
      svg += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" class="${isMajor ? "tick-major" : "tick-minor"}" />`;
    }
    g.innerHTML = svg;
  })();

  // ── Web Audio + Fade-In Engine ──────────────────────────────────────────

  let audioCtx = null;
  let ringLoopTimer = null;
  let activeAudioEl = null;

  function ensureAudioCtx() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }

  function playSynthBurst(tone, gainScale = 1.0) {
    const ctx = ensureAudioCtx();
    const now = ctx.currentTime;

    const note = (freq, start, dur, type = "sine", baseGain = 0.2) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + start);
      g.gain.setValueAtTime(Math.max(0.01, baseGain * gainScale), now + start);
      g.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur);
    };

    if (tone === "digital_pulse") {
      [0, 0.16, 0.32, 0.48].forEach((t) => note(1046, t, 0.11, "square", 0.13));
    } else if (tone === "warm_marimba") {
      note(440, 0, 0.35, "triangle", 0.22);
      note(554.37, 0.18, 0.38, "triangle", 0.22);
      note(659.25, 0.36, 0.48, "triangle", 0.22);
    } else if (tone === "soft_dawn") {
      note(392, 0, 0.55, "sine", 0.18);
      note(493.88, 0.25, 0.6, "sine", 0.18);
      note(587.33, 0.5, 0.7, "sine", 0.18);
    } else {
      [0, 0.12, 0.24, 0.36].forEach((t) => {
        note(1318, t, 0.1, "triangle", 0.22);
        note(1760, t, 0.1, "sine", 0.12);
      });
    }
  }

  function stopAudio() {
    if (ringLoopTimer) {
      clearInterval(ringLoopTimer);
      ringLoopTimer = null;
    }
    if (activeAudioEl) {
      activeAudioEl.pause();
      activeAudioEl.currentTime = 0;
      activeAudioEl = null;
    }
  }

  function playTone(tone, loop = false, fadeIn = false) {
    stopAudio();
    if (tone && tone.startsWith("custom:")) {
      const filename = tone.slice(7);
      activeAudioEl = new Audio(`/api/sounds/${encodeURIComponent(filename)}`);
      activeAudioEl.loop = loop;
      if (fadeIn && loop) {
        activeAudioEl.volume = 0.15;
        let step = 0;
        ringLoopTimer = setInterval(() => {
          if (!activeAudioEl) return;
          step += 1;
          activeAudioEl.volume = Math.min(1.0, 0.15 + step * 0.12);
        }, 1200);
      }
      activeAudioEl.play().catch(() => playSynthBurst("classic_bell", 1.0));
      return;
    }

    let level = fadeIn && loop ? 0.2 : 1.0;
    playSynthBurst(tone || "classic_bell", level);
    if (loop) {
      ringLoopTimer = setInterval(() => {
        if (fadeIn) level = Math.min(1.0, level + 0.15);
        playSynthBurst(tone || "classic_bell", level);
      }, 1300);
    }
  }

  // ── Clock Tick ──────────────────────────────────────────────────────────

  function formatHM(hm) {
    if (state.use24h) return hm;
    const [h, m] = hm.split(":").map(Number);
    const suffix = h >= 12 ? "PM" : "AM";
    return `${String(h % 12 || 12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${suffix}`;
  }

  function tickClocks() {
    const now = new Date();
    const s = now.getSeconds();
    const m = now.getMinutes();
    const h = now.getHours() % 12;

    $("#hand-sec").setAttribute("transform", `rotate(${s * 6} 100 100)`);
    $("#hand-min").setAttribute("transform", `rotate(${m * 6 + s * 0.1} 100 100)`);
    $("#hand-hour").setAttribute("transform", `rotate(${h * 30 + m * 0.5} 100 100)`);

    $("#live-clock").textContent = now.toLocaleTimeString([], {
      hour12: !state.use24h,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    $("#live-date").textContent = now.toLocaleDateString([], {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    });
    $("#tz-name").textContent = Intl.DateTimeFormat().resolvedOptions().timeZone || "Local";

    $$("[data-world-tz]").forEach((card) => {
      const tz = card.dataset.worldTz;
      const timeEl = card.querySelector(".world-time");
      const badgeEl = card.querySelector(".world-badge");
      try {
        timeEl.textContent = now.toLocaleTimeString([], {
          timeZone: tz,
          hour12: !state.use24h,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
        const hr = Number(
          new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hour12: false }).format(now)
        );
        badgeEl.textContent = hr >= 6 && hr < 18 ? "Daylight" : "Night";
      } catch {
        timeEl.textContent = "Invalid TZ";
      }
    });
  }

  // ── Alarms & Sounds ─────────────────────────────────────────────────────

  function renderToneSelects() {
    const options = [
      ...BUILTIN_TONES.map((t) => `<option value="${t.value}">${esc(t.label)}</option>`),
      ...state.sounds.map((s) => `<option value="custom:${esc(s.filename)}">${esc(s.name)}</option>`),
    ].join("");
    const p1 = $("#alarm-tone").value;
    const p2 = $("#timer-tone").value;
    $("#alarm-tone").innerHTML = options;
    $("#timer-tone").innerHTML = options;
    if (p1) $("#alarm-tone").value = p1;
    if (p2) $("#timer-tone").value = p2;
  }

  function renderSounds() {
    const box = $("#sound-list");
    if (!state.sounds.length) {
      box.innerHTML = `<span class="muted">No custom audio uploaded yet. Supports .mp3, .wav, .ogg, .m4a.</span>`;
      return;
    }
    box.innerHTML = state.sounds
      .map(
        (s) => `
      <span class="sound-chip">
        <span>${esc(s.name)}</span>
        <button type="button" class="hw-btn" data-play-sound="custom:${esc(s.filename)}" aria-label="Preview">${SVG.play}</button>
        <button type="button" class="hw-btn" data-del-sound="${s.id}" aria-label="Delete">${SVG.x}</button>
      </span>`
      )
      .join("");
  }

  function toneName(val) {
    const b = BUILTIN_TONES.find((t) => t.value === val);
    if (b) return b.label;
    if (val.startsWith("custom:")) {
      const s = state.sounds.find((x) => x.filename === val.slice(7));
      return s ? s.name : "Custom Audio";
    }
    return val;
  }

  function updateNextAlarmIndicator() {
    const enabled = state.alarms.filter((a) => a.enabled && a.next_trigger);
    $("#armed-led").classList.toggle("armed", enabled.length > 0);
    const pill = $("#next-alarm-pill");
    if (!enabled.length) {
      pill.classList.add("hidden");
      return;
    }
    enabled.sort((a, b) => a.next_trigger.localeCompare(b.next_trigger));
    const nxt = enabled[0];
    pill.textContent = `Next: ${formatHM(nxt.time_hm)} (${nxt.label})`;
    pill.classList.remove("hidden");
  }

  function renderAlarms() {
    updateNextAlarmIndicator();
    const list = $("#alarm-list");
    if (!state.alarms.length) {
      list.innerHTML = `<div class="module-card"><p class="muted">No alarms configured yet. Set one above.</p></div>`;
      return;
    }
    list.innerHTML = state.alarms
      .map(
        (a) => `
      <div class="alarm-card ${a.enabled ? "" : "disabled"}">
        <div>
          <div class="alarm-time">${esc(formatHM(a.time_hm))}</div>
          <div class="alarm-meta">
            <strong>${esc(a.label)}</strong>
            <span class="pill">${a.days.length ? a.days.map((d) => d.toUpperCase()).join(" · ") : "One-time"}</span>
            <span class="pill">${esc(toneName(a.tone))}</span>
            ${a.fade_in ? `<span class="pill">Fade-in</span>` : ""}
            <span class="pill">Snooze ${a.snooze_minutes}m</span>
          </div>
        </div>
        <div class="inline-row">
          <button type="button" class="hw-btn" data-edit-alarm="${a.id}" aria-label="Edit">${SVG.edit}</button>
          <button type="button" class="hw-btn" data-del-alarm="${a.id}" aria-label="Delete">${SVG.trash}</button>
          <label class="switch">
            <input type="checkbox" data-toggle-alarm="${a.id}" ${a.enabled ? "checked" : ""} />
            <span class="slider"></span>
          </label>
        </div>
      </div>`
      )
      .join("");
  }

  async function loadAlarmsAndSounds() {
    const [aRes, sRes] = await Promise.all([api("/api/alarms"), api("/api/sounds")]);
    state.alarms = aRes.alarms;
    state.sounds = sRes.sounds;
    renderToneSelects();
    renderSounds();
    renderAlarms();
  }

  async function pollRinging() {
    try {
      const { ringing } = await api("/api/alarms/ringing");
      if (ringing.length) {
        const top = ringing[0];
        if (!state.activeRing || state.activeRing.id !== top.id) {
          state.activeRing = top;
          $("#ring-title").textContent = top.label || "Alarm";
          $("#ring-time").textContent = formatHM(top.time_hm);
          $("#btn-ring-snooze").textContent = `Snooze ${top.snooze_minutes}m`;
          $("#ring-overlay").classList.remove("hidden");
          playTone(top.tone, true, Boolean(top.fade_in));
        }
      } else if (state.activeRing) {
        state.activeRing = null;
        $("#ring-overlay").classList.add("hidden");
        stopAudio();
      }
    } catch { /* ignore */ }
  }

  // ── World Clock ─────────────────────────────────────────────────────────

  async function loadWorldCities() {
    const { cities } = await api("/api/world-cities");
    state.worldCities = cities;
    $("#world-grid").innerHTML = cities
      .map(
        (c) => `
      <div class="world-card" data-world-tz="${esc(c.timezone)}">
        <button type="button" class="world-del" data-del-city="${c.id}" aria-label="Remove">${SVG.x}</button>
        <div class="world-city">${esc(c.label)}</div>
        <div class="world-tz">${esc(c.timezone)}</div>
        <div class="world-time">--:--:--</div>
        <span class="world-badge">Daylight</span>
      </div>`
      )
      .join("");
    tickClocks();
  }

  // ── Timer ───────────────────────────────────────────────────────────────

  const RING_CIRC = 2 * Math.PI * 96;
  let timerTotal = 300;
  let timerRemaining = 300;
  let timerInterval = null;

  function renderTimer() {
    const h = Math.floor(timerRemaining / 3600);
    const m = Math.floor((timerRemaining % 3600) / 60);
    const s = timerRemaining % 60;
    $("#timer-display").textContent = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    const ratio = timerTotal > 0 ? timerRemaining / timerTotal : 0;
    $("#timer-ring").style.strokeDashoffset = String(RING_CIRC * (1 - ratio));
  }

  function syncTimerFromInputs() {
    timerTotal = (Number($("#timer-h").value) || 0) * 3600 + (Number($("#timer-m").value) || 0) * 60 + (Number($("#timer-s").value) || 0);
    timerRemaining = timerTotal;
    renderTimer();
  }

  // ── Stopwatch ───────────────────────────────────────────────────────────

  let swRunning = false;
  let swStartMs = 0;
  let swElapsedMs = 0;
  let swRaf = null;
  let swLaps = [];

  function fmtSw(ms) {
    const mins = Math.floor(ms / 60000);
    const secs = Math.floor((ms % 60000) / 1000);
    const centis = Math.floor((ms % 1000) / 10);
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
  }

  function renderStopwatch() {
    const total = swRunning ? swElapsedMs + (performance.now() - swStartMs) : swElapsedMs;
    $("#sw-display").textContent = fmtSw(total);
    if (swRunning) swRaf = requestAnimationFrame(renderStopwatch);
  }

  function renderLaps() {
    if (!swLaps.length) { $("#lap-list").innerHTML = ""; return; }
    const splits = swLaps.map((l) => l.split);
    const fast = Math.min(...splits);
    const slow = Math.max(...splits);
    $("#lap-list").innerHTML = swLaps
      .slice()
      .reverse()
      .map((l) => {
        const cls = swLaps.length > 1 ? (l.split === fast ? "lap-fast" : l.split === slow ? "lap-slow" : "") : "";
        return `<div class="lap-row ${cls}"><span>Lap ${l.num}</span><span>+${fmtSw(l.split)}</span><strong>${fmtSw(l.total)}</strong></div>`;
      })
      .join("");
  }

  // ── Pomodoro ────────────────────────────────────────────────────────────

  let pomoMode = "focus";
  let pomoTotal = 25 * 60;
  let pomoRemaining = 25 * 60;
  let pomoTimer = null;
  let pomoSessions = 0;

  function renderPomo() {
    const m = Math.floor(pomoRemaining / 60);
    const s = pomoRemaining % 60;
    $("#pomo-display").textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    $("#pomo-ring").style.strokeDashoffset = String(RING_CIRC * (1 - (pomoTotal > 0 ? pomoRemaining / pomoTotal : 0)));
    $("#pomo-status").textContent = `Completed focus sessions: ${pomoSessions}`;
    const cyclePos = pomoSessions % 4;
    $("#pomo-dots").innerHTML = [0, 1, 2, 3]
      .map((i) => `<span class="cycle-dot ${i < cyclePos || (pomoSessions > 0 && cyclePos === 0) ? "done" : ""}"></span>`)
      .join("");
  }

  function setPomoMode(mode) {
    clearInterval(pomoTimer);
    pomoTimer = null;
    pomoMode = mode;
    const mins = mode === "short" ? Number($("#pomo-short-m").value) || 5 : mode === "long" ? Number($("#pomo-long-m").value) || 15 : Number($("#pomo-focus-m").value) || 25;
    pomoTotal = Math.max(1, mins) * 60;
    pomoRemaining = pomoTotal;
    $$(".pomo-mode").forEach((b) => {
      const act = b.dataset.pomo === mode;
      b.className = `${act ? "btn-signal" : "hw-btn"} pomo-mode`;
    });
    renderPomo();
  }

  // ── Event Wiring ────────────────────────────────────────────────────────

  $$("#main-tabs .mode-btn").forEach((tab) => {
    tab.addEventListener("click", () => {
      $$("#main-tabs .mode-btn").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      $$(".panel").forEach((p) => p.classList.add("hidden"));
      $(`#panel-${tab.dataset.tab}`).classList.remove("hidden");
    });
  });

  $("#day-picker").addEventListener("click", (e) => {
    const btn = e.target.closest(".day-btn");
    if (btn) btn.classList.toggle("selected");
  });

  $("#btn-preview-tone").addEventListener("click", () => playTone($("#alarm-tone").value, false));

  function resetAlarmForm() {
    $("#alarm-id").value = "";
    $("#alarm-form-title").textContent = "New Alarm";
    $("#btn-save-alarm").textContent = "Set Alarm";
    $("#btn-cancel-edit").classList.add("hidden");
    $("#alarm-label").value = "";
    $("#alarm-snooze").value = "5";
    $("#alarm-fade").checked = true;
    $$("#day-picker .day-btn").forEach((b) => b.classList.remove("selected"));
  }
  $("#btn-cancel-edit").addEventListener("click", resetAlarmForm);

  $("#alarm-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("#alarm-id").value;
    const payload = {
      time_hm: $("#alarm-time").value,
      label: $("#alarm-label").value.trim() || "Alarm",
      snooze_minutes: Number($("#alarm-snooze").value) || 5,
      tone: $("#alarm-tone").value,
      days: $$("#day-picker .day-btn.selected").map((b) => b.dataset.day),
      fade_in: $("#alarm-fade").checked,
      enabled: true,
    };
    try {
      if (id) {
        await api(`/api/alarms/${id}`, { method: "PUT", body: JSON.stringify(payload) });
        toast("Alarm updated");
      } else {
        await api("/api/alarms", { method: "POST", body: JSON.stringify(payload) });
        toast("Alarm set");
      }
      resetAlarmForm();
      loadAlarmsAndSounds();
    } catch (err) {
      toast(err.message);
    }
  });

  $("#alarm-list").addEventListener("click", async (e) => {
    const del = e.target.closest("[data-del-alarm]");
    if (del) {
      await api(`/api/alarms/${del.dataset.delAlarm}`, { method: "DELETE" });
      toast("Alarm deleted");
      loadAlarmsAndSounds();
      return;
    }
    const edit = e.target.closest("[data-edit-alarm]");
    if (edit) {
      const a = state.alarms.find((x) => x.id === Number(edit.dataset.editAlarm));
      if (!a) return;
      $("#alarm-id").value = a.id;
      $("#alarm-form-title").textContent = "Edit Alarm";
      $("#btn-save-alarm").textContent = "Save Changes";
      $("#btn-cancel-edit").classList.remove("hidden");
      $("#alarm-time").value = a.time_hm;
      $("#alarm-label").value = a.label;
      $("#alarm-snooze").value = a.snooze_minutes;
      $("#alarm-tone").value = a.tone;
      $("#alarm-fade").checked = Boolean(a.fade_in);
      $$("#day-picker .day-btn").forEach((b) => b.classList.toggle("selected", a.days.includes(b.dataset.day)));
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });

  $("#alarm-list").addEventListener("change", async (e) => {
    const toggle = e.target.closest("[data-toggle-alarm]");
    if (!toggle) return;
    await api(`/api/alarms/${toggle.dataset.toggleAlarm}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: toggle.checked }),
    });
    loadAlarmsAndSounds();
  });

  $("#input-sound-upload").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const saved = await api("/api/sounds", {
          method: "POST",
          body: JSON.stringify({ filename: file.name, content_type: file.type || "audio/mpeg", data_base64: reader.result }),
        });
        await loadAlarmsAndSounds();
        $("#alarm-tone").value = `custom:${saved.filename}`;
        toast(`Uploaded "${saved.name}"`);
      } catch (err) {
        toast(err.message);
      } finally {
        e.target.value = "";
      }
    };
    reader.readAsDataURL(file);
  });

  $("#sound-list").addEventListener("click", async (e) => {
    const play = e.target.closest("[data-play-sound]");
    if (play) return playTone(play.dataset.playSound, false);
    const del = e.target.closest("[data-del-sound]");
    if (del) {
      await api(`/api/sounds/${del.dataset.delSound}`, { method: "DELETE" });
      toast("Audio removed");
      loadAlarmsAndSounds();
    }
  });

  $("#btn-ring-snooze").addEventListener("click", async () => {
    if (!state.activeRing) return;
    const id = state.activeRing.id;
    stopAudio();
    $("#ring-overlay").classList.add("hidden");
    state.activeRing = null;
    await api(`/api/alarms/${id}/snooze`, { method: "POST", body: "{}" });
    toast("Snoozed");
    loadAlarmsAndSounds();
  });

  $("#btn-ring-stop").addEventListener("click", async () => {
    if (!state.activeRing) return;
    const id = state.activeRing.id;
    stopAudio();
    $("#ring-overlay").classList.add("hidden");
    state.activeRing = null;
    await api(`/api/alarms/${id}/dismiss`, { method: "POST", body: "{}" });
    toast("Alarm dismissed");
    loadAlarmsAndSounds();
  });

  // Timer
  $$("[data-preset-sec]").forEach((btn) =>
    btn.addEventListener("click", () => {
      clearInterval(timerInterval);
      timerInterval = null;
      const secs = Number(btn.dataset.presetSec);
      $("#timer-h").value = Math.floor(secs / 3600);
      $("#timer-m").value = Math.floor((secs % 3600) / 60);
      $("#timer-s").value = secs % 60;
      syncTimerFromInputs();
    })
  );
  ["#timer-h", "#timer-m", "#timer-s"].forEach((s) => $(s).addEventListener("change", () => { if (!timerInterval) syncTimerFromInputs(); }));
  $("#btn-timer-start").addEventListener("click", () => {
    if (timerInterval) return;
    if (timerRemaining <= 0) syncTimerFromInputs();
    if (timerRemaining <= 0) return;
    timerInterval = setInterval(() => {
      timerRemaining -= 1;
      renderTimer();
      if (timerRemaining <= 0) {
        clearInterval(timerInterval);
        timerInterval = null;
        playTone($("#timer-tone").value, false);
        toast("Timer finished!");
      }
    }, 1000);
  });
  $("#btn-timer-pause").addEventListener("click", () => { clearInterval(timerInterval); timerInterval = null; });
  $("#btn-timer-reset").addEventListener("click", () => { clearInterval(timerInterval); timerInterval = null; stopAudio(); syncTimerFromInputs(); });

  // Stopwatch
  $("#btn-sw-start").addEventListener("click", () => {
    if (!swRunning) {
      swRunning = true;
      swStartMs = performance.now();
      $("#btn-sw-start").textContent = "Pause";
      $("#btn-sw-lap").disabled = false;
      renderStopwatch();
    } else {
      swRunning = false;
      swElapsedMs += performance.now() - swStartMs;
      cancelAnimationFrame(swRaf);
      $("#btn-sw-start").textContent = "Resume";
    }
  });
  $("#btn-sw-lap").addEventListener("click", () => {
    const total = swRunning ? swElapsedMs + (performance.now() - swStartMs) : swElapsedMs;
    const prev = swLaps.length ? swLaps[swLaps.length - 1].total : 0;
    swLaps.push({ num: swLaps.length + 1, split: total - prev, total });
    renderLaps();
  });
  $("#btn-sw-reset").addEventListener("click", () => {
    swRunning = false;
    cancelAnimationFrame(swRaf);
    swElapsedMs = 0;
    swLaps = [];
    $("#btn-sw-start").textContent = "Start";
    $("#btn-sw-lap").disabled = true;
    renderStopwatch();
    renderLaps();
  });

  // World Clock
  $("#world-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/world-cities", {
        method: "POST",
        body: JSON.stringify({ label: $("#city-label").value.trim(), timezone: $("#city-tz").value.trim() }),
      });
      $("#city-label").value = "";
      $("#city-tz").value = "";
      toast("City added");
      loadWorldCities();
    } catch (err) {
      toast(err.message);
    }
  });
  $("#world-grid").addEventListener("click", async (e) => {
    const del = e.target.closest("[data-del-city]");
    if (del) {
      await api(`/api/world-cities/${del.dataset.delCity}`, { method: "DELETE" });
      loadWorldCities();
    }
  });

  // Pomodoro
  $$(".pomo-mode").forEach((b) => b.addEventListener("click", () => setPomoMode(b.dataset.pomo)));
  $("#btn-pomo-start").addEventListener("click", () => {
    if (pomoTimer) return;
    pomoTimer = setInterval(() => {
      pomoRemaining -= 1;
      renderPomo();
      if (pomoRemaining <= 0) {
        clearInterval(pomoTimer);
        pomoTimer = null;
        playTone("soft_dawn", false);
        if (pomoMode === "focus") {
          pomoSessions += 1;
          toast("Focus block complete — take a break.");
          setPomoMode(pomoSessions % 4 === 0 ? "long" : "short");
        } else {
          toast("Break over — ready to focus.");
          setPomoMode("focus");
        }
      }
    }, 1000);
  });
  $("#btn-pomo-pause").addEventListener("click", () => { clearInterval(pomoTimer); pomoTimer = null; });
  $("#btn-pomo-reset").addEventListener("click", () => setPomoMode(pomoMode));

  // Header & Nightstand
  $("#btn-format").textContent = state.use24h ? "24H" : "12H";
  $("#btn-format").addEventListener("click", () => {
    state.use24h = !state.use24h;
    localStorage.setItem("takt_24h", state.use24h ? "1" : "0");
    $("#btn-format").textContent = state.use24h ? "24H" : "12H";
    tickClocks();
    renderAlarms();
  });

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("takt_theme", theme);
    $("#btn-theme").innerHTML = theme === "dark" ? SVG.sun : SVG.moon;
  }
  applyTheme(localStorage.getItem("takt_theme") || "light");
  $("#btn-theme").addEventListener("click", () => {
    applyTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark");
  });

  function toggleNightstand(on) {
    document.body.classList.toggle("nightstand", on);
    $("#btn-exit-nightstand").classList.toggle("hidden", !on);
    if (on) applyTheme("dark");
  }
  $("#btn-nightstand").addEventListener("click", () => toggleNightstand(true));
  $("#btn-exit-nightstand").addEventListener("click", () => toggleNightstand(false));

  renderTimer();
  renderPomo();
  tickClocks();
  setInterval(tickClocks, 1000);
  loadAlarmsAndSounds();
  loadWorldCities();
  pollRinging();
  setInterval(pollRinging, 2500);
})();
