"use strict";
const publishApi = base + "/publishing";
const channelLabels = {youtube: "YouTube Shorts", instagram: "Instagram Reels", tiktok: "TikTok"};
const deliveryLabels = {
  queued: "Local queue", retry: "Retrying", sending: "Uploading", scheduled: "Scheduled",
  publishing: "Publishing", published: "Published", attention: "Needs attention",
  cancelled: "Cancelled", cancelling: "Cancelling"
};
const publishingState = {accounts: null, selected: null, view: "all", busy: false};
let publishRefresh = 0;

function localDate(iso) {
  return new Intl.DateTimeFormat(undefined, {dateStyle: "medium", timeStyle: "short"}).format(new Date(iso));
}

async function openPublishing(project) {
  if (project) publishingState.selected = project;
  show("publish");
  await refreshPublishing(true);
}

function showJobs(model) {
  const root = $("#delivery-jobs");
  const statuses = ["all", "scheduled", "attention", "published"];
  function matches(job) {
    if (publishingState.view === "all") return true;
    if (publishingState.view === "scheduled") return ["queued", "retry", "sending", "scheduled", "publishing"].includes(job.status);
    return job.status === publishingState.view;
  }
  const count = model.jobs.filter(job => ["queued", "retry", "sending", "scheduled", "publishing"].includes(job.status)).length;
  const delivered = model.jobs.filter(job => job.status === "published").length;
  const attention = model.jobs.filter(job => job.status === "attention").length;
  $("#publish-counts").replaceChildren(...[[count, "In queue"], [delivered, "Published"], [attention, "Need attention"]].map(([value, label]) =>
    element("div", {}, element("strong", {}, String(value)), element("span", {}, label))));
  const toggles = element("div", {class: "filters"}, ...statuses.map(key =>
    button({all: "All", scheduled: "In queue", attention: "Needs attention", published: "Published"}[key],
      () => { publishingState.view = key; showJobs(model); }, {"aria-pressed": String(publishingState.view === key)})));
  const sorted = model.jobs.filter(matches).sort((a, b) => b.scheduled.localeCompare(a.scheduled));
  const rows = sorted.map(job => {
    const canCancel = !["published", "sending", "cancelled", "cancelling"].includes(job.status);
    const check = button("Check", () => attempt(async () => {
      showJobs(await api(publishApi + "/check", {id: job.id}));
    }));
    const cancel = button("Cancel", () => attempt(async () => {
      if (window.confirm("Cancel this delivery for " + job.name + "?")) {
        await api(publishApi + "/cancel", {id: job.id});
        await refreshPublishing(false);
        message("Delivery cancelled.");
      }
    }));
    return element("tr", {},
      element("td", {}, element("strong", {dir: "auto"}, job.title), element("small", {}, job.project)),
      element("td", {}, channelLabels[job.platform], element("small", {}, job.name)),
      element("td", {}, element("time", {datetime: job.scheduled}, localDate(job.scheduled))),
      element("td", {}, element("span", {class: "delivery-status", "data-status": job.status}, deliveryLabels[job.status] || job.status),
        job.error ? element("small", {class: "error"}, job.error) : null),
      element("td", {}, element("div", {class: "actions"},
        job.url ? element("a", {href: job.url, target: "_blank", rel: "noopener noreferrer"}, "Open post") : null,
        job.post_id && !["cancelled", "cancelling"].includes(job.status) ? check : null, canCancel ? cancel : null)));
  });
  const body = rows.length ? element("div", {class: "table-scroll"}, element("table", {},
    element("thead", {}, element("tr", {}, ...["Clip", "Channel", "Scheduled for", "Status", "Actions"].map(name =>
      element("th", {scope: "col"}, name)))), element("tbody", {}, ...rows))) :
    element("p", {class: "empty-row"}, model.jobs.length ? "No deliveries in this view." : "Scheduled clips will appear here.");
  root.replaceChildren(element("div", {class: "section-head"}, element("h2", {}, "Deliveries"), toggles), body);
  const pause = $("#publish-pause");
  pause.textContent = model.paused ? "Resume uploads" : "Pause uploads";
  pause.hidden = !model.configured;
  pause.onclick = () => attempt(async () => {
    showJobs(await api(publishApi + "/pause", {paused: !model.paused}));
    message(model.paused ? "Uploads resumed." : "Uploads paused. Posts already scheduled in Zernio keep their slots.");
  });
}

async function refreshPublishing(rebuild) {
  const serial = ++publishRefresh;
  const model = await api(publishApi);
  if (state.view !== "publish" || serial !== publishRefresh) return;
  showJobs(model);
  $("#connection-label").textContent = model.configured ? "API key configured" : "Zernio disconnected";
  $("#connection-label").dataset.connected = String(model.configured);
  $("#zernio-connect").hidden = model.env_key;
  $("#refresh-channels").disabled = !model.configured;
  if (rebuild) await buildScheduler(model);
}

function checkbox(name, label) {
  return element("label", {class: "check"}, element("input", {name, type: "checkbox"}), element("span", {}, label));
}

async function buildScheduler(model) {
  const root = $("#schedule-form");
  if (!model.configured) {
    root.replaceChildren(element("p", {class: "empty-row"}, "Add a Zernio API key to load your publishing channels."));
    return;
  }
  const [clips, accounts] = await Promise.all([
    api(publishApi + "/clips"), publishingState.accounts ? Promise.resolve(publishingState.accounts) : api(publishApi + "/accounts")
  ]);
  if (state.view !== "publish") return;
  publishingState.accounts = accounts;
  if (!clips.length || !accounts.length) {
    root.replaceChildren(element("p", {class: "empty-row"}, clips.length ?
      "Connect a YouTube, Instagram or TikTok account in Zernio, then refresh channels." :
      "Approve a rendered clip in Workspace before adding it here."));
    return;
  }
  const active = new Set();
  const selectedProject = publishingState.selected;
  publishingState.selected = null;
  const search = textInput("search", "", {type: "search", placeholder: "Search approved clips"});
  const clipList = element("div", {class: "publish-library"});
  const caption = element("textarea", {name: "caption", rows: 2, maxlength: "2200", placeholder: "Use the clip’s title and creator credit"});
  const captionLine = field("Custom caption for a single clip", caption);
  function selectedClips() { return clips.filter(row => active.has(row.id)); }
  function drawClips() {
    const query = search.value.trim().toLowerCase();
    const shown = clips.filter(row => (row.title + " " + row.project).toLowerCase().includes(query));
    clipList.replaceChildren(...shown.map(row => {
      const link = base + "/runs/" + row.run + "/output/" + row.id + "/" + row.revision + "/";
      const input = element("input", {type: "checkbox", checked: active.has(row.id)});
      input.addEventListener("change", () => {
        input.checked ? active.add(row.id) : active.delete(row.id);
        showPlatforms();
      });
      const thumb = element("img", {src: link + "cover.jpg", alt: "", loading: "lazy", class: "publish-cover"});
      return element("div", {class: "publish-clip"},
        element("label", {class: "check"}, input, thumb,
          element("span", {}, element("strong", {dir: "auto"}, row.title), element("small", {}, row.project + " · QC " + row.qc))),
        element("a", {href: link + "clip.mp4", target: "_blank", rel: "noopener noreferrer"}, "Preview"));
    }));
    if (!shown.length) clipList.append(element("p", {class: "empty-row"}, "No matching clips."));
  }
  for (const row of clips) {
    if (selectedProject?.run === row.run && (!selectedProject.id || selectedProject.id === row.id)) active.add(row.id);
  }
  const channels = element("div", {class: "channel-picks"}, ...accounts.map(account => {
    const label = checkbox("channel", channelLabels[account.platform] + " · " + account.name);
    $("input", label).value = account.id;
    return label;
  }));
  const visibility = selectInput("visibility", [["public", "Public"], ["private", "Private"], ["unlisted", "Unlisted"]], "public");
  const audience = selectInput("madeForKids", [["", "Select audience"], ["false", "General audience"], ["true", "Made for kids"]], "");
  const synthetic = selectInput("synthetic", [["", "Select disclosure"], ["false", "No realistic synthetic content"], ["true", "Contains realistic synthetic content"]], "");
  const youtube = element("div", {class: "settings-block"}, element("h3", {}, "YouTube"),
    field("Visibility", visibility), field("Audience", audience), field("Synthetic content", synthetic));
  const privacy = selectInput("tiktok_privacy", [["", "Select privacy"]], "");
  const commercial = selectInput("tiktok_commercial", [["none", "No commercial content"]], "none");
  const preview = checkbox("tiktok_preview", "I previewed the selected clip and caption.");
  const consent = checkbox("tiktok_consent", "I consent to publishing this clip on the selected TikTok account.");
  const comment = checkbox("allow_comment", "Allow comments");
  const duet = checkbox("allow_duet", "Allow duets");
  const stitch = checkbox("allow_stitch", "Allow stitches");
  const tikInfo = element("p", {class: "muted", role: "status"});
  const tiktok = element("div", {class: "settings-block"}, element("h3", {}, "TikTok"), tikInfo,
    field("Creator privacy", privacy), field("Commercial content", commercial),
    element("div", {class: "actions"}, comment, duet, stitch), preview, consent);
  function destinations() {
    return $$("input:checked", channels).map(input => accounts.find(account => account.id === input.value));
  }
  let lastCreator = null;
  let creatorVersion = 0;
  function showPlatforms() {
    const selected = destinations();
    const tik = selected.filter(account => account.platform === "tiktok");
    const count = active.size;
    $("#schedule-selected").textContent = count + (count === 1 ? " clip selected" : " clips selected");
    captionLine.hidden = count !== 1;
    youtube.hidden = !selected.some(account => account.platform === "youtube");
    tiktok.hidden = !tik.length;
    const id = tik.length === 1 ? tik[0].id : null;
    if (id && lastCreator !== id) {
      const token = ++creatorVersion;
      lastCreator = id;
      tikInfo.textContent = "Loading creator settings…";
      options(privacy, [["", "Select privacy"]], "");
      api(publishApi + "/creator?id=" + encodeURIComponent(id)).then(data => {
        if (token !== creatorVersion) return;
        options(privacy, [["", "Select privacy"], ...data.privacy.map(value => [value, value.toLowerCase().replaceAll("_", " ")])], "");
        const disclosures = data.commercial.filter(item => item.value !== "none");
        options(commercial, [["none", "No commercial content"], ...disclosures.map(item => [item.value, item.label])], "none");
        tikInfo.textContent = data.allowed ? (data.name || tik[0].name) + " · Select one clip." :
          "TikTok reports this creator cannot post right now.";
        $("input", comment).disabled = data.comments_off;
        $("input", duet).disabled = data.duet_off;
        $("input", stitch).disabled = data.stitch_off;
      }).catch(error => { if (token === creatorVersion) { lastCreator = null; tikInfo.textContent = error.message; } });
    } else if (tik.length > 1) {
      lastCreator = null;
      creatorVersion++;
      tikInfo.textContent = "Select one TikTok account per delivery.";
    }
    $("input", preview).checked = false;
    $("input", consent).checked = false;
  }
  const date = new Date(Date.now() + 30 * 60000);
  const local = new Date(date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const start = textInput("start", local, {type: "datetime-local", required: true});
  const interval = textInput("interval", 120, {type: "number", min: "1", max: "10080", required: true});
  const submit = element("button", {type: "submit", class: "primary"}, "Schedule selected clips");
  const approved = element("div", {class: "scheduler-media"},
    element("div", {class: "section-head"}, element("h3", {}, "Approved clips"), element("span", {id: "schedule-selected", class: "muted"})),
    field("Find clips", search), clipList);
  const config = element("div", {class: "scheduler-config"},
    element("h3", {}, "Destinations"), channels, youtube, tiktok, captionLine,
    element("div", {class: "pair"}, field("First slot", start), field("Spacing (minutes)", interval)),
    element("p", {class: "muted"}, "Times use this browser’s time zone. Each channel’s existing queue is respected."),
    submit);
  root.replaceChildren(approved, config);
  search.addEventListener("input", drawClips);
  channels.addEventListener("change", showPlatforms);
  caption.addEventListener("input", () => { $("input", preview).checked = false; $("input", consent).checked = false; });
  root.onsubmit = event => {
    event.preventDefault();
    attempt(async () => {
      const chosen = selectedClips();
      const targets = destinations();
      const tiktokCount = targets.filter(account => account.platform === "tiktok").length;
      if (tiktokCount > 1) throw Error("Select one TikTok account per delivery.");
      if (tiktokCount && (chosen.length !== 1 || !$("input", preview).checked || !$("input", consent).checked)) {
        throw Error("Confirm the preview and consent for one TikTok clip.");
      }
      const hasYouTube = targets.some(account => account.platform === "youtube");
      if (hasYouTube && (!audience.value || !synthetic.value)) throw Error("Choose the YouTube audience and disclosure.");
      if (!chosen.length || !targets.length) throw Error("Select clips and destinations.");
      const data = {
        clips: chosen.map(({run, id, revision}) => ({run, id, revision})),
        accounts: targets.map(account => account.id), interval: Number(interval.value),
        start: new Date(start.value).toISOString(),
        settings: {
          visibility: visibility.value, madeForKids: audience.value === "true", synthetic: synthetic.value === "true",
          tiktok_privacy: privacy.value, tiktok_commercial: commercial.value, tiktok_preview: $("input", preview).checked, tiktok_consent: $("input", consent).checked,
          allow_comment: $("input", comment).checked, allow_duet: $("input", duet).checked, allow_stitch: $("input", stitch).checked
        }
      };
      if (chosen.length === 1 && caption.value.trim()) data.caption = caption.value.trim();
      submit.disabled = true;
      try {
        const result = await api(publishApi + "/schedule", data);
        active.clear();
        drawClips();
        showPlatforms();
        await refreshPublishing(false);
        message(result.added + (result.added === 1 ? " delivery queued." : " deliveries queued."));
      } finally { submit.disabled = false; }
    });
  };
  drawClips();
  showPlatforms();
}

$("#zernio-connect").addEventListener("submit", event => {
  event.preventDefault();
  attempt(async () => {
    const form = event.target;
    const submit = $("button[type=submit]", form);
    submit.disabled = true;
    try {
      publishingState.accounts = await api(publishApi + "/connect", {key: form.elements.key.value.trim()});
      form.reset();
      await refreshPublishing(true);
      message("Zernio connected.");
    } finally { submit.disabled = false; }
  });
});
$("#refresh-channels").addEventListener("click", () => attempt(async () => {
  publishingState.accounts = null;
  await refreshPublishing(true);
  message("Channels refreshed.");
}));
setInterval(() => {
  if (state.view === "publish") refreshPublishing(false).catch(() => {});
}, 10000);
