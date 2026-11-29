"""Persistent, single-host clipping workflow. Agents submit drafts, people decide."""
from concurrent.futures import ThreadPoolExecutor
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from threading import Lock
from time import sleep
from uuid import uuid4
from zipfile import ZipFile

from . import contracts as c, subtitles, whole_video
from .languages import INDIC, MODES, WHISPER, caption

ENGINE = Path(__file__).resolve().parents[1]
BUSY = {"transcribing", "ranking", "rendering"}
MODELS = ("base", "small", "medium", "large-v3", "turbo")
LAYOUTS = ("auto", "full", "game", "stack", "bubble")
LOOKS = {
    "caption_style": {"classic": "Classic", "minimal": "Clean", "word": "Single word",
                      "karaoke": "Karaoke", "neon": "Neon glow", "hormozi": "Bold highlight",
                      "pop": "Pop", "slide": "Slide up", "typewriter": "Typewriter", "pill": "Color pill",
                      "lower": "Subtitle box", "duo": "Two-line sweep", "emoji": "Emoji pops", "off": "Off"},
    "caption_position": {"auto": "Auto", "top": "Top", "middle": "Middle", "bottom": "Bottom"},
    "heading": {"plate": "Black plate", "outline": "High contrast", "amber": "Amber strip", "editorial": "Editorial", "off": "Off"},
    "motion": {"fade": "Fade", "still": "Static", "pop": "Pop in", "slide": "Slide up"},
    "bubble_anchor": {"top": "Top center", "bottom-left": "Bottom left", "bottom-right": "Bottom right"},
}
LOOK_DEFAULTS = {"caption_style": "classic", "caption_position": "auto", "heading": "plate", "motion": "fade", "bubble_anchor": "top"}


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    for attempt in range(6):
        try:
            temporary.replace(path)
            break
        except PermissionError:
            if attempt == 5:
                raise
            sleep(0.02 * (attempt + 1))


def overlaps(item, start, end):
    return item["end"] > start and item["start"] < end


class Workflow:
    def __init__(self, workspace):
        self.root = workspace.resolve() / "studio-runs"
        self.skills = self.root / "skills"
        self.lock = Lock()
        self.storage = Lock()
        self.preview_lock = Lock()
        self.workers = ThreadPoolExecutor(max_workers=1, thread_name_prefix='studio')
        self.root.mkdir(parents=True, exist_ok=True)
        for path in self.root.glob("*/run.json"):
            run = read(path)
            if run["status"] in BUSY:
                run.update(status="error", error="The server stopped during this stage. Retry from the workspace.")
                write(path, run)

    def path(self, run_id):
        if not re.fullmatch(r"[0-9a-f]{12}", run_id):
            raise FileNotFoundError("Run not found.")
        return self.root / run_id

    def load(self, run_id):
        with self.storage:
            return read(self.path(run_id) / "run.json")

    def save(self, run):
        # On Windows a reader can prevent an atomic replace while its file handle is open.
        with self.storage:
            write(self.path(run["id"]) / "run.json", run)

    def list(self):
        runs = [self.load(path.parent.name) for path in self.root.glob("*/run.json")]
        keys = ("id", "name", "created", "stage", "status")
        return [{**{key: run[key] for key in keys}, "count": len(run["candidates"])}
                for run in sorted(runs, key=lambda row: row["created"], reverse=True)]

    def skills_list(self):
        with self.storage:
            return [read(path) for path in sorted(self.skills.glob("*.json"))]

    def put_skill(self, data):
        skill = c.skill(data)
        with self.storage:
            write(self.skills / (skill["id"] + ".json"), skill)
        return skill

    def create(self, data):
        from datetime import datetime, timezone

        source = c.line(data.get("source"), 2000, "Source", 1)
        local = "://" not in source
        if local:
            path = Path(source)
            c.require(path.is_absolute() and path.is_file() and path.suffix.lower() in c.MEDIA,
                      "Enter an absolute path to a local video file.")
            source = str(path.resolve())
        else:
            c.url(source)
        transcript = data.get("transcript")
        subtitle_text = data.get("subtitles")
        transcript_path = data.get("transcript_path")
        lang = data.get("language", "auto")
        c.require(isinstance(lang, str) and (lang in WHISPER or lang in INDIC), "Invalid spoken language.")
        subtitle_lang = "und" if lang == "auto" else lang
        c.require(sum(item is not None and item != "" for item in (transcript, subtitle_text, transcript_path)) <= 1,
                  "Choose one transcript input.")
        if subtitle_text is not None:
            c.require(isinstance(subtitle_text, str), "Subtitles must contain SRT or WebVTT text.")
            transcript = subtitles.parse(subtitle_text, subtitle_lang)
        if transcript_path:
            c.require(isinstance(transcript_path, str), "Invalid transcript path.")
            path = Path(transcript_path)
            c.require(path.is_absolute() and path.is_file() and path.suffix.lower() in {".json", ".vtt", ".srt"}
                      and path.stat().st_size <= 50_000_000, "Enter an absolute path to a JSON, SRT or VTT under 50 MB.")
            transcript = read(path) if path.suffix.lower() == ".json" else subtitles.parse(
                path.read_text(encoding="utf-8-sig"), subtitle_lang)
        if transcript is not None:
            transcript = c.normalize_transcript(transcript)
        mode, model = data.get("mode", "original"), data.get("model", "small")
        c.require(isinstance(mode, str) and mode in MODES and model in MODELS, "Invalid language settings.")
        c.require(lang in WHISPER or transcript is not None, "This language needs an imported timed transcript.")
        count = data.get("count", 10)
        c.require(type(count) is int and 1 <= count <= 30, "Choose 1–30 drafts.")
        skill_id = data.get("skill")
        selected = next((skill for skill in self.skills_list() if skill["id"] == skill_id), None)
        c.require(not skill_id or selected, "Unknown skill.")
        name = data.get("name") or (Path(source).stem if local else "Video project")
        run = dict(id=uuid4().hex[:12], created=datetime.now(timezone.utc).isoformat(),
                   name=c.line(name[:100] if isinstance(name, str) else name, 100, "Project name", 1),
                   source=source, local=local, mode=mode, language=lang, model=model, count=count,
                   skill=selected, credit=c.line(data.get("credit", ""), 100, "Creator credit"),
                   stage="transcript", status="transcribing", candidates=[], error="")
        folder = self.path(run["id"])
        if transcript is not None:
            write(folder / "source.json", transcript)
        self.save(run)
        self.start(run, self.analyze)
        return run

    def start(self, run, operation):
        self.workers.submit(self.execute, copy.deepcopy(run), operation)

    def execute(self, run, operation):
        folder = self.path(run["id"])
        try:
            operation(run, folder)
        except Exception as error:
            run.update(status="error", error=str(error))
            self.save(run)

    def command(self, folder, script, *args, **settings):
        env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1", **settings)
        with (folder / "run.log").open("a", encoding="utf-8") as log:
            log.write(f"\nStarting {script}\n")
            log.flush()
            process = subprocess.run([sys.executable, str(ENGINE / script), *map(str, args)],
                                     cwd=folder, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=10800)
        if process.returncode:
            raise RuntimeError(f"{script} exited with code {process.returncode}. See the activity log.")

    def analyze(self, run, folder):
        transcript_path = folder / "source.json"
        transcript_dir = folder / "clips" / "src"
        transcript_dir.mkdir(parents=True, exist_ok=True)
        timeline = transcript_dir / "source.txt"
        transcript = transcript_dir / "source.json"
        if transcript_path.exists():
            write(transcript, read(transcript_path))
        elif run["local"]:
            self.command(folder, "transcribe.py", run["source"], transcript, run["model"],
                         TRANSCRIBE_LANGUAGE=run["language"])
        else:
            self.command(folder, "watch.py", run["source"], CLIPPER_LANG="any",
                         TRANSCRIBE_LANGUAGE=run["language"], TRANSCRIBE_MODEL=run["model"],
                         CLIPPER_FORCE_ASR="1")
            files = [p for p in transcript_dir.glob("*.meta.json") if p.with_suffix("").with_suffix(".json").exists()]
            if not files:
                raise RuntimeError("The source produced no transcript. Check the video and activity log.")
            meta_path = files[0]
            src = meta_path.with_suffix("").with_suffix(".json")
            meta = read(meta_path)
            run["credit"] = run["credit"] or str(meta.get("channel") or "")[:100]
            if run["name"] == "Video project" and meta.get("title"):
                run["name"] = str(meta["title"])[:100]
            if src.with_suffix(".txt").is_file():
                timeline.write_bytes(src.with_suffix(".txt").read_bytes())
            write(transcript, read(src))
        data = c.normalize_transcript(read(transcript))
        write(transcript_path, data)
        if not timeline.is_file():
            timeline.write_text("\n".join(f'[{s["start"]:.3f}-{s["end"]:.3f}] {s["text"]}'
                                          for s in data["segments"]), encoding="utf-8")
        run.update(stage="candidates", status="ranking", detected=data["lang"],
                   duration=max(s["end"] for s in data["segments"]))
        self.save(run)
        drafts = self.rank(run, data, timeline)
        run.update(stage="review", status="ready", candidates=drafts)
        self.save(run)

    def rank(self, run, transcript, timeline):
        import callbacks
        import nopick

        lines = callbacks.parse(timeline)
        # Consider complete timed passages even where stream/chat signals are absent.
        windows = nopick.windows(lines, set())
        for index, row in enumerate(lines):
            passage = lines[index:index + 14]
            for j, end in enumerate(passage):
                if 15 <= end["e"] - row["s"] <= 35 and (
                        end["txt"].endswith((".", "!", "?", "।")) or end is lines[-1]):
                    windows.append((0, row["s"], end["e"], passage[:j + 1]))
        if not windows:
            windows = [(0, row["s"], min(row["e"], row["s"] + 60), [row]) for row in lines]
        ranked = []
        rules = run["skill"] or {"prefer": [], "avoid": []}
        for score, start, end, rows in windows:
            end = min(end, run["duration"])
            text = " ".join(row["plain"] for row in rows)
            if not text or not number_range(start, end):
                continue
            folded = text.casefold()
            matched = [term for term in rules["prefer"] if term.casefold() in folded]
            avoided = [term for term in rules["avoid"] if term.casefold() in folded]
            score = score + 3 * len(matched) - 4 * len(avoided)
            ranked.append((round(score, 1), start, end, text, matched, avoided))
        drafts = []
        for score, start, end, text, matched, avoided in sorted(ranked, key=lambda row: (-row[0], row[1])):
            if len(drafts) >= run["count"]:
                break
            if any(overlaps(draft, start, end) for draft in drafts):
                continue
            tags = (["Heuristic peak"] if score - 3 * len(matched) + 4 * len(avoided) > 0 else [])
            tags.extend(["Matched " + term for term in matched] + ["Avoid " + term for term in avoided])
            drafts.append(self.draft(run, start, end, text, score, tags))
        return drafts

    def draft(self, run, start, end, text, score=0, tags=None):
        hook = " ".join(caption(text[:100], run["mode"], run["language"]).split()[:5])[:100]
        return dict(id=uuid4().hex[:8], start=start, end=end, score=score, tags=tags or [],
                    hook=hook,
                    title=caption(text[:70], run["mode"], run["language"]),
                    mode=run["mode"], layout="auto", decision="pending", corrections={},
                    output=None, export="pending", note="", excerpt=text[:360])

    def track(self, run_id, item=None):
        source = read(self.path(run_id) / "source.json")
        if not item or not item.get("subtitle_text"):
            return source
        data = subtitles.parse(item["subtitle_text"], source["lang"])
        offset = item["subtitle_origin"]
        for segment in data["segments"]:
            segment["start"] += offset
            segment["end"] += offset
        return c.normalize_transcript(data)

    def words(self, run_id, start, end, mode, corrections=None, item=None):
        c.require(number_range(start, end) and mode in MODES, "Invalid caption range or mode.")
        transcript = self.track(run_id, item)
        return [dict(id=f"{i}:{j}", start=w["s"], end=w["e"], original=w["w"],
                     text=(corrections or {}).get(f"{i}:{j}", caption(w["w"], mode, transcript["lang"])))
                for i, s in enumerate(transcript["segments"]) if overlaps(s, start, end)
                for j, w in enumerate(s["words"]) if w["e"] >= start and w["s"] < end]

    def update(self, run_id, data, action):
        with self.lock:
            run = self.load(run_id)
            if run["status"] in BUSY:
                raise ValueError("Wait for the current stage to finish.")
            if action == "retry":
                c.require(run["status"] == "error" and run["stage"] in {"transcript", "candidates"},
                          "Only failed source analysis can be retried here.")
                run.update(status="transcribing", error="")
                self.save(run)
                self.start(run, self.analyze)
                return run
            c.require(run["stage"] in {"review", "output"}, "Analyze the source first.")
            if action == "render":
                keep = [item for item in run["candidates"] if item["decision"] == "keep"
                        and (not item["output"] or item["output"].get("error"))]
                c.require(keep, "Keep at least one unrendered draft.")
                run.update(stage="output", status="rendering", error="")
                self.save(run)
                self.start(run, self.render)
                return run
            if action == "review_many":
                action_type = data.get("field")
                ids = data.get("ids")
                c.require(action_type in ("decision", "export") and isinstance(ids, list)
                          and 1 <= len(ids) <= 150, "Select up to 150 clips to approve.")
                items = [self.lookup(run, item_id) for item_id in ids]
                if action_type == "export":
                    c.require(all(item["decision"] == "keep" and (item["output"] or {}).get("qc", {}).get("status") == "PASS"
                                  for item in items), "Bulk release is available for kept outputs with QC PASS.")
                for item in items:
                    item[action_type] = "keep"
            elif action == "propose":
                rows = data.get("proposals")
                c.require(isinstance(rows, list) and 1 <= len(rows) <= 30, "Send 1–30 proposals.")
                c.require(len(run["candidates"]) + sum(not isinstance(row, dict) or not row.get("id")
                          for row in rows) <= 150, "This run has reached its 150-draft limit.")
                for proposal in rows:
                    c.require(isinstance(proposal, dict), "Every proposal must be an object.")
                    c.require(set(proposal) <= {"id", "start", "end", "hook", "title", "note", "mode", "layout"},
                              "Proposals accept editorial fields only.")
                    item = self.lookup(run, proposal["id"]) if "id" in proposal else None
                    if item:
                        c.require(item["decision"] == "pending", "Agents can revise pending drafts only.")
                        item.update(self.fields(run, item, proposal))
                    else:
                        fields = self.fields(run, self.draft(run, 0, 0, ""), proposal)
                        words = self.words(run_id, fields["start"], fields["end"], fields.get("mode", run["mode"]))
                        draft = self.draft(run, fields["start"], fields["end"],
                                           " ".join(word["original"] for word in words), tags=["Agent proposal"])
                        draft.update(fields)
                        run["candidates"].append(draft)
            else:
                item = self.lookup(run, data.get("id"))
                if action == "edit":
                    fields = self.fields(run, item, data)
                    defaults = LOOK_DEFAULTS | whole_video.STYLE_DEFAULTS | {"subtitle_text": "", "heading_seconds": 5, "endcard": "", "poll_show": False,
                                               "poll_question": "", "poll_a": "", "poll_b": "", "poll_percent": None}
                    changed = any(item.get(key, defaults.get(key)) != value
                                  for key, value in fields.items() if key != "note")
                    item.update(fields)
                    if changed:
                        item.update(output=None, export="pending")
                elif action == "decision":
                    c.require(data.get("decision") in c.DECISIONS, "Unknown review decision.")
                    item["decision"] = data["decision"]
                elif action == "export":
                    c.require(item["decision"] == "keep" and item["output"] and not item["output"].get("error"),
                              "Keep and render this draft before making an export decision.")
                    c.require(data.get("decision") in c.DECISIONS, "Unknown export decision.")
                    item["export"] = data["decision"]
            self.save(run)
            return run

    @staticmethod
    def lookup(run, item_id):
        item = next((item for item in run["candidates"] if item["id"] == item_id), None)
        if item is None:
            raise FileNotFoundError("Draft not found.")
        return item

    def fields(self, run, item, data):
        start, end = data.get("start", item["start"]), data.get("end", item["end"])
        c.require(number_range(start, end) and end <= run["duration"], "Choose a range from 1 second to 5 minutes inside the transcript.")
        fields = dict(start=start, end=end)
        for key, limit in (("hook", 100), ("title", 100), ("note", 500)):
            if key in data:
                fields[key] = whole_video.text(data[key], limit, key) if key == "hook" else c.line(data[key], limit, key)
        fields.update(whole_video.style_fields(data))
        if "subtitle_text" in data and data["subtitle_text"] != item.get("subtitle_text", ""):
            source = data["subtitle_text"]
            c.require(isinstance(source, str) and len(source) <= 400_000, "Choose an SRT file under 400 KB.")
            if source:
                c.normalize_transcript(subtitles.parse(source))
            fields.update(subtitle_text=source, subtitle_origin=start, corrections={})
        for key, options in (("mode", MODES), ("layout", LAYOUTS)):
            if key in data:
                c.require(data[key] in options, f"Unknown {key}.")
                fields[key] = data[key]
        for key, options in LOOKS.items():
            if key in data:
                c.require(isinstance(data[key], str) and data[key] in options, f"Unknown {key.replace('_', ' ')}.")
                fields[key] = data[key]
        if "heading_seconds" in data:
            duration = data["heading_seconds"]
            c.require(c.number(duration) and 1 <= duration <= 60, "Heading duration must be 1–60 seconds.")
            fields["heading_seconds"] = duration
        for key, limit in (("endcard", 48), ("poll_question", 70), ("poll_a", 32), ("poll_b", 32)):
            if key in data:
                fields[key] = c.line(data[key], limit, key.replace("_", " "))
        if "poll_show" in data:
            c.require(type(data["poll_show"]) is bool, "Invalid poll control.")
            fields["poll_show"] = data["poll_show"]
        if "poll_percent" in data:
            result = data["poll_percent"]
            c.require(result is None or (type(result) is int and 0 <= result <= 100), "Poll result must be 0–100%.")
            fields["poll_percent"] = result
        if fields.get("poll_show", item.get("poll_show")):
            c.require(all(fields.get(key, item.get(key)) for key in ("poll_question", "poll_a", "poll_b")),
                      "Enter a poll question and both answers.")
        if "corrections" in data and "subtitle_text" not in fields:
            valid = {word["id"] for word in self.words(run["id"], start, end, "original", item=item)}
            edits = data["corrections"]
            c.require(isinstance(edits, dict) and set(edits) <= valid, "Caption edits must match timed words in the current range.")
            fields["corrections"] = {key: c.line(value, 100, "Caption") for key, value in edits.items()}
        return fields

    def render(self, run, folder):
        for item in run["candidates"]:
            if item["decision"] != "keep" or (item["output"] and not item["output"].get("error")):
                continue
            revision = uuid4().hex[:8]
            target = folder / "output" / item["id"] / revision
            target.mkdir(parents=True)
            try:
                self.render_one(run, item, target)
                item["output"] = dict(revision=revision, qc=read(target / "qc.json")[0],
                                      subtitles=(target / "clip.srt").is_file(), widescreen=(target / "clip_16x9.mp4").is_file())
                item["export"] = "pending"
            except Exception as error:
                item["output"] = dict(error=str(error))
            self.save(run)
        run["status"] = "ready"
        self.save(run)

    def render_one(self, run, item, target):
        transcript = self.track(run["id"], item)
        rows = []
        for i, segment in enumerate(transcript["segments"]):
            if not overlaps(segment, item["start"], item["end"]):
                continue
            words = [dict(w, w=item["corrections"].get(f"{i}:{j}",
                          caption(w["w"], item["mode"], transcript["lang"])))
                     for j, w in enumerate(segment["words"])]
            rows.append(dict(segment, words=words))
        write(target / "caption.json", dict(transcript, segments=rows))
        look = LOOK_DEFAULTS | {key: item[key] for key in LOOKS if key in item}
        poll = {key: caption(item[key], item["mode"], transcript["lang"])
                for key in ("poll_question", "poll_a", "poll_b")} if item.get("poll_show") else {}
        if poll:
            poll["percent"] = item.get("poll_percent")
        profile = {key: item[key] for key in whole_video.DEFAULT if key in item}
        profile = whole_video.frame_recipe(profile)
        if profile:
            for key, fallback in (("channel_name", run["credit"] or run["name"]), ("frame_statement", item["hook"])):
                profile[key] = caption(profile[key] or fallback, item["mode"], transcript["lang"])
        options = dict(exact_range=True, fallback_fonts=item["mode"] == "original",
                                  whole_frame=profile, hook_design={key: item[key] for key in whole_video.TITLE_DEFAULT if key in item},
                                  region_mode=item.get("region_mode", "auto"), regions=item.get("regions", []),
                                  aspects=["16:9"] if item.get("wide_export") else [],
                                  preserve_gaps=bool(item.get("subtitle_text")),
                                  preserve_caption_text=True, fillers="0", lang="",
                                  studio_srt=True, subtitles_off=look["caption_style"] == "off",
                                  position=look["caption_position"], heading_style=look["heading"],
                                  heading_motion=look["motion"], heading_seconds=item.get("heading_seconds", 5),
                                  bubble_anchor=look["bubble_anchor"], poll=poll,
                                  endcard=caption(item.get("endcard", ""), item["mode"], transcript["lang"]),
                                  hook_off=not item["hook"] or look["heading"] == "off")
        video = target / "clip.mp4"
        hook = item["hook"] if item.get("hook_marks") else caption(item["hook"], item["mode"], transcript["lang"])
        options_path = target / "render-options.json"
        write(options_path, dict(options, hook_override=hook))
        self.command(self.path(run["id"]), "clip.py", run["source"], target / "caption.json", item["start"],
                     item["end"], "", video, "", look["caption_style"] if look["caption_style"] != "off" else "classic",
                     "" if item["layout"] == "auto" else item["layout"], "@" + str(options_path))
        if not video.is_file() or not video.stat().st_size:
            raise RuntimeError("The renderer did not produce a video.")
        self.command(self.path(run["id"]), "qc.py", video, "--json", target / "qc.json", "--max-duration", 300)
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(video), "-frames:v", "1",
                        str(target / "cover.jpg")], check=True, timeout=30)
        credit = run["credit"] or ("Local source" if run["local"] else run["source"])
        source = Path(run["source"]).name if run["local"] else run["source"]
        (target / "post.txt").write_text(f'{item["title"] or hook}\n\nCredit: {credit}\nSource: {source}\n', encoding="utf-8")

    def preview(self, run_id, data):
        run = self.load(run_id)
        item = self.lookup(run, data.get("id"))
        fields = self.fields(run, item, data)
        start, end = fields["start"], fields["end"]
        key = hashlib.sha256(f"{start:.3f}:{end:.3f}".encode()).hexdigest()[:20]
        folder = self.path(run_id) / "previews"
        folder.mkdir(exist_ok=True)
        target = folder / (key + ".mp4")
        with self.preview_lock:
            if target.exists():
                return key
            temporary = folder / (key + ".part.mp4")
            download = folder / (key + ".source.mp4")
            try:
                source, seek = run["source"], start
                if not run["local"]:
                    browser = os.environ.get("CLIPPER_BROWSER")
                    cookies = ["--cookies-from-browser", browser] if browser else []
                    result = subprocess.run([sys.executable, "-m", "yt_dlp", *cookies, "--no-playlist", "-q",
                        "--download-sections", f"*{start:.3f}-{end:.3f}", "--force-keyframes-at-cuts",
                        "-f", "bv*[height<=480][ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
                        "--merge-output-format", "mp4", "-o", str(download), source],
                        timeout=180, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    c.require(result.returncode == 0 and download.exists(),
                              "Could not fetch this section. Open the original source or try again.")
                    source, seek = str(download), 0
                result = subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", str(seek), "-i", source,
                    "-t", str(end - start), "-vf", "scale=-2:480", "-c:v", "libx264", "-preset", "ultrafast",
                    "-c:a", "aac", "-movflags", "+faststart", str(temporary)],
                    timeout=85, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                c.require(result.returncode == 0 and temporary.exists(), "Could not build this preview.")
                temporary.replace(target)
            except subprocess.TimeoutExpired:
                raise ValueError("The preview timed out. Reload the segment or open the original source.") from None
            finally:
                temporary.unlink(missing_ok=True)
                download.unlink(missing_ok=True)
        return key

    def media(self, run_id, item_id, revision, asset):
        run = self.load(run_id)
        item = self.lookup(run, item_id)
        if not item["output"] or item["output"].get("revision") != revision or asset not in {"clip.mp4", "cover.jpg", "post.txt", "clip.srt", "clip_16x9.mp4"}:
            raise FileNotFoundError("Output not found.")
        return self.path(run_id) / "output" / item_id / revision / asset

    def bundle(self, run_id):
        from tempfile import NamedTemporaryFile

        with self.lock:
            run = self.load(run_id)
            chosen = [item for item in run["candidates"]
                      if item["decision"] == "keep" and item["export"] == "keep"]
            c.require(chosen, "Mark a rendered output for export first.")
            assets = []
            for item in chosen:
                target = self.path(run_id) / "output" / item["id"] / item["output"]["revision"]
                for name in ("clip.mp4", "cover.jpg", "post.txt", "clip.srt", "clip_16x9.mp4"):
                    file = target / name
                    if name in {"clip.mp4", "post.txt"} or file.is_file():
                        assets.append((file, item["id"] + "/" + name))
        with NamedTemporaryFile(suffix=".zip", delete=False) as temporary:
            path = Path(temporary.name)
        try:
            with ZipFile(path, "w") as archive:
                for file, name in assets:
                    archive.write(file, name)
        except Exception:
            path.unlink(missing_ok=True)
            raise
        return path


def number_range(start, end):
    return c.number(start) and c.number(end) and start >= 0 and 1 <= end - start <= 300
