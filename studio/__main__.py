"""Run with python -m studio [workspace] [--port 8770]."""
import argparse
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import shutil
from urllib.parse import parse_qs, urlsplit
import webbrowser

from . import contracts as c
from .languages import INDIC, MODES, WHISPER
from .workflow import LAYOUTS, LOOKS, LOOK_DEFAULTS, MODELS, Workflow
from .publishing import Publishing
from .presets import Presets
from .whole_video import frame_metadata, FONT_NAMES, REGIONS, BOXES, PANELS, WIDE_PANELS, STYLE_DEFAULTS
from .zernio import Rejected

STATIC = {"/": "index.html", "/studio.js": "studio.js", "/studio.css": "studio.css",
          "/desk.css": "desk.css", "/publishing.js": "publishing.js", "/whole-video.js": "whole-video.js"}


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, data, mime="application/json; charset=utf-8", **headers):
        if not isinstance(data, bytes):
            data = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for name, value in headers.items():
            self.send_header(name.replace("_", "-"), value)
        self.end_headers()
        self.wfile.write(data)

    def file(self, path, mime, filename=None):
        with path.open("rb") as stream:
            size = os.fstat(stream.fileno()).st_size
            start, end, code = 0, size - 1, 200
            header = self.headers.get("Range")
            if header:
                match = re.fullmatch(r"bytes=(\d{0,18})-(\d{0,18})", header)
                if match and size and (match[1] or match[2]):
                    start = int(match[1]) if match[1] else max(0, size - int(match[2]))
                    end = min(end, int(match[2])) if match[1] and match[2] else end
                else:
                    start = size
                if start > end:
                    return self.reply(416, {"error": "Invalid range"}, Content_Range=f"bytes */{size}")
                code = 206
            self.send_response(code)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(end - start + 1))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            if filename:
                self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            if code == 206:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            stream.seek(start)
            for _ in range(start, end + 1, 1 << 18):
                chunk = stream.read(min((1 << 18), end - stream.tell() + 1))
                if not chunk:
                    break
                self.wfile.write(chunk)

    def dispatch(self):
        port = self.server.server_port
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        host = self.headers.get("Host")
        origin = self.headers.get("Origin")
        if host not in hosts or (origin and origin != f"http://{host}") or (
                self.headers.get("Sec-Fetch-Site") not in {None, "none", "same-origin"}):
            return self.reply(403, {"error": "This Studio only accepts same-origin local requests."})
        u = urlsplit(self.path)
        path = u.path
        parts = path.strip("/").split("/")
        query = parse_qs(u.query)
        workflow = self.server.workflow
        cookie_name = f"clipper_studio_{port}"
        posting = self.command == "POST"
        if not posting and path in STATIC:
            file = STATIC[path]
            headers = {}
            if path == "/":
                headers["Set_Cookie"] = f"{cookie_name}={self.server.browser_token}; HttpOnly; SameSite=Strict; Path=/"
                headers["Content_Security_Policy"] = ("default-src 'self'; style-src 'self' 'unsafe-inline'; "
                    "media-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
            return self.reply(200, (Path(__file__).parent / file).read_bytes(),
                              mimetypes.guess_type(file)[0] + "; charset=utf-8", **headers)
        bearer = self.headers.get("Authorization", "")
        agent = hmac.compare_digest(bearer.encode(), f"Bearer {self.server.token}".encode())
        cookie = any(hmac.compare_digest(value.strip().encode(),
                     f"{cookie_name}={self.server.browser_token}".encode())
                     for value in self.headers.get("Cookie", "").split(";"))
        reviewer = cookie and (not posting or self.headers.get("X-Studio") == "1")
        if not (agent or reviewer):
            return self.reply(401, {"error": "Open Studio in the browser or use the local bearer token."})
        if posting:
            length = int(self.headers.get("Content-Length", 0))
            c.require(0 < length <= 50_000_000 and self.headers.get_content_type() == "application/json",
                      "Send an application/json object under 50 MB.")
            data = json.loads(self.rfile.read(length))
            c.require(isinstance(data, dict), "Expected a JSON object.")
        if parts[:3] == ["api", "v1", "publishing"]:
            if not reviewer:
                return self.reply(403, {"error": "Publishing is available to the Studio reviewer."})
            publishing = self.server.publishing
            if not posting:
                if len(parts) == 3:
                    return self.reply(200, publishing.state())
                if parts[3:] == ["clips"]:
                    return self.reply(200, list(publishing.approved()))
                if parts[3:] == ["accounts"]:
                    return self.reply(200, publishing.client().accounts())
                if parts[3:] == ["creator"]:
                    return self.reply(200, publishing.client().creator(query.get("id", [""])[0]))
            elif len(parts) == 4:
                if parts[3] == "connect":
                    return self.reply(200, publishing.connect(data.get("key")))
                if parts[3] == "pause":
                    return self.reply(200, publishing.pause(data.get("paused")))
                if parts[3] == "schedule":
                    return self.reply(201, publishing.enqueue(data))
                if parts[3] in {"cancel", "check"}:
                    action = publishing.cancel if parts[3] == "cancel" else publishing.check
                    action(data.get("id"))
                    return self.reply(200, publishing.state())
            return self.reply(404, {"error": "Publishing route not found."})
        if path == "/api/v1":
            return self.reply(200, dict(version=c.VERSION, whisper=WHISPER, import_languages=INDIC, modes=MODES,
                                        models=MODELS, layouts=LAYOUTS, looks=LOOKS, look_defaults=LOOK_DEFAULTS, ffmpeg=bool(shutil.which("ffmpeg")),
                                        frames=frame_metadata(), fonts=FONT_NAMES, region_modes=REGIONS, boxes=BOXES,
                                        panels=PANELS, wide_panels=WIDE_PANELS, style_defaults=STYLE_DEFAULTS, skills=workflow.skills_list()))
        if path == "/api/v1/runs":
            return self.reply(201, workflow.create(data)) if posting else self.reply(200, workflow.list())
        if path == "/api/v1/templates":
            presets = Presets(workflow)
            if posting and not reviewer:
                return self.reply(403, {"error": "Saving templates requires a Studio reviewer."})
            return self.reply(201, presets.put(data)) if posting else self.reply(200, presets.list())
        if path == "/api/v1/skills":
            return self.reply(201, workflow.put_skill(data)) if posting else self.reply(200, workflow.skills_list())
        if len(parts) >= 4 and parts[:3] == ["api", "v1", "runs"]:
            run_id = parts[3]
            if len(parts) == 4 and not posting:
                return self.reply(200, workflow.load(run_id))
            if len(parts) == 5:
                action = parts[4]
                if posting and action in {"retry", "render", "propose", "edit", "decision", "export", "review_many"}:
                    if action != "propose" and not reviewer:
                        return self.reply(403, {"error": "This operation requires a Studio reviewer."})
                    return self.reply(200, workflow.update(run_id, data, action))
                if not posting and action == "words":
                    run = workflow.load(run_id)
                    item = workflow.lookup(run, query.get("id", [""])[0])
                    start = float(query.get("start", [item["start"]])[0])
                    end = float(query.get("end", [item["end"]])[0])
                    mode = query.get("mode", [item["mode"]])[0]
                    return self.reply(200, workflow.words(run_id, start, end, mode, item["corrections"], item))
                if action == "preview":
                    if posting:
                        return self.reply(200, {"key": workflow.preview(run_id, data)})
                    key = query.get("key", [""])[0]
                    c.require(re.fullmatch(r"[0-9a-f]{20}", key), "Invalid preview.")
                    return self.file(workflow.path(run_id) / "previews" / (key + ".mp4"), "video/mp4")
                if not posting and action == "source":
                    run = workflow.load(run_id)
                    if run["local"]:
                        source = Path(run["source"])
                        return self.file(source, mimetypes.guess_type(source)[0] or "video/mp4")
                if not posting and action == "log":
                    log = workflow.path(run_id) / "run.log"
                    if not log.is_file():
                        return self.reply(200, {"log": ""})
                    with log.open("rb") as stream:
                        stream.seek(max(0, log.stat().st_size - 16000))
                        return self.reply(200, {"log": stream.read().decode("utf-8", errors="replace")})
                if not posting and action == "bundle":
                    bundle = workflow.bundle(run_id)
                    try:
                        return self.file(bundle, "application/zip", "gta-clips.zip")
                    finally:
                        bundle.unlink(missing_ok=True)
            if not posting and len(parts) == 8 and parts[4] == "output":
                asset = workflow.media(run_id, *parts[5:])
                return self.file(asset, mimetypes.guess_type(asset)[0] or "application/octet-stream")
        return self.reply(404, {"error": "Route not found."})

    def do_GET(self):
        try:
            self.dispatch()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except Rejected as error:
            self.reply(502, {"error": str(error)})
        except FileNotFoundError as error:
            self.reply(404, {"error": str(error)})
        except ValueError as error:
            self.reply(400, {"error": str(error)})
        except Exception as error:
            self.reply(500, {"error": str(error)})

    do_POST = do_GET


def main():
    parser = argparse.ArgumentParser(description="Run GTA Clipping Studio on your computer.")
    parser.add_argument("workspace", type=Path, nargs="?", default=Path("workspace"))
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--no-open", action="store_true")
    args = parser.parse_args()
    workspace = args.workspace.resolve()
    workspace.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    lock = workspace / ".studio.lock"
    try:
        lock.mkdir()
    except FileExistsError:
        parser.exit(1, "Workspace is already in use. If Studio shut down unexpectedly, remove its empty .studio.lock directory.\n")
    token_path = workspace / ".studio-token"
    try:
        server.workflow = Workflow(workspace)
        server.publishing = Publishing(server.workflow, workspace)
        server.publishing.worker.start()
        server.token = secrets.token_urlsafe(32)
        server.browser_token = secrets.token_urlsafe(32)
        token_path.unlink(missing_ok=True)
        with os.fdopen(os.open(token_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as stream:
            stream.write(server.token)
        address = f"http://127.0.0.1:{server.server_port}"
        print(f"GTA Clipping Studio {address}\nAgent token file {token_path}", flush=True)
        if not args.no_open:
            webbrowser.open(address)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if hasattr(server, "publishing"):
            server.publishing.close()
        if hasattr(server, "workflow"):
            server.workflow.workers.shutdown(cancel_futures=True)
        token_path.unlink(missing_ok=True)
        lock.rmdir()


if __name__ == "__main__":
    main()
