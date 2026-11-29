"""Convert SRT and VTT cues into the shared timed transcript shape."""
import html
import re

TIMING = re.compile(r"(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})")


def seconds(match):
    hours, minutes, seconds, ms = (int(value or 0) for value in match.groups())
    return hours * 3600 + minutes * 60 + seconds + ms / 1000


def parse(text, language="und"):
    segments = []
    for cue in re.split(r"\n\s*\n", text.replace("\r", "")):
        rows = cue.strip().splitlines()
        if not rows or rows[0].startswith(("NOTE ", "NOTE", "STYLE", "REGION")):
            continue
        for index, row in enumerate(rows):
            if "-->" not in row:
                continue
            left, right = row.split("-->", 1)
            start, end = TIMING.fullmatch(left.strip()), TIMING.match(right.strip())
            if start and end and seconds(start) < seconds(end):
                content = html.unescape(re.sub(r"<[^>]*>", "", " ".join(rows[index + 1:])))
                if content.strip():
                    segments.append(dict(start=seconds(start), end=seconds(end), text=content))
            break
    return dict(lang=language, segments=segments)
