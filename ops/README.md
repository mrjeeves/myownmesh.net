# Public venue snapshot

GitHub Pages serves the dashboard. A separate user timer on the venue host writes one static JSON file every half hour. The website never connects to the daemon control socket.

## Data

Only the check time, three running flags and 49 samples of three counters leave the host. A running flag comes from the daemon's service status. It does not establish end-to-end reachability. Connections count signaling sockets and rooms count groups with a live member. Neither measures unique people or devices.

The two latest gauges come from `myownmesh ctl services status`. Older readings use the signaling service's five-minute activity log. At each half-hour point, take the last heartbeat within six minutes. Signals count accepted events during the most recent complete 30-minute interval between heartbeats. Those intervals can lag the gauges by up to one heartbeat. Missing intervals, irregular times and restarts leave gaps. No connection events, raw logs or configuration go to the web server.

## Preview and test

Run `python3 -B -m unittest discover -s ops` from the site root. On the Linux venue host, as the daemon owner, `python3 sample.py -` prints one snapshot without writing a file. Keep live snapshots outside this repository.

## Deployment order

1. Use Python 3.10+ and the same systemd user manager that runs `myownmesh.service`. Check that `myownmesh` is on its PATH and that its journal contains `signaling: relay activity` records. Install `sample.py` at `~/.local/lib/myownmesh-status/sample.py` and the two units in `~/.config/systemd/user/`. Create a dedicated `/var/lib/myownmesh-public` directory writable by the daemon owner and traversable by Caddy.
2. Run `systemctl --user daemon-reload`, then `systemctl --user start myownmesh-status.service`. Inspect the output file before making it public. A failed collection keeps the previous file. The page marks readings older than 35 minutes as out of date.
3. Add this exact path to the existing `myownmesh.com` Caddy site alongside the WebSocket handler, before the fallback. Validate and reload Caddy.

   ```caddyfile
   handle /status.json {
       root * /var/lib/myownmesh-public
       header Access-Control-Allow-Origin https://myownmesh.net
       header Cache-Control "no-store"
       file_server
   }
   ```

4. Check the JSON and CORS header from outside the host, verify WebSocket access still works, then run `systemctl --user enable --now myownmesh-status.timer`. Check the next scheduled sample before merging the site PR.

To roll back, revert the site PR, disable the timer with `systemctl --user disable --now myownmesh-status.timer`, remove just the status handler and validate and reload Caddy. No daemon restart is required.
