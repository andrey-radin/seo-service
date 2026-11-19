#!/usr/bin/env bash
# ported from seo-center (SHA 459da7977084), .opencode/skills/audit-konkurentov/scripts/setup.sh; see THIRD_PARTY_NOTICES.md
# Установка зависимостей навыка audit-konkurentov (Linux/macOS)
set -e
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"
echo "Устанавливаю зависимости в $DIR ..."
npm install
echo "Готово."
