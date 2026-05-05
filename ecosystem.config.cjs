// PM2 config for the multiplayer 3D Monopoly server.
// Client is a static SPA built by Vite — nginx serves /opt/monopoly/client/dist.
module.exports = {
  apps: [
    {
      name: "monopoly-server",
      cwd: "/opt/monopoly/server",
      script: "dist/index.js",
      autorestart: true,
      max_memory_restart: "256M",
      env: {
        NODE_ENV: "production",
        PORT: "4101",
        // Phase 28: enable debug socket hooks for E2E QA. Safe: scoped to caller room.
        MONOPOLY_DEBUG: "1",
      },
    },
  ],
};
