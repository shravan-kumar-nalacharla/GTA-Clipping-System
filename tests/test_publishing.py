from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from studio.publishing import Publishing, now, parse, stamp
from studio.zernio import Rejected, Zernio


class FixtureWorkflow:
    def __init__(self, root):
        self.root = root
        self.item = {"id": "clip-a", "title": "A narrow escape", "hook": "", "decision": "keep",
                     "export": "keep", "start": 4, "end": 11,
                     "output": {"revision": "revision-a", "qc": {"status": "PASS", "duration": 7}}}
        (root / "post.txt").write_text("A narrow escape\n\nCredit: Example", encoding="utf-8")
        (root / "clip.mp4").write_bytes(b"sample")
        (root / "cover.jpg").write_bytes(b"cover")

    def list(self):
        return [{"id": "run-a"}]

    def load(self, run):
        return {"id": run, "name": "Test footage", "candidates": [self.item]}

    def lookup(self, run, clip):
        return self.item

    def media(self, run, clip, revision, asset):
        return self.root / asset


class TestProvider:
    def __init__(self):
        self.attempts = []
        self.uploads = []
        self.posts = {}
        self.fail_once = False
        self.status = "scheduled"

    def accounts(self):
        return [{"id": channel, "platform": channel, "name": "Test channel"}
                for channel in ("youtube", "instagram", "tiktok")]

    def creator(self, account):
        return {"name": "Test creator", "allowed": True, "privacy": ["SELF_ONLY"], "duration": 90,
                "comments_off": True, "duet_off": False, "stitch_off": False}

    def upload(self, path, filename, mime):
        self.uploads.append((filename, mime))
        return "https://example.com/" + filename

    def create(self, body, key):
        self.attempts.append((key, body))
        if self.fail_once:
            self.fail_once = False
            raise Rejected(503)
        self.posts[key] = {"_id": key, "status": "scheduled", "platforms": [{}]}
        return self.posts[key]

    def get(self, post_id):
        return dict(self.posts[post_id], status=self.status, platforms=[
            {"platformPostUrl": "https://example.com/post"} if self.status == "published" else {}])

    def cancel(self, post_id):
        del self.posts[post_id]


class PublishingTests(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        env = patch.dict("os.environ", {"ZERNIO_API_KEY": ""})
        env.start()
        self.addCleanup(env.stop)
        self.root = Path(tmp.name)
        self.provider = TestProvider()
        self.workflow = FixtureWorkflow(self.root)
        self.publisher = self.restart()
        self.publisher.connect("local-test-key")
        self.item = {"run": "run-a", "id": "clip-a", "revision": "revision-a"}

    def restart(self):
        return Publishing(self.workflow, self.root, lambda key: self.provider)

    def plan(self, accounts, **kw):
        return dict(clips=[self.item], accounts=accounts, interval=120,
                    start=stamp(now() + timedelta(minutes=20)),
                    settings=dict(visibility="private", madeForKids=False, synthetic=False)) | kw

    def test_restart_retry_idempotency_and_cancel(self):
        self.publisher.pause(True)
        self.assertEqual(self.publisher.enqueue(self.plan(["youtube", "instagram"]))["added"], 2)
        with self.assertRaisesRegex(ValueError, "already have"):
            self.publisher.enqueue(self.plan(["youtube"]))
        publisher = self.restart()
        publisher.tick()
        self.assertEqual(self.provider.attempts, [])
        publisher.pause(False)
        self.provider.fail_once = True
        publisher.tick()
        row = next(job for job in publisher.state()["jobs"] if job["platform"] == "youtube")
        self.assertEqual(row["status"], "retry")
        self.assertNotIn("request", row)
        publisher = self.restart()
        publisher.update(row["id"], next_at=stamp(now()))
        publisher.tick()
        self.assertEqual(self.provider.attempts[0], self.provider.attempts[1])
        self.assertEqual(len(self.provider.uploads), 2)
        self.assertEqual(self.provider.attempts[1][1]["platforms"][0]["platformSpecificData"]["visibility"], "private")
        publisher.tick()
        instagram = next(job for job in publisher.state()["jobs"] if job["platform"] == "instagram")
        self.assertEqual(instagram["status"], "scheduled")
        publisher.cancel(instagram["id"])
        self.assertEqual(publisher.job(instagram["id"])["status"], "cancelled")
        self.provider.status = "published"
        publisher.check(row["id"])
        self.assertEqual(publisher.job(row["id"])["url"], "https://example.com/post")

    def test_revoked_approval_and_missed_slot(self):
        self.publisher.enqueue(self.plan(["youtube"]))
        row = self.publisher.state()["jobs"][0]
        self.workflow.item["export"] = "pending"
        self.publisher.tick()
        self.assertEqual(self.publisher.job(row["id"])["status"], "attention")
        self.assertFalse(self.provider.uploads)
        self.publisher.cancel(row["id"])
        self.workflow.item["export"] = "keep"
        self.publisher.enqueue(self.plan(["youtube"]))
        row = self.publisher.state()["jobs"][0]
        self.publisher.update(row["id"], scheduled=stamp(now() - timedelta(minutes=1)))
        self.publisher.tick()
        self.assertEqual(self.publisher.job(row["id"])["status"], "attention")
        self.assertFalse(self.provider.attempts)

    def test_tiktok_confirmation_and_privacy(self):
        with self.assertRaisesRegex(ValueError, "explicit consent"):
            self.publisher.enqueue(self.plan(["tiktok"]))
        settings = dict(tiktok_preview=True, tiktok_consent=True, tiktok_privacy="SELF_ONLY", allow_comment=True)
        self.publisher.enqueue(self.plan(["tiktok"], settings=settings))
        self.publisher.tick()
        settings = self.provider.attempts[0][1]["tiktokSettings"]
        self.assertTrue(settings["express_consent_given"])
        self.assertFalse(settings["allow_comment"])
        self.assertEqual(settings["privacy_level"], "SELF_ONLY")

    def test_creator_info_matches_zernio_response_shape(self):
        provider = Zernio("local-test-key")
        provider.request = lambda path: {
            "creator": {"nickname": "Sample creator", "canPostMore": True},
            "privacyLevels": [{"value": "SELF_ONLY", "label": "Only me"}],
            "postingLimits": {"maxVideoDurationSec": 60, "interactionSettings": {
                "allow_comment": {"enabled": True},
                "allow_duet": {"enabled": False},
                "allow_stitch": {"enabled": True},
            }},
        }
        info = provider.creator("test-id")
        self.assertEqual(info["privacy"], ["SELF_ONLY"])
        self.assertEqual(info["duration"], 60)
        self.assertTrue(info["duet_off"])
        self.assertFalse(info["stitch_off"])

    def test_gap_and_long_horizon(self):
        next_year = stamp(now() + timedelta(days=20))
        self.publisher.enqueue(self.plan(["youtube"], start=next_year))
        row = self.publisher.state()["jobs"][0]
        self.assertEqual(parse(row["scheduled"]) - parse(row["next_at"]), timedelta(days=2))
        self.publisher.tick()
        self.assertFalse(self.provider.uploads)
