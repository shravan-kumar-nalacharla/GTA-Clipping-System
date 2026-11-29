"""Durable local dispatch to Zernio. One queue row per rendered clip and destination."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import os
from threading import Event, RLock, Thread
from urllib.parse import urlsplit
from uuid import uuid4

from . import contracts as c
from .workflow import read, write
from .zernio import PLATFORMS, Rejected, Zernio, payload

ACTIVE = {"queued", "sending", "retry", "scheduled", "publishing", "cancelling"}
POLL = timedelta(minutes=2)
HORIZON = timedelta(days=2)
BUFFER = timedelta(minutes=2)


def now():
    return datetime.now(timezone.utc)


def stamp(value):
    return value.isoformat(timespec="seconds")


def parse(value):
    c.require(isinstance(value, str), "Select a starting time.")
    value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    c.require(value.tzinfo is not None, "The schedule needs a time zone.")
    return value.astimezone(timezone.utc)


def safe_link(value):
    if not isinstance(value, str):
        return ""
    uri = urlsplit(value)
    return value if uri.scheme == "https" and uri.hostname and not uri.username else ""


class Publishing:
    def __init__(self, workflow, workspace, client_factory=Zernio):
        self.workflow = workflow
        self.file = workspace / "studio-runs" / "publishing.json"
        self.secret = workspace / ".zernio-key"
        self.client_factory = client_factory
        self.lock = RLock()
        self.wake = Event()
        self.stop = Event()
        self.worker = Thread(target=self.loop, daemon=True, name="publishing")
        self.data = read(self.file) if self.file.exists() else {"paused": False, "jobs": []}
        for job in self.data["jobs"]:
            if job["status"] == "sending":
                job["status"] = "retry"
            elif job["status"] == "cancelling":
                job.update(status="attention", error="Cancellation was interrupted. Check or cancel again.")
        self.save()

    def save(self):
        write(self.file, self.data)

    def key(self):
        env = os.environ.get("ZERNIO_API_KEY", "").strip()
        return env or (self.secret.read_text(encoding="utf-8").strip() if self.secret.exists() else "")

    def client(self):
        key = self.key()
        c.require(key, "Add a Zernio API key in Publishing.")
        return self.client_factory(key)

    def connect(self, key):
        key = c.line(key, 500, "API key", 8)
        c.require(not os.environ.get("ZERNIO_API_KEY"), "Update ZERNIO_API_KEY in the Studio environment.")
        accounts = self.client_factory(key).accounts()
        with self.lock:
            temp = self.secret.with_suffix(".tmp")
            temp.unlink(missing_ok=True)
            with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as output:
                output.write(key)
            temp.replace(self.secret)
        self.wake.set()
        return accounts

    def state(self):
        with self.lock:
            jobs = [{key: value for key, value in job.items() if key not in {"request", "settings", "attempted_at"}}
                    for job in reversed(self.data["jobs"])]
            return dict(configured=bool(self.key()), env_key=bool(os.environ.get("ZERNIO_API_KEY")),
                        paused=self.data["paused"], jobs=jobs)

    def pause(self, value):
        c.require(type(value) is bool, "Invalid pause setting.")
        with self.lock:
            self.data["paused"] = value
            self.save()
        self.wake.set()
        return self.state()

    def approved(self):
        for summary in self.workflow.list():
            run = self.workflow.load(summary["id"])
            for item in run["candidates"]:
                output = item.get("output") or {}
                qc = output.get("qc", {})
                if (item["decision"] == item["export"] == "keep" and output.get("revision")
                        and qc.get("status") in {"PASS", "WARN"}):
                    yield dict(run=run["id"], project=run["name"], id=item["id"], revision=output["revision"],
                               title=item["title"] or item["hook"] or "Untitled clip", qc=qc["status"],
                               duration=qc.get("duration", item["end"] - item["start"]))

    def enqueue(self, data):
        requested = data.get("clips")
        accounts = data.get("accounts")
        c.require(isinstance(requested, list) and 1 <= len(requested) <= 150
                  and isinstance(accounts, list) and 1 <= len(accounts) <= 20, "Select clips and destinations.")
        c.require(all(isinstance(row, dict) for row in requested) and all(isinstance(id, str) for id in accounts),
                  "Invalid clip or destination selection.")
        start = parse(data.get("start"))
        gap = data.get("interval", 120)
        c.require(type(gap) is int and 1 <= gap <= 10080, "Allow 1–10,080 minutes between clips.")
        c.require(now() + BUFFER < start <= now() + timedelta(days=365), "Choose a first slot at least two minutes ahead.")
        client = self.client()
        available = {row["id"]: row for row in client.accounts()}
        c.require(set(accounts) <= available.keys(), "Refresh channels and select active destinations.")
        destinations = [available[key] for key in dict.fromkeys(accounts)]
        settings = data.get("settings") or {}
        c.require(isinstance(settings, dict), "Invalid platform settings.")
        eligible = {(row["run"], row["id"], row["revision"]): row for row in self.approved()}
        clips = []
        for row in requested:
            key = tuple(row.get(name) for name in ("run", "id", "revision"))
            c.require(all(isinstance(value, str) for value in key) and key in eligible,
                      "Select the current approved clips with PASS or WARN quality status.")
            if eligible[key] not in clips:
                clips.append(eligible[key])
        overridden = data.get("caption")
        c.require(overridden is None or (len(clips) == 1 and isinstance(overridden, str) and len(overridden) <= 2200),
                  "A custom caption is limited to one clip and 2,200 characters.")
        c.require(sum(row["platform"] == "tiktok" for row in destinations) <= 1,
                  "Select one TikTok creator per delivery.")
        platform = {row["id"]: self.platform_settings(client, row, settings, clips) for row in destinations}
        with self.lock:
            jobs = self.data["jobs"]
            new = []
            for account in destinations:
                key = account["id"]
                recent = [job for job in jobs if job["account"] == key and job["status"] != "cancelled"]
                occupied = [parse(job["scheduled"]) for job in recent if job["status"] in ACTIVE | {"published"}]
                cursor = max([start] + [planned + timedelta(minutes=gap) for planned in occupied])
                for clip in clips:
                    if any(row["run"] == clip["run"] and row["clip"] == clip["id"] for row in recent):
                        continue
                    source = self.workflow.media(clip["run"], clip["id"], clip["revision"], "post.txt")
                    caption = overridden if overridden is not None else source.read_text(encoding="utf-8").strip()
                    c.require(cursor <= now() + timedelta(days=365), "A slot falls more than one year ahead.")
                    new.append(dict(id=str(uuid4()), run=clip["run"], clip=clip["id"], revision=clip["revision"],
                                    title=clip["title"], project=clip["project"], account=key, name=account["name"],
                                    platform=account["platform"], caption=caption[:2200], settings=platform[key],
                                    scheduled=stamp(cursor), status="queued", post_id="", url="", error="",
                                    next_at=stamp(max(now(), cursor - HORIZON)), attempts=0))
                    cursor += timedelta(minutes=gap)
            c.require(new, "These clips already have a delivery for the selected channels.")
            jobs.extend(new)
            self.save()
        self.wake.set()
        return {"added": len(new)}

    def platform_settings(self, client, account, data, clips):
        limit = {"youtube": (180, "YouTube Shorts"), "instagram": (90, "Instagram Reels")}.get(account["platform"])
        if limit:
            seconds, label = limit
            c.require(all(row["duration"] <= seconds for row in clips), f"{label} accepts clips up to {seconds} seconds.")
        if account["platform"] == "youtube":
            c.require(data.get("visibility") in ("public", "private", "unlisted")
                      and type(data.get("madeForKids")) is bool and type(data.get("synthetic")) is bool,
                      "Choose YouTube privacy, audience and synthetic-content disclosure.")
            return {key: data[key] for key in ("visibility", "madeForKids", "synthetic")}
        if account["platform"] == "tiktok":
            creator = client.creator(account["id"])
            c.require(len(clips) == 1 and creator["allowed"] and data.get("tiktok_preview") is True
                      and data.get("tiktok_consent") is True, "TikTok needs one previewed clip and explicit consent.")
            c.require(data.get("tiktok_privacy") in creator["privacy"], "Choose the creator's TikTok privacy level.")
            c.require(3 <= clips[0]["duration"] <= creator["duration"], "The clip is outside TikTok's allowed duration.")
            content = data.get("tiktok_commercial") or "none"
            allowed = {entry["value"] for entry in creator.get("commercial", [])} | {"none"}
            c.require(content in allowed and (content == "none" or data["tiktok_privacy"] != "SELF_ONLY"),
                      "Choose a valid commercial disclosure and privacy setting.")
            settings = dict(privacy_level=data["tiktok_privacy"], content_preview_confirmed=True,
                            express_consent_given=True,
                            allow_comment=bool(data.get("allow_comment")) and not creator["comments_off"],
                            allow_duet=bool(data.get("allow_duet")) and not creator["duet_off"],
                            allow_stitch=bool(data.get("allow_stitch")) and not creator["stitch_off"])
            if content != "none":
                settings["commercialContentType"] = content
            return settings
        return {}

    def job(self, key):
        row = next((job for job in self.data["jobs"] if job["id"] == key), None)
        if row is None:
            raise FileNotFoundError("Delivery not found.")
        return row

    def update(self, key, **fields):
        with self.lock:
            self.job(key).update(fields)
            self.save()

    def cancel(self, key):
        with self.lock:
            job = deepcopy(self.job(key))
            c.require(job["status"] not in {"sending", "published", "cancelled", "cancelling"},
                      "This delivery cannot currently be cancelled.")
            c.require(job["post_id"] or not job.get("attempted_at"),
                      "The request may have reached Zernio. Check the Zernio dashboard before removing it.")
            if not job["post_id"]:
                self.update(key, status="cancelled", error="")
                return
            self.update(key, status="cancelling")
        try:
            self.client().cancel(job["post_id"])
        except Rejected as error:
            if error.status != 404:
                self.update(key, status="attention", error=str(error))
                raise
        except Exception:
            self.update(key, status="attention", error="Check the connection and retry cancellation.")
            raise
        self.update(key, status="cancelled", error="")

    def check(self, key):
        with self.lock:
            job = deepcopy(self.job(key))
            c.require(job["post_id"] and job["status"] not in {"cancelling", "cancelled"},
                      "This delivery has no active Zernio post to check.")
        post = self.client().get(job["post_id"])
        self.receipt(key, post)

    def receipt(self, key, post):
        target = (post.get("platforms") or [{}])[0]
        status = post.get("status", "scheduled")
        if status in {"failed", "partial", "draft", "pending_approval"}:
            status = "attention"
        post_id = post.get("_id") or post.get("id")
        if not isinstance(post_id, str) or not post_id:
            raise ValueError("Zernio did not return a post ID.")
        with self.lock:
            if self.job(key)["status"] in {"cancelling", "cancelled"}:
                return
            self.update(key, status=status, post_id=post_id, url=safe_link(target.get("platformPostUrl")),
                        error="Check delivery in Zernio." if status == "attention" else "",
                        next_at=stamp(max(now() + POLL, parse(self.job(key)["scheduled"]))))

    def dispatch(self, job, client):
        key = job["id"]
        moment = now()
        if parse(job["scheduled"]) < moment + BUFFER or (
                job.get("attempted_at") and moment - parse(job["attempted_at"]) > timedelta(hours=23)):
            self.update(key, status="attention", error="The scheduled slot or safe retry window passed. Check Zernio before rescheduling.")
            return
        current = self.workflow.load(job["run"])
        item = self.workflow.lookup(current, job["clip"])
        output = item.get("output") or {}
        if item["decision"] != "keep" or item["export"] != "keep" or output.get("revision") != job["revision"]:
            self.update(key, status="attention", error="The clip approval or render changed. Cancel and schedule the approved version.")
            return
        request = job.get("request")
        if not request:
            video = self.workflow.media(job["run"], job["clip"], job["revision"], "clip.mp4")
            cover = video.with_name("cover.jpg")
            video_url = client.upload(video, key + ".mp4", "video/mp4")
            cover_url = client.upload(cover, key + ".jpg", "image/jpeg") if cover.exists() else None
            request = payload(job, video_url, cover_url)
            if parse(job["scheduled"]) < now() + BUFFER:
                self.update(key, status="attention", error="The slot passed during upload. Cancel and schedule a later slot.")
                return
        with self.lock:
            if self.data["paused"] or self.stop.is_set():
                self.update(key, status="queued")
                return
            self.update(key, request=request, attempted_at=job.get("attempted_at") or stamp(now()))
        try:
            self.receipt(key, client.create(request, key))
        except Rejected as error:
            if error.code == "duplicate_content" and error.existing:
                existing = client.get(error.existing)
                scheduled_matches = existing.get("scheduledFor") and abs(
                    (parse(existing["scheduledFor"]) - parse(job["scheduled"])).total_seconds()) < 60
                if scheduled_matches:
                    self.receipt(key, existing)
                else:
                    self.update(key, status="attention", error="This clip already exists in Zernio at a different time.")
            else:
                raise

    def tick(self):
        if not self.key():
            return
        with self.lock:
            moment = stamp(now())
            sync = {"scheduled", "publishing", "published"}
            selected = None
            for job in self.data["jobs"]:
                if job["next_at"] > moment:
                    continue
                can_send = not self.data["paused"] and job["status"] in {"queued", "retry"}
                can_sync = job["status"] in {"scheduled", "publishing"} or (
                    job["status"] == "published" and not job["url"]
                    and now() - parse(job["scheduled"]) < timedelta(hours=12))
                if can_send or can_sync:
                    selected = job
                    break
            if selected is None:
                return
            job = deepcopy(selected)
            sending = job["status"] not in sync
            if sending:
                self.update(job["id"], status="sending", attempts=job["attempts"] + 1)
            else:
                self.update(job["id"], next_at=stamp(now() + POLL))
        try:
            client = self.client()
            if sending:
                self.dispatch(job, client)
            else:
                self.receipt(job["id"], client.get(job["post_id"]))
        except Rejected as error:
            delay = max(error.after, min(1800, 2 ** min(job["attempts"] + 4, 10)))
            with self.lock:
                if self.job(job["id"])["status"] in {"cancelling", "cancelled"}:
                    return
                retry = error.transient and (not sending or job["attempts"] < 9)
                status = ("retry" if sending else job["status"]) if retry else "attention"
                fields = {}
                if sending and error.status in {400, 401, 403, 404, 422}:
                    fields["attempted_at"] = None
                self.update(job["id"], status=status, error=str(error),
                            next_at=stamp(now() + timedelta(seconds=delay)), **fields)
                if error.status == 429:
                    for other in self.data["jobs"]:
                        if other["status"] in ACTIVE and other["next_at"] < stamp(now() + timedelta(seconds=delay)):
                            other["next_at"] = stamp(now() + timedelta(seconds=delay))
                    self.save()
        except (KeyError, ValueError, OSError):
            with self.lock:
                if self.job(job["id"])["status"] not in {"cancelling", "cancelled"}:
                    self.update(job["id"], status="attention", error="Studio could not verify this delivery. Check Zernio.")

    def loop(self):
        while not self.stop.is_set():
            self.tick()
            self.wake.wait(5)
            self.wake.clear()

    def close(self):
        self.stop.set()
        self.wake.set()
        if self.worker.is_alive():
            self.worker.join(timeout=3)
