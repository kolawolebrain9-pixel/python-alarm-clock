"""FastAPI REST API, custom sound upload/streaming, and background AlarmWatcher for Takt."""

from __future__ import annotations

import base64
import shutil
import subprocess
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .schemas import (
    AlarmCreate,
    AlarmUpdate,
    SnoozeRequest,
    SoundUploadRequest,
    WorldCityCreate,
)
from .storage import AlarmStore

STATIC_DIR = Path(__file__).parent / "static"


def _send_desktop_notification(title: str, message: str) -> None:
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
    """Background daemon that evaluates due alarms every 2 seconds."""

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


def create_app(
    db_path: str | Path = "data/alarms.db",
    *,
    start_watcher: bool = True,
    desktop_notify: bool = True,
) -> FastAPI:
    store = AlarmStore(db_path=db_path)

    @asynccontextmanager
    async def lifespan(app_inst: FastAPI) -> AsyncIterator[None]:
        watcher: AlarmWatcher | None = None
        if start_watcher:
            watcher = AlarmWatcher(store, desktop_notify=desktop_notify)
            watcher.start()
        app_inst.state.watcher = watcher
        try:
            yield
        finally:
            if watcher:
                watcher.stop()

    app = FastAPI(
        title="Takt — Braun-Inspired Alarm Clock & Timepiece API",
        version="2.0.0",
        lifespan=lifespan,
    )
    app.state.store = store

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/alarms")
    def list_alarms() -> dict[str, Any]:
        return {"alarms": store.list_alarms()}

    @app.get("/api/alarms/ringing")
    def ringing_alarms() -> dict[str, Any]:
        return {"ringing": store.check_due_alarms()}

    @app.post("/api/alarms", status_code=201)
    def create_alarm(payload: AlarmCreate) -> dict[str, Any]:
        try:
            return store.create_alarm(payload.model_dump())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.put("/api/alarms/{alarm_id}")
    @app.patch("/api/alarms/{alarm_id}")
    def update_alarm(alarm_id: int, payload: AlarmUpdate) -> dict[str, Any]:
        patch = payload.model_dump(exclude_unset=True)
        try:
            alarm = store.update_alarm(alarm_id, patch)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not alarm:
            raise HTTPException(status_code=404, detail="Alarm not found")
        return alarm

    @app.delete("/api/alarms/{alarm_id}")
    def delete_alarm(alarm_id: int) -> dict[str, bool]:
        if not store.delete_alarm(alarm_id):
            raise HTTPException(status_code=404, detail="Alarm not found")
        return {"deleted": True}

    @app.post("/api/alarms/{alarm_id}/snooze")
    def snooze_alarm(
        alarm_id: int, payload: SnoozeRequest = Body(default=SnoozeRequest())
    ) -> dict[str, Any]:
        alarm = store.snooze_alarm(alarm_id, minutes=payload.minutes)
        if not alarm:
            raise HTTPException(status_code=404, detail="Alarm not found")
        return alarm

    @app.post("/api/alarms/{alarm_id}/dismiss")
    def dismiss_alarm(alarm_id: int) -> dict[str, Any]:
        alarm = store.dismiss_alarm(alarm_id)
        if not alarm:
            raise HTTPException(status_code=404, detail="Alarm not found")
        return alarm

    @app.get("/api/sounds")
    def list_sounds() -> dict[str, Any]:
        return {"sounds": store.list_sounds()}

    @app.post("/api/sounds", status_code=201)
    def upload_sound(payload: SoundUploadRequest) -> dict[str, Any]:
        b64_data = payload.data_base64.strip()
        if "," in b64_data and b64_data.startswith("data:"):
            b64_data = b64_data.split(",", 1)[1]
        try:
            raw = base64.b64decode(b64_data)
            return store.save_sound(payload.filename, raw, content_type=payload.content_type)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/sounds/{filename}")
    def get_sound(filename: str) -> FileResponse:
        found = store.get_sound_path(filename)
        if not found:
            raise HTTPException(status_code=404, detail="Sound not found")
        file_path, content_type = found
        return FileResponse(path=file_path, media_type=content_type)

    @app.delete("/api/sounds/{sound_id}")
    def delete_sound(sound_id: int) -> dict[str, bool]:
        if not store.delete_sound(sound_id):
            raise HTTPException(status_code=404, detail="Sound not found")
        return {"deleted": True}

    @app.get("/api/world-cities")
    def list_world_cities() -> dict[str, Any]:
        return {"cities": store.list_world_cities()}

    @app.post("/api/world-cities", status_code=201)
    def add_world_city(payload: WorldCityCreate) -> dict[str, Any]:
        try:
            return store.add_world_city(payload.label, payload.timezone)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete("/api/world-cities/{city_id}")
    def delete_world_city(city_id: int) -> dict[str, bool]:
        if not store.delete_world_city(city_id):
            raise HTTPException(status_code=404, detail="City not found")
        return {"deleted": True}

    @app.get("/")
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    app.mount("/", StaticFiles(directory=str(STATIC_DIR)), name="static")
    return app
