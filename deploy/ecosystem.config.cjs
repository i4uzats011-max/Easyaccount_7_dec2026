const fs = require("fs");
const path = require("path");

function loadDotEnvLocal() {
  const envPath = path.join("/var/www/myaccount-erp-v2", ".env.local");
  const out = {};
  if (!fs.existsSync(envPath)) return out;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

const fileEnv = loadDotEnvLocal();

module.exports = {
  apps: [
    {
      name: "myaccount-v2",
      cwd: "/var/www/myaccount-erp-v2",
      script: "node_modules/next/dist/bin/next",
      args: "start -p 3001 -H 127.0.0.1",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      max_memory_restart: "3G",
      env: {
        ...fileEnv,
        NODE_ENV: "production",
        PORT: "3001",
        TZ: fileEnv.TZ || "Asia/Kolkata",
        VPS_STORAGE_DIR: fileEnv.VPS_STORAGE_DIR || "/var/www/myaccount-erp-v2/storage/uploads",
        VPS_BACKUP_DIR: fileEnv.VPS_BACKUP_DIR || "/var/backups/myaccount-postgres",
        VPS_HOST_LABEL: fileEnv.VPS_HOST_LABEL || "Hostinger VPS Local Vault",
        OLLAMA_BASE_URL: fileEnv.OLLAMA_BASE_URL || "http://127.0.0.1:11434",
        OLLAMA_MODEL: fileEnv.OLLAMA_MODEL || "myaccount-ca-gemma",
        OLLAMA_FALLBACK_MODELS:
          fileEnv.OLLAMA_FALLBACK_MODELS ||
          "gemma4:e4b,llama3.1:8b,qwen2.5:3b,gemma2:2b,gemma4:31b",
      },
      out_file: "/var/log/pm2/myaccount-v2-out.log",
      error_file: "/var/log/pm2/myaccount-v2-err.log",
      merge_logs: true,
    },
  ],
};
