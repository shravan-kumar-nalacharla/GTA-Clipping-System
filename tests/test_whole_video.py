from io import BytesIO
import base64
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from PIL import Image

from studio.whole_video import DESIGNS, frame_filter, frame_overlay, frame_recipe, manual_filter, style_fields


class WholeVideoTests(TestCase):
    def test_gallery_card_opens_a_rounded_video_window(self):
        recipe = frame_recipe({"frame": "youtube", "frame_radius": 40, "channel_badge": True})
        self.assertEqual(len(DESIGNS), 13)
        self.assertEqual(recipe["label"], "YouTube Shorts Banner")
        x, y, w, h = recipe["rect"]
        with TemporaryDirectory() as folder:
            path = Path(folder) / "overlay.png"
            frame_overlay(recipe, path)
            with Image.open(path) as image:
                self.assertEqual(image.getpixel((x, y))[3], 255)
                self.assertEqual(image.getpixel((x + w // 2, y + h // 2))[3], 0)
        self.assertIn("pad=1080:1920", frame_filter(recipe))

    def test_validates_crop_and_selected_text(self):
        self.assertIn("xstack=inputs=3:layout=0_0|540_0|0_680", manual_filter("trio", []))
        with self.assertRaisesRegex(ValueError, "fit inside"):
            style_fields({"regions": [[0.8, 0, 0.5, 1]]})
        with self.assertRaisesRegex(ValueError, "selected-text"):
            style_fields({"hook_marks": [[0, 101, "bold"]]})
        self.assertEqual(style_fields({"hook_marks": [[1, 3, "italic"]]})["hook_marks"], [[1, 3, "italic"]])

    def test_avatar_is_stored_as_a_small_normalized_png(self):
        buffer = BytesIO()
        Image.new("RGB", (40, 20), "green").save(buffer, "JPEG")
        fields = style_fields({"avatar": base64.b64encode(buffer.getvalue()).decode()})
        with Image.open(BytesIO(base64.b64decode(fields["avatar"]))) as image:
            self.assertEqual(image.size, (192, 192))
            self.assertEqual(image.format, "PNG")
