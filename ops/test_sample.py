import json
from pathlib import Path
import tempfile
import unittest

from sample import DAY, STEP, snapshot, write_snapshot

NOW = 1800000000


def heartbeat(age, events, run="a"):
    return json.dumps({
        "__REALTIME_TIMESTAMP": str((NOW - age) * 1_000_000),
        "_SYSTEMD_INVOCATION_ID": run,
        "_HOSTNAME": "private",
        "MESSAGE": f"signaling: relay activity \x1b[32mconnections\x1b[0m=8 rooms=4 "
                   f"events_relayed={events} events_throttled=42",
    })


def collect(*lines, running=True):
    return snapshot({
        "signaling": {"running": running, "listen": "private",
                      "activity": {"connections": 12, "rooms": 7, "ip": "private"}},
        "turn": {"running": True}, "turn_tls": {"running": False},
        "private": "private",
    }, lines, NOW)


class SnapshotTests(unittest.TestCase):
    def test_public_allowlist_and_intervals(self):
        data = collect(heartbeat(DAY + STEP, 5), heartbeat(DAY, 25),
                       heartbeat(STEP + 300, 29), heartbeat(STEP, 35), heartbeat(0, 90))
        self.assertEqual(set(data), {"checkedAt", "services", "samples"})
        self.assertEqual(data["services"], {"signaling": True, "turn": True, "turn_tls": False})
        self.assertNotIn("private", json.dumps(data))
        self.assertEqual(len(data["samples"]), 49)
        self.assertEqual(data["samples"][0], dict(connections=8, rooms=4, events=20))
        self.assertIsNone(data["samples"][1])
        self.assertEqual(data["samples"][-1], dict(connections=12, rooms=7, events=55))

    def test_missing_or_reset_counter_is_unknown(self):
        for past in (heartbeat(STEP, 10, "old"), heartbeat(STEP, 200),
                     heartbeat(STEP + 300, 1), heartbeat(STEP * 2, 30)):
            self.assertIsNone(collect(past, heartbeat(0, 100))["samples"][-1]["events"])
        self.assertEqual(collect(heartbeat(STEP, 31), heartbeat(0, 31))["samples"][-1]["events"], 0)

    def test_missing_history_and_stopped_service(self):
        self.assertEqual(collect()["samples"][-1], dict(connections=12, rooms=7, events=None))
        self.assertIsNone(collect(heartbeat(0, 53), running=False)["samples"][-1])

    def test_failed_write_keeps_previous_snapshot(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "status.json"
            write_snapshot(out, collect())
            with self.assertRaises(ValueError):
                write_snapshot(out, {"bad": float("nan")})
            self.assertEqual(list(out.parent.iterdir()), [out])
            self.assertEqual(json.loads(out.read_text()), collect())
