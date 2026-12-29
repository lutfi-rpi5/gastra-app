# GASTRA — Panduan Deploy Production

Dokumentasi ini menjelaskan instalasi tools, deploy awal, update fitur dari laptop development, troubleshooting, dan pemeliharaan server production GASTRA.

## 1. Informasi Server

| Item | Nilai |
| --- | --- |
| Domain | `https://gastra.website` |
| IP VPS | `103.245.38.67` |
| OS | Ubuntu 24.04 LTS |
| Paket VPS | Nebula 2 Core / 2 GB RAM / 40 GB SSD |
| User aplikasi | `deploy` |
| Lokasi aplikasi | `/home/deploy/gastra` |
| Service | `gastra.service` (systemd) |
| Port aplikasi | `127.0.0.1:3006` |
| Database | MySQL 8, database `gastra`, user `gastra` |
| Web server | Nginx reverse proxy + Let's Encrypt |
| Node.js | Node.js 22 LTS |
| Deploy script | `/home/deploy/deploy-gastra.sh` |
| Backup script | `/home/deploy/backup-gastra.sh` (cron 02:15 WIB) |
| File kredensial awal | `/root/gastra-credentials.txt` (mode 600) |

Kredensial asli **tidak disimpan di repository Git**. Semua nilai rahasia berada di `/home/deploy/gastra/.env` di VPS dan file `/root/gastra-credentials.txt`.

## 2. DNS

Domain `gastra.website` menggunakan nameserver Jagoan Hosting (`ns1.jagoanhosting.com`, `ns2.jagoanhosting.com`).

Di panel DNS Jagoan Hosting:

1. Hapus record `A`/`AAAA`/`CNAME` lama untuk `gastra.website` jika ada.
2. Tambahkan record:
   - Type: `A`
   - Name: `@` (root domain)
   - Value: `103.245.38.67`
   - TTL: default
3. Tunggu propagasi, cek dari laptop:

```powershell
nslookup gastra.website 1.1.1.1
```

Hasil harus menunjukkan `103.245.38.67` sebelum menjalankan Certbot.

## 3. Instalasi Tools di VPS (ringkasan perintah)

Login awal sebagai root, lalu jalankan:

```bash
apt-get update -y && apt-get -y upgrade
apt-get install -y ca-certificates curl gnupg git nginx mysql-server certbot python3-certbot-nginx ufw fail2ban openssl rsync cron

timedatectl set-timezone Asia/Jakarta

# Swap 2 GB untuk VPS 2 GB RAM
fallocate -l 2G /swapfile
chmod 600 /swapfile
mkswap /swapfile
swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# Node.js 22 LTS
curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
bash /tmp/nodesource_setup.sh
apt-get install -y nodejs

# User deploy
adduser --disabled-password --gecos "" deploy
usermod -aG sudo,adm,systemd-journal deploy
```

## 4. Firewall

```bash
ufw allow OpenSSH
ufw allow 'Nginx Full'
ufw --force enable
systemctl enable --now fail2ban
```

Port `3006` dan `3306` tidak dibuka ke publik. MySQL hanya listen di `127.0.0.1`.

## 5. Database MySQL

```bash
systemctl enable --now mysql
mysql --protocol=socket -uroot
```

Di dalam MySQL:

```sql
CREATE DATABASE gastra CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'gastra'@'localhost' IDENTIFIED BY 'PASSWORD_DB_KUAT';
GRANT ALL PRIVILEGES ON gastra.* TO 'gastra'@'localhost';
FLUSH PRIVILEGES;
EXIT;
```

Gunakan password acak panjang (misalnya hasil `openssl rand -hex 16`). Password yang sama ditulis di `.env` VPS.

## 6. Deploy Aplikasi

### 6.1 Clone repository

```bash
su - deploy
git clone https://github.com/lutfi-rpi5/gastra-app.git /home/deploy/gastra
cd /home/deploy/gastra
```

Repository bersifat public sehingga VPS tidak membutuhkan Deploy Key/PAT untuk `git pull`.

### 6.2 Buat `.env` production

```bash
cd /home/deploy/gastra
nano .env
chmod 600 .env
```

Isi `.env`:

```env
DATABASE_URL="mysql://gastra:PASSWORD_DB_KUAT@127.0.0.1:3306/gastra"
PORT=3006
BASE_URL="https://gastra.website"
SESSION_SECRET="GANTI_DENGAN_HASIL_OPENSSL_RAND_HEX_32"
MQTT_HOST="broker.avisha.id"
MQTT_PORT_TCP=1883
MQTT_PORT_SSL=8883
MQTT_PORT_WS=8083
MQTT_PORT_WSS=8084
MQTT_URL="broker.avisha.id"
MQTT_USERNAME="ISI_USERNAME_MQTT"
MQTT_PASSWORD="ISI_PASSWORD_MQTT"
MQTT_TOPIC_DATA="ISI_PREFIX/gastra/lpg/data"
MQTT_TOPIC_STATUS="ISI_PREFIX/gastra/lpg/status"
MQTT_TOPIC_ENV="ISI_PREFIX/gastra/lpg/env"
MQTT_TOPIC_CONFIG="ISI_PREFIX/gastra/lpg/config"
MQTT_TOPIC_CONFIG_ACK="ISI_PREFIX/gastra/lpg/config/ack"
TEMP_GAUGE_MAX_C=50
GAS_NOMINAL_KG=3
VAPID_PUBLIC_KEY="GANTI_VAPID_PUBLIC_KEY"
VAPID_PRIVATE_KEY="GANTI_VAPID_PRIVATE_KEY"
VAPID_SUBJECT="mailto:admin@example.com"
```

Generate secret:

```bash
openssl rand -hex 32
```

Generate VAPID key untuk Web Push (cukup sekali per server, lalu masukkan ke `.env`):

```bash
cd /home/deploy/gastra
node -e "const wp=require('web-push'); const k=wp.generateVAPIDKeys(); console.log(k)"
```

Gunakan `127.0.0.1` (bukan `localhost`) di `DATABASE_URL` agar tidak terkena masalah resolusi IPv6 di Linux.

### 6.3 Install dependency dan inisialisasi database

Jalankan sebagai user `deploy`:

```bash
cd /home/deploy/gastra
npm ci --no-audit --no-fund
npx prisma generate --schema=src/prisma/schema.prisma
npx prisma migrate deploy --schema=src/prisma/schema.prisma
SEED_ADMIN_PASS='PASSWORD_ADMIN_AWAL' npm run seed
```

Catatan:
- `prisma generate` wajib dijalankan di VPS Linux karena engine Prisma berbeda dengan Windows.
- `prisma migrate deploy` hanya menerapkan migration yang belum ada; aman dijalankan berulang.
- `npm run seed` hanya untuk inisialisasi database baru; jangan jalankan ulang untuk mengubah password admin.

### 6.4 Service systemd

Buat `/etc/systemd/system/gastra.service`:

```ini
[Unit]
Description=GASTRA Web Application (Node.js)
After=network-online.target mysql.service
Wants=network-online.target
Requires=mysql.service

[Service]
Type=simple
User=deploy
Group=deploy
WorkingDirectory=/home/deploy/gastra
ExecStart=/usr/bin/node /home/deploy/gastra/index.js
Restart=always
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=15
SyslogIdentifier=gastra
StandardOutput=journal
StandardError=journal
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

Aktifkan:

```bash
systemctl daemon-reload
systemctl enable --now gastra
systemctl status gastra --no-pager
```

Service sudah `enabled` sehingga otomatis jalan lagi setelah VPS reboot/maintenance provider.

### 6.5 Nginx reverse proxy

Buat `/etc/nginx/sites-available/gastra`:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name gastra.website;

    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:3006;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 60s;
    }
}
```

Aktifkan:

```bash
ln -sf /etc/nginx/sites-available/gastra /etc/nginx/sites-enabled/gastra
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx
systemctl reload nginx
```

Header `Upgrade` dan `Connection` diperlukan untuk Socket.IO (dashboard realtime).

### 6.6 HTTPS Let's Encrypt

Pastikan DNS `gastra.website` sudah mengarah ke `103.245.38.67`, lalu:

```bash
certbot --nginx -d gastra.website --redirect
certbot renew --dry-run
```

Verifikasi:

```bash
curl -I https://gastra.website/login
```

### 6.7 Script deploy

Buat `/home/deploy/deploy-gastra.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
cd /home/deploy/gastra
git pull --ff-only origin main
npm ci --no-audit --no-fund
npx prisma generate --schema=src/prisma/schema.prisma
npx prisma migrate deploy --schema=src/prisma/schema.prisma
sudo /usr/bin/systemctl restart gastra
sleep 2
systemctl is-active --quiet gastra || {
  echo "Service gagal start. Log terakhir:"
  journalctl -u gastra -n 50 --no-pager
  exit 1
}
systemctl status gastra --no-pager -l | head -15
```

Izin:

```bash
chown deploy:deploy /home/deploy/deploy-gastra.sh
chmod 750 /home/deploy/deploy-gastra.sh
```

Izinkan user `deploy` restart service tanpa password:

```bash
cat > /etc/sudoers.d/gastra-deploy <<'EOF'
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart gastra
EOF
chmod 440 /etc/sudoers.d/gastra-deploy
visudo -cf /etc/sudoers.d/gastra-deploy
```

### 6.8 Backup harian

Buat `/home/deploy/.my.cnf` (mode 600, milik `deploy`):

```ini
[client]
user=gastra
password=PASSWORD_DB_KUAT
host=127.0.0.1
```

Buat `/home/deploy/backup-gastra.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
cd /home/deploy
mkdir -p /home/deploy/backups
mysqldump --defaults-extra-file=/home/deploy/.my.cnf --no-tablespaces --single-transaction --routines --triggers gastra | gzip > /home/deploy/backups/gastra-$(date +%F-%H%M).sql.gz
find /home/deploy/backups -type f -name 'gastra-*.sql.gz' -mtime +14 -delete
```

Cron `/etc/cron.d/gastra-backup`:

```cron
15 2 * * * deploy /home/deploy/backup-gastra.sh >> /home/deploy/backups/backup.log 2>&1
```

## 7. Akses SSH

SSH key untuk user `deploy` dan `root` sudah dipasang:

```powershell
ssh -i "$env:USERPROFILE\.ssh\gastra_vps" deploy@103.245.38.67
```

Password root tetap tersedia; untuk keamanan jangka panjang gunakan SSH key dan nonaktifkan login password setelah yakin key berfungsi.

## 8. Update Website dari Laptop Development

### 8.1 Di laptop (edit & commit)

```powershell
cd "D:\project web\gastra\app"
git add .
git commit -m "deskripsi perubahan"
git push origin main
```

### 8.2 Deploy ke VPS

Dari laptop:

```powershell
ssh -i "$env:USERPROFILE\.ssh\gastra_vps" deploy@103.245.38.67 "bash /home/deploy/deploy-gastra.sh"
```

Atau login ke VPS lalu:

```bash
sudo -iu deploy
bash /home/deploy/deploy-gastra.sh
```

Script akan menjalankan: `git pull` → `npm ci` → `prisma generate` → `prisma migrate deploy` → `systemctl restart gastra` → cek status service.

Catatan penting:
- Jangan jalankan `npm run dev` di VPS production.
- `.env` tidak ikut Git. Jika mengubah `.env` di VPS, cukup `sudo systemctl restart gastra`.
- Jangan menjalankan aplikasi web yang sama di laptop development bersamaan dengan production jika memakai broker MQTT dan topik yang sama, karena keduanya akan publish config retained dan saling menimpa.
- Setelah update, cek `journalctl -u gastra -n 50 --no-pager` dan buka `https://gastra.website`.

## 8A. Testing Development Tanpa Mengganggu Production

ESP32 tetap memakai topik production dan tidak perlu di-upload ulang. Web dev tetap membaca data sensor production, tetapi publish config/ambang diarahkan ke topik dev agar tidak menimpa config retained perangkat asli.

Di `.env` laptop development:

```env
MQTT_TOPIC_DATA="lutfiianendiPertamina/gastra/lpg/data"
MQTT_TOPIC_STATUS="lutfiianendiPertamina/gastra/lpg/status"
MQTT_TOPIC_ENV="lutfiianendiPertamina/gastra/lpg/env"
MQTT_TOPIC_CONFIG="lutfiianendiPertamina/gastra/lpg/dev/config"
MQTT_TOPIC_CONFIG_ACK="lutfiianendiPertamina/gastra/lpg/dev/config/ack"
```

Hasil:
- Dev menerima data sensor/status/env asli dari perangkat.
- Perubahan ambang dari dev hanya dikirim ke topik dev, tidak mengubah perangkat production.
- Production tetap memakai topik `.../gastra/lpg/config` dan `.../config/ack`.
- Jangan menjalankan app dev bersamaan dengan production jika `.env` dev masih memakai topik config production.

## 8B. Notifikasi Web Push

Notifikasi status gas memakai Web Push (VAPID) sehingga notifikasi tetap masuk meskipun tab browser ditutup.

- Service Worker: `/sw.js`
- Subscription browser disimpan di tabel `push_subscriptions` melalui `POST /api/push/subscribe`.
- Pengaturan di halaman **Pengaturan → Notifikasi Web Push**:
  - aktif/nonaktif notifikasi status gas;
  - mode **sekali saja** atau **berulang** saat WASPADA/BAHAYA;
  - interval pengulangan 1–86400 detik;
  - tombol **Aktifkan di Browser Ini**, **Test Notifikasi**, dan **Nonaktifkan di Browser Ini**.
- Saat status kembali AMAN dari WASPADA atau BAHAYA, server mengirim notifikasi pemulihan.
- Production wajib HTTPS (sudah disiapkan Nginx + Let's Encrypt) dan `.env` harus berisi `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
- Setelah update kode yang menambah migration/tabel notifikasi, jalankan deploy script (otomatis `npx prisma migrate deploy`) lalu restart service.

## 9. Troubleshooting

### 9.1 Website tidak bisa dibuka / DNS masih ke halaman parking

**Gejala:** `nslookup gastra.website` mengembalikan `103.163.138.39` (parking Jagoan Hosting), bukan `103.245.38.67`.

**Solusi:** ubah record `A` domain `gastra.website` di panel DNS Jagoan Hosting ke `103.245.38.67`, tunggu propagasi, lalu tes:

```bash
nslookup gastra.website 1.1.1.1
curl -I http://gastra.website/login
```

Jika DNS sudah benar tetapi Certbot gagal, cek port 80 terbuka:

```bash
ufw status
curl -I http://gastra.website/login
```

### 9.2 HTTP 502 Bad Gateway

**Gejala:** Nginx merespons `502 Bad Gateway`.

**Penyebab:** aplikasi Node mati, crash, atau port `3006` tidak listen.

**Perintah diagnosa:**

```bash
systemctl status gastra --no-pager -l
journalctl -u gastra -n 100 --no-pager
ss -tlnp | grep 3006
curl -s -o /dev/null -w "%{http_code}\n" -H 'Host: gastra.website' http://127.0.0.1:3006/login
```

**Solusi:**

```bash
sudo systemctl restart gastra
```

Jika masih gagal, baca error di journal (biasanya `.env`, database, atau Prisma).

### 9.3 Gagal start: `SESSION_SECRET wajib diisi di .env`

**Penyebab:** `.env` tidak ada atau `SESSION_SECRET` kosong.

**Solusi:**

```bash
cd /home/deploy/gastra
grep -E 'SESSION_SECRET|DATABASE_URL' .env
```

Pastikan `.env` ada, milik `deploy:deploy`, mode `600`, lalu restart:

```bash
sudo chown deploy:deploy .env
sudo chmod 600 .env
sudo systemctl restart gastra
```

### 9.4 Prisma error: `Environment variable not found: DATABASE_URL` atau engine error

**Solusi:** jalankan dari direktori aplikasi agar `.env` terbaca, lalu generate ulang engine Linux:

```bash
cd /home/deploy/gastra
npx prisma generate --schema=src/prisma/schema.prisma
npx prisma migrate deploy --schema=src/prisma/schema.prisma
```

Jangan menyalin folder `node_modules` dari Windows ke VPS.

### 9.5 MySQL: `Access denied for user 'gastra'@'localhost'`

**Solusi:** cocokkan password di `.env` dengan user MySQL, lalu reset grant:

```bash
mysql --protocol=socket -uroot
```

```sql
ALTER USER 'gastra'@'localhost' IDENTIFIED BY 'PASSWORD_DB_BARU';
GRANT ALL PRIVILEGES ON gastra.* TO 'gastra'@'localhost';
FLUSH PRIVILEGES;
```

Update `DATABASE_URL` di `.env` dan `/home/deploy/.my.cnf`, lalu restart:

```bash
sudo systemctl restart gastra
```

### 9.6 Service tidak jalan setelah VPS reboot

**Cek:**

```bash
systemctl is-enabled gastra
systemctl is-active gastra
journalctl -u gastra -b -n 100 --no-pager
```

Jika `enabled` tetapi `inactive`, lihat error di journal. Aktifkan ulang:

```bash
systemctl enable --now gastra
```

Catatan: PM2 sempat dicoba untuk auto-start, tetapi unit `pm2-deploy.service` gagal (`Result: protocol`, PID file tidak dibuat saat daemon sudah berjalan). Solusi final yang dipakai adalah service systemd native `gastra.service` di atas.

### 9.7 `EADDRINUSE` port 3006 sudah dipakai

**Cek proses pemakai port:**

```bash
ss -tlnp | grep 3006
```

**Solusi:** hentikan proses lama (misalnya sisa PM2/node manual), lalu restart service:

```bash
sudo systemctl restart gastra
```

Pastikan hanya satu proses yang berjalan.

### 9.8 Socket.IO / data realtime tidak update

**Cek:** pastikan Nginx meneruskan header WebSocket (`Upgrade` dan `Connection`), lalu reload:

```bash
nginx -t && systemctl reload nginx
```

Cek juga koneksi MQTT di log:

```bash
journalctl -u gastra -n 50 --no-pager | grep -i mqtt
```

Jika web dev dan production memakai topik MQTT sama secara bersamaan, hentikan salah satunya.

### 9.9 `npm ci` gagal / VPS kehabisan memori

**Solusi:** pastikan swap aktif:

```bash
free -h
swapon --show
```

Jika belum ada, buat swap 2 GB seperti bagian instalasi.

### 9.10 `git push` ditolak: `receiving end does not support this repository's hash algorithm`

**Penyebab:** repo GitHub dibuat dengan SHA-256 sedangkan repo lokal SHA-1.

**Solusi:** buat ulang repo GitHub dengan format default SHA-1 (repo kosong), lalu push ulang:

```bash
git push -u origin main
```

### 9.11 `git pull` gagal karena perubahan lokal di VPS

**Cek:**

```bash
cd /home/deploy/gastra
git status
```

**Solusi:** jangan edit file langsung di VPS. Jika ada perubahan lokal yang tidak disengaja:

```bash
git restore .
git pull --ff-only origin main
```

### 9.12 Web Push: `Web Push belum dikonfigurasi di server (VAPID key kosong)`

**Penyebab:** `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` belum diisi di `.env` atau service belum di-restart.

**Solusi:** generate VAPID key, tambahkan ke `.env`, lalu restart:

```bash
cd /home/deploy/gastra
node -e "const wp=require('web-push'); console.log(wp.generateVAPIDKeys())"
sudo systemctl restart gastra
```

Cek konfigurasi lewat halaman Pengaturan; gunakan HTTPS saat mengaktifkan Web Push di browser.

### 9.13 Backup gagal: `Access denied; you need (at least one of) the PROCESS privilege(s)`

**Penyebab:** `mysqldump` MySQL 8 mencoba membaca tablespace, sedangkan user aplikasi tidak punya privilege `PROCESS`.

**Solusi:** tambahkan `--no-tablespaces` setelah `--defaults-extra-file` (opsi `--defaults-extra-file` wajib menjadi argumen pertama):

```bash
mysqldump --defaults-extra-file=/home/deploy/.my.cnf --no-tablespaces --single-transaction --routines --triggers gastra | gzip > /home/deploy/backups/gastra-$(date +%F-%H%M).sql.gz
```

Pastikan juga script diawali `cd /home/deploy` agar cron/deploy tidak gagal mengakses working directory `/root`.

### 9.14 Rollback cepat ke commit sebelumnya

```bash
cd /home/deploy/gastra
git log --oneline -5
git reset --hard <commit_sebelumnya>
npm ci --no-audit --no-fund
npx prisma generate --schema=src/prisma/schema.prisma
sudo systemctl restart gastra
```

Hati-hati: rollback database tidak otomatis; restore dari backup jika migration berubah.

## 10. Verifikasi Setelah Deploy/Reboot

```bash
systemctl is-active mysql nginx gastra
ss -tlnp | grep -E ':80 |:443 |:3006 '
curl -I https://gastra.website/login
journalctl -u gastra -n 50 --no-pager
```

Di browser buka `https://gastra.website`, login dengan akun admin, lalu segera ganti password awal. Password awal tersimpan di `/root/gastra-credentials.txt` (mode 600).
