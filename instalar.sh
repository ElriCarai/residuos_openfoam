#!/usr/bin/env bash
# Instala o comando "residuos": um link em ~/.local/bin para agente/residuos.py
# deste clone. Pode rodar de novo. Não usa sudo. Compatível com o bash 3.2 do macOS.
set -euo pipefail

erro() {
  printf 'Erro: %s\n' "$*" >&2
  exit 1
}

# --- pré-requisitos (nada é criado antes de conferir) ---

if ! command -v python3 >/dev/null 2>&1; then
  erro "python3 não encontrado. Instale o Python 3.8 ou mais novo (python.org, brew ou apt)."
fi
if ! python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)'; then
  versao=$(python3 -c 'import sys; print("%d.%d" % sys.version_info[:2])')
  erro "Python 3.8 ou mais novo é necessário (encontrado: $versao)."
fi
if ! command -v git >/dev/null 2>&1; then
  erro "git não encontrado. Instale o git (no macOS: xcode-select --install)."
fi

# --- pasta do projeto, sem readlink -f ---

ORIGEM="${BASH_SOURCE[0]}"
PROJETO=$(cd "$(dirname "$ORIGEM")" && pwd -P)
ALVO="$PROJETO/agente/residuos.py"
if [ ! -f "$ALVO" ]; then
  erro "não achei $ALVO. Rode este script de dentro do clone do projeto."
fi

# --- link em ~/.local/bin ---

BIN="$HOME/.local/bin"
DESTINO="$BIN/residuos"

if [ -L "$DESTINO" ] && [ "$(readlink "$DESTINO")" = "$ALVO" ]; then
  echo "Já instalado: $DESTINO -> $ALVO"
elif [ -e "$DESTINO" ] || [ -L "$DESTINO" ]; then
  erro "$DESTINO já existe e não é o link para este projeto. Não sobrescrevi. Confira o que é esse arquivo; se puder removê-lo, apague-o e rode o instalador de novo."
else
  mkdir -p "$BIN"
  ln -s "$ALVO" "$DESTINO"
  echo "Instalado: $DESTINO -> $ALVO"
fi

# --- PATH: só mostra a linha, não edita nada ---

case ":$PATH:" in
  *":$HOME/.local/bin:"*)
    echo "~/.local/bin já está no PATH. Teste com: residuos --help"
    ;;
  *)
    if [ "$(uname -s)" = "Darwin" ]; then
      rc="~/.zshrc"
    else
      rc="~/.bashrc"
    fi
    echo ""
    echo "~/.local/bin não está no PATH. Adicione esta linha ao $rc:"
    echo ""
    echo '  export PATH="$HOME/.local/bin:$PATH"'
    echo ""
    echo "Depois abra um novo terminal e teste com: residuos --help"
    ;;
esac
