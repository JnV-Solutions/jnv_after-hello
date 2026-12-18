# Deploying the proxy on Hetzner

The result: `https://api.jnvsolutions.com` on a Hetzner CPX02 (Regular Performance, 1 vCPU, 1 GB, about $6/month), behind Cloudflare, running as a locked-down systemd service. No Docker and no npm packages.

```
Android app ──HTTPS──> Cloudflare ──> Caddy (443) ──> proxy (127.0.0.1:8787) ──> Anthropic
AdMob reward callback ─────────────────────┘                   └── SQLite: counts only
```

## 1. Server

In the Hetzner console:

1. Create a **CPX02** (Regular Performance), Ubuntu 24.04 or 26.04, with your SSH key. Any location is fine; Node11 runs in Helsinki.
2. Create a **firewall** and attach it:
   - TCP 22 from your home IP only
   - TCP 443 from anywhere. To lock it down further, allow only [Cloudflare's IP ranges](https://www.cloudflare.com/ips/).
   - Nothing else. Port 80 isn't needed because Caddy uses a Cloudflare origin certificate.

On the server, as root:

```bash
apt update && apt -y full-upgrade && apt -y install unattended-upgrades debian-keyring debian-archive-keyring apt-transport-https curl gpg
```

Hetzner leaves SSH password logins on. Turn them off (keep your session open and test a new login before closing it):

```bash
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' > /etc/ssh/sshd_config.d/00-hardening.conf
sshd -t && systemctl reload ssh && sshd -T | grep -i '^passwordauthentication'
```

## 2. Node.js and Caddy

Check Ubuntu's own Node.js first. On 26.04 it's 22.22, which is new enough (22.13+ is required), so no extra repository is needed:

```bash
apt-cache policy nodejs | head -3
apt -y install nodejs && node -e "require('node:sqlite'); console.log('sqlite ok')"
```

Only if Ubuntu's version is older than 22.13, use NodeSource instead:

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && apt -y install nodejs
```

Install Caddy from its official repository, not Ubuntu's (26.04 ships 2.6.2 from 2022):

```bash
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt update && apt -y install caddy
```

Check with `node --version` and `caddy version`.

## 3. Cloudflare

In the **jnvsolutions.com** zone:

1. **DNS:** add `A` `api` pointing to the server's IPv4, **proxied** (orange cloud).
2. **SSL/TLS > Overview:** set the mode to **Full (strict)**.
3. **SSL/TLS > Origin Server > Create Certificate:** hostname `api.jnvsolutions.com`, 15 years. Save both parts on the server:

```bash
mkdir -p /etc/ssl/cloudflare && chmod 750 /etc/ssl/cloudflare
nano /etc/ssl/cloudflare/api.pem   # paste the certificate
nano /etc/ssl/cloudflare/api.key   # paste the private key
chown -R root:caddy /etc/ssl/cloudflare && chmod 640 /etc/ssl/cloudflare/*
```

## 4. The proxy

Copy two folders from this project to the server: `proxy/` and `www/js/` (the proxy uses `www/js/prompt.js`). For example, from your PC:

```bash
ssh root@SERVER_IP mkdir -p /opt/followup-writer
scp -r proxy www root@SERVER_IP:/opt/followup-writer/
```

Then on the server:

```bash
useradd --system --no-create-home --shell /usr/sbin/nologin followup
chown -R root:root /opt/followup-writer
chmod -R u=rwX,go=rX /opt/followup-writer   # scp from Windows makes folders root-only; the service then fails with "Cannot find module"
mkdir -p /etc/followup-proxy
cp /opt/followup-writer/proxy/env.example /etc/followup-proxy/env
chown root:followup /etc/followup-proxy/env && chmod 640 /etc/followup-proxy/env
nano /etc/followup-proxy/env
```

In that file, set `ANTHROPIC_API_KEY`. Spend limits in the Anthropic console are per **workspace**, and the Default workspace can't have one. So create a workspace (Settings > Workspaces, e.g. `followup-proxy`), set its monthly limit under Spending > Spend limits, and create the key **inside that workspace**. Leave `ADMOB_REWARDED_AD_UNIT` empty until step 7.

```bash
cp /opt/followup-writer/proxy/followup-proxy.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now followup-proxy
cp /opt/followup-writer/proxy/Caddyfile /etc/caddy/Caddyfile && systemctl reload caddy
```

## 5. Log retention

The privacy policy promises request logs are kept at most 30 days:

```bash
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nMaxRetentionSec=30day\n' > /etc/systemd/journald.conf.d/retention.conf
systemctl restart systemd-journald
```

The proxy's own logs never contain what users typed or the messages it wrote, and Caddy's access log is off.

## 6. Check it

From your PC (in PowerShell, type `curl.exe`, not `curl`):

```bash
curl -s https://api.jnvsolutions.com/healthz
curl -s -H 'x-install-id: b5c7d9e1-2f3a-4b5c-8d6e-7f8091a2b3c4' https://api.jnvsolutions.com/networking/v1/quota
```

You should get `{"ok":true}`, then a quota showing `"limit":25`. To write a real message (this uses one of that test ID's 25):

```bash
curl -s https://api.jnvsolutions.com/networking/v1/generate -H 'content-type: application/json' -H 'x-install-id: b5c7d9e1-2f3a-4b5c-8d6e-7f8091a2b3c4' -d '{"format":"connect","tone":"friendly","sender":{"name":"Eric","points":[]},"recipient":{"firstName":"Dana"},"event":"Houston Tech Meetup","topics":["Kubernetes costs"]}'
```

Watch it live with `journalctl -u followup-proxy -f`.

## 7. AdMob rewarded ads

Once the app is in Play Console (internal testing is enough):

1. In AdMob, add the app and create a **Rewarded** ad unit. Set the reward to `25` `messages`.
2. On that ad unit, open **Server-side verification** and set the callback URL to:
   `https://api.jnvsolutions.com/networking/v1/admob/ssv`
   Click **Verify URL**. The proxy answers the test with 200 but grants nothing, which is correct.
3. Put the ad unit ID (`ca-app-pub-XXXX/YYYY`) in `/etc/followup-proxy/env` as `ADMOB_REWARDED_AD_UNIT`, then run `systemctl restart followup-proxy`.
4. In the app, replace the test ad unit in `flavors/play/config.js` with the same ID **for release builds only**. Keep Google's test ID while developing; tapping real ads on your own device can get the AdMob account suspended.

## Updating

Copy the changed files to `/opt/followup-writer/`, then:

```bash
systemctl restart followup-proxy
```

The usage database at `/var/lib/followup-proxy/usage.db` stays across restarts. It holds only install IDs, monthly counts and AdMob transaction IDs, and it deletes anything older than the previous month by itself.

## Tuning without a code change

All of these are in `/etc/followup-proxy/env`; restart after editing:

| Setting | Default | What it does |
|---|---|---|
| `FREE_MESSAGES` | 25 | Free messages per install each month |
| `REWARD_MESSAGES` | 25 | Messages added per rewarded ad |
| `MAX_REWARDS_PER_MONTH` | 20 | Rewarded ads that count per month (so 525 messages at most) |
| `DAILY_GENERATION_CAP` | 3000 | Stops all generation for the day, as a spend guard (about $0.50 a day at Haiku 5.5 prices) |
| `MODEL` | claude-haiku-5-5 | Switch models without shipping an app update |
