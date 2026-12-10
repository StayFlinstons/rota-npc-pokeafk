"""
Lançador da Rota de NPC do PokeAFK.

Abre o navegador (Brave, Chrome ou Edge — o primeiro que achar, nessa ordem)
com um perfil próprio, que guarda seu login, e coloca o painel "Rota NPC" no
jogo. Os cliques são enviados pelo próprio navegador, então o jogo recebe como
clique normal, e o SEU mouse fica livre.

Uso:
  python rota_npc.py                 -> (3-INICIAR.bat) abre as contas configuradas; tecla = menu
  python rota_npc.py login           -> abre o navegador normal só para fazer login
  python rota_npc.py chrome          -> força um navegador (brave / chrome / edge)
  python rota_npc.py login chrome
  python rota_npc.py escolher        -> menu para escolher e salvar o navegador
  python rota_npc.py conta 2         -> abre a conta 2 (até 5 contas; padrão = conta 1)
  python rota_npc.py login conta 2   -> login da conta 2
  python rota_npc.py menu            -> menu das contas
"""
import asyncio
import os
import subprocess
import sys
from pathlib import Path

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
        return json.loads((Path(__file__).resolve().parent / "versao.json").read_text(encoding="utf-8")).get("versao", "")
    except Exception:
        return ""
# ----------------------------------------------------------------

try:
    from playwright.async_api import async_playwright
except ImportError as _erro:
    _msg = str(_erro)
    print()
    if "Controle de Aplicativo" in _msg or "Application Control" in _msg:
        titulo("O WINDOWS BLOQUEOU UM ARQUIVO DO PYTHON")
        erro("O 'Controle Inteligente de Aplicativos' do Windows 11 bloqueou")
        fraco("um arquivo que o Playwright precisa (greenlet).")
        fraco(f"Seu Python: {sys.version.split()[0]}")
        secao("COMO RESOLVER")
        info("1) Desinstale esse Python e o 'Python install manager'")
        fraco("(Configurações > Apps).")
        info("2) Instale o Python 3.13.17 (última 3.13 com instalador):")
        fraco("https://www.python.org/downloads/release/python-31317/")
        fraco("lá embaixo: 'Windows installer (64-bit)'. Marque 'Add Python to PATH'.")
        info("3) Rode o 1-INSTALAR.bat de novo.")
        print()
        fraco("Python muito novo costuma ser bloqueado porque os arquivos dele")
        fraco("ainda são 'desconhecidos' para o Windows.")
    else:
        titulo("FALTA INSTALAR O PLAYWRIGHT")
        erro("Rode o 1-INSTALAR.bat e depois tente de novo.")
        fraco(f"(erro: {_msg})")
    try:
        input("\n  Aperte Enter para fechar...")
    except EOFError:
        pass
    sys.exit(1)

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

TECLAS = {"KeyZ": "z", "KeyM": "m", "Escape": "Escape"}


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
    limpar()
    titulo("ROTA NPC · Escolher navegador", f"v{versao_local()}")
    secao("Navegadores encontrados")
    marca = lambda sim: c("  <- atual", VERDE) if sim else ""
    print(f"   {c('0', AMARELO)}  Automático {c('(Brave > Chrome > Edge)', CINZA)}" + marca(not atual))
    for i, n in enumerate(nomes, 1):
        print(f"   {c(i, AMARELO)}  {NOMES[n]}" + marca(n == atual))
    print()
    while True:
        try:
            r = input("  Digite o número e aperte Enter: ")
        except EOFError:
            sys.exit("\nNada escolhido.")
        r = "".join(ch for ch in r if ch.isdigit())  # ignora espaços/caracteres invisíveis
        if r.isdigit() and 0 <= int(r) <= len(nomes):
            break
        erro("Opção inválida.")
    print()
    if r == "0":
        ESCOLHA.unlink(missing_ok=True)
        ok("Pronto: automático.")
    else:
        n = nomes[int(r) - 1]
        ESCOLHA.write_text(n, encoding="utf-8")
        ok(f"Pronto: o macro vai usar o {c(NOMES[n], BRANCO)}.")
    fraco("Se for a 1ª vez neste navegador, rode o 2-LOGIN.bat de novo.")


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


MAX_CONTAS = 5

# Deixa a janela rodando mesmo atrás de outras janelas / minimizada
# (senão o navegador "congela" a aba para economizar e o macro para).
ARGS_SEM_CONGELAR = [
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
]


def caminho_perfil(nome, conta=1):
    # cada navegador e cada conta tem seu perfil (login, velocidade e NPCs fechados separados).
    # A conta 1 usa o perfil de sempre, então quem já usava não perde o login.
    return BASE_PERFIL / (f"perfil-{nome}" if conta == 1 else f"perfil-{nome}-conta{conta}")


def pasta_perfil(nome, conta=1):
    p = caminho_perfil(nome, conta)
    p.mkdir(parents=True, exist_ok=True)
    return p


GIN_ARQ = PASTA / "ginasios-caminhos.json"


async def gin_ler():
    try:
        return GIN_ARQ.read_text(encoding="utf-8")
    except OSError:
        return ""


async def gin_salvar(texto):
    try:
        tmp = GIN_ARQ.with_name(GIN_ARQ.name + ".tmp")
        tmp.write_text(str(texto), encoding="utf-8")
        os.replace(tmp, GIN_ARQ)
    except OSError:
        pass


# Notificação do Windows (balão no canto da tela) usando o próprio PowerShell: nada pra instalar.
# Título/texto vão por variável de ambiente pra não ter problema com aspas e acentos.
_PS_AVISO = r"""
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$x = New-Object Windows.Data.Xml.Dom.XmlDocument
$x.LoadXml('<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>')
$t = $x.GetElementsByTagName('text')
$t.Item(0).AppendChild($x.CreateTextNode($env:ROTA_T)) | Out-Null
$t.Item(1).AppendChild($x.CreateTextNode($env:ROTA_M)) | Out-Null
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($x))
"""


def avisar_windows(titulo, texto):
    if os.name != "nt":
        return
    try:
        import base64
        cmd = base64.b64encode(_PS_AVISO.encode("utf-16-le")).decode()
        env = dict(os.environ, ROTA_T=str(titulo)[:120], ROTA_M=str(texto)[:300])
        subprocess.Popen(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", cmd],
                         env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except Exception:
        pass


# Roda antes do jogo carregar (em toda página): mantém o loop do jogo vivo com a janela
# minimizada ou com outra aba na frente (o navegador para os quadros e o jogo congelava).
ANTI_CONGELAR = r"""
(() => {
  // Janela minimizada / outra aba na frente: o navegador para de chamar o requestAnimationFrame
  // (o loop do jogo) e o jogo congela. Aqui o loop continua por um relógio reserva (~30 quadros/s)
  // quando os quadros normais param. Com a janela à vista, quem manda são os quadros normais.
  if (window.__rotaAntiCongelar) return;
  window.__rotaAntiCongelar = true;
  const nRAF = window.requestAnimationFrame.bind(window);
  let seq = 0, fila = new Map(), nativoPendente = false, ultimo = performance.now();
  function rodar(t) {
    ultimo = performance.now();
    const agora = fila; fila = new Map();
    for (const cb of agora.values()) {
      try { cb(t); } catch (e) { setTimeout(() => { throw e; }); }
    }
  }
  function nativo(t) { nativoPendente = false; rodar(t); }
  window.requestAnimationFrame = function (cb) {
    const id = ++seq;
    fila.set(id, cb);
    if (!nativoPendente) { nativoPendente = true; nRAF(nativo); }
    return id;
  };
  window.cancelAnimationFrame = function (id) { fila.delete(id); };
  setInterval(() => {
    if (fila.size && performance.now() - ultimo > 20) rodar(performance.now());
  }, 16);
})();
"""


async def salvar_diagnostico(html):
    """O macro manda o pedaço da página (lista de NPCs) quando algo não bate: fica na pasta do macro."""
    try:
        (PASTA / "diagnostico-lista.html").write_text(str(html)[:3_000_000], encoding="utf-8")
        return True
    except OSError:
        return False


async def main(forcado=None, conta=1):
    if not SCRIPT_JS.exists():
        sys.exit(f"Não achei {SCRIPT_JS.name} na mesma pasta deste arquivo.")
    codigo = SCRIPT_JS.read_text(encoding="utf-8")
    # roda o script só depois que a página tiver <body>
    injetar = (
        f"window.__rotaConta = {int(conta)};\n"
        "(() => { const run = () => {\n" + codigo + "\n};"
        " if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);"
        " else run(); })();"
    )

    nome, exe = achar_navegador(forcado)
    perfil = pasta_perfil(nome, conta)
    info(f"Abrindo o {c(NOMES[nome], BRANCO)} · {c('Conta ' + str(conta), BRANCO)}...")

    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            user_data_dir=str(perfil),
            executable_path=exe,
            headless=False,
            no_viewport=True,  # usa o tamanho real da janela (responsivo)
            args=["--start-maximized", *ARGS_SEM_CONGELAR],
        )

        async def preparar(page):
            async def clicar(x, y):
                await page.mouse.click(x, y, delay=60)

            async def tecla(code):
                await page.keyboard.press(TECLAS.get(code, code))

            await page.expose_function("__rotaClick", clicar)
            await page.expose_function("__rotaKey", tecla)
            # caminhos dos ginásios ficam num arquivo da pasta: todas as contas usam os mesmos
            await page.expose_function("__rotaGinLer", gin_ler)
            await page.expose_function("__rotaGinSalvar", gin_salvar)

            async def aviso(titulo, texto):
                avisar_windows(titulo, texto)
                try:
                    print(f"  🔔 {titulo}: {texto}", flush=True)
                except Exception:
                    pass

            await page.expose_function("__rotaAviso", aviso)
            await page.expose_function("__rotaDiag", salvar_diagnostico)

        await ctx.add_init_script(ANTI_CONGELAR)
        await ctx.add_init_script(injetar)
        ctx.on("page", lambda pg: asyncio.ensure_future(preparar(pg)))

        page = ctx.pages[0] if ctx.pages else await ctx.new_page()
        await preparar(page)
        await page.goto(URL)

        ok(f"{NOMES[nome]} aberto · Conta {conta}")
        secao("No jogo")
        info(f"Painel {c('Rota NPC', BRANCO)} no canto da tela")
        info(f"{c('F8', AMARELO)} = iniciar / pausar")
        print()
        fraco(f"Não feche esta janela. Para encerrar, feche o {NOMES[nome]}.")
        fraco("Abriu deslogado? Feche e faça o login de novo (2-LOGIN.bat).")

        fechado = asyncio.Event()
        ctx.on("close", lambda _: fechado.set())
        await fechado.wait()


def login(forcado=None, conta=1):
    """Abre o navegador NORMAL (sem automação) no mesmo perfil, só para fazer login.
    O Google não aceita login em navegador automatizado; depois de logado aqui,
    o macro reaproveita a sessão salva."""
    nome, exe = achar_navegador(forcado)
    perfil = pasta_perfil(nome, conta)
    if __name__ == "__main__" and "login" in [a.lower() for a in sys.argv[1:]]:
        limpar()
        titulo("ROTA NPC · Login", f"v{versao_local()}")
    secao(f"Login da Conta {conta} · {NOMES[nome]}")
    info(f"Faça login no PokeAFK (com a {c('conta ' + str(conta), BRANCO)}) na janela que vai abrir.")
    info(f"Depois {c('FECHE', AMARELO)} o {NOMES[nome]}.")
    subprocess.Popen([exe, f"--user-data-dir={perfil}", "--no-first-run",
                      "--no-default-browser-check", URL]).wait()
    ok("Login salvo! Agora é só iniciar o macro.")


def abrir_em_janela(conta, forcado=None):
    """Abre o macro de uma conta numa janela preta própria (cada conta roda sozinha)."""
    script = Path(__file__).resolve()
    extra = f" {forcado}" if forcado else ""
    # janela com título "Rota NPC - Conta N"; se der erro, ela fica aberta (pause) para dar pra ler
    cmd = (f'cmd /c "title Rota NPC - Conta {conta} & "{sys.executable}" "{script}" conta {conta}{extra}'
           f' || pause"')
    subprocess.Popen(cmd, cwd=str(PASTA), creationflags=getattr(subprocess, "CREATE_NEW_CONSOLE", 0))


def contas_logadas(nome):
    return [c for c in range(1, MAX_CONTAS + 1) if caminho_perfil(nome, c).exists()]


def menu(forcado=None):
    """Pergunta quais contas abrir (3-INICIAR.bat com 2+ contas, ou tecla na contagem)."""
    import re
    nome, _ = achar_navegador(forcado)
    while True:
        usadas = contas_logadas(nome)
        lista = ", ".join(map(str, usadas)) if usadas else "nenhuma"
        secao(f"Quais contas abrir?  {c('(' + NOMES[nome] + ')', CINZA)}")
        chips = "  ".join(c(f"[{u}]", VERDE) for u in usadas) if usadas else c("nenhuma ainda", CINZA)
        print(f"   Contas logadas:  {chips}")
        print()
        tecla = lambda t: c(t.ljust(9), AMARELO)
        if usadas:
            print(f"   {tecla('Enter')}abrir TODAS {c('(' + lista + ')', CINZA)}")
            print(f"   {tecla('Números')}abrir só essas  {c('ex.: 1   ou   1 3   ou   2,3', CINZA)}")
        print(f"   {tecla('L')}login de uma conta nova {c('(1 a ' + str(MAX_CONTAS) + ')', CINZA)}")
        print(f"   {tecla('S')}sair")
        try:
            print()
            op = input("  Sua escolha: ").strip().lower().lstrip(chr(0xFEFF))
        except EOFError:
            return
        if op in ("s", "sair"):
            return
        if op == "l":
            n = input(f"  Login em qual conta (1-{MAX_CONTAS})? ").strip()
            if n.isdigit() and 1 <= int(n) <= MAX_CONTAS:
                login(forcado, int(n))
            else:
                erro("Conta inválida.")
            continue
        if op in ("", "t", "todas"):
            escolhidas = usadas
            if not escolhidas:
                aviso("Nenhuma conta logada ainda. Digite L para fazer o login.")
                continue
        else:
            nums = [int(n) for n in re.findall(r"\d+", op)]
            if not nums:
                erro("Opção inválida.")
                continue
            faltando = [n for n in nums if n not in usadas]
            if faltando:
                aviso(f"Conta(s) {', '.join(map(str, faltando))} sem login. Digite L para logar primeiro.")
                continue
            escolhidas = sorted(set(nums))
        for n in escolhidas:
            abrir_em_janela(n, forcado)
        print()
        ok(f"Abrindo conta(s) {c(', '.join(map(str, escolhidas)), BRANCO)}, cada uma na sua janela.")
        fraco("Em cada jogo: F8 para iniciar. Pode fechar esta janela, ou escolher mais contas abaixo.")


def esperar_tecla(segundos, a_cada_segundo=None):
    """True se a pessoa apertar alguma tecla dentro do tempo (Windows).
    a_cada_segundo(restantes) é chamado 1x por segundo (contagem regressiva na tela)."""
    try:
        import msvcrt
        import time
    except ImportError:
        return False
    if not sys.stdin.isatty():
        return False
    for _ in range(64):  # descarta teclas que já estavam "sobrando" antes da contagem
        if not msvcrt.kbhit():
            break
        msvcrt.getwch()
    fim = time.time() + segundos
    mostrado = None
    while time.time() < fim:
        resta = int(fim - time.time()) + 1
        if a_cada_segundo and resta != mostrado:
            a_cada_segundo(resta)
            mostrado = resta
        if msvcrt.kbhit():
            msvcrt.getwch()
            return True
        time.sleep(0.05)
    return False


def iniciar(forcado=None):
    """3-INICIAR.bat.
    - 2+ contas logadas: pergunta quais abrir (todas, uma, algumas).
    - 1 conta (ou nenhuma): abre direto nesta janela; uma tecla nos 4 s abre o menu
      (para logar uma conta nova)."""
    nome, _ = achar_navegador(forcado)
    usadas = contas_logadas(nome)
    if len(usadas) >= 2:
        menu(forcado)
        return
    conta = usadas[0] if usadas else 1
    secao(f"Conta {conta} · {NOMES[nome]}")
    fraco("Aperte QUALQUER TECLA para o menu de contas (ex.: logar uma conta nova).")

    def contagem(n):
        print(f"\r  {c(chr(0xBB), CIANO)} Abrindo a Conta {conta} em {c(n, AMARELO)}... ", end="", flush=True)

    tecla = esperar_tecla(4, contagem)
    print()
    if tecla:
        menu(forcado)
        return
    asyncio.run(main(forcado, conta))  # uma conta: roda nesta mesma janela, como sempre


def ler_conta(args):
    """Aceita 'conta 2' ou 'conta2'. Padrão: 1."""
    for i, a in enumerate(args):
        if a.startswith("conta"):
            n = a[5:] or (args[i + 1] if i + 1 < len(args) else "")
            if n.isdigit() and 1 <= int(n) <= MAX_CONTAS:
                return int(n)
    return 1


if __name__ == "__main__":
    args = [a.lower() for a in sys.argv[1:]]
    forcado = next((a for a in args if a in NAVEGADORES), None)
    conta = ler_conta(args)
    try:
        if "escolher" in args:
            escolher()
        elif "menu" in args:
            menu(forcado)
        elif "login" in args:
            login(forcado, conta)
        elif any(a.startswith("conta") for a in args):
            asyncio.run(main(forcado, conta))
        else:
            iniciar(forcado)  # 3-INICIAR.bat
    except KeyboardInterrupt:
        pass
