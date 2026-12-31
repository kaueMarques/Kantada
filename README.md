# 🦀 Kantada da Galera

Sistema de karaokê em rede para festas: a TV (telão) projeta o vídeo com a legenda sincronizada, e os convidados controlam tudo pelo celular — buscando músicas no YouTube, montando a fila, cantando pelo microfone do celular, trocando mensagens e votando no final de cada música.

**Layout de praia**, mascote Sirí (caranguejo), feito pra rodar em uma VPS barata (~1 GB RAM) e ser acessado por qualquer navegador — inclusive navegadores antigos de Smart TV Samsung (Tizen 2.4).

---

## Como funciona

```
                 ┌──────────────────────┐
   VPS (Node 22) │  Kantada da Galera   │
                 │  porta 80 (nginx)    │
                 └──────┬───────┬───────┘
                        │       │
          ┌─────────────┘       └─────────────┐
          ▼                                   ▼
   📺 TELÃO (TV)                      📱 CELULARES (QR code)
   http://SEU-IP/                     http://SEU-IP/m
   - vídeo fullscreen                 - busca no YouTube
   - legenda karaoke sincronizada     - fila / times / votação
   - placar dos times                 - mic do celular (na sua vez)
   - fila + chat + QR                 - emojis que sobem na TV
   - controles do mestre              - chat da party
                                      - karaokês prontos (cache)
```

### Fluxo da festa
1. O mestre loga no telão (`/login` — usuário e senha definidos no servidor)
2. Celulares escaneiam o **QR code** na tela → entram com um nome → escolhem time
3. Cada um busca a música no YouTube pela aba **Buscar** → envia pra fila
4. O servidor **baixa o clipe** (yt-dlp → mp4 H.264 720p com faststart) e a **letra sincronizada** (LRCLIB)
5. A fila gira: countdown "🎤 vez de Fulano" → vídeo toca na TV com a legenda amarela
6. Sem microfone? O cantor liga o **mic do celular** na aba 🎤 — a voz sai na TV (só na vez dele)
7. No fim da música, **15s de votação**: cada celular dá uma nota; o telão soma e mostra o resultado
8. Times competem — placar sempre à esquerda do telão

---

## Rotas

| Rota | O que é |
|---|---|
| `/` | **Telão** — a TV. Abre em modo exibição sempre; com login, ganha os controles |
| `/m` | **Celulares** — o QR aponta pra cá (6 abas: Buscar, Fila, Times, Mic, Interagir, Chat) |
| `/mestre` | **Painel do mestre** — login de sessão; ativar/desativar o sistema, zerar placar, limpar tudo |
| `/login` | Login do mestre (também loga o telão como host, com controles) |
| `/qr` | QR code puro (SVG), se precisar |

## Telão — controles na tela (só com login do mestre)

| Botão | Função |
|---|---|
| ▶ | Toca a próxima da fila; fila vazia → pega um karaokê já baixado; tocando → retoma |
| 🕘 | **Repetir a última colocada na fila** (funciona mesmo depois de tocada) |
| ⏭ | Pular a música atual |
| 🅐 | Liga/desliga a legenda do sistema |
| CC | Liga/desliga a legenda do YouTube (quando aplicável) |
| ⛶ | Tela cheia (qualquer toque na tela também ativa) |
| 🔄 | Recarregar |
| ⚡ | Reinício completo: limpa cache/PWA e pega updates |
| 👁 | Atualizações chegando (piscada) + toggle HUD (esconde fila/placar/chat) |

Na **fila** do telão, cada item tem um **▶** que toca aquela música na hora.

## Celular — abas

| Aba | O que tem |
|---|---|
| 🔍 Buscar | Busca no YouTube (via yt-dlp) ou cola um link |
| 📋 Fila | Fila em cards, botão tocar, entrar/sair dos cantores, voto de pulada, limpar |
| 👥 Times | Modo de jogo (solo/competitivo/times) com aprovação, escolha de time, placar |
| 🎤 Mic | Permissão do mic + ligar voz (só transmite na sua vez) + letra em tempo real |
| ✨ Interagir | Emojis que sobem na TV, efeitos sonoros, mensagem pro telão, toggle de legenda |
| 🎬 Karaokês | O que já está baixado no servidor — toca na hora |
| 💬 Chat | Chat da party |

## Instalação (VPS Ubuntu/Debian)

```bash
# 1. Dependências
sudo apt update && sudo apt install -y nginx ffmpeg python3-pip
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
pip install --user --break-system-packages "yt-dlp[default]"

# 2. Código
sudo mkdir -p /opt/kantada && sudo chown $USER /opt/kantada
git clone https://github.com/kaueMarques/Kantada.git /opt/kantada
cd /opt/kantada && npm ci && npm run build

# 3. Serviço (systemd)
sudo tee /etc/systemd/system/kantada.service <<'UNIT'
[Unit]
Description=Kantada da Galera
After=network.target
[Service]
WorkingDirectory=/opt/kantada
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl enable --now kantada

# 4. Nginx na porta 80 (reverse proxy + WebSocket + streaming de vídeo)
sudo tee /etc/nginx/sites-available/kantada <<'NGINX'
server {
  listen 80 default_server;
  client_max_body_size 0;
  location / {
    proxy_pass http://127.0.0.1:55555;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
  }
}
NGINX
sudo ln -sf /etc/nginx/sites-available/kantada /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
```

Abra `http://IP-DA-VPS/` na TV e `http://IP-DA-VPS/m` no celular.

> **Microfone do celular:** navegadores só liberam o microfone em **HTTPS**. Sem domínio/certificado, gere um auto-assinado (`openssl req -x509 -newkey rsa:2048 -nodes -days 365 -keyout /etc/ssl/kantada.key -out /etc/ssl/kantada.crt -subj "/CN=kantada"`), aponte o nginx `listen 443 ssl` para ele e acesse `https://…` — o celular vai avisar do certificado (avançado → prosseguir), uma vez só.

## Configuração

| O que | Onde | Padrão |
|---|---|---|
| Login do mestre | `/etc/kantada/env` na VPS (fora do repo) | `ADMIN_USER` / `ADMIN_PASS` via env |
| Porta do app | `server.js` → `PORT` | `55555` |
| Limite da fila pré-baixada | `server.js` → `DL_CAP` | 10 músicas |
| Teto do cache de vídeos | `server.js` → `DL_LIMIT` | 5 GB (poda em 4.5 GB) |
| Times | `server.js` → `TEAM_A`/`TEAM_B` | Golfinhos 🐬 / Caranguejos 🦀 |
| Karaokês pré-carregados | `server.js` → `PRELOAD` | 10 clássicos BR |
| Votação | `songEnd()` | 15s |

## Compatibilidade

- **Smart TV Samsung (Tizen 2.4/2016+)**: build do telão é **ES5 puro** (sem arrow/const/let — verificado em `dist/tv.js`), vídeo **H.264 Main 720p + AAC + faststart** (spec oficial de 2016). WebSocket com fallback: se o WS da TV falhar, o telão faz **polling a cada 2s** em `/state?since=seq` e nunca interrompe a mídia em execução.
- **Celulares**: qualquer navegador moderno (Android/Chrome, iOS/Safari). Interface estilo Apple, PWA removido a pedido.
- **VPS 1 GB / 2 vCPU**: app usa ~30 MB RAM; o trabalho pesado (decoder) fica nos clientes.

## Arquitetura técnica

- **Sem framework** — vanilla JS, ~2 dependências (`ws`, `qrcode`), build com Vite + esbuild
- **Banco**: SQLite embutido (node:sqlite) — fila, votos, mensagens; sem serviço externo
- **Tempo real**: WebSocket (broadcast por evento) + polling de segurança no telão
- **Mídia**: yt-dlp baixa mp4 720p H.264 → ffmpeg remuxa com `+faststart` → servido com `Range` (206)
- **Letra**: LRCLIB (formato .lrc) → ticker karaoke sincronizado pelo `currentTime` do player
- **Mic**: AudioContext → PCM 16 kHz mono → binário no WS → WebAudio no telão (só o cantor da vez passa pelo servidor)

## Licença
Uso livre para a galera. 🌴
