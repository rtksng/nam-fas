# Setting up the server

The technical half of [docs/launch.md](../docs/launch.md): one Linux server runs the database, the shop
app (the website) and the admin app, with Cloudflare Tunnel as the only way in. Written for Ubuntu 24.04
LTS; any recent Debian or Ubuntu works the same way. Every command runs on the server as a user with
`sudo`. Nothing here needs a paid tool.

The files in this folder:

| File | What it is |
| --- | --- |
| `env/shop.env.example` | the shop app's settings → `/etc/saree/shop.env` |
| `env/admin.env.example` | the admin app's settings → `/etc/saree/admin.env` |
| `systemd/saree-shop.service` | runs the shop app on `127.0.0.1:3001` |
| `systemd/saree-admin.service` | runs the admin app (and every background job) on `127.0.0.1:3002` |
| `cloudflared/config.yml` | Cloudflare Tunnel: `www.` → the shop app, `admin.` → the admin app |

## 1. The server

- 2 CPUs, 4 GB of memory and 40 GB of disk are plenty to start; pick a region close to your customers
  (Mumbai for India).
- Sign in with an SSH key only: in `/etc/ssh/sshd_config`, `PasswordAuthentication no` and
  `PermitRootLogin no`, then `sudo systemctl reload ssh`.
- Security updates by themselves: `sudo apt install unattended-upgrades` (on by default on Ubuntu).
- Firewall: only SSH comes in. Cloudflare Tunnel connects *out*, so no web port is ever open.

  ```bash
  sudo ufw default deny incoming && sudo ufw default allow outgoing
  sudo ufw allow OpenSSH && sudo ufw enable
  ```

- The clock in UTC (`timedatectl` shows it; `sudo timedatectl set-timezone UTC`). The shop shows India's
  time by itself.

## 2. Software

```bash
# Node.js 24 LTS (the version the shop is tested with) and pnpm
curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource.sh   # read it before running it
sudo bash /tmp/nodesource.sh && sudo apt install -y nodejs
sudo corepack enable                       # pnpm, at the version package.json names

# PostgreSQL 18 from the PostgreSQL project's own packages
sudo apt install -y postgresql-common && sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
sudo apt install -y postgresql-18 postgresql-client-18 git
```

PostgreSQL listens on this computer only (`listen_addresses = 'localhost'`, the default) and asks for
passwords (`scram-sha-256`, the default). Leave both as they are.

## 3. Users and folders

Three system users, none of which can sign in: `saree` owns the code (and runs the backups), and each app
runs as its own user, so the website cannot read the admin app's settings or see its process.

```bash
sudo adduser --system --group --home /srv/saree --shell /usr/sbin/nologin saree
sudo adduser --system --group --no-create-home --shell /usr/sbin/nologin saree-shop
sudo adduser --system --group --no-create-home --shell /usr/sbin/nologin saree-admin

sudo install -d -o saree -g saree -m 750 /srv/saree/app          # the code: readable by both apps
sudo install -d -o saree-admin -g saree -m 2750 /srv/saree/storage # photos: written by the admin app,
                                                                   # read by the shop app
sudo install -d -o saree -g saree -m 700 /srv/saree/backups        # encrypted backups
sudo install -d -m 700 /etc/saree                                  # the settings files (root only)
```

(The service files add the group `saree` to both app users, so they can read the code.)

## 4. The database and its users

```bash
sudo -u postgres createdb saree
sudo -u postgres psql -c '\password postgres'     # a temporary password for the next step (typed)
```

After the code is in place (step 5), make the four database users ([docs/operations.md#database-users](../docs/operations.md#database-users)):
`saree_owner` owns the tables and is used for migrations only, `saree_app` is the admin app,
`saree_store` the shop app, and `saree_backup` reads for backups. Each gets a long random password,
written with its URL into a file only root can read; nothing is printed.

```bash
sudo install -m 600 /dev/null /etc/saree/roles.env
# Paste postgresql://postgres:<the temporary password>@127.0.0.1:5432/saree at the (silent) prompt:
sudo sh -c 'cd /srv/saree/app && read -rs DB_ADMIN_URL && export DB_ADMIN_URL && \
  node scripts/db/setup-roles.mjs --env-file /etc/saree/roles.env'
sudo -u postgres psql -c 'ALTER ROLE postgres PASSWORD NULL'   # back to no password
sudo cat /etc/saree/roles.env    # DATABASE_URL, MIGRATION_DATABASE_URL, BACKUP_DATABASE_URL, STORE_DATABASE_URL
```

Where each URL goes: `DATABASE_URL` (saree_app) → `admin.env`; `STORE_DATABASE_URL` (saree_store) →
`shop.env`, as its `DATABASE_URL`; `MIGRATION_DATABASE_URL` → `migrate.env` (step 7);
`BACKUP_DATABASE_URL` → `backup.env` (step 10). Then delete `/etc/saree/roles.env`.

## 5. The code

```bash
sudo -u saree git clone <your repository> /srv/saree/app
cd /srv/saree/app
sudo -u saree pnpm install --frozen-lockfile
sudo -u saree pnpm build        # reads no secrets: each app reads its settings when it starts
sudo -u saree mkdir -p .next/cache   # where each app's own cache folder is placed (service files)
```

Never copy `.env`, `.local/` or `backups/` from a development computer to the server. Now make the
database users (the second half of step 4).

## 6. The settings files

```bash
sudo install -m 600 deploy/env/shop.env.example /etc/saree/shop.env
sudo install -m 600 deploy/env/admin.env.example /etc/saree/admin.env
sudoedit /etc/saree/shop.env     # replace every <...>
sudoedit /etc/saree/admin.env
```

Both files stay readable by root only: systemd reads them before it starts each app. Each app refuses
to start with the other's secrets in its file, without https addresses, or (the shop app) unless its
database user is `saree_store`. Make secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## 7. Migrations and the first admin

Migrations run as the table owner, from a separate file that no app ever reads:

```bash
sudo install -m 600 /dev/null /etc/saree/migrate.env
sudoedit /etc/saree/migrate.env   # MIGRATION_DATABASE_URL="postgresql://saree_owner:…@127.0.0.1:5432/saree"
sudo sh -c 'cd /srv/saree/app && set -a && . /etc/saree/migrate.env && set +a && \
  runuser -u saree -- pnpm db:deploy'

# The single admin (asks for the email, name and password; type them, never put them in a file)
sudo sh -c 'cd /srv/saree/app && set -a && . /etc/saree/admin.env && set +a && \
  runuser -u saree -- pnpm admin:init'
```

## 8. Start the two apps

```bash
sudo cp deploy/systemd/saree-shop.service deploy/systemd/saree-admin.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now saree-admin saree-shop
systemctl status saree-admin saree-shop                 # both "active (running)"
curl -s http://127.0.0.1:3001/api/health                # {"status":"ok","database":"ok"}
curl -s http://127.0.0.1:3002/api/health
journalctl -u saree-shop -n 50                          # what an app said, e.g. a refused setting
```

If an app stops at start, its log says why in plain words (a setting, its database user). A service
that will not start at all after a system upgrade: look for "SystemCallFilter" in `journalctl`; that
hardening line can be removed from the service file as a last resort.

## 9. Cloudflare Tunnel

```bash
# cloudflared, from Cloudflare's own package repository (https://pkg.cloudflare.com)
sudo apt install -y cloudflared
cloudflared tunnel login                    # opens a link: pick your domain
cloudflared tunnel create saree             # prints the tunnel id
sudo install -d -m 700 /etc/cloudflared
sudo cp ~/.cloudflared/<TUNNEL-ID>.json /etc/cloudflared/ && sudo chmod 600 /etc/cloudflared/*.json
sudo cp deploy/cloudflared/config.yml /etc/cloudflared/config.yml
sudoedit /etc/cloudflared/config.yml        # the tunnel id and your domain
```

**Before** the admin's address is routed, create its Cloudflare Access application (docs/launch.md,
step 5), and put the team address and the audience tag in `/etc/saree/admin.env`
(`CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`; then `sudo systemctl restart saree-admin`). Then:

```bash
cloudflared tunnel route dns saree www.<domain>
cloudflared tunnel route dns saree admin.<domain>
sudo cloudflared service install && sudo systemctl enable --now cloudflared
```

## 10. Backups

Set up the encrypted off-site backups before the first real order:
[docs/operations.md#off-site-backups](../docs/operations.md#off-site-backups). On this server the job
runs as `saree` from `/srv/saree/app`, with its settings in `/etc/saree/backup.env` (root only, read by
systemd) and the files in `/srv/saree/backups` (`--out /srv/saree/backups`).

## Updating to a new version

```bash
cd /srv/saree/app
sudo -u saree git pull
sudo -u saree pnpm install --frozen-lockfile
sudo sh -c 'cd /srv/saree/app && set -a && . /etc/saree/migrate.env && set +a && runuser -u saree -- pnpm db:deploy'
sudo -u saree pnpm build && sudo -u saree mkdir -p .next/cache
sudo systemctl restart saree-admin saree-shop
```

Take a backup first (`sudo systemctl start saree-backup`) when the update changes the database.
