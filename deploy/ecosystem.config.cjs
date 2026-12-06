// PM2 process file. Keep a single instance: rooms live in process memory.
module.exports = {
  apps: [
    {
      name: "watch-party",
      script: "dist/server/src/index.js",
      instances: 1,
      exec_mode: "fork",
      max_memory_restart: "512M",
      env: {
        NODE_ENV: "production",
        PORT: 3000,
      },
    },
  ],
};
