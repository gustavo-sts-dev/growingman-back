#!/usr/bin/env bash
set -euo pipefail

deploy_dir=/home/ec2-user/growingman
env_file="$deploy_dir/.env.production"
backup_file=$(mktemp "$deploy_dir/.env.production.asaas.XXXXXX")
chmod 600 "$backup_file"
cp --preserve=mode "$env_file" "$backup_file"

cleanup() {
  rm -f "$backup_file"
  unset ASAAS_NEW_KEY
}
trap cleanup EXIT

read -r -s -p "Cole a API Key de PRODUÇÃO do Asaas: " ASAAS_NEW_KEY
printf '\n'

if [[ "$ASAAS_NEW_KEY" != \$aact_* ]]; then
  echo "A chave não possui o formato esperado do Asaas. Nenhuma alteração foi feita." >&2
  exit 1
fi

export ASAAS_NEW_KEY
python3 - <<'PY'
from pathlib import Path
import os
import re

path = Path('/home/ec2-user/growingman/.env.production')
text = path.read_text(encoding='utf-8')

def set_value(source: str, name: str, value: str) -> str:
    line = f'{name}={value}'
    pattern = re.compile(rf'^{re.escape(name)}=.*$', re.MULTILINE)
    if pattern.search(source):
        return pattern.sub(lambda _: line, source)
    return source.rstrip() + '\n' + line + '\n'

text = set_value(text, 'ASAAS_ENVIRONMENT', 'production')
# O Compose interpola `$NOME` até dentro de `env_file`. `$$` representa um
# cifrão literal e chega ao container novamente como `$`.
escaped_key = os.environ['ASAAS_NEW_KEY'].replace('$', '$$')
text = set_value(text, 'ASAAS_API_KEY', escaped_key)

temporary = path.with_suffix('.production.new')
temporary.write_text(text, encoding='utf-8')
temporary.chmod(0o600)
temporary.replace(path)
PY
unset ASAAS_NEW_KEY

cd "$deploy_dir"
if ! docker compose --env-file .env.production -f compose.ec2.yml config --quiet; then
  cp --preserve=mode "$backup_file" "$env_file"
  echo "Configuração inválida; arquivo anterior restaurado." >&2
  exit 1
fi

docker compose --env-file .env.production -f compose.ec2.yml \
  up -d --no-deps --force-recreate app

echo "Credencial instalada. Aguarde a validação final da API."
