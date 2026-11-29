"use strict";

function wholeVideoControls(item) {
  const defaults = state.meta.style_defaults;
  const prefs = {...defaults, ...item};
  const enumField = (key, label, values) => field(label, selectInput(key, pairs(values), prefs[key]));
  const num = (key, label, min, max) => field(label, textInput(key, prefs[key], {type: "number", min, max, step: "1"}));
  function check(key, label) {
    return element("label", {class: "check"}, element("input", {name: key, type: "checkbox", checked: !!prefs[key]}), label);
  }
  const mode = selectInput("frame", [["off", "Off"], ...pairs(state.meta.frames).map(([key, row]) => [key, row.name])], prefs.frame);
  const frame = element("div", {class: "compose-fields"});
  const avatar = textInput("avatar", prefs.avatar, {type: "hidden"});
  const imageFile = element("input", {type: "file", accept: "image/png,image/jpeg,image/webp"});
  const avatarNote = element("small", {role: "status"}, prefs.avatar ? "Avatar loaded" : "");
  const change = input => input.dispatchEvent(new Event("input", {bubbles: true}));
  imageFile.addEventListener("change", () => attempt(async () => {
    const selected = imageFile.files[0];
    if (!selected) return;
    if (selected.size > 2_000_000 || !["image/png", "image/jpeg", "image/webp"].includes(selected.type)) {
      throw Error("Select a JPG, PNG, or WebP under 2 MB.");
    }
    avatar.value = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.onerror = reject;
      reader.readAsDataURL(selected);
    });
    avatarNote.textContent = selected.name;
    change(avatar);
  }));
  const frameOptions = element("div", {class: "compose-fields"},
    field("Profile avatar", imageFile), avatar, avatarNote,
    button("Remove avatar", () => { avatar.value = ""; imageFile.value = ""; avatarNote.textContent = ""; change(avatar); }),
    field("Channel or profile name", textInput("channel_name", prefs.channel_name, {maxlength: "48", dir: "auto"})),
    field("Channel handle", textInput("channel_handle", prefs.channel_handle, {maxlength: "40", dir: "auto"})),
    check("channel_badge", "Show verification badge for a verified channel"),
    field("Post hook or statement", element("textarea", {name: "frame_statement", rows: "2", maxlength: "160", dir: "auto"}, prefs.frame_statement)),
    enumField("frame_font", "Template font", state.meta.fonts),
    element("div", {class: "pair"}, num("frame_size", "Text size", 30, 64), num("frame_radius", "Video corner radius", 0, 90)),
    enumField("frame_subtitles", "Subtitle placement", {auto: "Template default", video: "Inside the video", below: "Below the video"}));
  frame.append(field("Whole-video design", mode), frameOptions);
  const updateFrame = () => { frameOptions.hidden = mode.value === "off"; };
  mode.addEventListener("input", updateFrame);
  updateFrame();

  const formatting = element("details", {}, element("summary", {}, "Headline formatting"),
    element("div", {class: "compose-fields"},
      element("div", {class: "format-options"},
        check("hook_bold", "Bold"), check("hook_italic", "Italic"), check("hook_underline", "Underline"),
        check("hook_strike", "Strikethrough"), check("hook_banner", "Background banner")),
      enumField("hook_font", "Font", state.meta.fonts),
      element("div", {class: "pair"},
        enumField("hook_case", "Case", {auto: "Style default", original: "As typed", upper: "Uppercase", lower: "Lowercase"}),
        enumField("hook_align", "Alignment", {left: "Left", center: "Center", right: "Right"})),
      element("div", {class: "pair"},
        field("Text color", textInput("hook_color", prefs.hook_color, {type: "color"})),
        field("Banner or outline color", textInput("hook_background", prefs.hook_background, {type: "color"}))),
      num("hook_spacing", "Letter spacing", -3, 18)));
  const srt = element("textarea", {name: "subtitle_text", hidden: true}, item.subtitle_text || "");
  const srtFile = element("input", {type: "file", accept: ".srt,application/x-subrip,text/plain"});
  const srtNote = element("small", {role: "status"}, item.subtitle_text ? "Using imported subtitles." : "SRT starts at the current in-point. Save to apply it.");
  srtFile.addEventListener("change", () => attempt(async () => {
    const selected = srtFile.files[0];
    if (!selected) return;
    if (selected.size > 400000 || !selected.name.toLowerCase().endsWith(".srt")) throw Error("Choose an SRT under 400 KB.");
    srt.value = (await selected.text()).replace(/^\uFEFF/, "");
    srtNote.textContent = selected.name + " · save to apply.";
    change(srt);
  }));
  const subtitles = element("details", {}, element("summary", {}, "Import SRT for this clip"), srt, field("Subtitle file", srtFile), srtNote,
    button("Use source transcript", () => { srt.value = ""; srtFile.value = ""; srtNote.textContent = "Save to restore the source transcript."; change(srt); }));
  const regionsInput = textInput("regions", JSON.stringify(prefs.regions), {type: "hidden"});
  const regionMode = selectInput("region_mode", pairs(state.meta.region_modes), prefs.region_mode);
  const sourceCanvas = element("canvas", {class: "source-canvas", width: "400", height: "225",
    "aria-label": "Source frame with crop boxes"});
  const selectRegion = selectInput("region_selection", [["0", "Region 1"]], "0");
  const coords = ["Left", "Top", "Width", "Height"].map((label, index) =>
    textInput("position_" + index, 0, {type: "number", min: "0", max: "100", step: ".1", "aria-label": label + " (%)"}));
  const crop = element("div", {class: "compose-fields"},
    field("Framing preset", regionMode), regionsInput,
    element("p", {class: "muted"}, "Choose a region, then drag a box on the source frame or enter percentages."),
    sourceCanvas, field("Crop region", selectRegion), element("div", {class: "crop-inputs"},
      ...coords.map((input, index) => field(["Left %", "Top %", "Width %", "Height %"][index], input))),
    button("Reset crop boxes", () => { regionsInput.value = "[]"; syncRegions(); change(regionsInput); }),
    check("wide_export", "Also export a 16:9 version"));
  let video = null;
  let drag = null;
  let currentMode = "";
  function boxes() {
    const fallback = state.meta.boxes[regionMode.value] || [];
    const current = JSON.parse(regionsInput.value);
    return current.length === fallback.length ? current : fallback.map(box => [...box]);
  }
  function syncRegions() {
    const values = boxes();
    if (currentMode !== regionMode.value) {
      options(selectRegion, values.length ? values.map((_, i) => [String(i), "Region " + (i + 1)]) : [["0", "Automatic"]], "0");
      currentMode = regionMode.value;
    }
    const box = values[Number(selectRegion.value)];
    for (const [i, input] of coords.entries()) {
      input.disabled = !box;
      input.value = box ? Math.round(box[i] * 1000) / 10 : 0;
    }
  }
  function drawSource() {
    if (!video?.videoWidth || !video?.readyState) return;
    const width = 400;
    const height = Math.round(width * video.videoHeight / video.videoWidth);
    if (sourceCanvas.height !== height) sourceCanvas.height = height;
    const context = sourceCanvas.getContext("2d");
    context.drawImage(video, 0, 0, width, height);
    const colors = ["#ffc46f", "#90dbcc", "#c8b0fa"];
    boxes().forEach(([x, y, w, h], i) => {
      context.strokeStyle = colors[i];
      context.lineWidth = Number(selectRegion.value) === i ? 3 : 1;
      context.strokeRect(x * width, y * height, w * width, h * height);
      context.fillStyle = colors[i];
      context.fillRect(x * width, y * height, 18, 17);
      context.fillStyle = "#141416";
      context.font = "bold 13px sans-serif";
      context.fillText(String(i + 1), x * width + 5, y * height + 14);
    });
  }
  function writeBox(box) {
    const values = boxes();
    if (values.length && box[2] >= .05 && box[3] >= .05) {
      values[Number(selectRegion.value)] = box;
      regionsInput.value = JSON.stringify(values);
      syncRegions();
      change(regionsInput);
    }
  }
  function point(event) {
    const rect = sourceCanvas.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))];
  }
  sourceCanvas.addEventListener("pointerdown", event => {
    if (!boxes().length || !video?.videoWidth) return;
    drag = point(event);
    sourceCanvas.setPointerCapture(event.pointerId);
  });
  sourceCanvas.addEventListener("pointerup", event => {
    if (!drag) return;
    const [x, y] = point(event);
    writeBox([Math.min(x, drag[0]), Math.min(y, drag[1]), Math.abs(x - drag[0]), Math.abs(y - drag[1])]);
    drag = null;
  });
  regionMode.addEventListener("input", () => { regionsInput.value = "[]"; syncRegions(); });
  selectRegion.addEventListener("input", syncRegions);
  for (const input of coords) input.addEventListener("change", () => {
    const p = coords.map(control => Number(control.value) / 100);
    p[0] = Math.min(p[0], 1 - p[2]);
    p[1] = Math.min(p[1], 1 - p[3]);
    writeBox(p);
  });
  syncRegions();
  return {frame, formatting, subtitles, crop, updateFrame, syncRegions, drawSource, boxes, setVideo: value => { video = value; }};
}

function composePreview(screen, video, form, controls, run) {
  const artwork = element("div", {class: "frame-preview", hidden: true, "aria-hidden": "true"});
  const profile = element("div", {class: "frame-profile"});
  const picture = element("span", {class: "frame-avatar"});
  const name = element("strong");
  const handle = element("small");
  const badge = element("span", {class: "frame-badge"}, "✓");
  const statement = element("p", {dir: "auto"});
  const window = element("div", {class: "frame-window"});
  const canvas = element("canvas", {width: "270", height: "480", class: "region-output", "aria-hidden": "true"});
  profile.append(picture, element("div", {}, name, handle), badge);
  artwork.append(profile, statement);
  screen.prepend(artwork, window);
  window.append(video, canvas);
  controls.setVideo(video);
  const font = key => ({sans: "system-ui", condensed: "Impact, sans-serif", rounded: "Arial, sans-serif",
    mono: "ui-monospace, monospace"}[key] || "system-ui");
  const css = (name, value) => screen.style.setProperty(name, value);
  let lastAvatar;
  function update() {
    const f = form.elements;
    const recipe = state.meta.frames[f.frame.value];
    artwork.hidden = !recipe;
    screen.dataset.frame = recipe ? "on" : "off";
    if (recipe) {
      const [x, y, w, h] = recipe.rect;
      css("--frame-bg", recipe.bg);
      css("--frame-ink", recipe.ink);
      css("--frame-accent", recipe.accent);
      css("--frame-left", x / 10.8 + "%");
      css("--frame-top", y / 19.2 + "%");
      css("--frame-width", w / 10.8 + "%");
      css("--frame-height", h / 19.2 + "%");
      css("--frame-radius", Number(f.frame_radius.value) / 10.8 + "cqi");
      css("--frame-size", Number(f.frame_size.value) / 10.8 + "cqi");
      css("--frame-font", font(f.frame_font.value));
      css("--frame-caption", (f.frame_subtitles.value === "below" ? y + h + 145 : y + h - 115) / 19.2 + "%");
      name.textContent = f.channel_name.value || run.credit || run.name;
      handle.textContent = f.channel_handle.value;
      badge.hidden = !f.channel_badge.checked;
      statement.textContent = f.frame_statement.value || f.hook.value;
      const incoming = f.avatar.value;
      if (incoming !== lastAvatar) {
        const mime = incoming.startsWith("/9j/") ? "jpeg" : incoming.startsWith("UklGR") ? "webp" : "png";
        picture.replaceChildren(incoming ? element("img", {src: "data:image/" + mime + ";base64," + incoming, alt: ""}) : name.textContent.slice(0, 1).toUpperCase());
        lastAvatar = incoming;
      } else if (!incoming) picture.textContent = name.textContent.slice(0, 1).toUpperCase();
    }
    const wide = screen.dataset.wide === "true";
    const layout = (wide ? state.meta.wide_panels || state.meta.panels : state.meta.panels)[f.region_mode.value];
    const width = wide ? 480 : 270, height = wide ? 270 : 480;
    if (canvas.width !== width) { canvas.width = width; canvas.height = height; }
    canvas.hidden = !layout?.length || !video.videoWidth;
    video.classList.toggle("region-source", !canvas.hidden);
    if (!canvas.hidden) {
      const ctx = canvas.getContext("2d");
      const pieces = controls.boxes();
      layout.forEach(([dx, dy, dw, dh], i) => {
        const [x, y, w, h] = pieces[i];
        const sw = w * video.videoWidth, sh = h * video.videoHeight;
        const cw = Math.min(sw, sh * dw / dh), ch = Math.min(sh, sw * dh / dw);
        ctx.drawImage(video, x * video.videoWidth + (sw - cw) / 2, y * video.videoHeight + (sh - ch) / 2,
          cw, ch, dx / 4, dy / 4, dw / 4, dh / 4);
      });
    }
    controls.drawSource();
  }
  return {update, font};
}

function editorHistory(form, changed) {
  const ignored = new Set(["template_name", "template_search", "template_filter", "emoji_search",
    "region_selection", "position_0", "position_1", "position_2", "position_3", "word"]);
  const inputs = [...form.elements].filter(input => input.name && !ignored.has(input.name) && input.type !== "file");
  const read = () => inputs.map(input => input.type === "checkbox" ? input.checked : input.value);
  const history = [read()];
  let index = 0;
  const undo = button("Undo", () => step(-1), {disabled: true});
  const redo = button("Redo", () => step(1), {disabled: true});
  function refresh() {
    undo.disabled = index <= 0;
    redo.disabled = index >= history.length - 1;
  }
  function capture() {
    const values = read();
    if (values.every((value, i) => value === history[index][i])) return;
    history.splice(++index, history.length, values);
    if (history.length > 30) { history.shift(); index--; }
    refresh();
  }
  function step(delta) {
    if (!history[index + delta]) return;
    index += delta;
    inputs.forEach((input, i) => {
      if (input.type === "checkbox") input.checked = history[index][i];
      else input.value = history[index][i];
    });
    changed();
    refresh();
  }
  form.addEventListener("change", capture);
  for (const input of inputs.filter(input => input.type === "hidden" || input.name === "subtitle_text")) {
    input.addEventListener("input", capture);
  }
  $("button[type=submit]", form).parentElement.prepend(undo, redo);
}

function selectedHeading(hook, initial) {
  const marks = textInput("hook_marks", JSON.stringify(initial || []), {type: "hidden"});
  const controls = element("div", {class: "format-options"});
  const hint = element("small", {role: "status"}, "Select text in the headline to style it.");
  let previous = hook.value;
  hook.addEventListener("input", () => {
    if (hook.value !== previous) marks.value = "[]";
    previous = hook.value;
  });
  for (const [key, title] of [["bold", "Bold"], ["italic", "Italic"], ["underline", "Underline"],
    ["strike", "Strike"], ["highlight", "Highlight"]]) {
    const add = button(title, () => {
      const from = [...hook.value.slice(0, hook.selectionStart)].length;
      const to = [...hook.value.slice(0, hook.selectionEnd)].length;
      if (to <= from) { hint.textContent = "Select some headline text first."; return; }
      const list = JSON.parse(marks.value);
      const existing = list.findIndex(([a, b, style]) => a === from && b === to && style === key);
      if (existing >= 0) list.splice(existing, 1);
      else if (list.length < 40) list.push([from, to, key]);
      marks.value = JSON.stringify(list);
      marks.dispatchEvent(new Event("input", {bubbles: true}));
      hint.textContent = existing >= 0 ? "Style removed." : "Selection styled.";
    });
    add.addEventListener("pointerdown", event => event.preventDefault());
    controls.append(add);
  }
  return element("details", {}, element("summary", {}, "Style selected text"), marks, controls, hint);
}

function headingToolbar(hook) {
  const emojis = ["🔥", "😂", "💀", "🚀", "🎯", "🏆", "⚡", "🚓", "💥", "👀", "🎮", "✅", "❤️", "😱", "📌"];
  const list = element("div", {class: "emoji-grid"});
  const find = textInput("emoji_search", "", {type: "search", "aria-label": "Search emoji", placeholder: "Find emoji"});
  const names = ["fire", "laugh", "skull", "rocket", "target", "trophy", "lightning", "police", "explosion",
    "eyes", "gaming", "check", "heart", "shock", "pin"];
  const draw = () => list.replaceChildren(...emojis.flatMap((emoji, i) => names[i].includes(find.value.toLowerCase()) ?
    [button(emoji, () => {
      hook.setRangeText(emoji, hook.selectionStart, hook.selectionEnd, "end");
      hook.dispatchEvent(new Event("input", {bubbles: true}));
      hook.focus();
    }, {"aria-label": names[i]})] : []));
  find.addEventListener("input", draw);
  draw();
  return element("details", {}, element("summary", {}, "Insert emoji"), find, list);
}
