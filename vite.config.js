import { defineConfig } from "vite";

export default defineConfig({
  build: {
    target: "es2015",
    rollupOptions: {
      input: { main: "index.html", host: "host.html" },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/search": "http://localhost:8123",
      "/qr": "http://localhost:8123",
      "/ws": { target: "ws://localhost:8123", ws: true },
      // rota do telão em dev
      "^/$": "http://localhost:8123",
      "^/m$": "http://localhost:8123",
    },
  },
  plugins: [{
    name: "dev-routes",
    configureServer(s) {
      s.middlewares.use((req, res, next) => {
        if (req.url === "/") req.url = "/host.html";
        if (req.url === "/m") req.url = "/index.html";
        next();
      });
    },
  }],
});
