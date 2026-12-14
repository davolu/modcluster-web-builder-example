"""ModCluster Web Builder: a local, Lovable-style app builder on top of the ModCluster SDK.

    python server.py            # then open http://localhost:8765

Builds run on this machine with ModCluster.build_app(). Progress streams to the page over Server-Sent Events,
and each finished app is served with "next start" on a local port for the live preview."""
from __future__ import annotations

import argparse
import atexit
import json
import mimetypes
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, urlparse

try:
    import modcluster as mc
    from modcluster.builder import BUILDER_MODELS
except ImportError:  # pragma: no cover
    sys.exit("modcluster is not installed. Run: pip install -r requirements.txt")

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "static")
APPS = os.path.join(HERE, "apps")
MAX_FILE_BYTES = 400_000


class Job:
    def __init__(self, prompt: str, out_dir: str):
        self.id = uuid.uuid4().hex[:10]
        self.prompt = prompt
        self.out_dir = out_dir
        self.events: List[Dict[str, Any]] = []
        self.done = False
        self.cond = threading.Condition()

    def push(self, ev: Dict[str, Any]) -> None:
        with self.cond:
            ev = dict(ev, seq=len(self.events))
            self.events.append(ev)
            self.cond.notify_all()


class Preview:
    """Keeps one generated app running with next start on a local port."""

    def __init__(self, port: int):
        self.port = port
        self.proc: Optional[subprocess.Popen] = None
        self.lock = threading.RLock()

    def start(self, app_dir: str) -> str:
        with self.lock:
            self.stop()
            nxt = os.path.join(app_dir, "node_modules", ".bin", "next.cmd" if os.name == "nt" else "next")
            env = dict(os.environ, NEXT_TELEMETRY_DISABLED="1", PORT=str(self.port))
            # Own process group (session) so stop() can end next and any children it starts.
            group = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
            self.proc = subprocess.Popen([nxt, "start", "-p", str(self.port), "-H", "127.0.0.1"], cwd=app_dir, env=env,
                                         stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, **group)
            url = "http://localhost:%d" % self.port
            for _ in range(120):
                try:
                    urllib.request.urlopen("http://127.0.0.1:%d/" % self.port, timeout=2)
                    return url
                except Exception:
                    if self.proc.poll() is not None:
                        raise RuntimeError("next start exited with code %s" % self.proc.returncode)
                    time.sleep(0.5)
            return url

    def _signal_group(self, proc: subprocess.Popen, sig: int) -> None:
        try:
            if os.name == "nt":
                if sig == signal.SIGTERM:
                    proc.terminate()
                else:
                    subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL)
            else:
                os.killpg(proc.pid, sig)
        except (ProcessLookupError, PermissionError, OSError):
            pass

    def stop(self) -> None:
        """Stop the preview server and everything in its process group. Safe to call more than once."""
        with self.lock:
            proc = self.proc
            if proc is None:
                return
            self.proc = None
            self._signal_group(proc, signal.SIGTERM)
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self._signal_group(proc, getattr(signal, "SIGKILL", signal.SIGTERM))
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass
            if os.name != "nt":
                # Make sure no child in the group outlives the preview.
                try:
                    os.killpg(proc.pid, signal.SIGTERM)
                except (ProcessLookupError, PermissionError, OSError):
                    pass


class State:
    def __init__(self, client: "mc.ModCluster", preview_port: int):
        self.client = client
        self.jobs: Dict[str, Job] = {}
        self.preview = Preview(preview_port)
        self.busy = threading.Lock()


def slug(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:40]
    return s or "app"


def run_job(state: State, job: Job) -> None:
    try:
        report = state.client.build_app(job.prompt, job.out_dir, on_event=job.push, overwrite=True)
        if report.get("ok"):
            job.push({"type": "step", "step": "preview", "status": "start", "label": "Starting live preview"})
            t = time.time()
            url = state.preview.start(job.out_dir)
            job.push({"type": "step", "step": "preview", "status": "done", "ms": int((time.time() - t) * 1000), "label": "Starting live preview"})
            job.push({"type": "preview", "url": url})
        job.push({"type": "report", "ok": bool(report.get("ok")), "wall_s": report.get("wall_s"), "files": report.get("files", []),
                  "planner": report.get("planner_used"), "stage": report.get("final_failed_step") or report.get("stage"),
                  "error": (report.get("final_error_tail") or "")[-800:]})
    except Exception as e:  # BuildError, missing key, missing Node.js ...
        job.push({"type": "error", "message": str(e)})
    finally:
        with job.cond:
            job.done = True
            job.cond.notify_all()
        state.busy.release()


def make_handler(state: State):
    class Handler(BaseHTTPRequestHandler):
        server_version = "ModClusterWebBuilder/1.0"

        def log_message(self, fmt: str, *args: Any) -> None:
            pass

        def _json(self, code: int, obj: Any) -> None:
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _static(self, rel: str) -> None:
            path = os.path.realpath(os.path.join(STATIC, rel))
            if not path.startswith(os.path.realpath(STATIC) + os.sep) or not os.path.isfile(path):
                return self._json(404, {"error": "not found"})
            with open(path, "rb") as f:
                body = f.read()
            self.send_response(200)
            self.send_header("Content-Type", (mimetypes.guess_type(path)[0] or "application/octet-stream") + ("; charset=utf-8" if path.endswith((".js", ".css", ".html")) else ""))
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            u = urlparse(self.path)
            if u.path in ("/", "/index.html"):
                return self._static("index.html")
            if u.path.startswith("/static/"):
                return self._static(u.path[len("/static/"):])
            if u.path == "/api/status":
                key = bool(os.environ.get("MODCLUSTER_API_KEY")) or os.path.isfile(os.path.expanduser("~/.modcluster/credentials.json"))
                cached = sum(1 for m in BUILDER_MODELS if state.client.cache.cached(state.client.registry.get(m)))
                return self._json(200, {"node": bool(shutil.which("node")), "api_key": key, "cached_models": cached,
                                        "total_models": len(BUILDER_MODELS), "cache_dir": state.client.cache.cache_dir,
                                        "busy": state.busy.locked()})
            m = re.match(r"^/api/build/([a-f0-9]{10})/(events|file)$", u.path)
            if not m or m.group(1) not in state.jobs:
                return self._json(404, {"error": "not found"})
            job = state.jobs[m.group(1)]
            if m.group(2) == "file":
                rel = (parse_qs(u.query).get("path") or [""])[0]
                root = os.path.realpath(job.out_dir)
                path = os.path.realpath(os.path.join(root, rel))
                if not path.startswith(root + os.sep) or "node_modules" in rel.split("/") or not os.path.isfile(path):
                    return self._json(404, {"error": "not found"})
                if os.path.getsize(path) > MAX_FILE_BYTES:
                    return self._json(413, {"error": "file too large to show"})
                with open(path, "r", encoding="utf-8", errors="replace") as f:
                    return self._json(200, {"path": rel, "content": f.read()})
            # Server-Sent Events: replay what happened so far, then stream live
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            sent = 0
            try:
                while True:
                    with job.cond:
                        while sent >= len(job.events) and not job.done:
                            job.cond.wait(timeout=15)
                            if sent >= len(job.events) and not job.done:
                                self.wfile.write(b": ping\n\n")
                                self.wfile.flush()
                        batch = job.events[sent:]
                        finished = job.done and sent + len(batch) >= len(job.events)
                    for ev in batch:
                        self.wfile.write(("data: " + json.dumps(ev, default=str) + "\n\n").encode())
                    self.wfile.flush()
                    sent += len(batch)
                    if finished:
                        self.wfile.write(b"event: end\ndata: {}\n\n")
                        self.wfile.flush()
                        return
            except (BrokenPipeError, ConnectionResetError):
                return

        def do_POST(self) -> None:
            if urlparse(self.path).path != "/api/build":
                return self._json(404, {"error": "not found"})
            n = int(self.headers.get("Content-Length") or 0)
            try:
                body = json.loads(self.rfile.read(min(n, 10_000)) or b"{}")
            except ValueError:
                return self._json(400, {"error": "invalid JSON"})
            prompt = str(body.get("prompt") or "").strip()
            if not prompt:
                return self._json(400, {"error": "Describe the app you want to build"})
            if not state.busy.acquire(blocking=False):
                return self._json(409, {"error": "A build is already running. Wait for it to finish."})
            job = Job(prompt[:2000], os.path.join(APPS, "%s-%s" % (slug(prompt), time.strftime("%H%M%S"))))
            state.jobs[job.id] = job
            threading.Thread(target=run_job, args=(state, job), daemon=True).start()
            return self._json(200, {"id": job.id, "out_dir": job.out_dir})

    return Handler


def main() -> None:
    ap = argparse.ArgumentParser(description="ModCluster Web Builder")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--preview-port", type=int, default=3100, help="port for the generated app's live preview")
    ap.add_argument("--threads", type=int, default=None, help="CPU threads per model")
    ap.add_argument("--offline", action="store_true", help="use cached models only, never download")
    a = ap.parse_args()
    os.makedirs(APPS, exist_ok=True)
    client = mc.ModCluster(mode="local", offline=a.offline, threads=a.threads)
    state = State(client, a.preview_port)
    srv = ThreadingHTTPServer((a.host, a.port), make_handler(state))
    srv.daemon_threads = True
    print("ModCluster Web Builder on http://localhost:%d  (models cache: %s)" % (a.port, client.cache.cache_dir), flush=True)
    # Stop the live preview whenever this server exits: Ctrl+C (SIGINT), kill/terminal close (SIGTERM, SIGHUP),
    # or a normal exit (atexit).
    atexit.register(state.preview.stop)

    def _shutdown(signum: int, frame: Any) -> None:
        raise SystemExit(128 + signum)

    for sig in (signal.SIGINT, signal.SIGTERM, getattr(signal, "SIGHUP", None)):
        if sig is not None:
            signal.signal(sig, _shutdown)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
        state.preview.stop()


if __name__ == "__main__":
    main()
