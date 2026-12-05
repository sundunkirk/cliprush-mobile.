/* CLIPRUSH Mobile — on-device clip renderer */
"use strict";

const $ = id => document.getElementById(id);

const video = $("source");
const statusEl = $("status");
const exportStatusEl = $("exportStatus");

/* ---------- state ---------- */
let currentUrl = null;        // object URL of the loaded source
let sourceName = "clip";
let audioGraph = null;        // persistent AudioContext graph (source nodes are one-per-element)
let rendering = false;
let cancelRequested = false;
let wakeLock = null;
let previewing = false;
let lastBlobUrl = null;

/* ---------- helpers ---------- */
function say(el, text, kind = "info") {
  el.textContent = text;
  el.dataset.kind = kind;
}

function fmtTime(sec) {
  if (!Number.isFinite(sec)) return "LIVE";
  sec = Math.max(0, Math.floor(sec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m + ":" + String(s).padStart(2, "0");
}

function clampStart(v) {
  const max = Math.max(0, Math.floor((Number.isFinite(video.duration) ? video.duration : 0) - 1));
  v = Math.floor(Number(v) || 0);
  return Math.min(Math.max(0, v), max);
}

function selectedDuration() {
  const preset = Number($("duration").value) || 150;
  if (video.src && Number.isFinite(video.duration)) {
    const avail = video.duration - clampStart(Number($("start").value));
    if (avail > 0) return Math.min(preset, avail);
  }
  return preset;
}

function supportedMime() {
  if (!window.MediaRecorder) return "";
  const types = [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm"
  ];
  return types.find(t => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } }) || "";
}

function seekTo(t) {
  return new Promise((resolve, reject) => {
    if (!Number.isFinite(video.duration)) { reject(new Error("Video metadata not loaded.")); return; }
    t = Math.min(Math.max(0, t), Math.max(0, video.duration - 0.05));
    if (Math.abs(video.currentTime - t) < 0.05) { resolve(); return; }
    const ok = () => { cleanup(); resolve(); };
    const bad = () => { cleanup(); reject(video.error || new Error("Seek failed.")); };
    const cleanup = () => {
      video.removeEventListener("seeked", ok);
      video.removeEventListener("error", bad);
    };
    video.addEventListener("seeked", ok);
    video.addEventListener("error", bad);
    video.currentTime = t;
  });
}

function getAudioGraph() {
  // createMediaElementSource may only be called once per element — build once and reuse.
  if (!audioGraph) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const src = ctx.createMediaElementSource(video);
    const gain = ctx.createGain();
    const dest = ctx.createMediaStreamDestination();
    src.connect(gain);        // speaker path (can be silenced during render)
    gain.connect(ctx.destination);
    src.connect(dest);        // recording path
    audioGraph = { ctx, gain, dest };
  }
  return audioGraph;
}

async function requestWakeLock() {
  try {
    if ("wakeLock" in navigator) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    }
  } catch { /* not supported or refused — ignore */ }
}

function releaseWakeLock() {
  try { wakeLock && wakeLock.release(); } catch { /* ignore */ }
  wakeLock = null;
}

document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && rendering && !wakeLock) await requestWakeLock();
});

/* ---------- source loading ---------- */
function setSource(url, name) {
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = url;
  sourceName = name || "clip";
  $("export").disabled = true;
  $("resultRow").classList.add("hidden");
  video.src = url;
  video.load();
  say(statusEl, "Loading video…", "info");
}

function loadFile(f) {
  if (!f) return;
  const looksVideo = f.type.startsWith("video/") || /\.(mp4|webm|mov|m4v|mkv|avi)$/i.test(f.name);
  if (!looksVideo) {
    say(statusEl, "That file doesn’t look like a video. Choose an MP4, MOV or WebM file.", "error");
    return;
  }
  setSource(URL.createObjectURL(f), f.name.replace(/\.[^.]+$/, ""));
}

$("file").addEventListener("change", e => loadFile(e.target.files && e.target.files[0]));

$("loadUrl").addEventListener("click", async () => {
  const u = $("url").value.trim();
  const btn = $("loadUrl");
  if (!u) { say(statusEl, "Paste a direct video URL first.", "error"); return; }
  btn.disabled = true;
  say(statusEl, "Fetching video (must allow CORS)…", "info");
  try {
    const r = await fetch(u, { method: "GET", mode: "cors" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const b = await r.blob();
    const okType = (b.type && b.type.startsWith("video/")) || /\.(mp4|webm|mov|m4v)(\?|$)/i.test(u);
    if (!okType) throw new Error("the response was not a video file");
    setSource(URL.createObjectURL(b), "clip");
  } catch (err) {
    say(statusEl, "Could not load this URL — it must be a direct video file whose server allows browser access. (" + err.message + ")", "error");
  } finally {
    btn.disabled = false;
  }
});

$("url").addEventListener("keydown", e => { if (e.key === "Enter") $("loadUrl").click(); });

video.addEventListener("loadedmetadata", () => {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) {
    $("export").disabled = true;
    say(statusEl, "This file has no playable video track.", "error");
    return;
  }
  $("export").disabled = false;
  const start = clampStart(Number($("start").value));
  $("start").value = start;
  $("start").max = Math.max(0, Math.floor(video.duration - 1));
  const usable = selectedDuration();
  $("videoMeta").textContent = `Source: ${fmtTime(video.duration)} · ${w}×${h} · exporting ${fmtTime(usable)}`;
  say(statusEl, `Video loaded — ${fmtTime(video.duration)} · ${w}×${h}. Clip will use ${fmtTime(usable)}.`, "success");
  updateEstimate();
});

video.addEventListener("error", () => {
  if (video.src) {
    $("export").disabled = true;
    say(statusEl, "Could not decode this video. Try MP4 (H.264) or WebM.", "error");
  }
});

/* ---------- trim controls ---------- */
$("useTime").addEventListener("click", () => {
  $("start").value = clampStart(video.currentTime);
  say(statusEl, `Start set to ${fmtTime(Number($("start").value))}.`, "info");
  updateEstimate();
});

document.querySelectorAll("[data-nudge]").forEach(b => {
  b.addEventListener("click", () => {
    $("start").value = clampStart(Number($("start").value) + Number(b.dataset.nudge));
    updateEstimate();
  });
});

$("start").addEventListener("change", e => {
  e.target.value = clampStart(e.target.value);
  updateEstimate();
});

$("duration").addEventListener("change", updateEstimate);

function updateEstimate() {
  const d = selectedDuration();
  const mb = ((3500000 + 128000) * d) / 8 / 1024 / 1024;
  $("estimate").textContent = `≈ ${mb.toFixed(1)} MB · about ${fmtTime(d)} of real-time rendering`;
  if (video.src && Number.isFinite(video.duration)) {
    const preset = Number($("duration").value) || 150;
    const avail = video.duration - clampStart(Number($("start").value));
    if (avail < preset) {
      $("videoMeta").textContent = `Source: ${fmtTime(video.duration)} · ${video.videoWidth}×${video.videoHeight} · only ${fmtTime(Math.max(0, avail))} left after the start point`;
    } else {
      $("videoMeta").textContent = `Source: ${fmtTime(video.duration)} · ${video.videoWidth}×${video.videoHeight} · exporting ${fmtTime(d)}`;
    }
  }
}

/* ---------- live preview overlays ---------- */
function syncPreview() {
  const cap = $("caption").value.trim();
  const capEl = $("previewCaption");
  if (cap) {
    capEl.textContent = cap;
    capEl.classList.remove("hidden");
  } else {
    capEl.classList.add("hidden");
  }
  const op = Number($("opacity").value) / 100;
  $("opacityOut").value = $("opacity").value + "%";
  $("previewWatermark").style.opacity = String(op);
}
$("caption").addEventListener("input", syncPreview);
$("opacity").addEventListener("input", syncPreview);
syncPreview();

/* ---------- range preview ---------- */
function stopPreview() {
  previewing = false;
  try { video.pause(); } catch { /* ignore */ }
  $("previewRange").textContent = "Preview selected range";
}

$("previewRange").addEventListener("click", async () => {
  if (previewing) { stopPreview(); return; }
  if (!video.src || !Number.isFinite(video.duration)) {
    say(statusEl, "Load a video first.", "error");
    return;
  }
  const start = clampStart(Number($("start").value));
  const dur = selectedDuration();
  try {
    previewing = true;
    $("previewRange").textContent = "Stop preview";
    await seekTo(start);
    video.muted = false;
    await video.play();
    const tick = () => {
      if (!previewing) return;
      if (video.ended || video.currentTime >= start + dur) { stopPreview(); return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  } catch (err) {
    stopPreview();
    say(statusEl, "Preview failed: " + err.message, "error");
  }
});

/* ---------- drag & drop ---------- */
window.addEventListener("dragover", e => e.preventDefault());
window.addEventListener("drop", e => {
  e.preventDefault();
  const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) loadFile(f);
});

/* ---------- render ---------- */
function drawFrame(ctx, opacity, captionLines) {
  if (video.readyState < 2 || !video.videoWidth) return;
  const vw = video.videoWidth, vh = video.videoHeight;
  const scale = Math.max(720 / vw, 1280 / vh);
  const sw = 720 / scale, sh = 1280 / scale;
  const sx = (vw - sw) / 2, sy = (vh - sh) / 2;
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, 720, 1280);

  // centre watermark
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.textAlign = "center";
  ctx.font = "900 43px Arial, sans-serif";
  ctx.fillStyle = "#fff";
  ctx.shadowColor = "#000";
  ctx.shadowBlur = 12;
  ctx.fillText("CLIPRUSH", 360, 650);
  ctx.restore();

  // subtitles
  if (captionLines.length) {
    ctx.save();
    ctx.textAlign = "center";
    ctx.font = "900 42px Arial, sans-serif";
    ctx.lineWidth = 8;
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(0,0,0,.85)";
    ctx.fillStyle = "#fff";
    captionLines.forEach((line, i) => {
      const y = 1010 + i * 54;
      ctx.strokeText(line.toUpperCase(), 360, y, 660);
      ctx.fillText(line.toUpperCase(), 360, y, 660);
    });
    ctx.restore();
  }
}

async function render() {
  if (rendering) return;
  if (!video.src || !Number.isFinite(video.duration)) {
    say(exportStatusEl, "Wait until the video metadata loads.", "error");
    return;
  }
  const start = clampStart(Number($("start").value));
  const duration = selectedDuration();
  if (video.duration - start < 3) {
    say(exportStatusEl, "Not enough footage after the start point — move the start earlier.", "error");
    return;
  }
  const mime = supportedMime();
  if (!mime) {
    say(exportStatusEl, "This browser does not expose a supported MediaRecorder format. Try an updated Safari or Chrome.", "error");
    return;
  }
  if (!window.HTMLCanvasElement || !HTMLCanvasElement.prototype.captureStream) {
    say(exportStatusEl, "This browser cannot capture a canvas as video.", "error");
    return;
  }

  // stop any range preview
  stopPreview();

  rendering = true;
  cancelRequested = false;
  const btn = $("export");
  btn.disabled = true;
  btn.textContent = "Rendering…";
  $("cancel").classList.remove("hidden");
  $("resultRow").classList.add("hidden");
  $("progress").classList.remove("hidden");
  $("progressBar").style.width = "0%";
  await requestWakeLock();

  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 1280;
  const ctx = canvas.getContext("2d", { alpha: false });
  const stream = canvas.captureStream(30);

  const captionLines = $("caption").value.split("\n").map(s => s.trim()).filter(Boolean).slice(0, 3);
  const opacity = Number($("opacity").value) / 100;
  const mutePlayback = $("muteRender").checked;
  const noAudio = $("noAudio").checked;
  const prevMuted = video.muted;

  let recorder = null;
  let stopped = null;
  let graph = null;
  let prevGain = 1;
  let painting = true;
  let chunks = [];
  let outcome = null;
  let failure = null;

  const schedule = ("requestVideoFrameCallback" in video)
    ? cb => video.requestVideoFrameCallback(cb)
    : cb => requestAnimationFrame(cb);
  const paint = () => {
    if (!painting) return;
    drawFrame(ctx, opacity, captionLines);
    schedule(paint);
  };

  try {
    graph = getAudioGraph();
    await graph.ctx.resume();
    prevGain = graph.gain.gain.value;
    if (mutePlayback) graph.gain.gain.value = 0;
    if (!noAudio) graph.dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));

    recorder = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: 3500000,
      audioBitsPerSecond: 128000
    });
    recorder.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    stopped = new Promise((res, rej) => {
      recorder.onstop = res;
      recorder.onerror = e => rej(e.error || new Error("Recording failed"));
    });

    say(exportStatusEl, `Preparing — seeking to ${fmtTime(start)}…`, "info");
    await seekTo(start);
    drawFrame(ctx, opacity, captionLines);

    recorder.start(1000);
    video.muted = false;
    await video.play();
    painting = true;
    schedule(paint);
    say(exportStatusEl, "Rendering… keep this tab open.", "info");

    const endAt = start + duration;
    const t0 = performance.now();
    outcome = await new Promise((resolve, reject) => {
      const tick = () => {
        if (cancelRequested) { video.pause(); resolve("cancelled"); return; }
        if (video.ended || video.currentTime >= endAt) { video.pause(); resolve("done"); return; }
        if (video.paused) { reject(new Error("Playback stopped before the clip finished.")); return; }
        const frac = Math.min(1, Math.max(0, (video.currentTime - start) / duration));
        const pct = Math.floor(frac * 100);
        const elapsed = (performance.now() - t0) / 1000;
        const total = elapsed / Math.max(frac, 0.001);
        const eta = Math.max(0, total - elapsed);
        $("progressBar").style.width = pct + "%";
        $("progress").setAttribute("aria-valuenow", String(pct));
        say(exportStatusEl, `Rendering ${pct}% · about ${fmtTime(eta)} left · keep the screen on.`, "info");
        setTimeout(tick, 250);
      };
      tick();
    });
  } catch (err) {
    failure = err;
  } finally {
    painting = false;
    try { if (recorder && recorder.state !== "inactive") { recorder.stop(); await stopped; } } catch { /* ignore */ }
    try { video.pause(); } catch { /* ignore */ }
    video.muted = prevMuted;
    // Stop only this render's canvas tracks — the audio graph's track is persistent
    // and reused by the next render, so it must keep living.
    stream.getVideoTracks().forEach(t => { try { t.stop(); } catch { /* ignore */ } });
    if (graph) { try { graph.gain.gain.value = prevGain; } catch { /* ignore */ } }
    releaseWakeLock();
    $("progress").classList.add("hidden");
    $("cancel").classList.add("hidden");
    btn.disabled = false;
    btn.textContent = "Render my clip";
    rendering = false;
  }

  if (failure) {
    say(exportStatusEl, "Export stopped: " + failure.message + " If this repeats, try a shorter source file or another browser.", "error");
    return;
  }
  if (outcome === "cancelled") {
    say(exportStatusEl, "Render cancelled — nothing was saved.", "info");
    return;
  }

  const type = (mime.split(";")[0] || "video/webm").trim();
  const ext = type.includes("mp4") ? "mp4" : "webm";
  const blob = new Blob(chunks, { type });
  if (lastBlobUrl) URL.revokeObjectURL(lastBlobUrl);
  lastBlobUrl = URL.createObjectURL(blob);
  const slug = (sourceName || "clip").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "clip";
  const fileName = `CLIPRUSH-${slug}-${Date.now()}.${ext}`;

  const dl = $("download");
  dl.href = lastBlobUrl;
  dl.download = fileName;
  dl.textContent = `Download ${ext.toUpperCase()} (${(blob.size / 1024 / 1024).toFixed(1)} MB)`;
  $("progressBar").style.width = "100%";

  const shareBtn = $("share");
  shareBtn.classList.add("hidden");
  try {
    const file = new File([blob], fileName, { type: blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      shareBtn.onclick = async () => {
        try {
          await navigator.share({ files: [file], title: "CLIPRUSH clip" });
        } catch (e) {
          if (!e || e.name !== "AbortError") say(exportStatusEl, "Share failed — use the download link instead.", "error");
        }
      };
      shareBtn.classList.remove("hidden");
    }
  } catch { /* File constructor unsupported — download link still works */ }

  $("resultRow").classList.remove("hidden");
  say(exportStatusEl, `Finished — ${(blob.size / 1024 / 1024).toFixed(1)} MB ${ext.toUpperCase()} ready.`, "success");
}

$("export").addEventListener("click", () => { render().catch(e => {
  rendering = false;
  say(exportStatusEl, "Export stopped: " + (e && e.message ? e.message : e), "error");
}); });

$("cancel").addEventListener("click", () => {
  cancelRequested = true;
  say(exportStatusEl, "Stopping render…", "info");
});

window.addEventListener("beforeunload", e => {
  if (rendering) { e.preventDefault(); e.returnValue = ""; }
});

window.addEventListener("unload", () => {
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  if (lastBlobUrl) URL.revokeObjectURL(lastBlobUrl);
});

/* ---------- PWA ---------- */
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

updateEstimate();
