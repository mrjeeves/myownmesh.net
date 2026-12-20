import json
from pathlib import Path
import tempfile
import unittest

from sample import (BEAT, DAY, STEP, cached_days, completed_days, daily_history,
                    date_key, snapshot, write_snapshot)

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
    def test_signal_totals_ignore_unknown_fields_and_invalid_counters(self):
        counts = dict(announces=21, offers=4, answers=3, candidates=16, leaves=1, other=0)
        activity = dict(connections=1, rooms=1, events_relayed=45,
                        event_counts=dict(counts, device="private"))
        status = dict(signaling=dict(running=True, activity=activity),
                      turn=dict(running=True), turn_tls=dict(running=True))
        data = snapshot(status, [], NOW)
        self.assertEqual(data["sinceRestart"], counts)
        self.assertNotIn("private", json.dumps(data))
        for bad in (20, -1, True, None):
            activity["event_counts"]["announces"] = bad
            self.assertNotIn("sinceRestart", snapshot(status, [], NOW))

    def test_live_offers_are_a_subset_and_never_leak_fields(self):
        counts = dict(announces=5, offers=4, answers=2, candidates=0, leaves=0, other=1)
        split = dict(first_seen=1, repeats=2, unidentified=1)
        activity = dict(connections=3, rooms=1, events_relayed=12, event_counts=counts,
                        offer_counts=dict(split, sender="private"))
        status = dict(signaling=dict(running=True, activity=activity),
                      turn=dict(running=True), turn_tls=dict(running=True))
        data = snapshot(status, [], NOW)
        self.assertEqual(data["offersSinceRestart"], split)
        self.assertNotIn("private", json.dumps(data))
        for bad in (True, -1, 0, 4, None):
            activity["offer_counts"]["first_seen"] = bad
            data = snapshot(status, [], NOW)
            self.assertNotIn("offersSinceRestart", data)
            self.assertEqual(data["sinceRestart"], counts)

    @staticmethod
    def offer_beat(age, offers, first=None, repeated=0, run="a"):
        row = json.loads(heartbeat(age, offers + 12, run))
        row["MESSAGE"] += (f" announces=10 offers={offers} answers=2 candidates=0 leaves=0 other_events=0")
        if first is not None:
            row["MESSAGE"] += (f" offers_first_seen={first} offers_repeated={repeated}"
                               " offers_unidentified=1")
        return json.dumps(row)

    def test_offer_deltas_require_matching_runs_and_complete_values(self):
        latest = self.offer_beat(0, 10, 5, 4)
        row = collect(self.offer_beat(STEP, 6, 3, 2), latest)["samples"][-1]
        self.assertEqual(row["offerCounts"], dict(first_seen=2, repeats=2, unidentified=0))
        self.assertEqual(row["events"], 4)
        zero = collect(self.offer_beat(STEP, 10, 5, 4), latest)["samples"][-1]
        self.assertEqual(sum(zero["offerCounts"].values()), 0)
        for old in (self.offer_beat(STEP, 6), self.offer_beat(STEP, 6, 3, 2, "old"),
                    self.offer_beat(STEP, 6, 2, 2), self.offer_beat(STEP, 8, 6, 1)):
            self.assertNotIn("offerCounts", collect(old, latest)["samples"][-1])

    def test_partial_offer_day_preserves_legacy_totals_and_validates_cache(self):
        data = collect(self.offer_beat(2 * BEAT, 3), self.offer_beat(BEAT, 6, 3, 2),
                       self.offer_beat(0, 10, 5, 4))
        row = data["today"]
        row.pop("day")
        self.assertEqual(row["counts"]["offers"], 7)
        self.assertEqual(row["classifiedIntervals"], 2)
        self.assertEqual(row["offerIntervals"], 1)
        self.assertEqual(sum(row["offerCounts"].values()), 4)
        with tempfile.TemporaryDirectory() as d:
            directory = Path(d)
            day = completed_days(NOW)[-1]
            path = directory / (date_key(day) + ".json")
            write_snapshot(path, row)
            self.assertEqual(cached_days(directory, NOW)[day], row)
            for bad in [dict(row, offerIntervals=2), dict(row, offerIntervals=3),
                        dict(row, offerCounts=dict(row["offerCounts"], private=0)),
                        dict(row, offerCounts=dict(row["offerCounts"], repeats=20)),
                        dict(row, counts=None, classifiedIntervals=None)]:
                write_snapshot(path, bad)
                self.assertFalse(cached_days(directory, NOW))

    def test_breakdown_tracks_only_classified_intervals(self):
        def typed(age, total, motion, run="a"):
            row = json.loads(heartbeat(age, total, run))
            row["MESSAGE"] += (f" announces={motion} offers={total-motion} answers=0"
                               " candidates=0 leaves=0 other_events=0")
            return json.dumps(row)
        data = collect(typed(STEP, 100, 60), typed(0, 180, 120))
        self.assertEqual(data["samples"][-1]["counts"]["announces"], 60)
        self.assertEqual(data["samples"][-1]["counts"]["offers"], 20)
        for older in [heartbeat(STEP, 100), typed(STEP, 100, 60, "old"), typed(STEP, 100, 15)]:
            row = collect(older, typed(0, 180, 120))["samples"][-1]
            self.assertNotIn("counts", row)
        partial = collect(heartbeat(BEAT * 2, 30), typed(BEAT, 50, 40), typed(0, 120, 100))["today"]
        self.assertEqual(partial["events"], 90)
        self.assertEqual(partial["classifiedIntervals"], 1)
        self.assertEqual(sum(partial["counts"].values()), 70)
        with tempfile.TemporaryDirectory() as d:
            directory = Path(d)
            day = completed_days(NOW)[-1]
            path = directory / (date_key(day) + ".json")
            partial.pop("day")
            write_snapshot(path, partial)
            self.assertEqual(cached_days(directory, NOW)[day], partial)
            partial["counts"]["private"] = 0
            write_snapshot(path, partial)
            self.assertFalse(cached_days(directory, NOW))

    def test_public_allowlist_and_intervals(self):
        data = collect(heartbeat(DAY + STEP, 5), heartbeat(DAY, 25),
                       heartbeat(STEP + 300, 29), heartbeat(STEP, 35), heartbeat(0, 90))
        self.assertEqual(set(data), {"checkedAt", "services", "samples", "daily", "today"})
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

    def test_utc_rollover_and_complete_day(self):
        today = NOW // DAY * DAY
        start = today - DAY
        points = [(start + i * BEAT, "a", i % 2 + 10, 7, 100 + i * 3)
                  for i in range(-1, 289)]
        daily, current = daily_history(points, today, {}, None)
        self.assertEqual(len(daily), 30)
        self.assertEqual(daily[0]["day"], date_key(today - 30 * DAY))
        self.assertEqual(daily[-1], dict(day=date_key(start), connections=10.5, rooms=7,
                                         events=864, readings=288, intervals=288))
        self.assertEqual(current["day"], date_key(today))
        self.assertEqual(current["events"], 3)
        self.assertEqual(current["readings"], 1)
        self.assertIsNone(daily[-2]["events"])
        self.assertEqual(daily[-2]["readings"], 1)
        self.assertIsNone(daily[-3]["connections"])

    def test_gaps_restarts_duplicates_and_real_zero(self):
        start = completed_days(NOW).stop - DAY
        points = [(start + i * BEAT + offset, run, 8, 0, total) for i, offset, run, total in [
            (0, 0, "a", 1), (0, 5, "a", 2), (1, 0, "a", 5), (3, 0, "a", 40),
            (4, 0, "b", 60), (5, 0, "b", 60), (6, 0, "b", 0),
        ]]
        daily, _ = daily_history(points, NOW, {}, None)
        self.assertEqual(daily[-1], dict(day=date_key(start), connections=8.0, rooms=0.0,
                                         events=3, readings=6, intervals=2))
        points = points[4:6]
        self.assertEqual(daily_history(points, NOW, {}, None)[0][-1]["events"], 0)

    def test_archive_rotation_and_cache_sanitization(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            start = completed_days(NOW).stop - DAY
            points = [(start, "private", 2, 1, 5)]
            daily, _ = daily_history(points, NOW, {}, path)
            self.assertEqual(len(list(path.iterdir())), 30)
            old = path / (daily[0]["day"] + ".json")
            other = path / "unrelated.json"
            other.write_text("unrelated")
            corrupt = path / (daily[4]["day"] + ".json")
            corrupt.write_text('{"private": "discard"}')
            cache = cached_days(path, NOW + DAY)
            self.assertEqual(len(cache), 28)
            updated, _ = daily_history([], NOW + DAY, cache, path)
            self.assertEqual(updated[-2], daily[-1])
            self.assertNotIn("private", json.dumps(updated))
            self.assertFalse(old.exists())
            self.assertEqual(other.read_text(), "unrelated")
            self.assertEqual(len(list(path.iterdir())), 31)
            self.assertEqual(len(cached_days(path, NOW + DAY)), 30)

    def test_failed_write_keeps_previous_snapshot(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "status.json"
            write_snapshot(out, collect())
            with self.assertRaises(ValueError):
                write_snapshot(out, {"bad": float("nan")})
            self.assertEqual(list(out.parent.iterdir()), [out])
            self.assertEqual(json.loads(out.read_text()), collect())
