"""HTTP server, REST API, custom audio upload, and background alarm watcher."""

from __future__ import annotations

import base64
import json
import mimetypes
import re
import shutil
import subprocess
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .storage import AlarmStore

STATIC_DIR = Path(__file__).parent / "static"


def _send_desktop_notification(title: str, message: str) -> None:
    """Best-effort desktop notification when an alarm rings in the background."""
    notify_bin = shutil.which("notify-send")
    if notify_bin:
        try:
            subprocess.Popen(
                [notify_bin, "-u", "critical", title, message],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except OSError:
            pass


class AlarmWatcher(threading.Thread):
    """Background thread that checks due alarms every 2 seconds."""

    def __init__(self, store: AlarmStore, desktop_notify: bool = True) -> None:
        super().__init__(daemon=True)
        self.store = store
        self.desktop_notify = desktop_notify
        self._stop_event = threading.Event()
        self._notified: set[tuple[int, str]] = set()

    def stop(self) -> None:
        self._stop_event.set()

    def run(self) -> None:
        while not self._stop_event.is_set():
            try:
                ringing = self.store.check_due_alarms()
                active_keys: set[tuple[int, str]] = set()
                for alarm in ringing:
                    key = (alarm["id"], alarm["time_hm"])
                    active_keys.add(key)
                    if key not in self._notified:
                        self._notified.add(key)
                        if self.desktop_notify:
                            _send_desktop_notification(
                                f"Alarm: {alarm['label']}",
                                f"Scheduled for {alarm['time_hm']}",
                            )
                self._notified.intersection_update(active_keys)
            except Exception:  # noqa: BLE001
                pass
            self._stop_event.wait(2.0)


class AlarmHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True

    def __init__(
        self,
        server_address: tuple[str, int],
        store: AlarmStore,
        start_watcher: bool = True,
        desktop_notify: bool = True,
    ) -> None:
        self.store = store
        self.watcher: AlarmWatcher | None = None
        super().__init__(server_address, AlarmRequestHandler)
        if start_watcher:
            self.watcher = AlarmWatcher(store, desktop_notify=desktop_notify)
            self.watcher.start()

    def server_close(self) -> None:
        if self.watcher:
            self.watcher.stop()
        super().server_close()


class AlarmRequestHandler(BaseHTTPRequestHandler):
    server: AlarmHTTPServer

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A003
        return

    def _send_bytes(
        self, body: bytes, content_type: str, status: int = HTTPStatus.OK
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
        self._send_bytes(
            json.dumps(payload).encode("utf-8"),
            "application/json; charset=utf-8",
            status=status,
        )

    def _send_error_json(self, msg: str, status: int) -> None:
        self._send_json({"error": msg}, status=status)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        data = json.loads(self.rfile.read(length).decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Request body must be a JSON object.")
        return data

    def _serve_static(self, rel_path: str) -> None:
        clean = "index.html" if rel_path in ("", "/") else rel_path.lstrip("/")
        target = (STATIC_DIR / clean).resolve()
        if not str(target).startswith(str(STATIC_DIR.resolve())) or not target.is_file():
            self._send_error_json("Not found", HTTPStatus.NOT_FOUND)
            return
        ctype, _ = mimetypes.guess_type(str(target))
        self._send_bytes(target.read_bytes(), ctype or "application/octet-stream")

    def do_GET(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if not path.startswith("/api/"):
            self._serve_static(path)
            return

        store = self.server.store

        if path == "/api/alarms":
            self._send_json({"alarms": store.list_alarms()})
            return

        if path == "/api/alarms/ringing":
            self._send_json({"ringing": store.check_due_alarms()})
            return

        if path == "/api/sounds":
            self._send_json({"sounds": store.list_sounds()})
            return

        m = re.fullmatch(r"/api/sounds/([^/]+)", path)
        if m:
            found = store.get_sound_path(m.group(1))
            if not found:
                self._send_error_json("Sound not found", HTTPStatus.NOT_FOUND)
                return
            file_path, content_type = found
            self._send_bytes(file_path.read_bytes(), content_type)
            return

        if path == "/api/world-cities":
            self._send_json({"cities": store.list_world_cities()})
            return

        self._send_error_json("Endpoint not found", HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        store = self.server.store

        try:
            body = self._read_json()
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)
            return

        try:
            if path == "/api/alarms":
                alarm = store.create_alarm(body)
                self._send_json(alarm, status=HTTPStatus.CREATED)
                return

            m = re.fullmatch(r"/api/alarms/(\d+)/snooze", path)
            if m:
                mins = body.get("minutes")
                alarm = store.snooze_alarm(
                    int(m.group(1)), minutes=int(mins) if mins is not None else None
                )
                if not alarm:
                    self._send_error_json("Alarm not found", HTTPStatus.NOT_FOUND)
                    return
                self._send_json(alarm)
                return

            m = re.fullmatch(r"/api/alarms/(\d+)/dismiss", path)
            if m:
                alarm = store.dismiss_alarm(int(m.group(1)))
                if not alarm:
                    self._send_error_json("Alarm not found", HTTPStatus.NOT_FOUND)
                    return
                self._send_json(alarm)
                return

            if path == "/api/sounds":
                filename = str(body.get("filename", "")).strip()
                b64_data = str(body.get("data_base64", "")).strip()
                content_type = str(body.get("content_type", "audio/mpeg")).strip() or "audio/mpeg"
                if not filename or not b64_data:
                    raise ValueError("filename and data_base64 are required.")
                if "," in b64_data and b64_data.startswith("data:"):
                    b64_data = b64_data.split(",", 1)[1]
                raw = base64.b64decode(b64_data)
                saved = store.save_sound(filename, raw, content_type=content_type)
                self._send_json(saved, status=HTTPStatus.CREATED)
                return

            if path == "/api/world-cities":
                city = store.add_world_city(
                    str(body.get("label", "")),
                    str(body.get("timezone", "")),
                )
                self._send_json(city, status=HTTPStatus.CREATED)
                return

        except ValueError as exc:
            self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)
            return

        self._send_error_json("Endpoint not found", HTTPStatus.NOT_FOUND)

    def do_PUT(self) -> None:  # noqa: N802
        self._handle_update()

    def do_PATCH(self) -> None:  # noqa: N802
        self._handle_update()

    def _handle_update(self) -> None:
        path = urlparse(self.path).path
        m = re.fullmatch(r"/api/alarms/(\d+)", path)
        if not m:
            self._send_error_json("Endpoint not found", HTTPStatus.NOT_FOUND)
            return
        try:
            body = self._read_json()
            alarm = self.server.store.update_alarm(int(m.group(1)), body)
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)
            return
        if not alarm:
            self._send_error_json("Alarm not found", HTTPStatus.NOT_FOUND)
            return
        self._send_json(alarm)

    def do_DELETE(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        store = self.server.store

        m = re.fullmatch(r"/api/alarms/(\d+)", path)
        if m:
            if not store.delete_alarm(int(m.group(1))):
                self._send_error_json("Alarm not found", HTTPStatus.NOT_FOUND)
                return
            self._send_json({"deleted": True})
            return

        m = re.fullmatch(r"/api/sounds/(\d+)", path)
        if m:
            if not store.delete_sound(int(m.group(1))):
                self._send_error_json("Sound not found", HTTPStatus.NOT_FOUND)
                return
            self._send_json({"deleted": True})
            return

        m = re.fullmatch(r"/api/world-cities/(\d+)", path)
        if m:
            if not store.delete_world_city(int(m.group(1))):
                self._send_error_json("City not found", HTTPStatus.NOT_FOUND)
                return
            self._send_json({"deleted": True})
            return

        self._send_error_json("Endpoint not found", HTTPStatus.NOT_FOUND)


def create_server(
    host: str = "127.0.0.1",
    port: int = 8002,
    db_path: str | Path = "data/alarms.db",
    start_watcher: bool = True,
    desktop_notify: bool = True,
) -> AlarmHTTPServer:
    store = AlarmStore(db_path=db_path)
    return AlarmHTTPServer(
        (host, port),
        store=store,
        start_watcher=start_watcher,
        desktop_notify=desktop_notify,
    )
