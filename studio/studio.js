"use strict";
const $ = (query, root = document) => root.querySelector(query);
const $$ = (query, root = document) => [...root.querySelectorAll(query)];
const base = "/api/v1";
const busy = new Set(["transcribing", "ranking", "rendering"]);
const decisions = {pending: "Pending", keep: "Kept", skip: "Skipped"};
const stages = ["Source", "Transcript", "Candidates", "Review", "Render & QC", "Export"];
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
  $$("[data-view]").forEach(node => node.removeAttribute("aria-current"));
  const active = $('[data-view="' + view + '"]');
  active.setAttribute("aria-current", "page");
  $("#setup").hidden = view !== "work" || !!state.run;
  $("#project").hidden = view !== "work" || !state.run;
  $("#skills").hidden = view !== "skills";
}
async function refreshRuns() {
  const runs = await api(base + "/runs");
  $("#runs").replaceChildren(...runs.map(run => button(run.name, () => attempt(async () => {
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
  if (!runs.length) $("#runs").append(element("p", {class: "muted"}, "No projects yet."));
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
    "Use existing draft IDs where possible. Preserve the spoken language and leave all keep/skip decisions to the reviewer.\n";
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

function preview(run, item) {
  if (!run.local) {
    const url = new URL(run.source);
    if (url.hostname === "youtu.be" || url.hostname === "youtube.com" || url.hostname.endsWith(".youtube.com")) {
      url.searchParams.set("t", Math.floor(item.start) + "s");
    }
    return element("a", {href: url.href, target: "_blank", rel: "noopener noreferrer"}, "Open source video");
  }
  const video = element("video", {src: endpoint("/source"), controls: true, preload: "metadata", playsinline: true});
  video.addEventListener("loadedmetadata", () => { video.currentTime = item.start; });
  video.addEventListener("timeupdate", () => {
    if (video.currentTime >= item.end && !video.paused) video.pause();
  });
  return video;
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
  const form = element("form", {class: "form"},
    element("div", {class: "pair"}, range("start"), range("end")),
    field("Hook", textInput("hook", item.hook, {maxlength: "100", dir: "auto"})),
    field("Post title", textInput("title", item.title, {maxlength: "100", dir: "auto"})),
    element("div", {class: "pair"}, field("Caption script", modeControl),
      field("Framing", selectInput("layout", labels(state.meta.layouts), item.layout))),
    field("Review note", textInput("note", item.note, {maxlength: "500", dir: "auto"})),
    captionSample,
    element("details", {}, element("summary", {}, "Correct timed captions"), edits),
    element("div", {class: "actions"}, element("button", {type: "submit", disabled: true}, "Save draft edits")));
  const save = $("button[type=submit]", form);
  let draftEdits = {};
  const capture = () => {
    $$("input[data-word]", edits).forEach(input => {
      if (input.value !== input.dataset.initial) draftEdits[input.dataset.word] = input.value;
    });
  };
  const sample = () => { captionSample.textContent = $$("input[data-word]", edits).map(input => input.value).join(" "); };
  async function loadWords() {
    capture();
    const seq = ++loadVersion;
    save.disabled = true;
    const params = new URLSearchParams({id: item.id, start: form.elements.start.value,
      end: form.elements.end.value, mode: modeControl.value});
    try {
      const rows = await api(base + "/runs/" + run.id + "/words?" + params);
      if (seq !== loadVersion) return;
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
    data.start = Number(data.start);
    data.end = Number(data.end);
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
  return element("section", {class: "panel inspector", "aria-label": "Draft details"},
    element("h2", {dir: "auto"}, item.hook || "Untitled draft"), info, preview(run, item),
    choiceRow(item, "decision", item.decision, [["keep", "Keep for render"], ["skip", "Skip"], ["pending", "Reset"]]),
    ...item.tags.map(tag => element("small", {}, tag)), form);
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
      element("a", {href: path + "cover.jpg", download: ""}, "Download cover")) : null,
    path ? choiceRow(item, "export", item.export, [["keep", "Include in export"], ["skip", "Exclude"], ["pending", "Reset"]]) : null,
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
    "Return only JSON. Each proposal can revise an existing pending draft by id, or create a draft " +
    "with numeric start and end (seconds, 1–60 second duration). Allowed fields: id, start, end, hook, title, note, mode, layout. " +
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
      count ? element("a", {class: "button", href: endpoint("/bundle"), download: ""}, "Download " + count + (count === 1 ? " clip" : " clips")) : null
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
    const listPanel = element("section", {class: "panel", "aria-label": "Clip queue"},
      element("div", {class: "section-head"}, element("h2", {}, "Clip queue"), tabs),
      element("p", {class: "status-line"}, pending + " pending · " + kept.length + " kept · " + ready.length + " rendered"),
      !outputTab ? element("div", {class: "filters"}, ...filters) : null,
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
$$("[data-view]").forEach(node => node.addEventListener("click", () => { message(""); show(node.dataset.view); }));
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
  state.meta = await api(base);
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
