"""Validation shared by browser, agent, and worker entry points."""
import math
import re
from urllib.parse import urlsplit

VERSION = 1
DECISIONS = ("pending", "keep", "skip")
MEDIA = {".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi", ".ts"}
HOSTS = ("youtube.com", "youtu.be", "twitch.tv", "kick.com", "tiktok.com", "instagram.com",
         "facebook.com", "fb.watch", "rumble.com", "vimeo.com", "x.com", "twitter.com",
         "reddit.com", "redd.it", "dailymotion.com", "dai.ly")
SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,47}")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value):
    return type(value) in (float, int) and abs(value) <= 10**9 and math.isfinite(value)


def line(value, limit, label, minimum=0):
    require(isinstance(value, str) and minimum <= len(value.strip()) <= limit
            and not any(ord(c) < 32 for c in value), f"{label} must have {minimum}–{limit} printable characters.")
    return value.strip()


def url(value):
    u = urlsplit(value)
    require(u.scheme == "https" and u.hostname and not u.username and u.port in (None, 443)
            and any(u.hostname == host or u.hostname.endswith("." + host) for host in HOSTS),
            "Use an HTTPS video URL from a supported platform or an absolute local video path.")
    return value


def normalize_transcript(doc):
    """Accept stock Clipper segments or provider segments with start/end and word timestamps."""
    require(isinstance(doc, dict) and isinstance(doc.get("segments"), list) and doc["segments"],
            "Transcript JSON needs a nonempty segments array.")
    require(len(doc["segments"]) <= 60000, "Transcript has too many segments.")
    segments = []
    for segment in doc["segments"]:
        require(isinstance(segment, dict), "Invalid transcript segment.")
        start, end = segment.get("start"), segment.get("end")
        require(number(start) and number(end) and 0 <= start < end, "Invalid segment timestamps.")
        raw = segment.get("words") or []
        require(isinstance(raw, list), "Segment words must be an array.")
        text = segment.get("text") or ""
        require(isinstance(text, str) and len(text) <= 16000, "Invalid segment text.")
        words = []
        for word in raw:
            require(isinstance(word, dict), "Invalid timed word.")
            s, e = word.get("s", word.get("start")), word.get("e", word.get("end"))
            require(number(s) and number(e) and 0 <= s <= e, "Invalid word timestamps.")
            value = line(word.get("w", word.get("word", word.get("text"))), 200, "Timed word")
            if value:
                words.append(dict(s=s, e=e, w=value))
        if not words and text.split():
            tokens = text.split()
            step = (end - start) / len(tokens)
            words = [dict(w=token, s=start + i * step, e=start + (i + 1) * step)
                     for i, token in enumerate(tokens)]
        if words:
            words.sort(key=lambda word: word["s"])
            segments.append(dict(start=start, end=end, text=" ".join(text.split()) or
                                 " ".join(word["w"] for word in words), words=words))
    require(segments, "Transcript contains no timed text.")
    lang = doc.get("lang", doc.get("language", "und"))
    require(isinstance(lang, str) and re.fullmatch(r"[A-Za-z0-9-]{1,32}", lang), "Invalid language tag.")
    return dict(lang=lang, segments=sorted(segments, key=lambda segment: segment["start"]))


def skill(data):
    require(isinstance(data, dict), "Skill must be a JSON object.")
    slug = data.get("id")
    require(isinstance(slug, str) and SLUG.fullmatch(slug), "Use a lowercase skill ID such as gta-editor.")
    terms = {}
    for key in ("prefer", "avoid"):
        values = data.get(key, [])
        require(isinstance(values, list) and len(values) <= 25, f"{key} accepts up to 25 terms.")
        terms[key] = [line(value, 100, key, 1) for value in values]
    return dict(version=VERSION, id=slug, name=line(data.get("name"), 80, "Skill name", 1),
                instructions=line(" ".join(data["instructions"].split()) if isinstance(data.get("instructions"), str) else None,
                                  1500, "Editorial instructions", 1), **terms)
