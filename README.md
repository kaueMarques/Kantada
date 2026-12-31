# 🦀 Kantada da Galera

Karaoke multiusuário pra festa de ano novo: o **telão** (TV) exibe o clipe do YouTube com a **letra sincronizada em tempo real**, os convidados entram pelo **QR code** com o celular, montam a fila, votam, mandam balões e mensagens, formam times e disputam o placar — tudo em tempo real.

Feito para rodar leve em uma VPS de 1 GB: sem framework, sem Docker, banco SQLite embutido no Node.

---

## Telas

### Telão (TV)
| | |
|---|---|
| ![Telão esperando](docs/tv-idle.webp) | ![Telão tocando](docs/tv-playing.webp) |
| **Espera** — QR de entrada, placar, fila e chat | **Tocando** — vídeo fullscreen, HUD translúcido, indicador de conexão |

![Legenda sincronizada](docs/tv-lyrics.webp)
**Legenda karaoke** — linha atual em amarelo, com o nome de quem canta.

### Celular
| Buscar | Fila | Times |
|---|---|---|
| ![Buscar](docs/mobile-busca.png) | ![Fila](docs/mobile-fila.png) | ![Times](docs/mobile-times.png) |

| Mic | Interagir | Karaokês | Chat |
|---|---|---|---|
| ![Mic](docs/mobile-mic.png) | ![Interagir](docs/mobile-interat.png) | ![Karaokês](docs/mobile-karaokes.png) | ![Chat](docs/mobile-chat.png) |

- **Buscar**: pesquisa no YouTube; ao escolher, o servidor baixa o clipe e coloca na fila
- **Fila**: cards com ▶ para tocar na hora, entrar/sair dos cantores, voto pra pular e limpar fila
- **Times**: modo de jogo (solo/competitivo/times), escolha de time e placar
- **Mic**: switch "ligar minha voz" (só na vez de quem canta) e letra da música atual
- **Interagir**: emojis que sobem no telão, balões de mensagem, liga/desliga legenda
- **Karaokês**: tudo que já está baixado no servidor — toca na hora, sem esperar
- **Chat**: mensagens da party + avisos de download

---

## Como funciona

```
        ┌───────────────────────── VPS (191.x — sua) ─────────────────────────┐
        │  server.js (Node 22 + SQLite embutido + WebSocket)                   │
        │  yt-dlp + ffmpeg: baixa clipe 720p H.264 e serve por /media (Range)  │
        └────────┬──────────────────────────────┬──────────────────────────────┘
                 │ WS em tempo real + polling   │ vídeo/áudio stream
        ┌────────▼────────┐            ┌────────▼────────┐
        │   TELÃO (TV)    │            │   CELULARES     │
        │  http://IP/     │            │  http://IP/m    │
        │  video + letra  │◄── WS ─────│  busca, fila,   │
        │  placar, chat   │            │  voto, mic, chat│
        └─────────────────┘            └─────────────────┘
```

1. Convidado escaneia o QR no telão → abre o celular já na party (PWA com cache)
2. Busca a música → servidor **baixa o clipe do YouTube** em background (yt-dlp + ffmpeg, H.264 720p compatível com TVs antigas)
3. Chega a vez → countdown com o nome de quem canta → clipe toca no telão com a letra sincronizada (LRCLIB)
4. Termina → fila com próxima encadeia na hora; fila vazia abre **15s de votação** (nota 1–5 no celular)
5. Notas somam no placar: solo (por pessoa), **times** (Golfinhos × Caranguejos) ou competitivo

## Rotas

| Rota | O que é |
|---|---|
| `/` | Telão — TV, tela de exibição |
| `/m` | Celulares — app completo (QR aponta pra cá) |
| `/qr` | QR code pronto pra exibir |
| `/state?since=N` | Polling de fallback (usado pela TV antiga a cada 2s) |
| `/cached` | Karaokês já baixados (aba Karaokês) |
| `/media/<id>.mp4` | Streaming com Range |

## Controles do telão (topline)

| Botão | Função |
|---|---|
| ▶ | Toca próxima da fila; sem fila, pega um karaokê do servidor |
| 🕘 | Repete a última música pedida (mesmo já tocada) |
| ⏭ | Pula a atual |
| 🅐 | Liga/desliga a legenda |
| ⛶ | Tela cheia (qualquer toque na tela também ativa) |
| ⟳ | Recarrega a página |
| ⚡ | Reinício completo (limpa cache do navegador e pega updates) |
| 👁 | Pisca quando chega atualização pelo polling |

**Canto inferior esquerdo**: indicador `● online · latência · N pessoas` (verde/vermelho) + atalho "tela cheia".

## Instalação (uma VPS nova)

```bash
git clone https://github.com/kaueMarques/Kantada.git && cd Kantada
./scripts/deploy.sh root@SEU-IP
```

O script instala Node 22 (com SQLite embutido), ffmpeg, nginx, yt-dlp (+ solver de assinatura do YouTube), clona o código, cria banco e mídia, gera o `/etc/kantada/env` com **senha do mestre aleatória** (imprime na tela, guarde), configura nginx (WS + streaming) e systemd com auto-restart.

Depois de qualquer mudança: **commit + push em `master`** → o GitHub Actions faz o deploy sozinho na VPS (secret `VPS_SSH_KEY`).

### Ligar/desligar pela issue do GitHub
Abra uma issue com título **`ligar`** ou **`desligar`** (templates prontos): a Action executa na VPS e comenta o resultado na issue (só o dono aciona).

## Configuração

| O quê | Onde | Padrão |
|---|---|---|
| Login do mestre | `/etc/kantada/env` → `ADMIN_USER`/`ADMIN_PASS` | gerado no deploy |
| Porta do app | `server.js` → `PORT` | 55555 |
| Fila pré-baixada | `server.js` → `DL_CAP` | 10 músicas |
| Teto do cache | `server.js` → `MEDIA_MAX`/`MEDIA_SOFT` | 5 GB (apaga antigos a partir de 4.5 GB) |
| Karaokês pré-carregados | `server.js` → `PRESET` | 10 mais cantados do Brasil |
| Votação | `server.js` → `closeVoting` | 15s |

## Compatibilidade

- **TV Samsung Tizen 2.4 (2016)**: telão em ES5 puro, H.264 720p + faststart, polling de 2s como rede de segurança (nunca interrompe a mídia em execução), player nativo fullscreen via `webkitEnterFullscreen`
- **Celulares**: bundle moderno, PWA com service worker, HTTPS auto-assinado pro microfone (navegadores exigem contexto seguro)
- **VPS 1 GB**: ~30 MB de RAM em repouso

## Arquitetura

- **Backend**: Node 22 puro (`http` + `ws` + `node:sqlite`), zero framework
- **Banco**: SQLite (`cantada.db`) — fila, votos, placar, party; coluna `media` aponta pro **path do arquivo** (nunca binário no banco)
- **Mídia**: `media/*.mp4` (yt-dlp → ffmpeg faststart), pruned a 4.5 GB
- **Letra**: LRCLIB (sem API key), LRC sincronizado por `currentTime`
- **Fallback da TV**: `GET /state?since=<seq>` a cada 2s; WS quando disponível

## QA

Suite automatizada (`/tmp/qa2.js` na máquina de dev): 18 verificações — 3 guests + host, fila de 10, mídia e letra sincronizadas, votação com soma, times, modos com aprovação unânime, chat, balões, efeitos, voto de pular, cache, polling e limpeza de fila. Última rodada: **18/18 ✅**.
