"""Zernio transport and platform-specific posting fields."""
import json
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

BASE = "https://zernio.com/api/v1"
PLATFORMS = {"youtube": "YouTube Shorts", "instagram": "Instagram Reels", "tiktok": "TikTok"}


class Rejected(Exception):
    def __init__(self, status, code="", after=0, existing=None):
        self.status, self.code, self.after, self.existing = status, code, after, existing
        super().__init__(f"Zernio returned HTTP {status}" + (f" ({code})" if code else "."))

    @property
    def transient(self):
        return self.status in (0, 408, 429) or self.status >= 500 or self.code == "idempotency_conflict"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Zernio:
    def __init__(self, key):
        self.key = key
        self.http = build_opener(NoRedirect())

    def request(self, path, method="GET", body=None, key=None):
        headers = {"Authorization": "Bearer " + self.key, "Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        if key:
            headers["Idempotency-Key"] = key
        data = json.dumps(body).encode() if body is not None else None
        req = Request(BASE + path, data=data, headers=headers, method=method)
        with self.send(req, 25) as response:
            raw = response.read(4_000_000)
        return json.loads(raw) if raw else {}

    def send(self, request, timeout):
        try:
            return self.http.open(request, timeout=timeout)
        except HTTPError as error:
            with error:
                raw = error.read(32000)
                after = error.headers.get("Retry-After", "")
            try:
                payload = json.loads(raw)
            except ValueError:
                payload = {}
            payload = payload if isinstance(payload, dict) else {}
            details = payload.get("details")
            code = str(payload.get("code") or "")
            code = "".join(char for char in code if char.isalnum() or char == "_")[:60]
            raise Rejected(error.code, code, int(after) if after.isdigit() else 0,
                           details.get("existingPostId") if isinstance(details, dict) else None) from None
        except (URLError, OSError):
            raise Rejected(0, "connection_error") from None

    def accounts(self):
        result = self.request("/accounts")
        return [{"id": row.get("_id") or row.get("id"), "platform": row["platform"],
                 "name": row.get("displayName") or row.get("username") or row["platform"]}
                for row in result["accounts"] if row.get("platform") in PLATFORMS
                and (row.get("_id") or row.get("id")) and row.get("isActive", True)]

    def creator(self, account):
        data = self.request(f"/accounts/{quote(account, safe='')}/tiktok/creator-info?mediaType=video")
        creator = data["creator"]
        limits = data["postingLimits"]
        interaction = limits["interactionSettings"]
        return {"name": creator.get("nickname"),
                "privacy": [item["value"] for item in data["privacyLevels"]],
                "commercial": data.get("commercialContentTypes", []),
                "allowed": creator.get("canPostMore", False),
                "comments_off": not interaction["allow_comment"]["enabled"],
                "duet_off": not interaction["allow_duet"]["enabled"],
                "stitch_off": not interaction["allow_stitch"]["enabled"],
                "duration": limits["maxVideoDurationSec"]}

    def upload(self, path, filename, mime):
        size = path.stat().st_size
        data = self.request("/media/presign", "POST", {"filename": filename, "contentType": mime, "size": size})
        for url in (data["uploadUrl"], data["publicUrl"]):
            address = urlsplit(url)
            if address.scheme != "https" or not address.hostname or address.username:
                raise ValueError("Zernio returned an invalid media URL.")
        with path.open("rb") as stream:
            req = Request(data["uploadUrl"], data=stream, method="PUT",
                          headers={"Content-Type": mime, "Content-Length": str(size)})
            with self.send(req, 120):
                pass
        return data["publicUrl"]

    def create(self, body, key):
        return self.request("/posts", "POST", body, key)["post"]

    def get(self, post_id):
        return self.request("/posts/" + quote(post_id, safe=""))["post"]

    def cancel(self, post_id):
        self.request("/posts/" + quote(post_id, safe=""), "DELETE")


def payload(job, video, cover):
    platform = job["platform"]
    target = {"platform": platform, "accountId": job["account"]}
    asset = {"type": "video", "url": video}
    settings = job["settings"]
    body = {"content": job["caption"], "mediaItems": [asset], "platforms": [target],
            "scheduledFor": job["scheduled"], "timezone": "UTC"}
    if platform == "youtube":
        target["platformSpecificData"] = {
            "title": job["title"][:100], "visibility": settings["visibility"],
            "categoryId": "20", "madeForKids": settings["madeForKids"],
            "containsSyntheticMedia": settings["synthetic"],
        }
        if cover:
            asset["thumbnail"] = cover
    if platform == "instagram" and cover:
        asset["instagramThumbnail"] = cover
    if platform == "tiktok":
        body["tiktokSettings"] = dict(settings)
        if cover:
            body["tiktokSettings"]["video_cover_image_url"] = cover
    return body
