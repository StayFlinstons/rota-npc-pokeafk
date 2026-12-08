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


# ---------------------------------------------------------------- visual da janela preta
if os.name == "nt":
    os.system("")  # liga as cores (ANSI) no console do Windows
COR = sys.stdout.isatty() and not os.environ.get("NO_COLOR")
CIANO, VERDE, AMARELO, VERMELHO, CINZA, BRANCO = "96", "92", "93", "91", "90", "1;97"
LARG = 58
ESC = chr(27)
H, V, CE, CD, BE, BD, LIN = chr(0x2550), chr(0x2551), chr(0x2554), chr(0x2557), chr(0x255A), chr(0x255D), chr(0x2500)


def c(txt, cod):
    return f"{ESC}[{cod}m{txt}{ESC}[0m" if COR else str(txt)


def limpar():
    if COR:
        os.system("cls" if os.name == "nt" else "clear")


def titulo(texto, direita=""):
    meio = f"  {texto}"
    resto = max(1, LARG - len(meio) - len(direita) - 2)
    print(c(" " + CE + H * LARG + CD, CIANO))
    print(c(" " + V, CIANO) + c(meio, BRANCO) + " " * resto + c(direita, CINZA) + "  " + c(V, CIANO))
    print(c(" " + BE + H * LARG + BD, CIANO))


def secao(texto):
    print()
    print(" " + c(texto, BRANCO) + " " + c(LIN * max(2, LARG - len(texto)), CIANO))


def ok(t):
    print("  " + c(chr(0x221A), VERDE) + " " + t)


def aviso(t):
    print("  " + c("!", AMARELO) + " " + t)


def erro(t):
    print("  " + c(chr(0xD7), VERMELHO) + " " + t)


def info(t):
    print("  " + c(chr(0xBB), CIANO) + " " + t)


def fraco(t):
    print("    " + c(t, CINZA))


def versao_local():
    try:
        import json
        return json.loads((PASTA / "versao.json").read_text(encoding="utf-8")).get("versao", "")
    except Exception:
        return ""
# ----------------------------------------------------------------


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

    limpar()  # tira o cabeçalho do .bat e desenha o nosso
    titulo("ROTA NPC · PokeAFK", f"v{local.get('versao', '')}")
    fraco("Não feche esta janela enquanto estiver jogando.")
    secao("Atualização")

    try:
        remoto = json.loads(baixar("versao.json"))
    except Exception as e:  # sem internet, GitHub fora etc.
        aviso(f"Não consegui ver se tem atualização ({e.__class__.__name__}). Seguindo com a versão atual.")
        return

    if num(remoto.get("versao", "0")) <= num(local.get("versao", "0")):
        ok(f"Versão {local.get('versao')} · já está atualizado.")
        return

    info(f"Nova versão {c(remoto['versao'], VERDE)} (você tem {local.get('versao')}). Baixando...")
    novos = {}
    for nome, hash_esperado in remoto.get("arquivos", {}).items():
        destino = PASTA / nome
        if destino.exists() and sha(destino.read_bytes()) == hash_esperado:
            continue  # esse não mudou
        if destino.suffix.lower() == ".bat" and destino.exists():
            continue  # .bat que já existe pode estar rodando agora: só entrega .bat NOVOS
        dados = baixar(nome)
        if sha(dados) != hash_esperado:
            erro(f"Arquivo {nome} veio corrompido; atualização cancelada (tenta de novo depois).")
            return
        novos[nome] = dados

    # só grava depois que TUDO baixou certo (não deixa o macro pela metade)
    for nome, dados in novos.items():
        destino = PASTA / nome
        tmp = destino.with_name(destino.name + ".novo")
        tmp.write_bytes(dados)
        os.replace(tmp, destino)
        fraco(f"atualizado: {nome}")
    LOCAL.write_text(json.dumps(remoto, indent=2, ensure_ascii=False), encoding="utf-8")

    notas = remoto.get("notas")
    ok(f"Pronto! Agora na versão {c(remoto['versao'], VERDE)}.")
    if notas:
        print("    " + c("Novidades: ", AMARELO) + notas)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"  [atualizador] erro inesperado ({e}). Seguindo com a versão atual.")
    sys.exit(0)
