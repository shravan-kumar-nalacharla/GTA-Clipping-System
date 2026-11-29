"""Reusable looks for vertical stream clips."""
from uuid import uuid4

from . import contracts as c, whole_video
from .workflow import LAYOUTS, LOOKS, LOOK_DEFAULTS, read, write

BASE = LOOK_DEFAULTS | {"layout": "auto", "heading_seconds": 5, "endcard": "", "poll_show": False}
BUILTIN = [
    ("gameplay", "Clean gameplay", "Full gameplay crop and quiet subtitles.",
     {"layout": "game", "heading": "editorial", "caption_style": "minimal"}),
    ("reaction-stack", "Reaction stack", "Facecam above gameplay with highlighted speech.",
     {"layout": "stack", "caption_style": "hormozi", "motion": "pop"}),
    ("corner-left", "Corner cam · left", "Gameplay and a round camera in the lower left.",
     {"layout": "bubble", "bubble_anchor": "bottom-left", "caption_position": "middle",
      "caption_style": "neon", "heading": "outline"}),
    ("corner-right", "Corner cam · right", "Gameplay and a round camera in the lower right.",
     {"layout": "bubble", "bubble_anchor": "bottom-right", "caption_position": "middle",
      "caption_style": "neon", "heading": "outline"}),
    ("audience-poll", "Audience poll", "Put an editable two-choice question on the clip.",
     {"layout": "full", "caption_position": "bottom", "heading": "off", "poll_show": True}),
    ("follow", "Follow outro", "Keep the action in view and add a short closing call to action.",
     {"layout": "full", "heading": "amber", "motion": "slide", "caption_style": "pill", "endcard": "Follow for more"}),
]


class Presets:
    def __init__(self, workflow):
        self.workflow = workflow
        self.path = workflow.root / "presets.json"

    def list(self):
        builtin = [dict(id=id, name=name, description=description, settings=BASE | options)
                   for id, name, description, options in BUILTIN]
        builtin += [dict(id="whole-" + key, name=values[0], category=values[1],
                         description="Whole-video frame", settings=BASE | dict(frame=key, heading="off", layout="full"))
                    for key, values in whole_video.DESIGNS.items()]
        with self.workflow.storage:
            return builtin + (read(self.path) if self.path.exists() else [])

    def put(self, data):
        name = c.line(data.get("name"), 60, "Template name", 1)
        style = data.get("settings")
        c.require(isinstance(style, dict), "Choose a valid template style.")
        settings = {}
        for key, options in LOOKS.items():
            value = style.get(key, BASE[key])
            c.require(isinstance(value, str) and value in options, "This template has an unknown style.")
            settings[key] = value
        layout, seconds = style.get("layout"), style.get("heading_seconds")
        c.require(layout in LAYOUTS and c.number(seconds) and 1 <= seconds <= 60, "Invalid template layout or timing.")
        c.require(type(style.get("poll_show", False)) is bool, "Invalid poll setting.")
        settings.update(layout=layout, heading_seconds=seconds, poll_show=style.get("poll_show", False),
                        endcard=c.line(style.get("endcard", ""), 48, "Outro"))
        settings.update(whole_video.style_fields(style))
        settings.pop("regions", None)
        settings.pop("hook_marks", None)
        with self.workflow.storage:
            custom = read(self.path) if self.path.exists() else []
            existing = next((item for item in custom if item["name"].casefold() == name.casefold()), None)
            if existing:
                existing.update(name=name, settings=settings)
                item = existing
            else:
                item = dict(id=uuid4().hex[:8], name=name, description="Saved look", settings=settings, custom=True)
                custom.append(item)
            write(self.path, custom)
        return item
