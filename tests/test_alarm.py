"""Pytest unit and FastAPI integration tests for Takt (python-alarm-clock)."""

from __future__ import annotations

import base64
import sqlite3
from datetime import datetime
from pathlib import Path

from fastapi.testclient import TestClient

from alarm_app.api import create_app
from alarm_app.storage import AlarmStore, compute_next_trigger


def test_next_trigger_and_lifecycle(tmp_path: Path) -> None:
    store = AlarmStore(tmp_path / "alarms.db")
    now = datetime(2026, 12, 12, 8, 0)  # Saturday

    assert compute_next_trigger("07:30", [], now=now) == datetime(2026, 12, 13, 7, 30)
    assert compute_next_trigger("09:00", ["mon"], now=now) == datetime(2026, 12, 14, 9, 0)

    ring_now = datetime(2026, 12, 12, 7, 0)
    one_time = store.create_alarm({"label": "Coffee", "time_hm": "07:00", "snooze_minutes": 10, "fade_in": True})
    recurring = store.create_alarm({"label": "Walk", "time_hm": "07:00", "days": ["sat", "sun"], "tone": "soft_dawn"})

    ringing = store.check_due_alarms(now=ring_now)
    assert len(ringing) == 2

    snoozed = store.snooze_alarm(one_time["id"], now=ring_now)
    assert snoozed is not None
    assert snoozed["ringing"] is False
    assert snoozed["snoozed_until"] == "2026-12-12T07:10"

    later = store.check_due_alarms(now=datetime(2026, 12, 12, 7, 10))
    assert one_time["id"] in {a["id"] for a in later}

    d1 = store.dismiss_alarm(one_time["id"])
    d2 = store.dismiss_alarm(recurring["id"])
    assert d1["enabled"] is False
    assert d2["enabled"] is True


def test_legacy_fade_in_migration(tmp_path: Path) -> None:
    db_file = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(db_file))
    conn.executescript(
        """
        CREATE TABLE alarms (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            label TEXT NOT NULL DEFAULT 'Alarm',
            time_hm TEXT NOT NULL,
            days_json TEXT NOT NULL DEFAULT '[]',
            tone TEXT NOT NULL DEFAULT 'classic_bell',
            snooze_minutes INTEGER NOT NULL DEFAULT 5,
            enabled INTEGER NOT NULL DEFAULT 1,
            ringing INTEGER NOT NULL DEFAULT 0,
            snoozed_until TEXT,
            last_triggered_key TEXT,
            created_at TEXT NOT NULL
        );
        INSERT INTO alarms (label, time_hm, created_at) VALUES ('Old Alarm', '06:30', '2026-12-01T00:00:00');
        """
    )
    conn.close()

    store = AlarmStore(db_file)
    alarms = store.list_alarms()
    assert len(alarms) == 1
    assert alarms[0]["fade_in"] is True


def test_fastapi_endpoints(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "api.db", start_watcher=False, desktop_notify=False)
    client = TestClient(app)

    assert client.get("/").status_code == 200
    assert "TAKT" in client.get("/").text
    assert client.get("/openapi.json").status_code == 200

    # Upload custom WAV
    fake_wav = b"RIFF0000WAVEfmt "
    s_res = client.post(
        "/api/sounds",
        json={
            "filename": "chime.wav",
            "content_type": "audio/wav",
            "data_base64": base64.b64encode(fake_wav).decode("ascii"),
        },
    )
    assert s_res.status_code == 201
    sound = s_res.json()
    assert client.get(sound["url"]).content == fake_wav

    # Create & toggle alarm
    a_res = client.post(
        "/api/alarms",
        json={
            "label": "Morning Run",
            "time_hm": "06:45",
            "days": ["mon", "wed", "fri"],
            "tone": f"custom:{sound['filename']}",
            "fade_in": True,
        },
    )
    assert a_res.status_code == 201
    aid = a_res.json()["id"]
    assert a_res.json()["fade_in"] is True

    upd = client.patch(f"/api/alarms/{aid}", json={"enabled": False})
    assert upd.status_code == 200
    assert upd.json()["enabled"] is False

    # World clock city
    c_res = client.post("/api/world-cities", json={"label": "Paris", "timezone": "Europe/Paris"})
    assert c_res.status_code == 201
    assert c_res.json()["label"] == "Paris"
