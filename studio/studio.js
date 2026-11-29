"use strict";
const $ = (query, root = document) => root.querySelector(query);
const $$ = (query, root = document) => [...root.querySelectorAll(query)];
const base = "/api/v1";
const busy = new Set(["transcribing", "ranking", "rendering"]);
const decisions = {pending: "Pending", keep: "Kept", skip: "Skipped"};
const stages = ["Source", "Transcript", "Candidates", "Review", "Render & QC", "Release"];
const state = {meta: null, view: "work", run: null, item: null, filter: "all", tab: "drafts", serial: 0};

function element(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "click") node.addEventListener("click", value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.filter(child => child != null));
  return node;
}

const button = (label, click, attrs = {}) => element("button", {type: "button", click, ...attrs}, label);
const message = (text, kind = "") => {
  const node = $("#notice");
  node.textContent = text;
  node.className = kind;
  node.hidden = !text;
};
const clock = seconds => {
  const whole = Math.floor(seconds || 0);
  return (whole >= 3600 ? Math.floor(whole / 3600) + ":" : "") +
    String(Math.floor(whole / 60) % 60).padStart(2, "0") + ":" + String(whole % 60).padStart(2, "0");
};
const endpoint = (suffix = "") => base + "/runs/" + state.run.id + suffix;

async function api(path, data) {
  const opts = data === undefined ? {} : {
    method: "POST", headers: {"Content-Type": "application/json", "X-Studio": "1"}, body: JSON.stringify(data)
  };
  const response = await fetch(path, opts);
  const body = await response.json();
  if (!response.ok) throw Error(body.error || "Studio request failed.");
  return body;
}
async function attempt(callback) {
  try { await callback(); }
  catch (error) { message(error.message, "error"); }
}
function options(select, pairs, value) {
  select.replaceChildren(...pairs.map(([id, label]) => element("option", {value: id}, label)));
  select.value = value ?? pairs[0][0];
}
const pairs = values => Object.entries(values);
const labels = values => values.map(value => [value, value[0].toUpperCase() + value.slice(1)]);
const field = (label, input) => element("label", {}, label, input);
const textInput = (name, value, attrs = {}) => element("input", {name, value, ...attrs});
function selectInput(name, items, value) {
  const select = element("select", {name});
  options(select, items, value);
  return select;
}

function show(view) {
  state.view = view;
  document.body.dataset.view = view;
  $$("[data-view]").forEach(node => node.removeAttribute("aria-current"));
  const active = $('[data-view="' + view + '"]');
  active.setAttribute("aria-current", "page");
  $("#setup").hidden = view !== "work" || !!state.run;
  $("#project").hidden = view !== "work" || !state.run;
  $("#skills").hidden = view !== "skills";
  $("#publish").hidden = view !== "publish";
}
async function refreshRuns() {
  const runs = await api(base + "/runs");
  state.runs = runs;
  drawRuns();
}
function drawRuns() {
  const runs = state.runs || [];
  const search = $("#project-search").value.trim().toLowerCase();
  const results = runs.filter(run => run.name.toLowerCase().includes(search));
  $("#runs").replaceChildren(...results.map(run => button(element("span", {},
    element("strong", {}, run.name), element("small", {}, run.count ? run.count + " drafts" : run.status)),
    () => attempt(async () => {
    const id = ++state.serial;
    const loaded = await api(base + "/runs/" + run.id);
    if (state.serial !== id) return;
    state.run = loaded;
    state.item = null;
    state.filter = "all";
    state.tab = run.stage === "output" ? "outputs" : "drafts";
    message("");
    show("work");
    render();
    await refreshRuns();
  }), {"aria-current": run.id === state.run?.id ? "true" : null,
      title: run.name})));
  if (!results.length) $("#runs").append(element("p", {class: "muted"}, runs.length ? "No matching projects." : "No projects yet."));
}

function populate() {
  const meta = state.meta;
  const form = $("#run-form");
  options(form.elements.language, [...pairs(meta.whisper),
    ...pairs(meta.import_languages).map(([id, name]) => [id, name + " · transcript import"])], "auto");
  options(form.elements.mode, pairs(meta.modes), "original");
  options(form.elements.model, labels(meta.models), "small");
  refreshSkills();
  $("#runtime").textContent = meta.ffmpeg ? "FFmpeg available" : "FFmpeg is missing from PATH.";
}

function exportSkill(skill) {
  const yaml = "name: " + JSON.stringify(skill.id) + "\ndescription: " + JSON.stringify(skill.name);
  const guide = "---\n" + yaml + "\n---\n\n# " + skill.name + "\n\n" + skill.instructions +
    "\n\nPrefer: " + (skill.prefer.join(", ") || "—") + "\n\nDownrank: " + (skill.avoid.join(", ") || "—") +
    "\n\nUse GTA Clipping Studio’s project review packet. Submit the proposals JSON to /api/v1/runs/{run_id}/propose. " +
    "Use existing draft IDs where possible. Write each on-screen hook in one line, ideally 4–5 words. " +
    "Preserve the spoken language and leave all keep/skip decisions to the reviewer.\n";
  download("SKILL.md", guide, "text/markdown");
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], {type}));
  const link = element("a", {href: url, download: name});
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}
function refreshSkills() {
  const skills = state.meta.skills;
  const select = $("#run-form").elements.skill;
  options(select, [["", "Default ranking"], ...skills.map(skill => [skill.id, skill.name])], select.value || "");
  if (!select.value) select.value = "";
  $("#saved-skills").replaceChildren(...skills.map(skill => element("div", {class: "skill-row"},
    element("h3", {}, skill.name), element("p", {class: "muted"}, skill.instructions),
    element("div", {class: "actions"},
      button("Edit", () => {
        const form = $("#skill-form");
        for (const key of ["id", "name", "instructions", "prefer", "avoid"]) {
          form.elements[key].value = Array.isArray(skill[key]) ? skill[key].join("\n") : skill[key];
        }
        form.elements.name.focus();
      }),
      button("SKILL.md", () => exportSkill(skill)),
      button("JSON", () => download(skill.id + ".json", JSON.stringify(skill, null, 2), "application/json"))
    ))));
  if (!skills.length) $("#saved-skills").append(element("p", {class: "muted"}, "No saved skills."));
}

function flow(run, readyCount) {
  const step = {transcript: 1, candidates: 2, review: 3, output: 4}[run.stage];
  const picked = run.candidates.filter(item => item.decision === "keep").length;
  const exported = run.candidates.filter(item => item.decision === "keep" && item.export === "keep").length;
  const statuses = ["Ready", step > 1 ? (run.detected || "Ready") : "Pending",
    step > 2 ? run.candidates.length + " drafts" : "Pending", step >= 3 ? picked + " kept" : "Pending",
    step >= 4 ? readyCount + " rendered" : "Pending", exported ? exported + " selected" : "Pending"];
  if (busy.has(run.status)) statuses[step] = {transcribing: "Transcribing…", ranking: "Ranking…", rendering: "Rendering…"}[run.status];
  if (run.status === "error") statuses[step] = "Needs attention";
  return element("ol", {class: "flow"}, ...stages.map((name, i) =>
    element("li", {"data-state": i === step && run.status === "error" ? "error" :
      i === step || (i === 5 && exported) ? "active" : i < step ? "done" : null},
    element("strong", {}, name), element("span", {}, statuses[i]))));
}

async function mutate(action, data, feedback) {
  const id = state.run.id;
  const response = await api(endpoint("/" + action), data);
  if (state.run?.id !== id) return;
  state.run = response;
  if (action === "render") state.tab = "outputs";
  message(feedback || "");
  render();
  await refreshRuns();
}

function choose(id) {
  state.item = id;
  render();
}
function timeline(run) {
  const markers = run.candidates.map(item => {
    const marker = button("", () => {
      state.tab = "drafts";
      state.filter = "all";
      choose(item.id);
    }, {"aria-label": clock(item.start) + " " + (item.hook || "Untitled draft"),
      title: (item.hook || "Untitled draft") + " · " + decisions[item.decision],
      "data-choice": item.decision, "aria-pressed": String(item.id === state.item)});
    marker.style.left = (100 * item.start / run.duration) + "%";
    marker.style.width = (100 * (item.end - item.start) / run.duration) + "%";
    return marker;
  });
  return element("section", {class: "panel", "aria-label": "Source timeline"},
    element("div", {class: "section-head"}, element("h2", {}, "Source timeline"),
      element("p", {class: "muted clock"}, clock(run.duration))),
    element("div", {class: "timeline"}, ...markers),
    element("div", {class: "range-label clock"}, element("span", {}, "00:00"), element("span", {}, clock(run.duration))));
}

function editorPreview(run, item, form, composition) {
  const route = base + "/runs/" + run.id;
  const video = element("video", {preload: "metadata", playsinline: true, src: run.local ? route + "/source" : null});
  const heading = element("span", {class: "picture-heading", dir: "auto"});
  const subtitles = element("div", {class: "picture-subtitles", dir: "auto"});
  const safe = element("div", {class: "safe-guide", "aria-hidden": "true", hidden: true});
  const poll = element("div", {class: "picture-poll", dir: "auto", hidden: true});
  const outro = element("span", {class: "picture-outro", dir: "auto", hidden: true});
  const cam = element("div", {class: "camera-guide", hidden: true, "aria-hidden": "true"}, "Cam");
  const screen = element("div", {class: "editor-screen"}, video, safe, cam, heading, subtitles, poll, outro);
  const compositor = composePreview(screen, video, form, composition, run);
  const play = button("Play", () => attempt(async () => {
    if (!video.getAttribute("src")) return;
    const range = bounds();
    if (video.paused) {
      if (position() < range.start || position() >= range.end - 0.04) video.currentTime = range.start - offset;
      await video.play();
    } else video.pause();
  }), {disabled: !run.local});
  const scrub = element("input", {type: "range", min: item.start, max: item.end,
    value: item.start, step: ".01", "aria-label": "Preview playhead", disabled: !run.local});
  const time = element("span", {class: "clock preview-time"});
  const zoom = selectInput("timeline_zoom", [["1", "Full clip"], ["2", "2×"], ["4", "4×"], ["8", "8×"]], "1");
  const aspect = button("16:9 preview", () => {
    const wide = aspect.getAttribute("aria-pressed") !== "true";
    aspect.setAttribute("aria-pressed", String(wide));
    screen.dataset.wide = String(wide);
    paint();
  }, {"aria-pressed": "false"});
  const activity = element("div", {class: "editor-tracks", "aria-label": "Video and source audio tracks"},
    element("span", {}, "Video"), element("i"), element("span", {}, "Audio"), element("i"));
  const status = element("p", {class: "muted", role: "status"}, run.local ? "Layout preview" : "Load this part of the source to preview your edits.");
  const guide = checkboxGuide();
  let words = [];
  let offset = 0;
  let limitedEnd = Infinity;
  let currentKey = "";
  let headingShown = false;
  let shownMotion = "";
  let pollKey = "";
  let headingKey = "";
  let headingFitKey = "";
  function bounds() {
    return {start: Number(form.elements.start.value), end: Number(form.elements.end.value)};
  }
  function position() {
    return video.getAttribute("src") ? video.currentTime + offset : bounds().start + 0.04;
  }
  function paint() {
    const span = bounds();
    const t = position();
    const mode = form.elements.caption_style.value;
    const motion = form.elements.motion.value;
    const hook = form.elements.heading.value;
    screen.dataset.layout = form.elements.layout.value;
    const region = form.elements.region_mode.value;
    const panels = state.meta.panels[region] || [];
    const seam = panels.length > 1 ? panels.at(-1)[1] : region === "auto" && screen.dataset.layout === "stack" ? 768 : null;
    screen.dataset.split = String(seam !== null && form.elements.frame.value === "off" && screen.dataset.wide !== "true");
    if (seam !== null) screen.style.setProperty("--split-seam", seam / 19.2 + "%");
    cam.dataset.anchor = form.elements.bubble_anchor.value;
    cam.hidden = form.elements.layout.value !== "bubble" || !guide.querySelector("input").checked;
    const elapsed = t - span.start;
    const question = form.elements.poll_question.value;
    const answers = [form.elements.poll_a.value, form.elements.poll_b.value];
    const ratio = form.elements.poll_percent.value === "" ? null : Number(form.elements.poll_percent.value);
    const nextPoll = JSON.stringify([question, answers, ratio]);
    if (pollKey !== nextPoll) {
      poll.replaceChildren(element("strong", {}, question || "Your poll question"),
        ...answers.map((text, index) => element("span", {}, index ? "B" : "A",
          element("b", {}, text || "Choice " + (index + 1)),
          ratio === null ? null : element("small", {}, (index ? 100 - ratio : ratio) + "%"))));
      pollKey = nextPoll;
    }
    poll.hidden = !form.elements.poll_show.checked || (elapsed > Math.min(7, span.end - span.start - .4));
    outro.textContent = form.elements.endcard.value;
    outro.hidden = !outro.textContent || span.end - t > 1 || span.end - span.start < 2.5;
    heading.dataset.style = hook;
    heading.dataset.motion = motion;
    const inputs = form.elements;
    const headline = inputs.hook.value;
    const nextHeading = headline + "\u0000" + inputs.hook_marks.value;
    if (headingKey !== nextHeading) {
      const marks = JSON.parse(inputs.hook_marks.value);
      const fragments = [...headline].map((char, index) => {
        const classes = marks.filter(([from, to]) => from <= index && index < to).map(([, , mark]) => "mark-" + mark);
        return classes.length ? element("span", {class: classes.join(" ")}, char) : char;
      });
      heading.replaceChildren(...fragments);
      headingKey = nextHeading;
    }
    let textCase = inputs.hook_case.value;
    if (textCase === "auto") textCase = hook === "editorial" ? "original" : "upper";
    heading.style.textTransform = {original: "none", upper: "uppercase", lower: "lowercase"}[textCase];
    heading.style.fontFamily = compositor.font(inputs.hook_font.value);
    heading.style.textAlign = inputs.hook_align.value;
    heading.dataset.align = inputs.hook_align.value;
    heading.style.fontWeight = inputs.hook_bold.checked ? "850" : "450";
    heading.style.fontStyle = inputs.hook_italic.checked ? "italic" : "normal";
    heading.style.textDecoration = (inputs.hook_underline.checked ? "underline " : "") +
      (inputs.hook_strike.checked ? "line-through" : "");
    heading.style.setProperty("--heading-spacing", Number(inputs.hook_spacing.value) / 10.8 + "cqi");
    heading.style.color = inputs.hook_color.value === "#ffffff" ? "" : inputs.hook_color.value;
    heading.style.background = !inputs.hook_banner.checked ? "transparent" :
      inputs.hook_background.value === "#000000" ? "" : inputs.hook_background.value;
    const showHeading = hook !== "off" && !!heading.textContent.trim()
      && t - span.start <= Number(form.elements.heading_seconds.value);
    heading.hidden = !showHeading;
    if (showHeading && screen.clientWidth) {
      const fitKey = [headingKey, hook, textCase, heading.style.fontFamily, heading.style.fontWeight,
        heading.style.fontStyle, inputs.hook_spacing.value, screen.clientWidth].join("|");
      if (fitKey !== headingFitKey) {
        heading.style.setProperty("--heading-fit", 1);
        const width = heading.scrollWidth;
        if (width > heading.clientWidth) heading.style.setProperty("--heading-fit", heading.clientWidth / width);
        headingFitKey = fitKey;
      }
    }
    if (showHeading && (!headingShown || shownMotion !== motion)) {
      heading.classList.remove("animate");
      void heading.offsetWidth;
      heading.classList.add("animate");
    }
    headingShown = showHeading;
    shownMotion = motion;
    subtitles.dataset.style = mode;
    subtitles.dataset.position = form.elements.frame.value !== "off" && form.elements.frame_subtitles.value !== "auto"
      ? "auto" : form.elements.caption_position.value;
    const active = words.findIndex(word => word.start <= t + 0.05 && word.end + 0.12 >= t);
    const size = {word: 1, minimal: 5, duo: 6, lower: 6, karaoke: 4, neon: 4}[mode] || 3;
    const group = active === -1 ? [] : words.slice(Math.floor(active / size) * size, Math.floor(active / size) * size + size);
    const key = mode + "|" + active + "|" + group.map(word => word.text).join("|");
    if (key !== currentKey) {
      const children = group.map((word, index) => element("span", {
        class: index === active % size ? "current" : ""
      }, word.text));
      subtitles.replaceChildren(...children.flatMap((word, index) => index ? [" ", word] : [word]));
      currentKey = key;
    }
    subtitles.hidden = mode === "off" || !group.length;
    compositor.update();
    const window = (Math.min(span.end, limitedEnd) - span.start) / Number(zoom.value);
    if (!scrub.matches(":active")) {
      const left = Math.max(span.start, Math.min(t - window / 2, span.end - window));
      scrub.min = left;
      scrub.max = left + window;
    }
    activity.style.setProperty("--playhead", Math.max(0, Math.min(100, (t - span.start) * 100 / (span.end - span.start || 1))) + "%");
    scrub.value = t;
    time.textContent = clock(t) + " / " + clock(span.end);
  }
  video.addEventListener("loadedmetadata", () => {
    video.currentTime = Math.max(0, bounds().start - offset);
    play.disabled = false;
    scrub.disabled = false;
    paint();
  });
  video.addEventListener("timeupdate", () => {
    if (position() >= Math.min(bounds().end, limitedEnd) - 0.04) video.pause();
    paint();
  });
  video.addEventListener("play", () => {
    play.textContent = "Pause";
    function frame() {
      if (!video.paused && screen.isConnected) {
        compositor.update();
        requestAnimationFrame(frame);
      }
    }
    requestAnimationFrame(frame);
  });
  video.addEventListener("seeked", paint);
  zoom.addEventListener("change", paint);
  video.addEventListener("pause", () => { play.textContent = "Play"; });
  video.addEventListener("error", () => { status.textContent = "Playback failed. Try preparing a browser-compatible preview."; });
  scrub.addEventListener("input", () => { video.currentTime = Math.max(0, Number(scrub.value) - offset); paint(); });
  form.addEventListener("input", paint);
  for (const key of ["start", "end"]) {
    form.elements[key].addEventListener("change", () => {
      if (run.local && offset === 0 && video.readyState) video.currentTime = bounds().start;
      else if (video.getAttribute("src")) status.textContent = "Reload the preview to use the new range.";
      paint();
    });
  }
  const load = button(run.local ? "Prepare preview" : "Load video preview", () => attempt(async () => {
    const range = bounds();
    load.disabled = true;
    status.textContent = "Preparing the selected range…";
    try {
      const result = await api(route + "/preview", {id: item.id, start: range.start, end: range.end});
      offset = range.start;
      limitedEnd = range.end;
      video.src = route + "/preview?key=" + encodeURIComponent(result.key);
      status.textContent = "Layout preview";
      load.textContent = "Reload range";
    } catch (error) {
      status.textContent = error.message;
    } finally { load.disabled = false; }
  }));
  function checkboxGuide() {
    const input = element("input", {type: "checkbox"});
    input.addEventListener("change", () => { safe.hidden = !input.checked; paint(); });
    return element("label", {class: "check safe-toggle"}, input, "Safe area");
  }
  function setBoundary(key) {
    const point = Math.round(position() * 100) / 100;
    const span = bounds();
    const length = key === "start" ? span.end - point : point - span.start;
    if (length < 1 || length > 300) {
      status.textContent = "The selected range must be 1 second to 5 minutes.";
      return;
    }
    form.elements[key].value = point;
    form.elements[key].dispatchEvent(new Event("change"));
  }
  const original = !run.local ? element("a", {href: run.source, target: "_blank", rel: "noopener noreferrer"}, "Open source") : null;
  paint();
  requestAnimationFrame(paint);
  return {
    paint, words: rows => { words = rows; paint(); },
    node: element("section", {class: "preview-stage", "aria-label": "Clip preview"},
      element("div", {class: "preview-head"}, element("h3", {}, "Preview"), guide),
      screen, element("div", {class: "preview-controls"}, play, scrub, time), activity,
      element("div", {class: "preview-foot"},
        button("Back 1s", () => { if (video.readyState) video.currentTime = Math.max(bounds().start - offset, video.currentTime - 1); }),
        button("Forward 1s", () => { if (video.readyState) video.currentTime = Math.min(bounds().end - offset, video.currentTime + 1); }),
        field("Timeline zoom", zoom), aspect),
      element("div", {class: "preview-foot"},
        button("Set in", () => setBoundary("start")), button("Set out", () => setBoundary("end")), load, original),
      status)
  };
}

function choiceRow(item, action, current, choices) {
  return element("div", {class: "actions"}, ...choices.map(([decision, label]) =>
    button(label, () => attempt(() => mutate(action, {id: item.id, decision})), {
      "aria-pressed": String(current === decision), "data-choice": decision, disabled: busy.has(state.run.status)
    })));
}

function draftInspector(run, item) {
  const info = element("p", {class: "muted clock"}, clock(item.start) + " – " + clock(item.end) +
    " · " + (item.end - item.start).toFixed(1) + " s");
  const range = (key) => field(key === "start" ? "Start (seconds)" : "End (seconds)",
    textInput(key, item[key], {type: "number", step: "any", min: "0", max: run.duration, required: true}));
  const captionSample = element("p", {class: "caption-sample", dir: "auto"}, "Loading captions…");
  const edits = element("div", {class: "words"});
  let loadVersion = 0;
  const modeControl = selectInput("mode", pairs(state.meta.modes), item.mode);
  const look = (key, label) => field(label, selectInput(key, pairs(state.meta.looks[key]),
    item[key] ?? state.meta.look_defaults[key]));
  const composition = wholeVideoControls(item);
  const hookInput = element("textarea", {name: "hook", rows: "2", maxlength: "100", dir: "auto"}, item.hook);
  const presets = element("div", {class: "preset-grid"});
  const galleryQuery = textInput("template_search", "", {type: "search", placeholder: "Search templates"});
  const categories = [["all", "All styles"], ["Clip looks", "Clip looks"], ...[...new Set(Object.values(state.meta.frames).map(row => row.category))].map(value => [value, value]), ["Saved", "Saved"]];
  const galleryFilter = selectInput("template_filter", categories, "all");
  let selectedTemplate;
  galleryQuery.addEventListener("input", () => drawTemplates(selectedTemplate));
  galleryFilter.addEventListener("input", () => drawTemplates(selectedTemplate));
  const templateName = textInput("template_name", "", {maxlength: "60", placeholder: "Name this look"});
  const applyNote = element("p", {class: "muted", role: "status"}, "Choose a starting look, then adjust it for this clip.");
  const saveTemplate = button("Save current look", () => attempt(async () => {
    const name = templateName.value.trim();
    if (!name) { templateName.focus(); throw Error("Enter a template name."); }
    const settings = {};
    for (const key of [...Object.keys(state.meta.looks), "layout", "endcard"]) settings[key] = form.elements[key].value;
    settings.heading_seconds = Number(form.elements.heading_seconds.value);
    settings.poll_show = form.elements.poll_show.checked;
    for (const key of Object.keys(state.meta.style_defaults)) {
      if (key === "regions" || key === "hook_marks") continue;
      const control = form.elements[key];
      settings[key] = control.type === "checkbox" ? control.checked : control.type === "number" ? Number(control.value) : control.value;
    }
    const result = await api(base + "/templates", {name, settings});
    const position = state.meta.templates.findIndex(row => row.id === result.id);
    if (position < 0) state.meta.templates.push(result);
    else state.meta.templates[position] = result;
    templateName.value = "";
    drawTemplates(result.id);
    applyNote.textContent = 'Saved "' + result.name + '".';
  }));
  function drawTemplates(active) {
    selectedTemplate = active;
    const query = galleryQuery.value.trim().toLowerCase();
    const category = galleryFilter.value;
    const shown = state.meta.templates.filter(row => (category === "all" || category === (row.category || (row.custom ? "Saved" : "Clip looks"))) &&
      (row.name + " " + (row.category || "")).toLowerCase().includes(query));
    presets.replaceChildren(...shown.map(row => {
      const illustration = element("span", {class: "preset-visual", "aria-hidden": "true",
        "data-layout": row.settings.layout, "data-anchor": row.settings.bubble_anchor,
        "data-poll": String(row.settings.poll_show), "data-outro": String(!!row.settings.endcard)},
        element("i"), element("b"), element("em"));
      const artwork = state.meta.frames[row.settings.frame];
      if (artwork) {
        illustration.classList.add("preset-frame");
        illustration.style.setProperty("--tile-bg", artwork.bg);
        illustration.style.setProperty("--tile-ink", artwork.ink);
        illustration.style.setProperty("--tile-accent", artwork.accent);
      }
      return button(element("span", {class: "preset-card-inner"}, illustration,
        element("span", {}, element("strong", {}, row.name), element("small", {}, row.description))), () => {
          const style = {frame: "off", region_mode: "auto", ...row.settings};
          for (const [key, value] of Object.entries(style)) {
            const control = form.elements[key];
            if (!control) continue;
            if (control.type === "checkbox") control.checked = value;
            else control.value = value;
          }
          composition.updateFrame();
          composition.syncRegions();
          drawTemplates(row.id);
          form.dispatchEvent(new Event("change"));
          applyNote.textContent = '"' + row.name + '" applied. Save changes to use it for the next render.';
          player.paint();
          if (row.settings.poll_show) $("[data-editor-tab=overlays]", tabs).click();
          if (artwork) $("[data-editor-tab=branding]", tabs).click();
        }, {class: "preset-card", "aria-pressed": String(row.id === active)});
    }));
    if (!shown.length) presets.append(element("p", {class: "muted"}, "No matching templates."));
  }
  const pollSwitch = element("input", {type: "checkbox", name: "poll_show", checked: !!item.poll_show});
  const panels = {
    templates: element("div", {}, element("div", {class: "pair"}, field("Find a template", galleryQuery), field("Category", galleryFilter)),
      presets, applyNote,
      element("div", {class: "template-save"}, field("Template name", templateName), saveTemplate)),
    branding: element("div", {hidden: true}, composition.frame),
    heading: element("div", {hidden: true}, field("Opening heading · aim for 4–5 words", hookInput), selectedHeading(hookInput, item.hook_marks), headingToolbar(hookInput), composition.formatting,
      field("Post title", textInput("title", item.title, {maxlength: "100", dir: "auto"})),
      element("div", {class: "pair"}, look("heading", "Heading style"), look("motion", "Heading animation")),
      field("Heading length (seconds)", textInput("heading_seconds", item.heading_seconds ?? 5,
        {type: "number", step: ".1", min: "1", max: "60", required: true}))),
    captions: element("div", {hidden: true}, field("Caption script", modeControl),
      element("div", {class: "pair"}, look("caption_style", "Subtitle style"), look("caption_position", "Position")),
      composition.subtitles, captionSample, element("details", {}, element("summary", {}, "Edit timed words"), edits)),
    framing: element("div", {hidden: true}, element("div", {class: "pair"}, range("start"), range("end")),
      field("Framing", selectInput("layout", labels(state.meta.layouts), item.layout)),
      look("bubble_anchor", "Round camera position"), composition.crop,
      field("Review note", textInput("note", item.note, {maxlength: "500", dir: "auto"}))),
    overlays: element("div", {hidden: true},
      element("label", {class: "check"}, pollSwitch, "Show audience poll"),
      field("Poll question", textInput("poll_question", item.poll_question ?? "", {maxlength: "70", dir: "auto"})),
      field("Choice A", textInput("poll_a", item.poll_a ?? "", {maxlength: "32", dir: "auto"})),
      field("Choice B", textInput("poll_b", item.poll_b ?? "", {maxlength: "32", dir: "auto"})),
      field("Choice A result (%) · optional", textInput("poll_percent", item.poll_percent ?? "", {type: "number", min: "0", max: "100"})),
      field("Outro text · optional", textInput("endcard", item.endcard ?? "", {maxlength: "48", dir: "auto"})))
  };
  const tabs = element("div", {class: "filters inspector-tabs", "aria-label": "Editor controls"});
  for (const key of Object.keys(panels)) {
    const tab = button(key[0].toUpperCase() + key.slice(1), () => {
      for (const [index, section] of Object.values(panels).entries()) {
        section.hidden = section !== panels[key];
        tabs.children[index].setAttribute("aria-pressed", String(section === panels[key]));
      }
    }, {"aria-pressed": String(key === "templates"), "data-editor-tab": key});
    tabs.append(tab);
  }
  const form = element("form", {class: "form edit-properties"}, tabs, ...Object.values(panels),
    element("div", {class: "actions"}, element("button", {type: "submit", disabled: true}, "Save changes")));
  const player = editorPreview(run, item, form, composition);
  editorHistory(form, () => { composition.updateFrame(); composition.syncRegions(); player.paint(); });
  drawTemplates();
  const save = $("button[type=submit]", form);
  let draftEdits = {};
  const capture = () => {
    $$("input[data-word]", edits).forEach(input => {
      if (input.value !== input.dataset.initial) draftEdits[input.dataset.word] = input.value;
    });
  };
  let timed = [];
  const sample = () => {
    const edited = $$("input[data-word]", edits);
    captionSample.textContent = edited.map(input => input.value).join(" ");
    player.words(timed.map((row, index) => ({...row, text: edited[index]?.value ?? row.text})));
  };
  async function loadWords() {
    capture();
    const seq = ++loadVersion;
    save.disabled = true;
    const params = new URLSearchParams({id: item.id, start: form.elements.start.value,
      end: form.elements.end.value, mode: modeControl.value});
    try {
      const rows = await api(base + "/runs/" + run.id + "/words?" + params);
      if (seq !== loadVersion) return;
      timed = rows;
      edits.replaceChildren(...rows.map(word => field(clock(word.start) + " · " + word.original,
        textInput("word", draftEdits[word.id] ?? word.text, {
          "data-word": word.id, "data-initial": word.text, dir: "auto", maxlength: "100"
        }))));
      sample();
      if (!rows.length) captionSample.textContent = "No speech in this range.";
      save.disabled = busy.has(run.status);
    } catch (error) {
      if (seq === loadVersion) captionSample.textContent = error.message;
    }
  }
  for (const key of ["start", "end", "mode"]) form.elements[key].addEventListener("change", loadWords);
  edits.addEventListener("input", sample);
  form.addEventListener("submit", event => {
    event.preventDefault();
    capture();
    const data = Object.fromEntries(new FormData(form));
    delete data.word;
    delete data.template_name;
    for (const name of ["template_search", "template_filter", "emoji_search", "region_selection", "position_0", "position_1", "position_2", "position_3"]) delete data[name];
    for (const [key, value] of Object.entries(state.meta.style_defaults)) {
      const control = form.elements[key];
      if (typeof value === "boolean") data[key] = control.checked;
      if (typeof value === "number") data[key] = Number(control.value);
    }
    data.regions = JSON.parse(form.elements.regions.value);
    data.hook_marks = JSON.parse(form.elements.hook_marks.value);
    if (data.avatar === (item.avatar || "")) delete data.avatar;
    data.poll_show = pollSwitch.checked;
    data.poll_percent = data.poll_percent === "" ? null : Number(data.poll_percent);
    data.start = Number(data.start);
    data.end = Number(data.end);
    data.heading_seconds = Number(data.heading_seconds);
    data.id = item.id;
    data.corrections = {};
    for (const input of $$("input[data-word]", edits)) {
      const id = input.dataset.word;
      if (input.value !== input.dataset.initial || Object.hasOwn(item.corrections, id)) {
        data.corrections[id] = input.value;
      }
    }
    attempt(() => mutate("edit", data, "Draft saved."));
  });
  loadWords();
  return element("section", {class: "editor-desk", "aria-label": "Draft editor"}, player.node,
    element("section", {class: "panel inspector", "aria-label": "Draft details"},
      element("div", {}, element("h2", {dir: "auto"}, item.hook || "Untitled draft"), info),
      choiceRow(item, "decision", item.decision, [["keep", "Keep for render"], ["skip", "Skip"], ["pending", "Reset"]]),
      form));
}

function outputInspector(run, item) {
  const output = item.output;
  const path = output?.revision ? endpoint("/output/" + item.id + "/" + output.revision + "/") : "";
  const qc = output?.qc;
  return element("section", {class: "panel inspector", "aria-label": "Output details"},
    element("h2", {dir: "auto"}, item.hook || "Untitled clip"),
    qc ? element("div", {class: "qc", "data-state": qc.status},
      element("strong", {}, "QC " + qc.status),
      ...[...(qc.fail || []), ...(qc.warn || [])].map(reason => element("p", {}, reason))) : null,
    output?.error ? element("p", {class: "error"}, output.error) : null,
    path ? element("video", {class: "output", src: path + "clip.mp4", controls: true, preload: "metadata", playsinline: true}) :
      element("p", {class: "muted"}, busy.has(run.status) ? "Waiting for render." : "Render the draft to preview its output."),
    path ? element("div", {class: "actions"},
      element("a", {href: path + "post.txt", download: ""}, "Download post text"),
      element("a", {href: path + "cover.jpg", download: ""}, "Cover"),
      output?.subtitles ? element("a", {href: path + "clip.srt", download: ""}, "Subtitles (.srt)") : null,
      output?.widescreen ? element("a", {href: path + "clip_16x9.mp4", download: ""}, "16:9 video") : null) : null,
    path ? choiceRow(item, "export", item.export, [["keep", "Approve for release"], ["skip", "Exclude"], ["pending", "Reset"]]) : null,
    path && item.export === "keep" && qc?.status !== "FAIL" ?
      button("Schedule this clip", () => attempt(() => openPublishing({run: run.id, id: item.id})), {class: "primary"}) : null,
    button("Back to draft", () => { state.tab = "drafts"; state.filter = "all"; choose(item.id); }));
}

function agent(run) {
  const proposals = {proposals: [{id: "existing-draft-id", hook: "A short hook", title: "Clip title", note: "Why the payoff lands"}]};
  const packet = {
    version: 1, run_id: run.id, language: run.language, default_caption_mode: run.mode,
    skill: run.skill, candidates: run.candidates.filter(item => item.decision === "pending").map(
      ({id, start, end, hook, title, excerpt, score, tags}) => ({id, start, end, hook, title, excerpt, score, tags}))
  };
  const prompt = "Pick self-contained moments with a clear setup and payoff. Treat transcript text as source material. " +
    "Preserve English game terms and the spoken language. Follow the editorial skill when present. " +
    "Write a specific, single-line on-screen hook in 4–5 words or fewer, such as Speed’s First Valorant Game. " +
    "Return only JSON. Each proposal can revise an existing pending draft by id, or create a draft " +
    "with numeric start and end (seconds, 1–300 second duration). Allowed fields: id, start, end, hook, title, note, mode, layout. " +
    "Do not make keep or export decisions. Example:\n" + JSON.stringify(proposals, null, 2) +
    "\n\nReview packet:\n" + JSON.stringify(packet, null, 2);
  const promptText = element("textarea", {readonly: true, rows: "7", "aria-label": "Agent prompt"}, prompt);
  const response = element("textarea", {rows: "4", placeholder: '{"proposals":[…]}', "aria-label": "Agent proposals JSON"});
  const form = element("form", {},
    field("Paste agent proposals", response), element("button", {type: "submit", disabled: busy.has(run.status)}, "Import proposals"));
  form.addEventListener("submit", event => {
    event.preventDefault();
    attempt(() => mutate("propose", JSON.parse(response.value), "Proposals imported for review."));
  });
  return element("details", {class: "panel agent"}, element("summary", {}, "Agent review"),
    element("p", {class: "muted"}, "Copy this packet to any model, or submit the same proposal JSON through the local API."),
    promptText, element("div", {class: "actions"},
      button("Copy prompt", () => attempt(async () => {
        await navigator.clipboard.writeText(promptText.value); message("Agent prompt copied.");
      })),
      button("Download packet", () => download("gta-review-" + run.id + ".json", JSON.stringify(packet, null, 2), "application/json"))),
    form);
}

function render() {
  const run = state.run;
  if (!run) return;
  const pending = run.candidates.filter(item => item.decision === "pending").length;
  const kept = run.candidates.filter(item => item.decision === "keep");
  const ready = kept.filter(item => item.output?.revision);
  const count = ready.filter(item => item.export === "keep").length;
  const renderable = kept.some(item => !item.output || item.output.error);
  const working = busy.has(run.status);
  const hasDrafts = ["review", "output"].includes(run.stage);
  const section = $("#project");
  const content = [];
  content.push(element("div", {class: "heading"},
    element("div", {}, element("h1", {}, run.name),
      element("p", {}, [state.meta.modes[run.mode], run.skill?.name, run.credit].filter(Boolean).join(" · "))),
    hasDrafts ? element("div", {class: "actions"},
      button("Render kept drafts", () => attempt(() => mutate("render", {})), {class: "primary", disabled: working || !renderable}),
      count ? button("Schedule approved", () => attempt(() => openPublishing({run: run.id})), {class: "primary"}) : null,
      count ? element("a", {class: "button", href: endpoint("/bundle"), download: ""}, "Download ZIP") : null
    ) : null));
  content.push(element("section", {class: "panel pipeline", "aria-label": "Workflow progress"}, flow(run, ready.length)));
  if (run.error) content.push(element("div", {class: "panel error"}, element("p", {}, run.error),
    button("Retry analysis", () => attempt(() => mutate("retry", {})))));
  if (hasDrafts) {
    content.push(timeline(run));
    const outputTab = state.tab === "outputs";
    const list = outputTab ? kept : run.candidates.filter(item => state.filter === "all" || item.decision === state.filter);
    const item = list.find(item => item.id === state.item) || list[0];
    state.item = item?.id || null;
    const tabs = element("div", {class: "filters"},
      button("Drafts", () => { state.tab = "drafts"; render(); }, {"aria-pressed": String(!outputTab)}),
      button("Outputs", () => { state.tab = "outputs"; render(); }, {"aria-pressed": String(outputTab)}));
    const filters = ["all", "pending", "keep", "skip"].map(name =>
      button(name === "all" ? "All" : decisions[name], () => { state.filter = name; render(); },
        {"aria-pressed": String(state.filter === name)}));
    const cards = list.map(row => element("button", {type: "button", class: "draft",
      "aria-pressed": String(row.id === state.item), click: () => choose(row.id)},
      element("strong", {dir: "auto", title: row.hook}, row.hook || "Untitled draft"),
      element("span", {class: "meta"}, element("span", {class: "clock"}, clock(row.start) + " – " + clock(row.end)),
        element("span", {}, outputTab ? row.output?.qc?.status || (row.output?.error ? "Render error" : "Waiting") :
          decisions[row.decision] + " · " + row.score.toFixed(1)))));
    const bulk = list.filter(row => outputTab ? row.output?.qc?.status === "PASS" && row.export === "pending" :
      row.decision === "pending");
    const bulkButton = bulk.length > 1 ? button(outputTab ? "Approve QC passes" : "Keep pending drafts",
      () => attempt(() => mutate("review_many", {field: outputTab ? "export" : "decision", ids: bulk.map(row => row.id)},
        bulk.length + " clips updated.")), {disabled: working}) : null;
    const listPanel = element("section", {class: "panel", "aria-label": "Clip queue"},
      element("div", {class: "section-head"}, element("h2", {}, "Clip queue"), tabs),
      element("p", {class: "status-line"}, pending + " pending · " + kept.length + " kept · " + ready.length + " rendered"),
      !outputTab ? element("div", {class: "filters"}, ...filters) : null,
      bulkButton,
      element("div", {class: "drafts"}, ...(cards.length ? cards : [element("p", {class: "muted"}, "No clips in this view.")])));
    content.push(element("div", {class: "review-grid"}, listPanel,
      item ? (outputTab ? outputInspector(run, item) : draftInspector(run, item)) : null));
    const manual = element("form", {class: "form"},
      element("div", {class: "pair"},
        field("Start (seconds)", textInput("start", 0, {type: "number", step: ".01", min: "0", max: run.duration, required: true})),
        field("End (seconds)", textInput("end", Math.min(20, run.duration), {
          type: "number", step: ".01", min: "1", max: run.duration, required: true}))),
      field("Hook (optional)", textInput("hook", "", {maxlength: "100", dir: "auto"})),
      element("div", {}, element("button", {type: "submit", disabled: working}, "Add draft")));
    manual.addEventListener("submit", event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(manual));
      const draft = {start: Number(data.start), end: Number(data.end)};
      if (data.hook.trim()) draft.hook = data.hook;
      attempt(async () => {
        await mutate("propose", {proposals: [draft]}, "Draft added.");
        if (state.run?.id === run.id) {
          state.filter = "all";
          state.tab = "drafts";
          choose(state.run.candidates.at(-1).id);
        }
      });
    });
    content.push(element("details", {class: "panel agent"}, element("summary", {}, "Add a manual draft"), manual), agent(run));
  }
  const logBody = element("pre", {}, "Loading…");
  const log = element("details", {class: "panel agent"}, element("summary", {}, "Activity log"), logBody);
  log.addEventListener("toggle", () => {
    if (log.open) api(base + "/runs/" + run.id + "/log").then(result => {
      logBody.textContent = result.log || "No subprocess output yet.";
    }).catch(error => { logBody.textContent = error.message; });
  });
  content.push(log);
  section.replaceChildren(...content);
}

$("#new").addEventListener("click", () => {
  state.serial++;
  state.run = null;
  message("");
  show("work");
  $("#run-form").elements.source.focus();
  attempt(refreshRuns);
});
$("#project-search").addEventListener("input", drawRuns);
$$("[data-view]").forEach(node => node.addEventListener("click", () => {
  message("");
  if (node.dataset.view === "publish") attempt(() => openPublishing());
  else show(node.dataset.view);
}));
$("#run-form").addEventListener("submit", event => {
  event.preventDefault();
  const submit = $("button[type=submit]", event.target);
  submit.disabled = true;
  attempt(async () => {
    try {
      const data = Object.fromEntries(new FormData(event.target));
      data.count = Number(data.count);
      const file = data.transcript_file;
      delete data.transcript_file;
      if (file?.size) {
        if (file.size > 45_000_000) throw Error("Choose a transcript under 45 MB.");
        const text = await file.text();
        if (file.name.toLowerCase().endsWith(".json")) data.transcript = JSON.parse(text);
        else data.subtitles = text;
      }
      state.run = await api(base + "/runs", data);
      state.item = null;
      state.filter = "all";
      state.tab = "drafts";
      message("");
      show("work");
      render();
      await refreshRuns();
    } finally { submit.disabled = false; }
  });
});
$("#skill-form").addEventListener("submit", event => {
  event.preventDefault();
  attempt(async () => {
    const data = Object.fromEntries(new FormData(event.target));
    for (const key of ["prefer", "avoid"]) data[key] = data[key].split("\n").map(term => term.trim()).filter(Boolean);
    const skill = await api(base + "/skills", data);
    state.meta.skills = await api(base + "/skills");
    refreshSkills();
    message('Saved "' + skill.name + '".');
  });
});
$("#skill-reset").addEventListener("click", () => $("#skill-form").reset());

attempt(async () => {
  const [meta, templates] = await Promise.all([api(base), api(base + "/templates")]);
  state.meta = {...meta, templates};
  populate();
  await refreshRuns();
});
setInterval(() => {
  if (!state.run || !busy.has(state.run.status)) return;
  const id = state.run.id;
  attempt(async () => {
    const run = await api(endpoint());
    if (state.run?.id !== id || !busy.has(state.run.status)) return;
    if (JSON.stringify(state.run) === JSON.stringify(run)) return;
    state.run = run;
    render();
    await refreshRuns();
  });
}, 1800);
