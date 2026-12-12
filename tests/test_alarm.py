"""Unit and HTTP API tests for python-alarm-clock."""

from __future__ import annotations

import base64
import json
import tempfile
import threading
import unittest
from datetime import datetime
from pathlib import Path
from urllib.request import Request, urlopen

from alarm_app.server import create_server
from alarm_app.storage import AlarmStore, compute_next_trigger


class TestAlarmStore(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.store = AlarmStore(Path(self.tmp.name) / "alarms.db")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_next_trigger_calculation(self) -> None:
        # Saturday 2026-12-12 08:00
        now = datetime(2026, 12, 12, 8, 0)
        # One-time earlier today -> tomorrow
        nxt = compute_next_trigger("07:30", [], now=now)
        self.assertEqual(nxt, datetime(2026, 12, 13, 7, 30))

        # Recurring Monday -> 2026-12-14
        nxt_mon = compute_next_trigger("09:00", ["mon"], now=now)
        self.assertEqual(nxt_mon, datetime(2026, 12, 14, 9, 0))

    def test_trigger_snooze_and_dismiss_lifecycle(self) -> None:
        now = datetime(2026, 12, 12, 7, 0)
        one_time = self.store.create_alarm(
            {"label": "Morning Coffee", "time_hm": "07:00", "snooze_minutes": 10}
        )
        recurring = self.store.create_alarm(
            {
                "label": "Daily Walk",
                "time_hm": "07:00",
                "days": ["sat", "sun"],
                "tone": "gentle_chime",
            }
        )

        ringing = self.store.check_due_alarms(now=now)
        self.assertEqual(len(ringing), 2)

        # Snooze one-time alarm by 10m
        snoozed = self.store.snooze_alarm(one_time["id"], now=now)
        self.assertIsNotNone(snoozed)
        self.assertFalse(snoozed["ringing"])
        self.assertEqual(snoozed["snoozed_until"], "2026-12-12T07:10")

        # At 07:10 snoozed alarm rings again
        ringing_later = self.store.check_due_alarms(now=datetime(2026, 12, 12, 7, 10))
        ring_ids = {a["id"] for a in ringing_later}
        self.assertIn(one_time["id"], ring_ids)

        # Dismiss one-time -> auto-disabled; dismiss recurring -> stays enabled
        d1 = self.store.dismiss_alarm(one_time["id"])
        d2 = self.store.dismiss_alarm(recurring["id"])
        self.assertFalse(d1["enabled"])
        self.assertTrue(d2["enabled"])


class TestAlarmHTTPAPI(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.server = create_server(
            "127.0.0.1",
            0,
            db_path=Path(self.tmp.name) / "api.db",
            start_watcher=False,
        )
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.tmp.cleanup()

    def _req(self, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = Request(
            f"{self.base}{path}",
            data=data,
            method=method,
            headers={"Content-Type": "application/json"} if data else {},
        )
        with urlopen(req) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))

    def test_alarms_sounds_and_world_cities_api(self) -> None:
        with urlopen(f"{self.base}/") as resp:
            self.assertEqual(resp.status, 200)
            self.assertIn("ChronoPulse", resp.read().decode("utf-8"))

        # Upload custom sound
        fake_wav = b"RIFF0000WAVEfmt "
        status, sound = self._req(
            "POST",
            "/api/sounds",
            {
                "filename": "wake_up.wav",
                "content_type": "audio/wav",
                "data_base64": base64.b64encode(fake_wav).decode("ascii"),
            },
        )
        self.assertEqual(status, 201)
        with urlopen(f"{self.base}{sound['url']}") as resp:
            self.assertEqual(resp.read(), fake_wav)

        # Create alarm using uploaded sound
        status, alarm = self._req(
            "POST",
            "/api/alarms",
            {
                "label": "Gym",
                "time_hm": "06:30",
                "days": ["mon", "wed", "fri"],
                "tone": f"custom:{sound['filename']}",
            },
        )
        self.assertEqual(status, 201)
        self.assertEqual(alarm["days"], ["mon", "wed", "fri"])

        # Add world clock city
        status, city = self._req(
            "POST", "/api/world-cities", {"label": "Paris", "timezone": "Europe/Paris"}
        )
        self.assertEqual(status, 201)
        self.assertEqual(city["label"], "Paris")


if __name__ == "__main__":
    unittest.main()
