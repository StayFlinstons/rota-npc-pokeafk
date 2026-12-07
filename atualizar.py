"""
Atualizador da Rota NPC.

Roda antes do macro (pelo 3-INICIAR.bat): confere no GitHub se existe uma
versão mais nova e, se existir, baixa só os arquivos que mudaram.
Se não tiver internet ou o GitHub falhar, o macro abre normalmente com a
versão que já está no PC.
"""
import hashlib
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

REPO = "StayFlinstons/rota-npc-pokeafk"  # dono/repositório no GitHub
RAMO = "main"
PASTA = Path(__file__).resolve().parent
LOCAL = PASTA / "versao.json"


HEADERS = {"User-Agent": "rota-npc-atualizador", "Cache-Control": "no-cache"}
_ref = None


def ref_atual():
    """Id do último envio (commit) no GitHub. Baixar por esse id evita a cópia
    antiga que o raw.githubusercontent guarda por ~5 min. Se a consulta falhar,
    usa o nome do ramo (funciona igual, só pode demorar uns minutos)."""
    global _ref
    if _ref is None:
        try:
            req = urllib.request.Request(
                f"https://api.github.com/repos/{REPO}/commits/{RAMO}",
                headers={**HEADERS, "Accept": "application/vnd.github.sha"})
            with urllib.request.urlopen(req, timeout=10) as r:
                sha_commit = r.read().decode().strip()
            _ref = sha_commit if len(sha_commit) == 40 else RAMO
        except Exception:
            _ref = RAMO
    return _ref


def url(arquivo):
    return f"https://raw.githubusercontent.com/{REPO}/{ref_atual()}/{arquivo}?t={int(time.time())}"


def baixar(arquivo):
    req = urllib.request.Request(url(arquivo), headers=HEADERS)
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.read()


def sha(dados):
    return hashlib.sha256(dados).hexdigest()


def num(v):
    return tuple(int(x) for x in str(v).split(".") if x.isdigit())


def main():
    try:
        local = json.loads(LOCAL.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        local = {"versao": "0"}

    try:
        remoto = json.loads(baixar("versao.json"))
    except Exception as e:  # sem internet, GitHub fora etc.
        print(f"[atualizador] não consegui verificar atualizações ({e.__class__.__name__}). Seguindo com a versão atual.")
        return

    if num(remoto.get("versao", "0")) <= num(local.get("versao", "0")):
        print(f"[atualizador] versão {local.get('versao')} — já está atualizado.")
        return

    print(f"[atualizador] nova versão {remoto['versao']} (você tem {local.get('versao')}). Baixando...")
    novos = {}
    for nome, hash_esperado in remoto.get("arquivos", {}).items():
        destino = PASTA / nome
        if destino.exists() and sha(destino.read_bytes()) == hash_esperado:
            continue  # esse não mudou
        if destino.suffix.lower() == ".bat" and destino.exists():
            continue  # .bat que já existe pode estar rodando agora: só entrega .bat NOVOS
        dados = baixar(nome)
        if sha(dados) != hash_esperado:
            print(f"[atualizador] arquivo {nome} veio corrompido; atualização cancelada (tenta de novo depois).")
            return
        novos[nome] = dados

    # só grava depois que TUDO baixou certo (não deixa o macro pela metade)
    for nome, dados in novos.items():
        destino = PASTA / nome
        tmp = destino.with_name(destino.name + ".novo")
        tmp.write_bytes(dados)
        os.replace(tmp, destino)
        print(f"[atualizador]   atualizado: {nome}")
    LOCAL.write_text(json.dumps(remoto, indent=2, ensure_ascii=False), encoding="utf-8")

    notas = remoto.get("notas")
    print(f"[atualizador] pronto! Agora na versão {remoto['versao']}." + (f"\n  Novidades: {notas}" if notas else ""))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"[atualizador] erro inesperado ({e}). Seguindo com a versão atual.")
    sys.exit(0)
