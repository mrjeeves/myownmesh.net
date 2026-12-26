/* Shared by all three pages. Keep the download and GitHub fallback links
   usable without JavaScript or a successful release API response. */

(function () {
  const REPO = 'mrjeeves/MyOwnMesh';
  const API = `https://api.github.com/repos/${REPO}/releases/latest`;
  const LATEST_PAGE = `https://github.com/${REPO}/releases/latest`;

  // ---------- install-platform tabs ----------
  // Default to whatever the markup says is active (Unix), then override
  // with the detected OS so visitors see the right snippet first.
  function wireInstallTabs() {
    const tabs = document.querySelectorAll('.install-tabs .tab');
    const panels = document.querySelectorAll('.install-snippet');
    if (!tabs.length || !panels.length) return;

    function activate(os) {
      tabs.forEach((t) => {
        const on = t.dataset.os === os;
        t.classList.toggle('active', on);
        t.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      panels.forEach((p) => {
        p.classList.toggle('active', p.dataset.os === os);
      });
    }

    const ua = (navigator.userAgentData && navigator.userAgentData.platform)
      || navigator.platform
      || navigator.userAgent
      || '';
    const defaultOs = /win/i.test(ua) ? 'windows' : 'unix';
    activate(location.hash === '#source' ? 'source' : defaultOs);
    document.querySelectorAll('a[href="#source"]').forEach(link => {
      link.addEventListener('click', () => activate('source'));
    });

    tabs.forEach((t) => {
      t.addEventListener('click', () => activate(t.dataset.os));
    });
  }

  // ---------- copy buttons ----------
  // Buttons carry data-copy or point at a code block with data-source. Copy a
  // clean command without the explanatory comment above it in the
  // <pre>. Falls back to a hidden textarea when the async clipboard API
  // is unavailable (insecure context, older browsers).
  function wireCopyButtons() {
    document.querySelectorAll('.copy-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const text = btn.dataset.copy || document.getElementById(btn.dataset.source)?.textContent;
        if (!text) return;
        let ok = false;
        try {
          await navigator.clipboard.writeText(text);
          ok = true;
        } catch {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          try { ok = document.execCommand('copy'); } catch {}
          ta.remove();
        }
        const label = btn.dataset.label || btn.textContent;
        btn.dataset.label = label;
        btn.textContent = ok ? 'Copied' : 'Select text to copy';
        btn.classList.add('copied');
        clearTimeout(btn._copyTimer);
        btn._copyTimer = setTimeout(() => {
          btn.textContent = label;
          btn.classList.remove('copied');
        }, 1500);
      });
    });
  }

  function wireTour() {
    const image = document.getElementById('screen');
    if (!image) return;
    const descriptions = {
      'link': 'Studio network with the Render peer showing Hybrid TLS, X25519 and ML-KEM-768.',
      'require-hybrid': 'Connection policy with Require hybrid TLS for data checked and Auto-approve turned off.',
      'connections': 'Connections table listing authentication and example round-trip times for five peers.',
      'services': 'Services panel with the mesh node and signaling relay running on the same device.'
    };
    const buttons = document.querySelectorAll('[data-view]');
    function show(button) {
      const name = button.dataset.view;
      for (const item of buttons) item.setAttribute('aria-pressed', String(item === button));
      image.src = '/assets/' + name + '.png';
      image.alt = descriptions[name];
      document.getElementById('view-full').href = image.src;
      document.getElementById('full-link').href = image.src;
    }
    buttons.forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.view === 'link'));
      button.addEventListener('click', () => show(button));
    });
  }

  // ---------- platform detection (best effort) ----------
  // Only used to pre-select a suggested download. Never load-bearing —
  // every platform's builds are one click away regardless.
  function detectPlatform() {
    const ua = navigator.userAgent || '';
    const platform = (navigator.userAgentData && navigator.userAgentData.platform)
      || navigator.platform || '';
    const hay = `${platform} ${ua}`;
    const isArm = /arm|aarch64/i.test(hay);
    if (/mac/i.test(hay)) return { os: 'mac', label: 'a Mac' };
    if (/win/i.test(hay)) return { os: 'windows', label: 'Windows' };
    if (/linux|android/i.test(hay)) {
      // aarch64 Linux is most likely a Pi or other arm64 board.
      if (isArm) return { os: 'pi', label: 'a Raspberry Pi or arm64 Linux' };
      return { os: 'linux', label: 'Linux' };
    }
    return { os: 'unknown', label: 'your computer' };
  }

  // ---------- download buttons (download.html) ----------
  // Each button declares a data-asset-pattern (a RegExp matched against
  // release asset names). On success we point it at the asset URL; if
  // nothing matches — older release, or the API was unreachable — the
  // button keeps its markup href to the /releases/latest landing page.
  function matchAsset(assets, pattern) {
    let re;
    try { re = new RegExp(pattern); } catch { return null; }
    for (const name of Object.keys(assets)) {
      if (re.test(name)) return { name, url: assets[name] };
    }
    return null;
  }

  function wireDownloadButtons(release) {
    const btns = document.querySelectorAll('[data-asset-pattern]');
    if (!btns.length) return;
    btns.forEach((btn) => {
      const match = release && matchAsset(release.assets, btn.getAttribute('data-asset-pattern'));
      if (match) {
        btn.setAttribute('href', match.url);
        btn.setAttribute('data-asset-name', match.name);
        btn.removeAttribute('data-asset-missing');
      } else {
        btn.setAttribute('href', LATEST_PAGE);
        btn.setAttribute('data-asset-missing', 'true');
      }
    });
  }

  function fmtDate(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleDateString(undefined, {
        year: 'numeric', month: 'long', day: 'numeric'
      });
    } catch { return ''; }
  }

  function showReleaseInfo(release) {
    const el = document.getElementById('release-info');
    if (!el) return;
    if (!release) {
      el.textContent = "Couldn't reach the GitHub releases API — the buttons below go to the releases page instead.";
      return;
    }
    const date = fmtDate(release.published);
    const link = document.createElement('a');
    link.className = 'link';
    link.href = LATEST_PAGE;
    link.textContent = release.tag;
    el.replaceChildren('Latest release ', link, date ? ' · ' + date : '');
  }

  // Pick a sensible default build for the visitor and reveal the
  // suggested-download box. Defaults to Apple Silicon on Macs (most
  // modern Macs) and the .deb on Linux / Pi.
  function setSuggested(release) {
    const box = document.getElementById('suggested');
    const label = document.getElementById('suggested-os');
    const btn = document.getElementById('suggested-btn');
    if (!box || !btn || !release) return;

    const plat = detectPlatform();
    if (label) label.textContent = plat.label;

    let pattern = null;
    let title = 'Download MyOwnMesh';
    if (plat.os === 'mac') {
      pattern = 'MyOwnMesh_[0-9.]+_aarch64\\.dmg$';
      title = 'Download for Mac (Apple Silicon)';
    } else if (plat.os === 'windows') {
      pattern = 'MyOwnMesh_[0-9.]+_x64-setup\\.exe$';
      title = 'Download for Windows';
    } else if (plat.os === 'pi') {
      pattern = 'MyOwnMesh_[0-9.]+_arm64\\.deb$';
      title = 'Download for Raspberry Pi (.deb)';
    } else if (plat.os === 'linux') {
      pattern = 'MyOwnMesh_[0-9.]+_amd64\\.deb$';
      title = 'Download for Linux (.deb)';
    }

    let url = LATEST_PAGE;
    if (pattern) {
      const match = matchAsset(release.assets, pattern);
      if (match) url = match.url;
    }
    btn.textContent = title;
    btn.setAttribute('href', url);
    box.hidden = false;
  }

  async function fetchLatest() {
    try {
      const res = await fetch(API, {
        headers: { 'Accept': 'application/vnd.github+json' }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const r = await res.json();
      // The tag is also copied into a shell command. Only accept stable
      // version numbers, keeping the static example for any other format.
      if (typeof r.tag_name !== 'string' || !/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(r.tag_name)) {
        throw new Error('Unexpected release tag');
      }
      document.querySelectorAll('[data-release-tag]').forEach(el => {
        el.textContent = r.tag_name;
      });

      const assets = {};
      for (const a of r.assets || []) assets[a.name] = a.browser_download_url;
      const release = {
        tag: r.tag_name,
        published: r.published_at,
        assets,
        htmlUrl: r.html_url
      };
      wireDownloadButtons(release);
      showReleaseInfo(release);
      setSuggested(release);
    } catch (err) {
      // Keep links to GitHub if the API is offline or rate-limited.
      console.warn('[myownmesh.net] could not load latest release:', err);
      showReleaseInfo(null);
    }
  }

  // ---------- boot ----------
  wireTour();
  wireInstallTabs();
  wireCopyButtons();
  fetchLatest();
})();
