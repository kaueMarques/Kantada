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

## Instalação — um script, uma linha

Na VPS limpa (Ubuntu 24.04), da sua máquina:

```bash
git clone https://github.com/kaueMarques/Kantada.git kantada
cd kantada
./scripts/deploy.sh root@SEU-IP
```

O script faz TUDO sozinho na VPS remota (via SSH):

1. **Pacotes**: Node 22 (com o **banco de dados SQLite embutido** `node:sqlite` — não existe "servidor de banco" pra instalar, é um arquivo `cantada.db` gerenciado pelo próprio app), ffmpeg, nginx, git e **yt-dlp** (com o solver EJS dos desafios do YouTube)
2. **Código**: clona o repo em `/opt/kantada` e roda o build (telão ES5 pra Tizen + mobile)
3. **Banco + credenciais**: cria `cantada.db` com permissões `660` e gera **senha aleatória do mestre** em `/etc/kantada/env` — arquivo na VPS, nunca no repositório
4. **nginx**: porta 80, proxy de WebSocket, timeouts longos pro streaming de vídeo
5. **systemd**: serviço `kantada` com auto-restart em 3s se cair

Ao final o script imprime os endereços e onde está a senha. Para atualizar depois de um `git pull`: rode o script de novo (é idempotente) — ele reconstrói e reinicia sem perder banco/mídia.

> **Microfone do celular:** navegadores só liberam microfone em HTTPS. Sem domínio, gere um certificado auto-assinado e aponte um `listen 443 ssl` no nginx — o celular avisa do certificado (avançado → prosseguir), uma vez só.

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
