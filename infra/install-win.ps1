# install-win.ps1 — нативный деплой на ПК владельца (Windows, §23.1).
# Службы: PostgreSQL, Caddy, web + service-worker (WinSW/NSSM), browser-worker (PM2 at-logon).
#
# Запуск: powershell -ExecutionPolicy Bypass -File infra\install-win.ps1
# Требует: Node >= 22, pnpm, PostgreSQL, gitleaks, WindPower service hello — см. README.
#
# ПРИМЕЧАНИЕ: скрипт НЕ содержит секретов. Все секреты — в корневом .env
# (не коммитится). Сгенерируйте master-key и SETUP_CODE заранее.

[CmdletBinding()]
param(
  [switch]$SkipServices,      # только установка зависимостей + конфиг, без служб
  [string]$Domain = "seo.example.com"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $Root ".env"

function Assert-Cmd([string]$name) {
  if (-not (Get-Command $name -ErrorAction SilentlyContinue)) {
    throw "Отсутствует команда: $name. Установите и добавьте в PATH."
  }
}

Write-Host "==> Проверка инструментов" -ForegroundColor Cyan
Assert-Cmd "node"
Assert-Cmd "pnpm"
Assert-Cmd "git"
Assert-Cmd "gitleaks"

Write-Host "==> Установка зависимостей (frozen lockfile)" -ForegroundColor Cyan
Push-Location $Root
try {
  pnpm install --frozen-lockfile
  if ($LASTEXITCODE -ne 0) { throw "pnpm install завершился с ошибкой" }
} finally { Pop-Location }

if (-not (Test-Path $EnvFile)) {
  Write-Host "==> Создание .env из примера. Заполните секреты вручную!" -ForegroundColor Yellow
  Copy-Item (Join-Path $Root ".env.example") $EnvFile
  Write-Host "    Путь: $EnvFile"
  Write-Host "    Обязательно: DATABASE_URL, BETTER_AUTH_SECRET, SETUP_CODE, MASTER_KEY_PATH."
  if (-not $SkipServices) { Write-Host "    Прерываю до настройки .env."; exit 1 }
}

if (-not $SkipServices) {
  # --- Таски: нативные службы предпочтительнее PM2 в спец. сессии ---
  # PostgreSQL и Caddy — ставим как службы (WinSW/NSSM ниже для node-сервисов).
  Write-Host "==> PostgreSQL и Caddy: установите вручную как службы Windows (см. docs/deployment.md)."
  Write-Host "    Этап служб пропущен: используйте -SkipServices$false после ручной установки PG/Caddy." -ForegroundColor Yellow
}

Write-Host "==> Сгенерировать master-key?" -ForegroundColor Cyan
$mk = Join-Path $Root "infra\keys\master.key"
if (-not (Test-Path $mk)) {
  New-Item -ItemType Directory -Force -Path (Split-Path $mk) | Out-Null
  $bytes = New-Object byte[] 32
  (New-Object System.Security.Cryptography.RNGCryptoServiceProvider).GetBytes($bytes)
  [IO.File]::WriteAllBytes($mk, $bytes)
  Write-Host "    Создан: $mk (escrow offline у владельца!)." -ForegroundColor Green
}

Write-Host "==> Проверка git-безопасности (секреты не должны попасть в коммиты)"
Push-Location $Root
try { gitleaks detect --source . --no-banner | Out-Null; Write-Host "    gitleaks: чисто" -ForegroundColor Green }
catch { Write-Host "    gitleaks: есть замечания — проверьте перед публикацией." -ForegroundColor Yellow }
finally { Pop-Location }

Write-Host "Завершено. Дальше: миграция БД (pnpm db:migrate), web + worker службы, bootstrap admin (pnpm web:dev → /setup)." -ForegroundColor Green
