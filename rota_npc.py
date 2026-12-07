"""
Lançador da Rota de NPC do PokeAFK.

Abre o navegador (Brave, Chrome ou Edge — o primeiro que achar, nessa ordem)
com um perfil próprio, que guarda seu login, e coloca o painel "Rota NPC" no
jogo. Os cliques são enviados pelo próprio navegador, então o jogo recebe como
clique normal, e o SEU mouse fica livre.

Uso:
  python rota_npc.py                 -> abre o jogo com o macro
  python rota_npc.py login           -> abre o navegador normal só para fazer login
  python rota_npc.py chrome          -> força um navegador (brave / chrome / edge)
  python rota_npc.py login chrome
  python rota_npc.py escolher        -> menu para escolher e salvar o navegador
"""
import asyncio
import os
import subprocess
import sys
from pathlib import Path

from playwright.async_api import async_playwright

PASTA = Path(__file__).resolve().parent
SCRIPT_JS = PASTA / "pokeafk-rota-npc.user.js"
BASE_PERFIL = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "RotaNPC"
URL = "https://pokeafk.io/"

PF = os.environ.get("ProgramFiles", r"C:\Program Files")
PF86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
LAD = os.environ.get("LOCALAPPDATA", "")

# ordem de preferência: Brave -> Chrome -> Edge
NAVEGADORES = {
    "brave": [
        rf"{PF}\BraveSoftware\Brave-Browser\Application\brave.exe",
        rf"{PF86}\BraveSoftware\Brave-Browser\Application\brave.exe",
        rf"{LAD}\BraveSoftware\Brave-Browser\Application\brave.exe",
    ],
    "chrome": [
        rf"{PF}\Google\Chrome\Application\chrome.exe",
        rf"{PF86}\Google\Chrome\Application\chrome.exe",
        rf"{LAD}\Google\Chrome\Application\chrome.exe",
    ],
    "edge": [
        rf"{PF86}\Microsoft\Edge\Application\msedge.exe",
        rf"{PF}\Microsoft\Edge\Application\msedge.exe",
    ],
}
NOMES = {"brave": "Brave", "chrome": "Chrome", "edge": "Edge"}

TECLAS = {"KeyM": "m", "Space": " ", "Enter": "Enter", "KeyE": "e", "Escape": "Escape"}


ESCOLHA = PASTA / "navegador.txt"  # criado pelo ESCOLHER-NAVEGADOR.bat


def instalados():
    """{nome: exe} dos navegadores encontrados, na ordem Brave -> Chrome -> Edge."""
    out = {}
    for nome, caminhos in NAVEGADORES.items():
        exe = next((c for c in caminhos if c and os.path.exists(c)), None)
        if exe:
            out[nome] = exe
    return out


def ler_escolha():
    try:
        n = ESCOLHA.read_text(encoding="utf-8").strip().lower()
        return n if n in NAVEGADORES else None
    except OSError:
        return None


def escolher():
    """Menu para escolher e SALVAR o navegador usado pelo macro."""
    achados = instalados()
    if not achados:
        sys.exit("Nenhum navegador encontrado. Instale o Brave, o Chrome ou o Edge.")
    atual = ler_escolha()
    nomes = list(achados)
    print("Navegadores encontrados:\n")
    print("  0) Automático (Brave > Chrome > Edge)" + ("  <- atual" if not atual else ""))
    for i, n in enumerate(nomes, 1):
        print(f"  {i}) {NOMES[n]}" + ("  <- atual" if n == atual else ""))
    print()
    while True:
        try:
            r = input("Digite o número e aperte Enter: ")
        except EOFError:
            sys.exit("\nNada escolhido.")
        r = "".join(ch for ch in r if ch.isdigit())  # ignora espaços/caracteres invisíveis
        if r.isdigit() and 0 <= int(r) <= len(nomes):
            break
        print("Opção inválida.")
    if r == "0":
        ESCOLHA.unlink(missing_ok=True)
        print("\nOK: automático.")
    else:
        n = nomes[int(r) - 1]
        ESCOLHA.write_text(n, encoding="utf-8")
        print(f"\nOK: o macro vai usar o {NOMES[n]}.")
    print("Se for a 1ª vez neste navegador, rode o 2-LOGIN.bat e faça o ENSINAR de novo.")


def achar_navegador(forcado=None):
    """Devolve (nome, caminho_exe). Prioridade: argumento > navegador.txt > automático."""
    if not forcado:
        forcado = ler_escolha()
    ordem = [forcado] if forcado else list(NAVEGADORES)
    for nome in ordem:
        for exe in NAVEGADORES[nome]:
            if exe and os.path.exists(exe):
                return nome, exe
    if forcado:
        sys.exit(f"{NOMES[forcado]} não encontrado neste computador. "
                 "Rode o ESCOLHER-NAVEGADOR.bat e escolha outro.")
    sys.exit("Nenhum navegador encontrado. Instale o Brave, o Chrome ou o Edge.")


def pasta_perfil(nome):
    # cada navegador tem seu perfil (login e "Ensinar" ficam separados)
    p = BASE_PERFIL / f"perfil-{nome}"
    p.mkdir(parents=True, exist_ok=True)
    return p


async def main(forcado=None):
    if not SCRIPT_JS.exists():
        sys.exit(f"Não achei {SCRIPT_JS.name} na mesma pasta deste arquivo.")
    codigo = SCRIPT_JS.read_text(encoding="utf-8")
    # roda o script só depois que a página tiver <body>
    injetar = (
        "(() => { const run = () => {\n" + codigo + "\n};"
        " if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);"
        " else run(); })();"
    )

    nome, exe = achar_navegador(forcado)
    perfil = pasta_perfil(nome)
    print(f"Usando: {NOMES[nome]}")

    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            user_data_dir=str(perfil),
            executable_path=exe,
            headless=False,
            no_viewport=True,  # usa o tamanho real da janela (responsivo)
            args=["--start-maximized"],
        )

        async def preparar(page):
            async def clicar(x, y):
                await page.mouse.click(x, y, delay=60)

            async def tecla(code):
                await page.keyboard.press(TECLAS.get(code, code))

            await page.expose_function("__rotaClick", clicar)
            await page.expose_function("__rotaKey", tecla)

        await ctx.add_init_script(injetar)
        ctx.on("page", lambda pg: asyncio.ensure_future(preparar(pg)))

        page = ctx.pages[0] if ctx.pages else await ctx.new_page()
        await preparar(page)
        await page.goto(URL)

        print(f"{NOMES[nome]} aberto. Se não estiver logado: feche, rode o login e entre por lá.")
        print("No jogo: painel 'Rota NPC' > 🎯 Ensinar (1ª vez) > F8 para iniciar.")
        print(f"Para encerrar, feche o {NOMES[nome]} ou aperte Ctrl+C aqui.")

        fechado = asyncio.Event()
        ctx.on("close", lambda _: fechado.set())
        await fechado.wait()


def login(forcado=None):
    """Abre o navegador NORMAL (sem automação) no mesmo perfil, só para fazer login.
    O Google não aceita login em navegador automatizado; depois de logado aqui,
    o macro reaproveita a sessão salva."""
    nome, exe = achar_navegador(forcado)
    perfil = pasta_perfil(nome)
    print(f"Usando: {NOMES[nome]}")
    print(f"Faça login no PokeAFK nessa janela e depois FECHE o {NOMES[nome]}.")
    subprocess.Popen([exe, f"--user-data-dir={perfil}", "--no-first-run",
                      "--no-default-browser-check", URL]).wait()
    print("Pronto! Agora é só iniciar o macro.")


if __name__ == "__main__":
    args = [a.lower() for a in sys.argv[1:]]
    forcado = next((a for a in args if a in NAVEGADORES), None)
    try:
        if "escolher" in args:
            escolher()
        elif "login" in args:
            login(forcado)
        else:
            asyncio.run(main(forcado))
    except KeyboardInterrupt:
        pass
