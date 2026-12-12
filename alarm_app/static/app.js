(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  const BUILTIN_TONES = [
    { value: "classic_bell", label: "Classic Bell" },
    { value: "digital_beep", label: "Digital Beep" },
    { value: "gentle_chime", label: "Gentle Chime" },
    { value: "radar", label: "Radar Pulse" },
  ];

  const state = {
    use24h: localStorage.getItem("cp_24h") !== "0",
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
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  // ── Web Audio + Custom Audio Engine ─────────────────────────────────────

  let audioCtx = null;
  let ringLoopTimer = null;
  let activeAudioEl = null;

  function ensureAudioCtx() {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }

  function playSynthBurst(tone) {
    const ctx = ensureAudioCtx();
    const now = ctx.currentTime;

    const note = (freq, start, dur, type = "sine", gainVal = 0.22) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + start);
      g.gain.setValueAtTime(gainVal, now + start);
      g.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur);
    };

    if (tone === "digital_beep") {
      [0, 0.16, 0.32, 0.48].forEach((t) => note(1046, t, 0.11, "square", 0.14));
    } else if (tone === "gentle_chime") {
      note(523.25, 0, 0.45, "sine", 0.2);
      note(659.25, 0.22, 0.5, "sine", 0.2);
      note(783.99, 0.44, 0.65, "sine", 0.2);
    } else if (tone === "radar") {
      note(720, 0, 0.22, "sawtooth", 0.14);
      note(960, 0.26, 0.22, "sawtooth", 0.14);
      note(720, 0.52, 0.22, "sawtooth", 0.14);
    } else {
      // classic_bell
      [0, 0.12, 0.24, 0.36, 0.48].forEach((t) => {
        note(1318, t, 0.1, "triangle", 0.25);
        note(1760, t, 0.1, "sine", 0.14);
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

  function playTone(tone, loop = false) {
    stopAudio();
    if (tone && tone.startsWith("custom:")) {
      const filename = tone.slice("custom:".length);
      activeAudioEl = new Audio(`/api/sounds/${encodeURIComponent(filename)}`);
      activeAudioEl.loop = loop;
      activeAudioEl.play().catch(() => playSynthBurst("classic_bell"));
      return;
    }
    playSynthBurst(tone || "classic_bell");
    if (loop) {
      ringLoopTimer = setInterval(() => playSynthBurst(tone || "classic_bell"), 1300);
    }
  }

  // ── Live Hero Clock & World Clock ───────────────────────────────────────

  function formatHM(hm) {
    if (state.use24h) return hm;
    const [h, m] = hm.split(":").map(Number);
    const suffix = h >= 12 ? "PM" : "AM";
    const h12 = h % 12 || 12;
    return `${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${suffix}`;
  }

  function tickClocks() {
    const now = new Date();
    $("#live-clock").textContent = now.toLocaleTimeString([], {
      hour12: !state.use24h,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    $("#live-date").textContent = now.toLocaleDateString([], {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });

    $$("[data-world-tz]").forEach((el) => {
      const tz = el.dataset.worldTz;
      try {
        el.textContent = now.toLocaleTimeString([], {
          timeZone: tz,
          hour12: !state.use24h,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
      } catch {
        el.textContent = "Invalid TZ";
      }
    });
  }

  // ── Alarms & Sounds ─────────────────────────────────────────────────────

  function renderToneSelects() {
    const options = [
      ...BUILTIN_TONES.map((t) => `<option value="${t.value}">${esc(t.label)}</option>`),
      ...state.sounds.map(
        (s) => `<option value="custom:${esc(s.filename)}">🎵 ${esc(s.name)}</option>`
      ),
    ].join("");

    const prevAlarm = $("#alarm-tone").value;
    const prevTimer = $("#timer-tone").value;
    $("#alarm-tone").innerHTML = options;
    $("#timer-tone").innerHTML = options;
    if (prevAlarm) $("#alarm-tone").value = prevAlarm;
    if (prevTimer) $("#timer-tone").value = prevTimer;
  }

  function renderSounds() {
    const box = $("#sound-list");
    if (!state.sounds.length) {
      box.innerHTML = `<span class="muted">No custom audio uploaded yet. Upload .mp3/.wav above to use your own sound.</span>`;
      return;
    }
    box.innerHTML = state.sounds
      .map(
        (s) => `
      <span class="sound-chip">
        <span>🎵 ${esc(s.name)}</span>
        <button class="btn btn-ghost btn-sm" data-play-sound="custom:${esc(s.filename)}">▶</button>
        <button class="btn btn-ghost btn-sm" data-del-sound="${s.id}">✕</button>
      </span>`
      )
      .join("");
  }

  function toneDisplayName(val) {
    const built = BUILTIN_TONES.find((t) => t.value === val);
    if (built) return built.label;
    if (val.startsWith("custom:")) {
      const fn = val.slice(7);
      const found = state.sounds.find((s) => s.filename === fn);
      return found ? `🎵 ${found.name}` : "Custom Sound";
    }
    return val;
  }

  function renderAlarms() {
    const list = $("#alarm-list");
    if (!state.alarms.length) {
      list.innerHTML = `<div class="card"><p class="muted">No alarms set yet. Create one above!</p></div>`;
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
            <span class="pill">${a.days.length ? a.days.map((d) => d.toUpperCase()).join(", ") : "One-time"}</span>
            <span class="pill">${esc(toneDisplayName(a.tone))}</span>
            <span class="pill">Snooze ${a.snooze_minutes}m</span>
            ${a.snoozed_until ? `<span class="pill pill-accent">Snoozed until ${esc(a.snoozed_until.slice(11))}</span>` : ""}
          </div>
        </div>
        <div class="alarm-right">
          <button class="btn btn-ghost btn-sm" data-edit-alarm="${a.id}">✏️</button>
          <button class="btn btn-ghost btn-sm" data-del-alarm="${a.id}">🗑️</button>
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
          $("#ring-title").textContent = top.label || "Alarm!";
          $("#ring-time").textContent = formatHM(top.time_hm);
          $("#btn-ring-snooze").textContent = `💤 Snooze ${top.snooze_minutes}m`;
          $("#ring-overlay").classList.remove("hidden");
          playTone(top.tone, true);
        }
      } else if (state.activeRing) {
        state.activeRing = null;
        $("#ring-overlay").classList.add("hidden");
        stopAudio();
      }
    } catch {
      // Ignore transient errors
    }
  }

  // ── World Clock ─────────────────────────────────────────────────────────

  async function loadWorldCities() {
    const { cities } = await api("/api/world-cities");
    state.worldCities = cities;
    $("#world-grid").innerHTML = cities
      .map(
        (c) => `
      <div class="world-card">
        <button class="world-del" data-del-city="${c.id}" title="Remove">✕</button>
        <div class="world-city">${esc(c.label)}</div>
        <div class="world-tz">${esc(c.timezone)}</div>
        <div class="world-time" data-world-tz="${esc(c.timezone)}">--:--:--</div>
      </div>`
      )
      .join("");
    tickClocks();
  }

  // ── Countdown Timer ─────────────────────────────────────────────────────

  const RING_CIRC = 2 * Math.PI * 98;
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
    const h = Math.max(0, Number($("#timer-h").value) || 0);
    const m = Math.max(0, Number($("#timer-m").value) || 0);
    const s = Math.max(0, Number($("#timer-s").value) || 0);
    timerTotal = h * 3600 + m * 60 + s;
    timerRemaining = timerTotal;
    renderTimer();
  }

  // ── Stopwatch ───────────────────────────────────────────────────────────

  let swRunning = false;
  let swStartMs = 0;
  let swElapsedMs = 0;
  let swRaf = null;
  let swLaps = [];

  function fmtStopwatch(ms) {
    const mins = Math.floor(ms / 60000);
    const secs = Math.floor((ms % 60000) / 1000);
    const centis = Math.floor((ms % 1000) / 10);
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
  }

  function renderStopwatch() {
    const total = swRunning ? swElapsedMs + (performance.now() - swStartMs) : swElapsedMs;
    $("#sw-display").textContent = fmtStopwatch(total);
    if (swRunning) swRaf = requestAnimationFrame(renderStopwatch);
  }

  function renderLaps() {
    if (!swLaps.length) {
      $("#lap-list").innerHTML = "";
      return;
    }
    const splits = swLaps.map((l) => l.split);
    const fastest = Math.min(...splits);
    const slowest = Math.max(...splits);
    $("#lap-list").innerHTML = swLaps
      .slice()
      .reverse()
      .map((l) => {
        const cls =
          swLaps.length > 1
            ? l.split === fastest
              ? "lap-fast"
              : l.split === slowest
                ? "lap-slow"
                : ""
            : "";
        return `
        <div class="lap-row ${cls}">
          <span>Lap #${l.num}</span>
          <span>+${fmtStopwatch(l.split)}</span>
          <strong>${fmtStopwatch(l.total)}</strong>
        </div>`;
      })
      .join("");
  }

  // ── Pomodoro ────────────────────────────────────────────────────────────

  let pomoMode = "focus";
  let pomoTotal = 25 * 60;
  let pomoRemaining = 25 * 60;
  let pomoTimer = null;
  let pomoSessions = 0;

  function getPomoDuration(mode) {
    if (mode === "short") return Math.max(1, Number($("#pomo-short-m").value) || 5) * 60;
    if (mode === "long") return Math.max(1, Number($("#pomo-long-m").value) || 15) * 60;
    return Math.max(1, Number($("#pomo-focus-m").value) || 25) * 60;
  }

  function renderPomo() {
    const m = Math.floor(pomoRemaining / 60);
    const s = pomoRemaining % 60;
    $("#pomo-display").textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    const ratio = pomoTotal > 0 ? pomoRemaining / pomoTotal : 0;
    $("#pomo-ring").style.strokeDashoffset = String(RING_CIRC * (1 - ratio));
    $("#pomo-status").textContent = `Completed focus sessions: ${pomoSessions}`;
  }

  function setPomoMode(mode) {
    clearInterval(pomoTimer);
    pomoTimer = null;
    pomoMode = mode;
    pomoTotal = getPomoDuration(mode);
    pomoRemaining = pomoTotal;
    $$(".pomo-mode").forEach((b) => {
      const active = b.dataset.pomo === mode;
      b.classList.toggle("btn-primary", active);
      b.classList.toggle("btn-ghost", !active);
    });
    renderPomo();
  }

  // ── Event Wiring ────────────────────────────────────────────────────────

  $$("#main-tabs .tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      $$("#main-tabs .tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      $$(".panel").forEach((p) => p.classList.add("hidden"));
      $(`#panel-${tab.dataset.tab}`).classList.remove("hidden");
    });
  });

  $("#day-picker").addEventListener("click", (e) => {
    const btn = e.target.closest(".day-btn");
    if (btn) btn.classList.toggle("selected");
  });

  $("#btn-preview-tone").addEventListener("click", () => {
    playTone($("#alarm-tone").value, false);
  });

  function resetAlarmForm() {
    $("#alarm-id").value = "";
    $("#alarm-form-title").textContent = "Create Alarm";
    $("#btn-save-alarm").textContent = "+ Save Alarm";
    $("#btn-cancel-edit").classList.add("hidden");
    $("#alarm-label").value = "";
    $("#alarm-snooze").value = "5";
    $$("#day-picker .day-btn").forEach((b) => b.classList.remove("selected"));
  }

  $("#btn-cancel-edit").addEventListener("click", resetAlarmForm);

  $("#alarm-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("#alarm-id").value;
    const days = $$("#day-picker .day-btn.selected").map((b) => b.dataset.day);
    const payload = {
      time_hm: $("#alarm-time").value,
      label: $("#alarm-label").value.trim() || "Alarm",
      snooze_minutes: Number($("#alarm-snooze").value) || 5,
      tone: $("#alarm-tone").value,
      days,
      enabled: true,
    };
    try {
      if (id) {
        await api(`/api/alarms/${id}`, { method: "PUT", body: JSON.stringify(payload) });
        toast("Alarm updated");
      } else {
        await api("/api/alarms", { method: "POST", body: JSON.stringify(payload) });
        toast("Alarm created");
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
      $$("#day-picker .day-btn").forEach((b) =>
        b.classList.toggle("selected", a.days.includes(b.dataset.day))
      );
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

  $("#input-sound-upload").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const saved = await api("/api/sounds", {
          method: "POST",
          body: JSON.stringify({
            filename: file.name,
            content_type: file.type || "audio/mpeg",
            data_base64: reader.result,
          }),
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
    const playBtn = e.target.closest("[data-play-sound]");
    if (playBtn) {
      playTone(playBtn.dataset.playSound, false);
      return;
    }
    const delBtn = e.target.closest("[data-del-sound]");
    if (delBtn) {
      await api(`/api/sounds/${delBtn.dataset.delSound}`, { method: "DELETE" });
      toast("Sound removed");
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
    toast("Alarm snoozed");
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

  // Timer controls
  $$("[data-preset-sec]").forEach((btn) => {
    btn.addEventListener("click", () => {
      clearInterval(timerInterval);
      timerInterval = null;
      const secs = Number(btn.dataset.presetSec);
      $("#timer-h").value = Math.floor(secs / 3600);
      $("#timer-m").value = Math.floor((secs % 3600) / 60);
      $("#timer-s").value = secs % 60;
      syncTimerFromInputs();
    });
  });

  ["#timer-h", "#timer-m", "#timer-s"].forEach((sel) => {
    $(sel).addEventListener("change", () => {
      if (!timerInterval) syncTimerFromInputs();
    });
  });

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
        toast("⏳ Countdown timer finished!");
      }
    }, 1000);
  });

  $("#btn-timer-pause").addEventListener("click", () => {
    clearInterval(timerInterval);
    timerInterval = null;
  });

  $("#btn-timer-reset").addEventListener("click", () => {
    clearInterval(timerInterval);
    timerInterval = null;
    stopAudio();
    syncTimerFromInputs();
  });

  // Stopwatch controls
  $("#btn-sw-start").addEventListener("click", () => {
    if (!swRunning) {
      swRunning = true;
      swStartMs = performance.now();
      $("#btn-sw-start").textContent = "⏸ Pause";
      $("#btn-sw-lap").disabled = false;
      renderStopwatch();
    } else {
      swRunning = false;
      swElapsedMs += performance.now() - swStartMs;
      cancelAnimationFrame(swRaf);
      $("#btn-sw-start").textContent = "▶ Resume";
    }
  });

  $("#btn-sw-lap").addEventListener("click", () => {
    const total = swRunning ? swElapsedMs + (performance.now() - swStartMs) : swElapsedMs;
    const prevTotal = swLaps.length ? swLaps[swLaps.length - 1].total : 0;
    swLaps.push({ num: swLaps.length + 1, split: total - prevTotal, total });
    renderLaps();
  });

  $("#btn-sw-reset").addEventListener("click", () => {
    swRunning = false;
    cancelAnimationFrame(swRaf);
    swElapsedMs = 0;
    swLaps = [];
    $("#btn-sw-start").textContent = "▶ Start";
    $("#btn-sw-lap").disabled = true;
    renderStopwatch();
    renderLaps();
  });

  // World Clock controls
  $("#world-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/world-cities", {
        method: "POST",
        body: JSON.stringify({
          label: $("#city-label").value.trim(),
          timezone: $("#city-tz").value.trim(),
        }),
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
    if (!del) return;
    await api(`/api/world-cities/${del.dataset.delCity}`, { method: "DELETE" });
    loadWorldCities();
  });

  // Pomodoro controls
  $$(".pomo-mode").forEach((btn) =>
    btn.addEventListener("click", () => setPomoMode(btn.dataset.pomo))
  );

  $("#btn-pomo-start").addEventListener("click", () => {
    if (pomoTimer) return;
    pomoTimer = setInterval(() => {
      pomoRemaining -= 1;
      renderPomo();
      if (pomoRemaining <= 0) {
        clearInterval(pomoTimer);
        pomoTimer = null;
        playTone("gentle_chime", false);
        if (pomoMode === "focus") {
          pomoSessions += 1;
          toast("🍅 Focus session complete! Time for a break.");
          setPomoMode(pomoSessions % 4 === 0 ? "long" : "short");
        } else {
          toast("Break over — back to focus!");
          setPomoMode("focus");
        }
      }
    }, 1000);
  });

  $("#btn-pomo-pause").addEventListener("click", () => {
    clearInterval(pomoTimer);
    pomoTimer = null;
  });

  $("#btn-pomo-reset").addEventListener("click", () => setPomoMode(pomoMode));

  // Header toggles
  $("#btn-format").textContent = state.use24h ? "24H" : "12H";
  $("#btn-format").addEventListener("click", () => {
    state.use24h = !state.use24h;
    localStorage.setItem("cp_24h", state.use24h ? "1" : "0");
    $("#btn-format").textContent = state.use24h ? "24H" : "12H";
    tickClocks();
    renderAlarms();
  });

  const savedTheme = localStorage.getItem("cp_theme") || "dark";
  document.documentElement.setAttribute("data-theme", savedTheme);
  $("#btn-theme").textContent = savedTheme === "dark" ? "☀️" : "🌙";
  $("#btn-theme").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("cp_theme", next);
    $("#btn-theme").textContent = next === "dark" ? "☀️" : "🌙";
  });

  // Boot
  renderTimer();
  renderPomo();
  tickClocks();
  setInterval(tickClocks, 1000);
  loadAlarmsAndSounds();
  loadWorldCities();
  pollRinging();
  setInterval(pollRinging, 2500);
})();
