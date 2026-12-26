# myownmesh.net

Static landing page for [MyOwnMesh](https://github.com/mrjeeves/MyOwnMesh),
served by GitHub Pages at <https://myownmesh.net>.

```
index.html    landing page
download.html full downloads page (desktop bundles + headless daemon)
self-host.html infrastructure guide and hosted services screenshot
status/       public venue checks, 24-hour charts and 30 days of daily usage
ops/          aggregate snapshot generator and optional host timer
assets/       mesh artwork, social preview, desktop captures and local fonts
styles.css    shared theme, navigation and responsive layouts
main.js       desktop tour, install tabs, copy buttons and release downloads
install.sh    one-line installer for macOS / Linux  (served at /install.sh)
install.ps1   one-line installer for Windows         (served at /install.ps1)
CNAME         custom domain
.nojekyll     skip Jekyll processing
```

`download.html` lists every platform's installer. The buttons carry a
`data-asset-pattern` (a RegExp over release asset names); `main.js`
fetches the latest GitHub release and rewrites each button's `href` to
the matching asset, falling back to the `/releases/latest` page when the
API is unreachable or an asset is missing. The patterns are
version-agnostic, so they keep working across releases without edits.

`install.sh` / `install.ps1` are verbatim copies of the main repo's
`scripts/install.{sh,ps1}`, hosted here so the site can offer a
self-contained `curl -fsSL https://myownmesh.net/install.sh | sh` (and
the PowerShell `irm … | iex`) instead of pointing at a raw GitHub URL.
When the scripts change in [MyOwnMesh](https://github.com/mrjeeves/MyOwnMesh),
copy them across again:

```
cp ../MyOwnMesh/scripts/install.sh  install.sh
cp ../MyOwnMesh/scripts/install.ps1 install.ps1
```

Other content is sourced from the main repo's `README.md` and `docs/` —
keep it in sync when those change.

## Refreshing the tour

Serve the repo root over HTTP, for example with `python -m http.server 8000 --bind 127.0.0.1`. Check the three handshake scenarios, the three Venue scenarios and all four desktop views. Both diagrams use CSS radio controls. The desktop tour uses the Svelte UI shipped in MyOwnMesh v0.4.0 with sample devices supplied at the Tauri boundary. Keep the PNGs in sync with `docs/images/` in MyOwnMesh. Never capture real device identifiers or credentials for the public site.

The existing GitHub release request also fills each `[data-release-tag]`, including the daemon build commands. Copy buttons read those commands directly from the page. Test with GitHub unavailable as well. The static commands should still work, and every download should link to GitHub.

The Rust example deliberately pins all five dependencies to [v0.4.12](https://github.com/mrjeeves/MyOwnMesh/releases/tag/v0.4.12). To refresh the tested version, update the static tags and Rust example together, then run `cargo check` in a fresh project with both copied snippets. Keep historical feature requirements and screenshot versions unchanged.

The typefaces are served locally with their OFL licenses in `assets/fonts/`.

## Network status

The [status page](status/index.html) reads aggregate counters from
`https://myownmesh.com/status.json`. Follow the [snapshot setup](ops/README.md)
before deploying the page. Publishing this repository does not install the timer.

## Deploying

GitHub Pages serves the `main` branch root; every push to `main`
(including a PR merge) triggers the automatic "pages build and
deployment" run. If a deploy fails with GitHub's transient
"Deployment failed, try again later", re-run it from the Actions tab —
or merge any commit to `main` to kick a fresh one.
