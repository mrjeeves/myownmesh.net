const endpoint = "https://myownmesh.com/status.json";
const interval = 30 * 60 * 1000;
const definitions = {
  connections: "Open signaling connections to myownmesh.com. A device can open several connections or use one for multiple rooms.",
  rooms: "Rooms with at least one device present on the public signaling relay.",
  events: "Signaling events accepted in each 30-minute interval. Direct traffic between devices stays outside this count."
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

function values(metric) { return data.samples.map(s => s?.[metric] ?? null); }
function at(i) { return data.checkedAt * 1000 - (48 - i) * interval; }

// Draw each uninterrupted run separately. A gap should never look like zero traffic.
function line(svg, series, x, y, bottom, small) {
  const fill = svgElement(svg, "linearGradient", {id: svg.id + "-fill", x2: 0, y2: 1});
  svgElement(fill, "stop", {offset: 0, "stop-color": "var(--ink)", "stop-opacity": .25});
  svgElement(fill, "stop", {offset: 1, "stop-color": "var(--ink)", "stop-opacity": 0});
  let first = 0, points = "";
  series.forEach((value, i) => {
    if (value === null) return;
    if (!points) first = i;
    points += (points ? " L" : "M") + x(i) + " " + y(value);
    if (series[i+1] != null) return;
    svgElement(svg, "path", {d: points + " V" + bottom + " H" + x(first) + " Z", fill: "url(#" + fill.id + ")"});
    svgElement(svg, "path", {d: points, fill: "none", stroke: "var(--ink)",
      "stroke-width": small ? 1.8 : 2.5, "stroke-linejoin": "round", "stroke-linecap": "round"});
    if (first === i || i === 48) svgElement(svg, "circle",
      {cx: x(i), cy: y(value), r: small ? 2.4 : 4, fill: "var(--ink)"});
    points = "";
  });
}

function cards() {
  for (const button of buttons) {
    const metric = button.dataset.key;
    const series = values(metric);
    button.querySelector("strong").textContent = formatted(series.at(-1));
    const svg = button.querySelector("svg");
    svg.id = "trend-" + metric;
    svg.replaceChildren();
    const nums = series.filter(valid);
    if (!nums.length) continue;
    const low = Math.min(...nums), span = Math.max(...nums) - low;
    line(svg, series, i => 3 + i * 124/48, v => span ? 39 - (v-low)*32/span : 23, 46, true);
  }
}

function chart() {
  if (!data) return;
  const button = buttons.find(el => el.dataset.key === key);
  const series = values(key);
  const svg = byId("series");
  svg.replaceChildren();
  byId("bubble").hidden = true;
  byId("metric").textContent = button.querySelector("span").textContent;
  byId("definition").textContent = definitions[key];
  byId("chart").style.setProperty("--ink", getComputedStyle(button).getPropertyValue("--ink"));
  const nums = series.filter(valid);
  byId("empty").hidden = !!nums.length;
  cursor.disabled = !nums.length;
  if (!nums.length) {
    byId("range").textContent = "";
    byId("empty").textContent = "No readings for this period.";
    return;
  }
  const high = Math.max(...nums), low = Math.min(...nums);
  byId("range").textContent = "Low " + formatted(low) + "   ·   Peak " + formatted(high);
  const width = svg.clientWidth, bottom = svg.clientHeight - 30;
  const left = 47, right = width - 9;
  const unit = Math.max(1, 10 ** Math.floor(Math.log10(Math.max(1, high-low) / 4)));
  const step = Math.ceil(Math.max(1, high-low) / (unit * 3)) * unit;
  const min = Math.max(0, Math.floor(low / step) * step - (low === high ? step : 0));
  const x = i => left + (right-left) * i / 48;
  const y = v => bottom - (v-min) / (4*step) * (bottom-13);
  for (let i = 0; i <= 4; i++) {
    const val = min + i * step, cy = y(val);
    svgElement(svg, "line", {x1:left, y1:cy, x2:right, y2:cy, stroke:"var(--border-chip)", "stroke-dasharray":"3 5"});
    svgElement(svg, "text", {x:left-9, y:cy+4, "text-anchor":"end"}, compact.format(val));
  }
  for (let i = 0; i <= 48; i += width < 490 ? 24 : 12) {
    svgElement(svg, "text", {x:x(i), y:bottom+24, "text-anchor":i===0?"start":i===48?"end":"middle"},
      i === 0 ? "24h ago" : time.format(at(i)));
  }
  line(svg, series, x, y, bottom, false);
  const guide = svgElement(svg, "line", {y1: 6, y2: bottom, stroke: "var(--text-dim)", visibility:"hidden"});
  const dot = svgElement(svg, "circle", {r:5, fill:"var(--ink)", stroke:"var(--bg-card)", visibility:"hidden"});
  const bubble = byId("bubble");
  cursor.style.left = left + "px";
  cursor.style.width = (right-left) + "px";
  function show(i) {
    cursor.value = i;
    const label = time.format(at(i)) + " · " + (series[i] == null ? "No reading" : formatted(series[i]));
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
    show(Math.round(Math.max(0, Math.min(1, position)) * 48));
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
    cards();
    chart();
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
