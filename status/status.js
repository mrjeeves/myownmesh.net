const endpoint = "https://myownmesh.com/status.json";
const interval = 30 * 60 * 1000;
const definitions = {
  connections: "Open signaling connections to myownmesh.com. A device can open several connections or use one for multiple rooms.",
  rooms: "Rooms with at least one device present on the public signaling relay.",
  events: "Signaling events accepted in each 30-minute interval. Direct traffic between devices stays outside this count.",
  announces: "Presence messages in each 30-minute interval. A device can announce itself many times.",
  offers: "Offers include repeat sends. Compare them with answers in the same half hour.",
  answers: "Replies to offers in each 30-minute interval. An answer does not guarantee a connection."
};
const byId = id => document.getElementById(id);
const buttons = [...document.querySelectorAll("[data-key]")];
const cursor = byId("cursor");
const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const number = new Intl.NumberFormat();
const compact = new Intl.NumberFormat(undefined, { notation: "compact" });
const services = ["signaling", "turn", "turn_tls"];
const formatted = value => value == null ? "—" : number.format(value);
const valid = n => Number.isSafeInteger(n) && n >= 0;
let data, timer, loading = false;
let key = "connections";

const dailyLabels = { connections: "Avg. connections", rooms: "Avg. rooms", events: "Total signals",
  announces: "Total presence", offers: "Total offers", answers: "Total answers" };
const dailyDefinitions = {
  connections: "Average open signaling connections each day, sampled every five minutes.",
  rooms: "Average number of rooms with at least one device present, sampled every five minutes.",
  events: "Signaling events counted each day. Totals exclude intervals that span a restart or a gap.",
  announces: "Daily presence messages during intervals with signal counts.",
  offers: "Offers include repeat sends. The repeat line only covers days with matching signal and offer detail.",
  answers: "Daily replies to offers during intervals with signal counts."
};
const calendar = new Intl.DateTimeFormat(undefined, {month: "short", day: "numeric", timeZone: "UTC"});
const average = new Intl.NumberFormat(undefined, {minimumFractionDigits: 1, maximumFractionDigits: 1});
const count = new Intl.NumberFormat(undefined, {notation: "compact", maximumFractionDigits: 1});
const hourLabels = Object.fromEntries(buttons.map(b => [b.dataset.key, b.querySelector("span").textContent]));
let daily = location.hash === "#30-days";

// Keep the 24-hour dashboard usable with an older or incomplete feed.
function hasDays(snapshot) {
  if (!Array.isArray(snapshot.daily) || snapshot.daily.length !== 30) return false;
  return [...snapshot.daily, snapshot.today].every((row, index) => {
    const day = new Date((snapshot.checkedAt - (30-index)*86400)*1000).toISOString().slice(0,10);
    return row?.day === day && valid(row.readings) && row.readings <= 288 &&
      valid(row.intervals) && row.intervals <= row.readings &&
      [row.connections, row.rooms].every(n => row.readings ? Number.isFinite(n) && n >= 0 : n === null) &&
      (row.intervals ? valid(row.events) : row.events === null);
  });
}

function dateLabel(row) { return calendar.format(new Date(row.day + "T00:00:00Z")); }
function partial(row, metric) {
  return row.readings > 0 && (row.readings < 288 || row.intervals < 288 ||
    (Object.hasOwn(signalTypes, metric) && row.classifiedIntervals !== 288));
}
const isGauge = metric => metric === "connections" || metric === "rooms";
function display(value, metric) {
  if (daily && isGauge(metric) && value != null) return average.format(value);
  return formatted(value);
}

function aggregate(metric) {
  const nums = values(metric).filter(Number.isFinite);
  if (!nums.length) return null;
  const total = nums.reduce((a,b) => a + b, 0);
  return isGauge(metric) ? total / nums.length : total;
}

function tableRow(parent, label, row, note) {
  const tr = parent.insertRow();
  const name = document.createElement("th");
  name.scope = "row";
  name.textContent = label;
  if (note) {
    const flag = document.createElement("small");
    flag.textContent = note;
    name.append(flag);
  }
  tr.append(name);
  for (const metric of ["connections", "rooms", "events"]) {
    tr.insertCell().textContent = display(row[metric], metric);
  }
}

function breakdown() {
  const body = byId("daily-rows"), summary = byId("daily-summary");
  body.replaceChildren();
  summary.replaceChildren();
  tableRow(body, "Today", data.today, "So far");
  for (const row of [...data.daily].reverse()) {
    const note = !row.readings ? "No data" : partial(row) ? "Partial" : "";
    tableRow(body, dateLabel(row), row, note);
  }
  tableRow(summary, "30 days", Object.fromEntries(Object.keys(dailyLabels).map(k => [k, aggregate(k)])));
}

const signalTypes = {
  announces: "Presence", offers: "Offers", answers: "Answers",
  candidates: "ICE candidates", leaves: "Departures", other: "Other"
};
const percent = new Intl.NumberFormat(undefined, {style: "percent", maximumFractionDigits: 1});

const offerTypes = { first_seen: "First seen", repeats: "Repeated", unidentified: "Unclassified" };
const ratio = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const sum = counts => counts && Object.values(counts).reduce((a, b) => a + b, 0);

function counters(source, types) {
  const keys = Object.keys(types);
  if (!keys.every(k => valid(source?.[k]))) return null;
  return Object.fromEntries(keys.map(k => [k, source[k]]));
}

// Detail can start partway through a day. Only compare counts from the same intervals.
function covered(row, offers = false) {
  if (!valid(row?.events)) return null;
  const counts = offers ? counters(row.offerCounts, offerTypes) : counters(row.counts, signalTypes);
  const total = offers ? covered(row)?.offers : row.events;
  const periods = daily ? (offers ? row.offerIntervals : row.classifiedIntervals) : 1;
  const available = daily ? (offers ? row.classifiedIntervals : row.intervals) : 1;
  if (!counts || !valid(total) || !valid(periods) || !periods || periods > available) return null;
  return (periods === available ? sum(counts) === total : sum(counts) <= total) ? counts : null;
}

function periodTotals(offers = false) {
  const rows = daily ? data.daily : data.samples.slice(1);
  let counts = null, minutes = 0;
  for (const row of rows) {
    const part = covered(row, offers);
    if (!part) continue;
    minutes += daily ? (offers ? row.offerIntervals : row.classifiedIntervals) * 5 : 30;
    if (!counts) counts = part;
    else for (const k of Object.keys(part)) counts[k] += part[k];
  }
  return {counts, minutes};
}

function share(value, total) {
  if (!total) return "—";
  return value && value / total < .001 ? "<0.1%" : percent.format(value / total);
}

function countRows(body, types, current, period) {
  body.replaceChildren();
  const total = sum(current);
  for (const [k, label] of Object.entries(types)) {
    const tr = body.insertRow();
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = label;
    tr.append(name);
    tr.insertCell().textContent = formatted(current?.[k]);
    const cell = tr.insertCell();
    cell.textContent = share(current?.[k], total);
    cell.style.setProperty("--share", (total ? current[k] / total * 100 : 0) + "%");
    tr.insertCell().textContent = formatted(period?.[k]);
  }
}

function signalBreakdown() {
  const current = counters(data.sinceRestart, signalTypes);
  const split = counters(data.offersSinceRestart, offerTypes);
  const offers = split && sum(split) === current?.offers ? split : null;
  const signals = periodTotals(), detail = periodTotals(true);
  byId("signals").hidden = !current && !signals.counts;
  if (byId("signals").hidden) return;
  const title = daily ? "30 days" : "24 hours";
  byId("signals-total").textContent = current ? formatted(sum(current)) + " since relay restart" : "Relay counters unavailable";
  byId("signals-period").textContent = title;
  byId("offer-period").textContent = title;
  countRows(byId("signals-rows"), signalTypes, current, signals.counts);
  countRows(byId("offer-rows"), offerTypes, offers, detail.counts);

  function compare(id, now, period) {
    const comparison = document.createElement("small");
    comparison.textContent = title + " · " + period;
    byId(id).replaceChildren(now, comparison);
  }
  const presence = c => share(c?.announces, sum(c));
  const perAnswer = c => {
    if (!c?.answers) return "—";
    return c.offers && c.offers / c.answers < .01 ? "<0.01" : ratio.format(c.offers / c.answers);
  };
  const repeats = c => share(c?.repeats, sum(c));
  compare("presence-share", presence(current), presence(signals.counts));
  compare("offer-ratio", perAnswer(current), perAnswer(signals.counts));
  compare("repeat-share", repeats(offers), repeats(detail.counts));
  const duration = m => [Math.floor(m / 1440) + "d", Math.floor(m / 60) % 24 + "h", m % 60 + "m"]
    .filter(part => !part.startsWith("0")).join(" ") || "no readings";
  byId("signals-note").textContent = "Of the selected " + title + ", we have " +
    duration(signals.minutes) + " for signal types and " + duration(detail.minutes) +
    " for offer detail. A dash means there’s no reading or the ratio is undefined.";
}

function render() {
  const available = hasDays(data);
  byId("days").disabled = !available;
  daily = available && location.hash === "#30-days";
  byId("hours").setAttribute("aria-pressed", String(!daily));
  byId("days").setAttribute("aria-pressed", String(daily));
  byId("breakdown").hidden = !daily;
  if (daily) {
    const gaps = data.daily.filter(row => row.intervals < 288).length;
    byId("period-note").textContent = dateLabel(data.daily[0]) + " – " + dateLabel(data.daily.at(-1)) +
      " UTC" + (gaps ? " · " + gaps + (gaps === 1 ? " incomplete day" : " incomplete days") : "");
    breakdown();
  } else {
    byId("period-note").textContent = "Signals, presence, offers and answers per 30 minutes" +
      (available ? "" : " · Daily history unavailable");
  }
  signalBreakdown();
  cards();
  chart();
}

for (const id of ["hours", "days"]) {
  byId(id).onclick = () => {
    if (!data) return;
    history.replaceState(null, "", location.pathname + location.search + (id === "days" ? "#30-days" : ""));
    cursor.value = cursor.max = id === "days" ? 29 : 48;
    render();
  };
}

window.addEventListener("hashchange", () => { if (data) render(); });

function validate(snapshot) {
  if (!valid(snapshot?.checkedAt) || snapshot.checkedAt * 1000 > Date.now() + 60000 ||
      !services.every(name => typeof snapshot.services?.[name] === "boolean") ||
      !Array.isArray(snapshot.samples) || snapshot.samples.length !== 49 ||
      !snapshot.samples.every(s => s === null || (valid(s?.connections) && valid(s.rooms) &&
        (s.events === null || valid(s.events))))) throw Error("Invalid status snapshot");
  return snapshot;
}

function indicate(id, message, state) {
  byId(id).textContent = message;
  byId(id).dataset.state = state;
}

function health(failed) {
  const stale = !data || Date.now() - data.checkedAt * 1000 > interval + 5 * 60000;
  for (const name of services) {
    if (stale) indicate(name, "Unknown", "");
    else if (data.services[name]) indicate(name, "Running", "good");
    else indicate(name, "Stopped", "warn");
  }
  if (!data) indicate("overall", "Status unavailable", "warn");
  else if (stale) indicate("overall", "Readings out of date", "warn");
  else if (failed) indicate("overall", "Couldn’t refresh status", "warn");
  else if (services.every(name => data.services[name])) indicate("overall", "All services running", "good");
  else indicate("overall", "Service interruption", "warn");
  byId("checked").textContent = data ? "Last checked " + stamp.format(data.checkedAt * 1000) :
    "No recent reading. Retrying in 5 minutes.";
}

function svgElement(parent, tag, attributes, label) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
  if (label != null) el.textContent = label;
  parent.append(el);
  return el;
}

function values(metric) {
  return (daily ? data.daily : data.samples).map(row =>
    Object.hasOwn(signalTypes, metric) ? covered(row)?.[metric] ?? null : row?.[metric] ?? null);
}
function labelAt(i) {
  return daily ? dateLabel(data.daily[i]) : time.format(data.checkedAt * 1000 - (48-i)*interval);
}

// Draw each uninterrupted run separately. A gap should never look like zero traffic.
function line(svg, series, x, y, bottom, small, comparison) {
  const ink = comparison ? "var(--" + comparison + ")" : "var(--ink)";
  let fill;
  if (!comparison) {
    fill = svgElement(svg, "linearGradient", {id: svg.id + "-fill", x2: 0, y2: 1});
    svgElement(fill, "stop", {offset: 0, "stop-color": ink, "stop-opacity": .25});
    svgElement(fill, "stop", {offset: 1, "stop-color": ink, "stop-opacity": 0});
  }
  let first = 0, points = "";
  series.forEach((value, i) => {
    if (value === null) return;
    if (!points) first = i;
    points += (points ? " L" : "M") + x(i) + " " + y(value);
    if (series[i+1] != null) return;
    if (fill) svgElement(svg, "path", {d: points + " V" + bottom + " H" + x(first) + " Z", fill: "url(#" + fill.id + ")"});
    svgElement(svg, "path", {d: points, fill: "none", stroke: ink,
      "stroke-dasharray": comparison === "repeats" ? "5 4" : "none",
      "stroke-width": small ? 1.8 : 2.5, "stroke-linejoin": "round", "stroke-linecap": "round"});
    if (first === i || i === series.length-1) svgElement(svg, "circle",
      {cx: x(i), cy: y(value), r: small ? 2.4 : 4, fill: ink});
    points = "";
  });
}

function cards() {
  for (const button of buttons) {
    const metric = button.dataset.key;
    const series = values(metric);
    const total = daily ? aggregate(metric) : series.at(-1);
    button.querySelector("span").textContent = (daily ? dailyLabels : hourLabels)[metric];
    const value = button.querySelector("strong");
    value.title = display(total, metric);
    value.textContent = total >= 1000000 ? count.format(total) : value.title;
    const svg = button.querySelector("svg");
    svg.id = "trend-" + metric;
    svg.replaceChildren();
    const nums = series.filter(Number.isFinite);
    if (!nums.length) continue;
    const low = Math.min(...nums), span = Math.max(...nums) - low;
    line(svg, series, i => 3 + i * 124/(series.length-1), v => span ? 39 - (v-low)*32/span : 23, 46, true);
  }
}

function chart() {
  if (!data) return;
  const button = buttons.find(el => el.dataset.key === key);
  const series = values(key);
  const compare = key === "offers";
  const answers = compare ? values("answers") : [];
  const repeats = compare ? (daily ? data.daily : data.samples).map(row =>
    daily && row.offerIntervals !== row.classifiedIntervals ? null : covered(row, true)?.repeats ?? null) : [];
  byId("offer-key").hidden = !compare;
  byId("range").hidden = compare;
  byId("repeat-key").hidden = !repeats.some(Number.isFinite);
  const svg = byId("series");
  svg.replaceChildren();
  byId("bubble").hidden = true;
  byId("metric").textContent = daily
    ? (isGauge(key) ? "Daily average " + key : "Daily " + (signalTypes[key]?.toLowerCase() ?? "signals"))
    : hourLabels[key];
  byId("definition").textContent = (daily ? dailyDefinitions : definitions)[key];
  byId("chart").style.setProperty("--ink", getComputedStyle(button).getPropertyValue("--ink"));
  const nums = series.concat(answers).filter(Number.isFinite);
  byId("empty").hidden = !!nums.length;
  cursor.disabled = !nums.length;
  if (!nums.length) {
    byId("range").textContent = "";
    byId("empty").textContent = "No readings for this period.";
    return;
  }
  const last = series.length - 1;
  cursor.max = last;
  const high = Math.max(...nums), low = compare ? 0 : Math.min(...nums);
  byId("range").textContent = "Low " + display(low, key) + "   ·   Peak " + display(high, key);
  const width = svg.clientWidth, bottom = svg.clientHeight - 30;
  const left = 47, right = width - 9;
  const unit = Math.max(1, 10 ** Math.floor(Math.log10(Math.max(1, high-low) / 4)));
  const step = Math.ceil(Math.max(1, high-low) / (unit * 3)) * unit;
  const min = Math.max(0, Math.floor(low / step) * step - (low === high ? step : 0));
  const x = i => left + (right-left) * i / last;
  const y = v => bottom - (v-min) / (4*step) * (bottom-13);
  for (let i = 0; i <= 4; i++) {
    const val = min + i * step, cy = y(val);
    svgElement(svg, "line", {x1:left, y1:cy, x2:right, y2:cy, stroke:"var(--border-chip)", "stroke-dasharray":"3 5"});
    svgElement(svg, "text", {x:left-9, y:cy+4, "text-anchor":"end"}, compact.format(val));
  }
  const ticks = width < 490 ? 2 : 4;
  for (let n = 0; n <= ticks; n++) {
    const i = Math.round(last * n / ticks);
    svgElement(svg, "text", {x:x(i), y:bottom+24, "text-anchor":i===0?"start":i===last?"end":"middle"},
      i === 0 && !daily ? "24h ago" : labelAt(i));
  }
  line(svg, series, x, y, bottom, false);
  if (compare) {
    line(svg, repeats, x, y, bottom, false, "repeats");
    line(svg, answers, x, y, bottom, false, "answers");
  }
  if (daily) {
    series.forEach((v, i) => {
      if (v != null && partial(data.daily[i], key)) {
        svgElement(svg, "circle", {cx:x(i), cy:y(v), r:4, fill:"#ffca83", stroke:"var(--bg-card)"});
      }
    });
  }
  const guide = svgElement(svg, "line", {y1: 6, y2: bottom, stroke: "var(--text-dim)", visibility:"hidden"});
  const dot = svgElement(svg, "circle", {r:5, fill:"var(--ink)", stroke:"var(--bg-card)", visibility:"hidden"});
  const bubble = byId("bubble");
  cursor.style.left = left + "px";
  cursor.style.width = (right-left) + "px";
  function show(i) {
    cursor.value = i;
    const details = compare && series[i] != null
      ? formatted(series[i]) + " offers · " + formatted(answers[i]) + " answers" +
        (repeats[i] == null ? "" : " · " + formatted(repeats[i]) + " repeats")
      : series[i] == null ? "No reading" : display(series[i], key);
    const label = labelAt(i) + " · " + details +
      (daily && partial(data.daily[i], key) ? " · Partial" : "");
    cursor.setAttribute("aria-valuetext", label);
    bubble.textContent = label;
    bubble.hidden = false;
    const edge = bubble.offsetWidth / 2;
    bubble.style.left = Math.max(edge, Math.min(width-edge, x(i))) + "px";
    guide.setAttribute("visibility","visible");
    guide.setAttribute("x1", x(i));
    guide.setAttribute("x2", x(i));
    dot.setAttribute("visibility", series[i] == null ? "hidden" : "visible");
    dot.setAttribute("cx", x(i));
    dot.setAttribute("cy", y(series[i] ?? min));
  }
  cursor.oninput = cursor.onfocus = () => show(cursor.valueAsNumber);
  cursor.onpointermove = e => {
    const position = (e.clientX - cursor.getBoundingClientRect().left) / (right - left);
    show(Math.round(Math.max(0, Math.min(1, position)) * last));
  };
  cursor.onpointerleave = cursor.onblur = () => {
    bubble.hidden = true;
    guide.setAttribute("visibility", "hidden");
    dot.setAttribute("visibility", "hidden");
  };
}

for (const button of buttons) {
  button.onclick = () => {
    key = button.dataset.key;
    buttons.forEach(el => el.setAttribute("aria-pressed", String(el === button)));
    chart();
  };
}

async function refresh() {
  if (loading) return;
  loading = true;
  clearTimeout(timer);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  let delay = 5 * 60000;
  try {
    const res = await fetch(endpoint, {cache:"no-store", credentials:"omit", referrerPolicy:"no-referrer", signal:controller.signal});
    if (!res.ok) throw Error("Snapshot unavailable");
    data = validate(await res.json());
    health(false);
    render();
    // Allow the timer to publish before fetching the next half-hour snapshot.
    delay = Math.max(60000, data.checkedAt * 1000 + interval + 30000 - Date.now());
    if (Date.now() - data.checkedAt * 1000 > interval + 5 * 60000) delay = 5 * 60000;
  } catch {
    health(true);
    if (!data) byId("empty").textContent = "No activity data available.";
  } finally {
    loading = false;
    clearTimeout(timeout);
    timer = setTimeout(refresh, delay);
  }
}

new ResizeObserver(chart).observe(byId("chart"));
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && (!data || Date.now() - data.checkedAt * 1000 >= interval)) refresh();
});
refresh();
