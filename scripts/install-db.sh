#!/usr/bin/env bash
# Kantada da Galera — provisionamento do banco de dados + dependências na VPS
# Uso: ./scripts/install-db.sh [ usuário@host ]
# O banco é SQLite embutido no Node (node:sqlite) — não há serviço externo.
# Este script instala o Node 22 (que o traz), cria o diretório do banco com
# permissões corretas e o serviço systemd com o arquivo de ambiente.
set -euo pipefail

HOST="${1:-}"
RUN=""; [ -n "$HOST" ] && RUN="ssh -i ~/.ssh/id_ed25519_kantada $HOST"

$RUN 'bash -s' <<'REMOTE'
set -euo pipefail

echo "== 1. Node 22 (traz node:sqlite embutido) =="
if node -v 2>/dev/null | grep -q "^v22"; then
  echo "Node $(node -v) já instalado"
else
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

echo "== 2. Diretório do banco e mídia =="
mkdir -p /opt/kantada/media
touch /opt/kantada/cantada.db
chmod 750 /opt/kantada && chmod 660 /opt/kantada/cantada.db

echo "== 3. Arquivo de ambiente (credenciais FORA do repositório) =="
mkdir -p /etc/kantada
if [ ! -f /etc/kantada/env ]; then
  printf 'ADMIN_USER=kaue\nADMIN_PASS=%s\n' "$(tr -dc A-Za-z0-9 </dev/urandom | head -c 10)" > /etc/kantada/env
  chmod 600 /etc/kantada/env
fi

echo "== 4. Serviço systemd =="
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

echo "== 5. Dependências do app + build =="
cd /opt/kantada
npm ci --omit=dev 2>/dev/null || npm install --omit=dev
npm install --no-save ws qrcode 2>/dev/null || true
npm run build || true

systemctl enable --now kantada 2>/dev/null || systemctl restart kantada
sleep 1
systemctl is-active kantada
echo "== banco pronto: /opt/kantada/cantada.db (SQLite, gerenciado pelo próprio app) =="
REMOTE

echo "Concluído. Senha do mestre em /etc/kantada/env (no host remoto)."
