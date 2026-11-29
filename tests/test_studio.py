import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase, main
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zipfile import ZipFile

from studio.__main__ import Handler, ThreadingHTTPServer
from studio.contracts import normalize_transcript
from studio.languages import caption
from studio.presets import Presets
from studio.subtitles import parse
from studio.workflow import Workflow


class StudioTests(TestCase):
    def test_transcript_adapters_and_code_switching(self):
        data = normalize_transcript(parse(
            "WEBVTT\n\n00:00.000 --> 00:02.000 align:start\n<v Host>नमस्ते chat!</v>\n\n"
            "2\n00:00:02,000 --> 00:00:04,000\nహలో chat &amp; GTA 6", "hi"))
        self.assertEqual(data["segments"][0]["words"][1], {"w": "chat!", "s": 1, "e": 2})
        self.assertEqual(data["segments"][1]["text"], "హలో chat & GTA 6")
        self.assertEqual(caption("नमस्ते chat", "hinglish"), "namaste chat")
        self.assertEqual(caption("హలో chat", "tenglish"), "haloo chat")
        self.assertEqual(caption("नमस्ते GTA 6 హలో", "original"), "नमस्ते GTA 6 హలో")
        with self.assertRaises(ValueError):
            normalize_transcript({"segments": [{"start": 0, "end": float("inf"), "text": "Bad"}]})

    def test_review_and_export_are_independent(self):
        with TemporaryDirectory() as temporary:
            folder = Path(temporary)
            source = folder / "source.mp4"
            source.touch()
            workflow = Workflow(folder)
            self.addCleanup(workflow.workers.shutdown)
            run = workflow.create({
                "source": str(source), "language": "mai", "mode": "hinglish",
                "transcript": {"lang": "hi", "segments": [
                    {"start": 0, "end": 3, "text": "नमस्ते chat."},
                    {"start": 4, "end": 7, "text": "Here is the getaway."},
                ]},
            })
            idle = workflow.workers.submit(lambda: None)
            for _ in range(40):
                workflow.list()
                workflow.load(run["id"])
            idle.result(timeout=40)
            run_id = run["id"]
            run = workflow.load(run_id)
            self.assertEqual(run["status"], "ready")
            first, second = run["candidates"]
            keep, skip = first["id"], second["id"]
            with self.assertRaises(ValueError):
                workflow.update(run_id, {"proposals": [{"id": keep, "hook": "Updated"},
                                                       {"id": skip, "end": 900}]}, "propose")
            self.assertEqual(workflow.load(run_id)["candidates"][0]["hook"], first["hook"])
            workflow.update(run_id, {"id": keep, "corrections": {"0:0": "Namaste"}}, "edit")
            self.assertEqual(workflow.load(run_id)["candidates"][0]["corrections"], {"0:0": "Namaste"})
            workflow.update(run_id, {"id": keep, "decision": "keep"}, "decision")
            workflow.update(run_id, {"id": skip, "decision": "skip"}, "decision")
            with self.assertRaises(ValueError):
                workflow.update(run_id, {"proposals": [{"id": keep, "hook": "Updated"}]}, "propose")

            def mock_render(run, item, target):
                self.assertEqual(item["id"], keep)
                (target / "clip.mp4").touch()
                (target / "cover.jpg").touch()
                (target / "post.txt").touch()
                (target / "qc.json").write_text('[{"status":"PASS"}]')

            workflow.render_one = mock_render
            workflow.update(run_id, {}, "render")
            workflow.workers.submit(lambda: None).result(timeout=5)
            first, second = workflow.load(run_id)["candidates"]
            self.assertEqual(first["output"]["qc"]["status"], "PASS")
            self.assertIsNone(second["output"])
            with self.assertRaises(ValueError):
                workflow.bundle(run_id)
            workflow.update(run_id, {"id": keep, "decision": "keep"}, "export")
            bundle = workflow.bundle(run_id)
            try:
                with ZipFile(bundle) as zip_file:
                    self.assertEqual(set(zip_file.namelist()),
                                     {f"{keep}/{name}" for name in ("clip.mp4", "cover.jpg", "post.txt")})
            finally:
                bundle.unlink()
            workflow.update(run_id, {"id": keep, "hook": "Changed"}, "edit")
            self.assertIsNone(workflow.load(run_id)["candidates"][0]["output"])

    def test_templates_save_only_the_reusable_look(self):
        with TemporaryDirectory() as directory:
            workflow = Workflow(Path(directory))
            self.addCleanup(workflow.workers.shutdown)
            templates = Presets(workflow)
            defaults = templates.list()
            self.assertEqual(len(defaults), 19)
            poll = next(item["settings"] for item in defaults if item["id"] == "audience-poll")
            custom = templates.put({"name": "Live streams", "settings": poll | {"poll_question": "Do not save this"}})
            self.assertTrue(custom["settings"]["poll_show"])
            self.assertNotIn("poll_question", custom["settings"])
            self.assertEqual(templates.list()[-1], custom)
            updated = templates.put({"name": "LIVE STREAMS", "settings": poll | {"endcard": "Watch more"}})
            self.assertEqual(updated["id"], custom["id"])
            self.assertEqual(updated["settings"]["endcard"], "Watch more")

    def test_bearer_cannot_approve_or_render(self):
        with TemporaryDirectory() as temporary, ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            server.workflow = Workflow(Path(temporary))
            server.token = "agent-test-token"
            server.browser_token = "browser-test-token"
            thread = Thread(target=server.serve_forever)
            thread.start()
            address = f"http://127.0.0.1:{server.server_port}"
            auth = {"Authorization": "Bearer agent-test-token", "Content-Type": "application/json"}
            try:
                with urlopen(Request(address + "/api/v1", headers=auth), timeout=5) as response:
                    self.assertEqual(json.load(response)["version"], 1)
                for action in ("decision", "export", "render", "review_many"):
                    with self.assertRaises(HTTPError) as response:
                        urlopen(Request(address + "/api/v1/runs/0123456789ab/" + action,
                                        headers=auth, data=b"{}"), timeout=5)
                    self.assertEqual(response.exception.code, 403)
                with self.assertRaises(HTTPError) as response:
                    urlopen(Request(address + "/api/v1/publishing", headers=auth), timeout=5)
                self.assertEqual(response.exception.code, 403)
            finally:
                server.shutdown()
                thread.join()
                server.workflow.workers.shutdown()


if __name__ == "__main__":
    main()
