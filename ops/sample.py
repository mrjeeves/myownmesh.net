#!/usr/bin/env python3
"""Write a public, aggregate-only status snapshot for the hosted MyOwnMesh venue."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

STEP = 30 * 60
DAY = 48 * STEP
DAYS = 30
BEAT = 5 * 60
# The signaling daemon logs its own summary every five minutes.
FRESH = 6 * 60
ANSI = re.compile(r"\x1b\[[0-9;]*m")
HEARTBEAT = re.compile(
    r"signaling: relay activity connections=(\d+) rooms=(\d+) events_relayed=(\d+)\b"
)
KINDS = ("announces", "offers", "answers", "candidates", "leaves", "other")
COUNTERS = re.compile(r"\b(announces|offers|answers|candidates|leaves|other_events)=(\d+)\b")
OFFER_KINDS = ("first_seen", "repeats", "unidentified")
OFFERS = re.compile(r"\boffers_(first_seen|repeated|unidentified)=(\d+)\b")


def checked_counts(counts, total, kinds=KINDS):
    # Keep unclassified history distinct from a measured zero. Never pass
    # arbitrary control fields or journal keys through to the public file.
    if not isinstance(counts, dict) or type(total) is not int or not 0 <= total < 2**53:
        return None
    if not all(type(counts.get(k)) is int and counts[k] >= 0 for k in kinds):
        return None
    if sum(counts[k] for k in kinds) != total:
        return None
    return {k: counts[k] for k in kinds}


def readings(lines):
    for line in lines:
        row = json.loads(line)
        message = ANSI.sub("", row.get("MESSAGE", ""))
        match = HEARTBEAT.search(message)
        if match:
            stamp = int(row["__REALTIME_TIMESTAMP"]) // 1_000_000
            fields = {k.removesuffix("_events"): int(v) for k, v in COUNTERS.findall(message)}
            connections, rooms, total = map(int, match.groups())
            counts = checked_counts(fields, total)
            offers = {"repeats" if k == "repeated" else k: int(v)
                      for k, v in OFFERS.findall(message)}
            yield (stamp, row.get("_SYSTEMD_INVOCATION_ID"), connections, rooms, total,
                   counts, counts and checked_counts(offers, counts["offers"], OFFER_KINDS))


def delta(point, previous, step):
    # Even a larger counter can belong to a new daemon. Never bridge resets.
    if (previous and point[1] and point[1] == previous[1] and point[4] >= previous[4]
            and abs(point[0] - previous[0] - step) <= 60):
        return point[4] - previous[4]
    return None


def count_delta(point, previous, events, index=5, kinds=KINDS):
    if (events is None or len(point) <= index or len(previous) <= index
            or not point[index] or not previous[index]):
        return None
    return checked_counts({k: point[index][k] - previous[index][k] for k in kinds}, events, kinds)


def history(points, end):
    """Keep only the last heartbeat at or just before each half-hour boundary."""
    slots = {}
    for point in points:
        stamp = point[0]
        slot = end - (end - stamp) // STEP * STEP
        if end - DAY - STEP <= slot <= end and slot - stamp <= FRESH:
            slots[slot] = point

    samples = []
    for slot in range(end - DAY, end + 1, STEP):
        point = slots.get(slot)
        if point is None:
            samples.append(None)
            continue
        previous = slots.get(slot - STEP)
        events = delta(point, previous, STEP)
        sample = dict(connections=point[2], rooms=point[3], events=events)
        counts = count_delta(point, previous, events)
        if counts:
            sample["counts"] = counts
            offers = count_delta(point, previous, counts["offers"], 6, OFFER_KINDS)
            if offers:
                sample["offerCounts"] = offers
        samples.append(sample)
    return samples


def date_key(midnight):
    return time.strftime("%Y-%m-%d", time.gmtime(midnight))


def completed_days(now):
    midnight = now // DAY * DAY
    return range(midnight - DAYS * DAY, midnight, DAY)


def summarize(slots, start):
    # Each reading represents one five-minute slot. Charge the observed change
    # to the slot in which its ending heartbeat arrived, including at midnight.
    points = [slots[t] for t in range(start, start + DAY, BEAT) if t in slots]
    changes = []
    classified = []
    offer_rows = []
    for point in points:
        prior = slots.get(point[0] // BEAT * BEAT - BEAT)
        value = delta(point, prior, BEAT)
        if value is not None:
            changes.append(value)
            counts = count_delta(point, prior, value)
            if counts:
                classified.append(counts)
                offers = count_delta(point, prior, counts["offers"], 6, OFFER_KINDS)
                if offers:
                    offer_rows.append(offers)
    row = dict(
        connections=round(sum(p[2] for p in points) / len(points), 1) if points else None,
        rooms=round(sum(p[3] for p in points) / len(points), 1) if points else None,
        events=sum(changes) if changes else None,
        readings=len(points), intervals=len(changes),
    )
    if classified:
        row["counts"] = {k: sum(c[k] for c in classified) for k in KINDS}
        row["classifiedIntervals"] = len(classified)
    if offer_rows:
        row["offerCounts"] = {k: sum(c[k] for c in offer_rows) for k in OFFER_KINDS}
        row["offerIntervals"] = len(offer_rows)
    return row


# Detail can start mid-day. A full set must reconcile exactly
# with its parent. A shorter set can only account for a subset.
def valid_subset(values, kinds, covered, available, parent):
    if type(covered) is not int or not 0 < covered <= available:
        return False
    if not isinstance(values, dict) or set(values) != set(kinds):
        return False
    if not all(type(v) is int for v in values.values()):
        return False
    total = sum(values.values())
    return (checked_counts(values, total, kinds) is not None and total <= parent
            and (covered < available or total == parent))


def cached_days(directory, now):
    """Read only validated counters. Unreadable dates are rebuilt from the journal."""
    cached = {}
    if directory is None:
        return cached
    for start in completed_days(now):
        path = directory / (date_key(start) + ".json")
        try:
            row = json.loads(path.read_text())
            if not isinstance(row, dict):
                continue
            counts = row.pop("counts", None)
            intervals = row.pop("classifiedIntervals", None)
            offers = row.pop("offerCounts", None)
            coverage = row.pop("offerIntervals", None)
            if set(row) != {"connections", "rooms", "events", "readings", "intervals"}:
                continue
            if not all(type(row[k]) is int for k in ("readings", "intervals")):
                continue
            if not 0 <= row["intervals"] <= row["readings"] <= DAY // BEAT:
                continue
            if any((v is not None and (type(v) not in (int, float) or not 0 <= v < 2**53))
                   for v in row.values()):
                continue
            if (row["events"] is None) != (row["intervals"] == 0):
                continue
            if row["events"] is not None and type(row["events"]) is not int:
                continue
            if any((row[k] is None) != (row["readings"] == 0) for k in ("connections", "rooms")):
                continue
            if counts is not None or intervals is not None:
                if not valid_subset(counts, KINDS, intervals, row["intervals"], row["events"]):
                    continue
                row.update(counts=counts, classifiedIntervals=intervals)
            if offers is not None or coverage is not None:
                if not counts or not valid_subset(offers, OFFER_KINDS, coverage, intervals, counts["offers"]):
                    continue
                row.update(offerCounts=offers, offerIntervals=coverage)
            cached[start] = row
        except (OSError, ValueError):
            continue
    return cached


def daily_history(points, now, cached, directory):
    days = completed_days(now)
    slots = {p[0] // BEAT * BEAT: p for p in points if p[0] <= now}
    daily = []
    for start in days:
        if start in cached:
            row = cached[start]
        else:
            row = summarize(slots, start)
            if directory is not None:
                write_snapshot(directory / (date_key(start) + ".json"), row)
        daily.append(dict(day=date_key(start), **row))
    if directory is not None:
        for path in directory.glob("????-??-??.json"):
            if re.fullmatch(r"\d{4}-\d\d-\d\d", path.stem) and path.stem < date_key(days.start):
                path.unlink()
    return daily, dict(day=date_key(days.stop), **summarize(slots, days.stop))


def snapshot(status, lines, now, cached=None, directory=None):
    services = {name: status[name]["running"] is True for name in ("signaling", "turn", "turn_tls")}
    points = list(readings(lines))
    samples = history(points, now)
    daily, today = daily_history(points, now, cached or {}, directory)
    # Live gauges are available even at first boot before a journal entry exists.
    activity = status["signaling"].get("activity")
    result = dict(checkedAt=now, services=services, samples=samples, daily=daily, today=today)
    if services["signaling"] and activity is not None:
        latest = samples[-1]
        samples[-1] = dict(latest or {},
            connections=int(activity["connections"]),
            rooms=int(activity["rooms"]),
            events=latest["events"] if latest else None,
        )
        counts = checked_counts(activity.get("event_counts"), activity.get("events_relayed"))
        if counts:
            result["sinceRestart"] = counts
            offers = checked_counts(activity.get("offer_counts"), counts["offers"], OFFER_KINDS)
            if offers:
                result["offersSinceRestart"] = offers
    else:
        samples[-1] = None
    return result


def collect(directory=None):
    now = int(time.time())
    if directory is not None:
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    cached = cached_days(directory, now)
    # A cold start (or a missed timer) backfills missing days. A warm run
    # only needs the same short journal window as the 24-hour chart.
    since = min([now - DAY - 3 * STEP] +
                [day - 2 * BEAT for day in completed_days(now) if day not in cached])
    status = subprocess.check_output(
        ["myownmesh", "ctl", "services", "status"], text=True, timeout=10
    )
    # Read only the daemon's aggregate heartbeats. Never serialize the input
    # records, the raw control response, or journal metadata to the web root.
    journal = subprocess.run([
        "journalctl", "--user", "-u", "myownmesh.service", "-q", "--no-pager",
        "--since", f"@{since}", "--grep=signaling: relay activity",
        "--output=json", "--output-fields=MESSAGE,_SYSTEMD_INVOCATION_ID",
    ], capture_output=True, text=True, timeout=120)
    if journal.returncode != 0 and (journal.returncode != 1 or journal.stderr):
        journal.check_returncode()
    return snapshot(json.loads(status)["status"], journal.stdout.splitlines(), now, cached, directory)


def write_snapshot(path, payload):
    # Replace in place only after a successful read. Old snapshots age out in the UI.
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as f:
            tmp = Path(f.name)
            json.dump(payload, f, separators=(",", ":"), allow_nan=False)
        tmp.chmod(0o644)
        os.replace(tmp, path)
    finally:
        if tmp:
            tmp.unlink(missing_ok=True)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: sample.py OUTPUT.json (or - for stdout)")
    archive = Path.home() / '.local/state/myownmesh-status/daily'
    data = collect(None if sys.argv[1] == '-' else archive)
    if sys.argv[1] == "-":
        print(json.dumps(data))
    else:
        write_snapshot(Path(sys.argv[1]), data)
