// ecosystem.browser.config.cjs — PM2 для browser-worker (§23.1).
// Один процесс browser-worker в интерактивной пользовательской сессии
// (Windows: Task Scheduler at-logon → pm2 resurrect; Linux: systemd user unit).
// Требует шифрованный том под профили: BROWSER_VOLUME_ENCRYPTED=1 (§28.42).
// Переменные берутся из окружения сессии; секреты в .env, не здесь.

module.exports = {
  apps: [
    {
      name: "browser-worker",
      script: "apps/worker/src/run.ts",
      interpreter: "node",
      interpreterArgs: "--import tsx",
      cwd: __dirname + "/..",
      env: {
        WORKER_LANE: "browser",
        BROWSER_VOLUME_ENCRYPTED: "1",
        NODE_ENV: "production",
      },
      // Папки состояния/логов PM2 вне git.
      out_file: "logs/pm2/browser-worker.out.log",
      error_file: "logs/pm2/browser-worker.err.log",
      merge_logs: true,
      time: true,
      max_memory_restart: "1G",
      autorestart: true,
      // Graceful: PM2 отправляет SIGTERM, worker сам дренирует (§worker graceful).
      kill_timeout: 40000,
      listen_timeout: 5000,
      // Не форкать процесс при простое: PM2 не restarts idle.
      min_uptime: "20s",
    },
  ],
};
