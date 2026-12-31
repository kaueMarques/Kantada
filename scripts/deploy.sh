#!/usr/bin/env bash
# 🦀 Kantada da Galera — deploy completo em 1 script
# Uso (na sua máquina, apontando pra VPS):
#   ./scripts/deploy.sh root@SEU-IP
#
# O que faz, na ordem:
#   1. Instala Node 22 (traz o SQLite embutido node:sqlite — o "banco de dados",
#      sem serviço externo), ffmpeg, nginx, git e yt-dlp (baixa os vídeos do YouTube)
#   2. Clona este repositório em /opt/kantada e roda o build
#   3. Cria o banco (cantada.db) com permissões corretas e gera senha do mestre
#      aleatória em /etc/kantada/env (FORA do repositório — nada sobe pro git)
#   4. Configura o nginx (porta 80, WebSocket, streaming de vídeo com Range)
#   5. Instala o serviço systemd (auto-restart em queda) e sobe tudo
#
# Requisitos: SSH root no host com sua chave (~/.ssh/id_ed25519_kantada por
# padrão, troque com SSH_KEY=... ./scripts/deploy.sh ...)
set -euo pipefail

HOST="${1:?uso: ./scripts/deploy.sh root@SEU-IP}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519_kantada}"
RUN="ssh -i $SSH_KEY -o StrictHostKeyChecking=accept-new $HOST"

echo "🦀 Deployando Kantada da Galera em $HOST …"

$RUN 'bash -s' <<'REMOTE'
set -euo pipefail

echo "== 1/5 Pacotes: Node 22 (com SQLite embutido), ffmpeg, nginx, git, yt-dlp =="
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates git ffmpeg nginx python3-pip >/dev/null
if ! node -v 2>/dev/null | grep -q "^v22"; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
node -v
pip install --quiet --break-system-packages "yt-dlp[default]" 2>/dev/null || pip3 install --quiet --break-system-packages "yt-dlp[default]"
yt-dlp --version

echo "== 2/5 Código + build =="
mkdir -p /opt/kantada
if [ -d /opt/kantada/.git ]; then
  cd /opt/kantada && git pull --quiet
else
  git clone --quiet https://github.com/kaueMarques/Kantada.git /opt/kantada
  cd /opt/kantada
fi
npm install --no-audit --no-fund --quiet
npm run build --quiet

echo "== 3/5 Banco de dados + credenciais (fora do repositório) =="
mkdir -p /opt/kantada/media /etc/kantada
[ -f /opt/kantada/cantada.db ] || touch /opt/kantada/cantada.db
chmod 750 /opt/kantada && chmod 660 /opt/kantada/cantada.db
if [ ! -f /etc/kantada/env ]; then
  PASS=$(tr -dc A-Za-z0-9 </dev/urandom | head -c 12)
  printf 'ADMIN_USER=kaue\nADMIN_PASS=%s\n' "$PASS" > /etc/kantada/env
  chmod 600 /etc/kantada/env
  echo "   senha do mestre gerada: $PASS  (guarde! está em /etc/kantada/env)"
fi

echo "== 4/5 nginx na porta 80 (WebSocket + Range/streaming) =="
cat > /etc/nginx/sites-available/kantada <<'NGINX'
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
server {
  listen 80 default_server;
  client_max_body_size 0;
  location / {
    proxy_pass http://127.0.0.1:55555;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_set_header Host $host;
    proxy_read_timeout 3600;
    proxy_send_timeout 3600;
  }
}
NGINX
ln -sf /etc/nginx/sites-available/kantada /etc/nginx/sites-enabled/kantada
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx 2>/dev/null || systemctl restart nginx

echo "== 5/5 Serviço systemd =="
cat > /etc/systemd/system/kantada.service <<'UNIT'
[Unit]
Description=Kantada da Galera
After=network.target
[Service]
WorkingDirectory=/opt/kantada
EnvironmentFile=/etc/kantada/env
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now kantada
sleep 1

IP=$(curl -s --max-time 4 ifconfig.me || echo SEU-IP)
echo ""
echo "🦀 PRONTO!"
echo "   Telão (TV):    http://$IP/"
echo "   Celulares:     http://$IP/m"
echo "   Senha mestre:  ver /etc/kantada/env"
echo "   Logs:          journalctl -u kantada -f"
REMOTE

echo ""
echo "✅ Deploy concluído em $HOST"
