"""Whole-video designs shared by the editor and FFmpeg renderer."""
import base64
import binascii
from io import BytesIO
import re

from . import contracts as c

FONTS = {"sans": ("Montserrat ExtraBold", "Montserrat-ExtraBold.ttf"), "condensed": ("Anton", "Anton-Regular.ttf"),
         "rounded": ("Poppins", "Poppins-Bold.ttf"), "mono": ("Courier Prime", "CourierPrime-Bold.ttf")}
# Colors are RGB. The video rectangle is in pixels on a 1080 × 1920 canvas.
DESIGNS = {
    "youtube": ("YouTube Shorts Banner", "Social posts", "161518", "FFF7EB", "FF665C", (50, 565, 980, 784)),
    "post-light": ("X / Twitter Post · Light", "Social posts", "F7F4EE", "222126", "5C52BC", (70, 725, 940, 528)),
    "post-dark": ("X / Twitter Post · Dark", "Social posts", "191825", "F2F0FF", "A99CFB", (64, 705, 952, 536)),
    "professional": ("LinkedIn-style Post", "Social posts", "EEF4F8", "162E40", "2675AD", (60, 710, 960, 540)),
    "threads": ("Threads Minimal", "Social posts", "202020", "FBF8F0", "A8CCBA", (76, 700, 928, 522)),
    "viral": ("TikTok / Reel Hook", "Viral hooks", "171619", "FFF9E9", "F6CB53", (54, 575, 972, 784)),
    "podcast": ("Podcast / Studio Show", "Podcasts", "242135", "FFF6EA", "DCA1DE", (66, 630, 948, 710)),
    "interview": ("Interview Spotlight", "Podcasts", "12272A", "F4FAF7", "90D9BA", (72, 640, 936, 702)),
    "broadcast": ("Broadcast Bulletin", "Broadcast", "15233E", "F5F5F7", "FF715B", (52, 640, 976, 550)),
    "highlight": ("Highlight Desk", "Broadcast", "1F2124", "F8F5EB", "FFBF65", (56, 642, 968, 544)),
    "editorial": ("Editorial Quote", "Aesthetic & tech", "F0E7D6", "28231E", "A45149", (84, 720, 912, 514)),
    "tech": ("Console Brief", "Aesthetic & tech", "121D27", "E9FAFF", "7FDBDF", (60, 660, 960, 540)),
    "studio": ("Studio Canvas", "Aesthetic & tech", "292437", "FFF0FC", "D3ADFF", (80, 608, 920, 690)),
}
DEFAULT = dict(frame="off", frame_font="sans", frame_size=48, frame_radius=28, frame_subtitles="auto",
               channel_name="", channel_handle="", frame_statement="", channel_badge=False, avatar="")
FONT_NAMES = {"sans": "Sans", "condensed": "Condensed", "rounded": "Rounded", "mono": "Mono"}

REGIONS = {"auto": "Automatic", "solo": "Solo", "center": "Centered", "duo": "Duo split", "trio": "Trio"}
BOXES = {
    "solo": [[.18, .08, .64, .84]],
    "center": [[0, 0, 1, 1]],
    "duo": [[0, 0, .5, 1], [.5, 0, .5, 1]],
    "trio": [[0, 0, .37, .5], [0, .5, .37, .5], [.37, 0, .63, 1]],
}
PANELS = {"solo": [(0, 0, 1080, 1920)], "center": [(0, 0, 1080, 1920)],
          "duo": [(0, 0, 1080, 960), (0, 960, 1080, 960)],
          "trio": [(0, 0, 540, 680), (540, 0, 540, 680), (0, 680, 1080, 1240)]}
WIDE_PANELS = {"solo": [(0, 0, 1920, 1080)], "center": [(0, 0, 1920, 1080)],
               "duo": [(0, 0, 960, 1080), (960, 0, 960, 1080)],
               "trio": [(0, 0, 640, 540), (0, 540, 640, 540), (640, 0, 1280, 1080)]}
TITLE_DEFAULT = dict(hook_font="sans", hook_color="#ffffff", hook_background="#000000", hook_align="center",
                     hook_case="auto", hook_spacing=0, hook_bold=True, hook_italic=False, hook_underline=False,
                     hook_strike=False, hook_banner=True, hook_marks=[])
STYLE_DEFAULTS = {**DEFAULT, **TITLE_DEFAULT, "region_mode": "auto", "regions": [], "wide_export": False}


def text(value, limit, label):
    c.require(isinstance(value, str) and len(value.strip()) <= limit and
              all(ord(char) >= 32 or char == "\n" for char in value), f"Invalid {label}.")
    return value.strip()


def avatar_png(value):
    if not value:
        return ""
    from PIL import Image, ImageOps
    c.require(isinstance(value, str) and len(value) <= 2_900_000, "Choose a profile image under 2 MB.")
    try:
        data = base64.b64decode(value, validate=True)
        with Image.open(BytesIO(data), formats=("PNG", "JPEG", "WEBP")) as source:
            c.require(source.width * source.height <= 16_000_000, "The profile image is too large.")
            image = ImageOps.fit(ImageOps.exif_transpose(source).convert("RGBA"), (192, 192))
        output = BytesIO()
        image.save(output, "PNG")
        return base64.b64encode(output.getvalue()).decode()
    except (OSError, binascii.Error, Image.DecompressionBombError) as error:
        raise ValueError("Choose a valid PNG, JPG or WebP profile image.") from error


def style_fields(data):
    fields = {}
    for key, allowed in (("frame", ("off", *DESIGNS)), ("frame_font", tuple(FONTS)), ("hook_font", tuple(FONTS)),
                         ("frame_subtitles", ("auto", "video", "below")),
                         ("hook_align", ("left", "center", "right")), ("hook_case", ("auto", "original", "upper", "lower")),
                         ("region_mode", tuple(REGIONS))):
        if key in data:
            c.require(data[key] in allowed, f"Unknown {key.replace('_', ' ')}.")
            fields[key] = data[key]
    for key, maximum in (("channel_name", 48), ("channel_handle", 40), ("frame_statement", 160)):
        if key in data:
            fields[key] = text(data[key], maximum, key)
    for key, low, high in (("frame_size", 30, 64), ("frame_radius", 0, 90), ("hook_spacing", -3, 18)):
        if key in data:
            c.require(type(data[key]) is int and low <= data[key] <= high, f"Invalid {key.replace('_', ' ')}.")
            fields[key] = data[key]
    for key in ("channel_badge", "wide_export", "hook_bold", "hook_italic", "hook_underline", "hook_strike", "hook_banner"):
        if key in data:
            c.require(type(data[key]) is bool, f"Invalid {key.replace('_', ' ')}.")
            fields[key] = data[key]
    for key in ("hook_color", "hook_background"):
        if key in data:
            c.require(isinstance(data[key], str) and re.fullmatch(r"#[0-9A-Fa-f]{6}", data[key]), "Invalid color.")
            fields[key] = data[key]
    if "regions" in data:
        boxes = data["regions"]
        c.require(isinstance(boxes, list) and len(boxes) <= 3, "Select up to three source areas.")
        for box in boxes:
            c.require(isinstance(box, list) and len(box) == 4 and all(c.number(n) and 0 <= n <= 1 for n in box)
                      and min(box[2:]) >= .05 and box[0] + box[2] <= 1.001 and box[1] + box[3] <= 1.001,
                      "Each source area must fit inside the frame.")
        fields["regions"] = boxes
    if "hook_marks" in data:
        marks = data["hook_marks"]
        c.require(isinstance(marks, list) and len(marks) <= 40, "Use up to 40 selected-text styles.")
        c.require(all(isinstance(row, list) and len(row) == 3 and type(row[0]) is int and type(row[1]) is int
                      and 0 <= row[0] < row[1] <= 100 and row[2] in ("bold", "italic", "underline", "strike", "highlight")
                      for row in marks), "Invalid selected-text formatting.")
        fields["hook_marks"] = marks
    if "avatar" in data:
        fields["avatar"] = avatar_png(data["avatar"])
    return fields


def frame_recipe(style):
    id = style.get("frame")
    if id not in DESIGNS:
        return {}
    name, _, bg, ink, accent, rect = DESIGNS[id]
    return DEFAULT | style | dict(label=name, bg=bg, ink=ink, accent=accent, rect=rect)


def frame_metadata():
    return {id: dict(name=name, category=category, bg="#" + bg, ink="#" + ink, accent="#" + accent, rect=rect)
            for id, (name, category, bg, ink, accent, rect) in DESIGNS.items()}


def frame_overlay(frame, output):
    from PIL import Image, ImageDraw
    canvas = Image.new("RGBA", (1080, 1920), "#" + frame["bg"])
    draw = ImageDraw.Draw(canvas)
    x, y, w, h = frame["rect"]
    draw.rounded_rectangle((x, y, x + w - 1, y + h - 1), radius=frame["frame_radius"], fill=(0, 0, 0, 0))
    ax, ay = x, y - 248
    draw.ellipse((ax, ay, ax + 88, ay + 88), fill="#" + frame["accent"])
    if frame.get("avatar"):
        avatar = Image.open(BytesIO(base64.b64decode(frame["avatar"]))).convert("RGBA").resize((88, 88))
        mask = Image.new("L", (88, 88))
        ImageDraw.Draw(mask).ellipse((0, 0, 87, 87), fill=255)
        canvas.paste(avatar, (ax, ay), mask)
    if frame.get("channel_badge"):
        center = (x + w - 26, ay + 22)
        cx, cy = center
        draw.ellipse((cx - 17, cy - 17, cx + 17, cy + 17), fill="#" + frame["accent"])
        draw.line((cx - 7, cy, cx - 2, cy + 5, cx + 8, cy - 6), fill="#" + frame["bg"], width=4)
    canvas.save(output)


def frame_filter(frame, preserve_composition=False):
    x, y, width, height = frame["rect"]
    # The center of an automatic full-frame portrait reframe holds the wide footage.
    crop_h = round(1080 * height / width / 2) * 2
    inner = (f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
             f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=0x{frame['bg']}" if preserve_composition else
             f"crop=1080:{crop_h}:0:(ih-oh)/2,scale={width}:{height}")
    return f"{inner},setsar=1,pad=1080:1920:{x}:{y}:color=0x{frame['bg']}"


def manual_filter(mode, regions, wide=False, source="0:v"):
    panels = (WIDE_PANELS if wide else PANELS)[mode]
    regions = regions if len(regions) == len(panels) else BOXES[mode]
    terms = []
    for i, ((x, y, w, h), (_, _, dw, dh)) in enumerate(zip(regions, panels)):
        src = source if len(panels) == 1 else f"region{i}"
        terms.append(f"[{src}]crop=trunc(iw*{w}/2)*2:trunc(ih*{h}/2)*2:iw*{x}:ih*{y},"
                     f"scale={dw}:{dh}:force_original_aspect_ratio=increase,crop={dw}:{dh},setsar=1[pane{i}]")
    if len(panels) == 1:
        return ";".join(terms + ["[pane0]null[framed]"])
    split = f"[{source}]split={len(panels)}" + "".join(f"[region{i}]" for i in range(len(panels)))
    stack = "".join(f"[pane{i}]" for i in range(len(panels))) + (
        f"xstack=inputs={len(panels)}:layout=" + "|".join(f"{p[0]}_{p[1]}" for p in panels) + "[framed]")
    return ";".join([split, *terms, stack])
