#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/alaaeddineben/Whatsap-Soulution.git"
PORT="${PORT:-3000}"

if [ "$(id -u)" -eq 0 ]; then
  SUDO=""
  if [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
    RUN_USER="$SUDO_USER"
    TARGET_HOME="$(getent passwd "$SUDO_USER" | cut -d: -f6)"
    APP_DIR="$TARGET_HOME/whatsap-soulution"
  else
    RUN_USER="root"
    APP_DIR="/opt/whatsap-soulution"
  fi
else
  SUDO="sudo"
  RUN_USER="$(whoami)"
  APP_DIR="$HOME/whatsap-soulution"
fi

run_as_app_user() {
  if [ "$(id -u)" -eq 0 ] && [ "$RUN_USER" != "root" ]; then
    su - "$RUN_USER" -c "$*"
  else
    bash -c "$*"
  fi
}

echo "=== [1/7] Installation des prérequis système ==="
export DEBIAN_FRONTEND=noninteractive
$SUDO apt-get update -y
$SUDO apt-get install -y curl wget git ca-certificates gnupg poppler-utils tesseract-ocr python3

echo "=== [2/7] Installation de Node.js 22 ==="
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/v\([0-9]*\).*/\1/')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
  if [ -n "$SUDO" ]; then $SUDO -E bash /tmp/nodesource_setup.sh; else bash /tmp/nodesource_setup.sh; fi
  rm -f /tmp/nodesource_setup.sh
  $SUDO apt-get install -y nodejs
fi
echo "Node: $(node -v) | NPM: $(npm -v)"

echo "=== [3/7] Installation de Google Chrome / Chromium ==="
CHROME_BIN=""
for p in /usr/bin/google-chrome /usr/bin/chromium /usr/bin/chromium-browser; do
  if [ -x "$p" ]; then CHROME_BIN="$p"; break; fi
done

if [ -z "$CHROME_BIN" ]; then
  ARCH="$(dpkg --print-architecture)"
  if [ "$ARCH" = "amd64" ]; then
    wget -q -O /tmp/google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
    $SUDO apt-get install -y /tmp/google-chrome.deb
    rm -f /tmp/google-chrome.deb
    CHROME_BIN="/usr/bin/google-chrome"
  else
    $SUDO apt-get install -y chromium || $SUDO apt-get install -y chromium-browser
    for p in /usr/bin/chromium /usr/bin/chromium-browser; do
      if [ -x "$p" ]; then CHROME_BIN="$p"; break; fi
    done
  fi
fi
echo "Navigateur détecté : $CHROME_BIN"

echo "=== [4/7] Téléchargement de Whatsap Soulution ==="
if [ -d "$APP_DIR/.git" ]; then
  run_as_app_user "git -C '$APP_DIR' pull --ff-only || true"
else
  $SUDO mkdir -p "$(dirname "$APP_DIR")"
  if [ "$(id -u)" -eq 0 ] && [ "$RUN_USER" != "root" ]; then
    $SUDO chown "$RUN_USER:$RUN_USER" "$(dirname "$APP_DIR")" || true
  fi
  run_as_app_user "git clone '$REPO_URL' '$APP_DIR'"
fi

if [ ! -f "$APP_DIR/.env" ]; then
  cat <<EOF > /tmp/ws_env
PORT=$PORT
CHROME_PATH=$CHROME_BIN
EOF
  $SUDO mv /tmp/ws_env "$APP_DIR/.env"
  $SUDO chown "$RUN_USER:$RUN_USER" "$APP_DIR/.env"
fi

echo "=== [5/7] Installation des dépendances npm ==="
run_as_app_user "cd '$APP_DIR' && npm install --ignore-scripts"

echo "=== [6/7] Configuration de l'accès administrateur ==="
ADMIN_USER="${ADMIN_USER:-}"
ADMIN_PASS="${ADMIN_PASS:-}"

if [ -z "$ADMIN_USER" ] && [ -r /dev/tty ]; then
  while true; do
    printf "Choisissez le nom d'utilisateur admin [admin] : " > /dev/tty
    IFS= read -r ADMIN_USER < /dev/tty || true
    ADMIN_USER="${ADMIN_USER:-admin}"
    if [ "${#ADMIN_USER}" -ge 2 ]; then
      break
    fi
    echo "Le nom d'utilisateur doit contenir au moins 2 caractères." > /dev/tty
  done
fi

if [ -z "$ADMIN_PASS" ] && [ -r /dev/tty ]; then
  while true; do
    printf "Choisissez le mot de passe admin (min. 4 caractères) : " > /dev/tty
    IFS= read -rs ADMIN_PASS < /dev/tty || true
    echo "" > /dev/tty
    if [ "${#ADMIN_PASS}" -lt 4 ]; then
      echo "Le mot de passe doit contenir au moins 4 caractères." > /dev/tty
      continue
    fi
    printf "Confirmez le mot de passe admin : " > /dev/tty
    IFS= read -rs ADMIN_PASS_CONFIRM < /dev/tty || true
    echo "" > /dev/tty
    if [ "$ADMIN_PASS" = "$ADMIN_PASS_CONFIRM" ]; then
      break
    fi
    echo "Les mots de passe ne correspondent pas, veuillez réessayer." > /dev/tty
  done
fi

ADMIN_USER="${ADMIN_USER:-admin}"
if [ -z "$ADMIN_PASS" ]; then
  ADMIN_PASS="admin123"
  echo "Mode non-interactif détecté — mot de passe par défaut appliqué (modifiez-le depuis votre Profil)."
fi

B64_USER="$(printf '%s' "$ADMIN_USER" | base64 -w0)"
B64_PASS="$(printf '%s' "$ADMIN_PASS" | base64 -w0)"
run_as_app_user "cd '$APP_DIR' && PANEL_USER_B64='$B64_USER' PANEL_PASS_B64='$B64_PASS' node --experimental-sqlite src/utils/set-admin.js"
unset ADMIN_PASS ADMIN_PASS_CONFIRM B64_PASS

echo "=== [7/7] Configuration du service systemd ==="
cat <<EOF > /tmp/whatsap-soulution.service
[Unit]
Description=Whatsap Soulution - Panneau d'automatisation WhatsApp
After=network.target

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/node --experimental-sqlite $APP_DIR/app.js
Restart=always
RestartSec=5
TimeoutStopSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF

$SUDO mv /tmp/whatsap-soulution.service /etc/systemd/system/whatsap-soulution.service
$SUDO chown root:root /etc/systemd/system/whatsap-soulution.service
$SUDO chmod 644 /etc/systemd/system/whatsap-soulution.service
$SUDO systemctl daemon-reload
$SUDO systemctl enable whatsap-soulution
$SUDO systemctl restart whatsap-soulution

if command -v ufw >/dev/null 2>&1 && $SUDO ufw status | grep -q "Status: active"; then
  $SUDO ufw allow "$PORT/tcp" >/dev/null || true
fi

sleep 4
SERVER_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
[ -z "$SERVER_IP" ] && SERVER_IP="localhost"

echo ""
echo "======================================================"
echo " Whatsap Soulution installé et démarré avec succès !"
echo " État du service : $($SUDO systemctl is-active whatsap-soulution || true)"
echo " Panneau web     : http://$SERVER_IP:$PORT"
echo " Identifiant     : $ADMIN_USER"
echo " Logs en direct  : sudo journalctl -u whatsap-soulution -f"
echo "======================================================"
