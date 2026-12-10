/*
 * ROTA NPC · PokeAFK  (v2.3.1: NPCs + ginásios + Liga · avisos do Windows · roda minimizado)
 *
 * Injetado pelo rota_npc.py (Playwright). Os cliques e teclas vão pelo próprio navegador
 * (eventos de verdade, sem usar o seu mouse).
 *  - Acha tudo pelo TEXTO da tela ("NPCs", "Desafiar", "Teleportar até lá", "Lutar"...) e clica
 *    no centro real do elemento: funciona em qualquer resolução/zoom.
 *  - Pra desafiar o NPC aperta Z (interagir) logo depois do teleporte: não precisa achar o boneco.
 *  - O ícone azul de espadas (lido do canvas) só serve pra saber se o NPC está liberado.
 *
 * Atalho: F8 liga/desliga.
 */

(() => {
  'use strict';
  if (window.top !== window || window.__rotaNpcCarregado) return; // só 1 vez, só na página principal
  window.__rotaNpcCarregado = true;

  /* ============================ CONFIG ============================ */
  const STORE = 'pokeafk_rota_npc_v1';
  const DEFAULTS = {
    passo: 500,                  // pausa entre ações (ms)
    timeoutLista: 8000,
    timeoutTeleporte: 10000,
    timeoutInicioBatalha: 3000,  // espera a janela de desafio depois do Z
    batalhaMax: 300000,          // 5 min no máximo por batalha
    maxTentativas: 2,            // tentativas por NPC antes de pular
    maxDerrotasSeguidas: 3,      // para o macro depois de X derrotas seguidas (time fraco/desmaiado)
    teclaMapa: 'KeyM',
    teclaInteragir: 'KeyZ',      // Z = interagir com o NPC da frente
    // texto que só aparece DURANTE a batalha contra NPC (o painel "Combate" aparece fora dela também)
    sinaisBatalha: ['DESISTIR'],
    // janela "Desafio de Batalha" -> botão "Lutar"
    tituloDesafio: /DESAFIO DE BATALHA/,
    botaoLutar: ['LUTAR'],
    // janela "Resultado da Batalha" -> botão "Continuar"
    tituloResultado: /RESULTADO DA BATALHA/,
    botoesFimBatalha: ['CONTINUAR'],
  };

  // velocidade: f = multiplicador das pausas, poll = de quanto em quanto tempo olha a tela (ms)
  const VELOCIDADES = {
    normal: { nome: 'Normal', f: 1, poll: 250 },
    rapida: { nome: 'Rápida', f: 0.5, poll: 150 },
    turbo: { nome: 'Turbo', f: 0.25, poll: 100 },
  };

  // salvos: velocidade e NPCs fechados; o resto sempre vem dos DEFAULTS
  const loadCfg = () => {
    const c = { ...DEFAULTS, velocidade: 'rapida', fechados: [] };
    try {
      const s = JSON.parse(localStorage.getItem(STORE) || '{}');
      if (VELOCIDADES[s.velocidade]) c.velocidade = s.velocidade;
      if (Array.isArray(s.fechados)) c.fechados = s.fechados;
    } catch {}
    return c;
  };
  const saveCfg = () => {
    try { localStorage.setItem(STORE, JSON.stringify({ velocidade: cfg.velocidade, fechados: cfg.fechados || [] })); } catch {}
  };
  let cfg = loadCfg();
  const vel = () => VELOCIDADES[cfg.velocidade] || VELOCIDADES.normal;

  /* ============================ ESTADO ============================ */
  let running = false;
  const tentativas = new Map();   // nome -> nº de tentativas
  const puladas = new Map();      // nome -> motivo
  const locaisBloqueados = new Set(); // lugares onde os NPCs pedem insígnia
  const stats = { vencidos: 0, tentados: 0, derrotas: 0 };
  // cronômetro: conta só o tempo com o macro rodando (pausas com F8 não contam)
  const relogio = { acumulado: 0, desde: null, concluida: false };
  const tempoMs = () => relogio.acumulado + (relogio.desde ? Date.now() - relogio.desde : 0);
  const fmtTempo = (ms) => {
    const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    const p = (n) => String(n).padStart(2, '0');
    return (h ? h + ':' + p(m) : m) + ':' + p(s % 60);
  };
  let derrotasSeguidas = 0;
  const semIconePorLocal = new Map(); // lugar -> nº de NPCs que falharam (sem ícone / pediu insígnia)
  const locaisComSucesso = new Set(); // lugares onde já conseguiu desafiar alguém: nunca bloqueia
  let repescagemFeita = false;        // repescagem: tenta 1 a 1 o que foi pulado, sem bloquear lugar
  // bloqueia o lugar inteiro (pra ganhar tempo) só com prova forte: 3 falhas ali e nenhum sucesso.
  // Um mesmo "lugar · dentro" pode juntar prédios diferentes (ginásio fechado + outros abertos),
  // por isso no fim a REPESCAGEM tenta de novo, um por um, os NPCs desses lugares.
  function falhaNoLocal(npc, motivo) {
    if (!npc.local || repescagemFeita) return;
    const n = (semIconePorLocal.get(npc.local) || 0) + 1;
    semIconePorLocal.set(npc.local, n);
    if (locaisComSucesso.has(npc.local) || locaisBloqueados.has(npc.local)) return;
    if (n >= 3) {
      locaisBloqueados.add(npc.local);
      log(`${npc.local}: ${motivo} → pulando o lugar por enquanto`);
    }
  }
  const zerarRelogio = () => {
    relogio.acumulado = 0; relogio.desde = null; relogio.concluida = false;
    stats.vencidos = 0; stats.tentados = 0; stats.derrotas = 0; stats.tempoBatalha = 0; derrotasSeguidas = 0;
  };
  let ultimoNpc = null;
  let ultimoContador = null;

  class Parado extends Error {}
  const checkRun = () => { if (!running) throw new Parado(); };
  const sleep = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { checkRun(); await new Promise(r => setTimeout(r, Math.min(100, end - Date.now()))); }
  };
  const waitFor = async (fn, timeout, every) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      checkRun();
      const v = fn();
      if (v) return v;
      await new Promise(r => setTimeout(r, every || vel().poll));
    }
    return null;
  };
  // pausa entre ações, ajustada pela velocidade escolhida (mínimo 60 ms)
  const pausa = (mult = 1) => sleep(Math.max(60, cfg.passo * mult * vel().f));

  /* ============================ DOM ============================ */
  const norm = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ').trim().toUpperCase();
  // Texto normalizado de cada elemento fica guardado (normalizar é caro e o macro olha a página
  // várias vezes por segundo). Quando um pedaço da página muda, só ele e os "pais" dele são
  // recalculados (MutationObserver), o resto continua valendo.
  let txtCache = new WeakMap();
  const invalidar = (muts) => {
    for (const m of muts) {
      for (let n = m.target.nodeType === 1 ? m.target : m.target.parentElement; n; n = n.parentElement) txtCache.delete(n);
    }
  };
  const observador = new MutationObserver(invalidar);
  observador.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  const txt = (el) => {
    let t = txtCache.get(el);
    if (t === undefined) { t = norm(el.textContent); txtCache.set(el, t); }
    return t;
  };

  function temTamanho(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0.05;
  }
  function naTela(el) {
    if (!temTamanho(el)) return false;
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }

  /** Elementos "mais profundos" cujo texto bate com a regex. */
  function porTexto(re, { root = document.body, soNaTela = true, fresco = false } = {}) {
    invalidar(observador.takeRecords()); // mudanças que ainda não foram avisadas
    const tx = fresco ? (e) => norm(e.textContent) : txt; // fresco = sem o texto guardado
    const out = [];
    for (const el of root.querySelectorAll('*')) {
      if (el === host || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
      const t = tx(el);
      if (!t || !re.test(t)) continue;
      let filhoBate = false;
      for (const c of el.children) { if (re.test(tx(c))) { filhoBate = true; break; } }
      if (filhoBate) continue;
      if (soNaTela ? naTela(el) : temTamanho(el)) out.push(el);
    }
    return out;
  }
  const exato = (lista) => new RegExp('^(' + lista.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')$');

  const clicavel = (el) => el.closest('button,a,[role="button"],[tabindex]') || el;

  function desabilitado(el) {
    const b = clicavel(el);
    if (b.disabled || b.getAttribute('aria-disabled') === 'true' || b.closest('[disabled]')) return true;
    const cs = getComputedStyle(b);
    return cs.pointerEvents === 'none' || +cs.opacity < 0.6 || cs.cursor === 'not-allowed';
  }

  /*
   * Clique e tecla REAIS: o rota_npc.py expõe window.__rotaClick / window.__rotaKey, que mandam o
   * evento pelo próprio navegador (o jogo ignora eventos simulados por script).
   */
  let clicandoAgora = false; // true enquanto o MACRO clica (pra não confundir com o clique de quem ensina)
  async function clickAt(x, y) {
    host.style.pointerEvents = 'none';           // o painel não pode "roubar" o clique
    clicandoAgora = true;
    try { await window.__rotaClick(Math.round(x), Math.round(y)); }
    finally { host.style.pointerEvents = ''; clicandoAgora = false; }
  }
  async function clicar(el) {
    const b = clicavel(el);
    b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = b.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    await clickAt(x, y);
  }

  const tecla = (code) => window.__rotaKey(code);

  /* ============================ JOGO ============================ */
  const mapaAberto = () => porTexto(/^MAPA/).length > 0 && porTexto(/^HUNTS ?\d*$/).length > 0;
  // textos podem vir "colados" (ex.: "Faltam" e "361" em elementos separados -> "FALTAM361")
  const listaNpcAberta = () =>
    porTexto(/^FALTAM ?\d+/).length > 0 || porTexto(/VENCIDOS HOJE/).length > 0 ||
    (porTexto(/^NPCS?$/).length > 0 && porTexto(/^DESAFIAR$/).length > 0);

  // "Faltam 249": quantos NPCs ainda não foram vencidos hoje (inclui os que pedem insígnia)
  function lerFaltam() {
    const el = porTexto(/^FALTAM ?\d+/)[0];
    const m = el && txt(el).match(/^FALTAM ?(\d+)/);
    return m ? +m[1] : null;
  }
  function lerContador() {
    const el = porTexto(/\d+ ?DE ?\d+ ?VENCIDOS/)[0];
    const m = el && txt(el).match(/(\d+) ?DE ?(\d+) ?VENCIDOS/);
    return m ? { feitos: +m[1], total: +m[2] } : null;
  }

  /* ---- janelas do jogo que travam o macro ---- */
  // "Já batalhamos hoje. FULANO" (clicou num NPC vizinho que já foi vencido) -> ENTENDI
  const popupJaBatalhou = () => porTexto(/JA BATALHAMOS HOJE/).length > 0;
  // "Novo golpe" (pokémon quer aprender um golpe) -> fecha; dá pra aprender depois pelo jogo
  const popupNovoGolpe = () => porTexto(/^NOVO GOLPE$/).length > 0 && porTexto(/ESQUECER QUAL/).length > 0;
  function botaoFechar() { // o "X" da janela (nunca "Não aprender")
    return [...document.querySelectorAll('button,[role="button"],[aria-label],[title]')].find(e => {
      if (e === host || !naTela(e)) return false;
      const rot = (e.getAttribute('aria-label') || e.getAttribute('title') || '').toLowerCase();
      return /^(fechar|close|x)$/.test(rot) || /^[x×✕✖]$/i.test(txt(e));
    }) || null;
  }
  async function fecharPopups() {
    let fechou = false;
    for (let i = 0; i < 4; i++) {
      if (popupJaBatalhou()) {
        const b = porTexto(/^ENTENDI$/).filter(e => !desabilitado(e))[0];
        if (b) await clicar(b); else await tecla('Escape');
        log('fechei a janela "Já batalhamos hoje"');
      } else if (popupNovoGolpe()) {
        await tecla('Escape');
        if (!(await waitFor(() => !popupNovoGolpe(), 1200))) { const x = botaoFechar(); if (x) await clicar(x); }
        log('fechei a janela "Novo golpe" (dá pra aprender o golpe depois)');
      } else break;
      fechou = true;
      await waitFor(() => !popupJaBatalhou() && !popupNovoGolpe(), 1500);
    }
    return fechou;
  }

  async function abrirMapa(timeout = 15000) {
    if (mapaAberto()) return true;
    const fim = Date.now() + timeout;
    let tentativa = 0;
    while (Date.now() < fim) {
      await fecharPopups();
      await tecla(cfg.teclaMapa);
      if (await waitFor(mapaAberto, 1500)) return true;
      // fallback: botão da barra com title/aria "mapa"
      const b = [...document.querySelectorAll('[title],[aria-label]')]
        .find(e => /mapa|map/i.test(e.getAttribute('title') || e.getAttribute('aria-label') || '') && naTela(e));
      if (b) { await clicar(b); if (await waitFor(mapaAberto, 1500)) return true; }
      // o mapa não abriu: provavelmente tem alguma janela do jogo aberta por cima -> ESC fecha
      if (++tentativa <= 20) { log('o mapa não abriu: apertando ESC pra fechar alguma janela aberta'); await tecla('Escape'); }
      await sleep(800);
    }
    return false;
  }

  async function abrirAbaNpc() {
    if (listaNpcAberta()) return 'ok';
    // "NPCs" exato; se não achar, o menor elemento que contenha NPCS (ícone + texto)
    let aba = porTexto(/^NPCS?$/)[0];
    if (!aba) aba = porTexto(/(^|\W)NPCS(\W|$)/).filter(e => txt(e).length <= 12)[0];
    if (!aba) return 'botão NPCs não encontrado';
    for (let i = 0; i < 3; i++) {
      await clicar(aba);
      if (await waitFor(listaNpcAberta, cfg.timeoutLista / 2)) return 'ok';
    }
    return 'cliquei em NPCs mas a lista não foi reconhecida';
  }

  /** Lê os cards da lista. Cada card tem um "Nv. XX" e um status (Desafiar / Vencido / Bloqueado).
   *  Lê SEMPRE o texto atual da página (o jogo move os cards de lugar quando um NPC é vencido). */
  function lerCards() {
    const cards = [], els = [];
    const subir = (ini, re) => { // sobe até o maior bloco que ainda tem só UM desse texto
      let card = ini;
      while (card.parentElement && card.parentElement !== document.body &&
        (norm(card.parentElement.textContent).match(re) || []).length === 1) card = card.parentElement;
      return card;
    };
    const add = (card) => {
      if (els.some(e => e === card || e.contains(card) || card.contains(e))) return;
      const linhas = (card.innerText || card.textContent || '').split('\n').map(s => s.trim()).filter(Boolean)
        .filter(l => !/^(nv\.?\s*\d+|desafiar|bloqueado|vencido|dispon[ií]vel)/i.test(l));
      const nome = norm(linhas[0] || '');
      if (!nome) return;
      const t = norm(card.textContent);
      const local = norm(linhas[1] || '');
      els.push(card);
      cards.push({ el: card, nome, local, chave: nome + '|' + local, disponivel: /DESAFIAR/.test(t) && !/BLOQUEADO/.test(t) });
    };
    for (const nv of porTexto(/^NV\. ?\d+$/, { soNaTela: false, fresco: true })) add(subir(nv, /NV\. ?\d+/g));
    // 2º jeito: pelo "Desafiar" (se o jogo mudar o jeito de mostrar o nível, os disponíveis ainda aparecem)
    for (const st of porTexto(/^DESAFIAR$/, { soNaTela: false, fresco: true })) add(subir(st, /DESAFIAR/g));
    return cards;
  }

  // o que o macro está vendo na lista (vai pro registro quando ele enxerga NPCs de menos)
  function diagnosticoLista() {
    const nvs = porTexto(/^NV\. ?\d+$/, { soNaTela: false });
    const cards = lerCards();
    const nomes = [...new Set(cards.map(c => c.nome))];
    const conta = new Map();
    for (const c of cards) { const p = scrollPai(c.el); if (p) conta.set(p, (conta.get(p) || 0) + 1); }
    const sc = [...conta.keys()][0];
    return `${nvs.length} "Nv." na página · ${cards.length} cards · ${nomes.length} nomes (${nomes.slice(0, 3).join(' / ').slice(0, 90)})` +
      ` · rolagem: ${sc ? Math.round(sc.scrollTop) + '/' + sc.scrollHeight + ' (vê ' + sc.clientHeight + ')' : 'não achei'}` +
      ` · página ${document.visibilityState}`;
  }
  // salva o painel da lista (HTML) num arquivo da pasta do macro (diagnostico-lista.html), pra
  // dar pra ver exatamente o que o jogo mostrou quando o macro enxergou NPCs de menos
  let diagSalvo = 0;
  function salvarDiagnostico() {
    if (typeof window.__rotaDiag !== 'function' || Date.now() - diagSalvo < 600000) return;
    diagSalvo = Date.now();
    try {
      const f = porTexto(/^FALTAM ?\d+/, { soNaTela: false, fresco: true })[0];
      let painel = f;
      while (painel && painel.parentElement && !/HUNTS/.test(norm(painel.textContent))) painel = painel.parentElement;
      const html = '<!-- Rota NPC ' + new Date().toISOString() + ' · ' + innerWidth + 'x' + innerHeight + ' · ' +
        diagnosticoLista().replace(/--/g, '-') + ' -->\n' + ((painel || document.body).outerHTML || '');
      window.__rotaDiag(html).then(ok => { if (ok) log('🔎 salvei diagnostico-lista.html na pasta do macro (mande pro suporte)'); }, () => {});
    } catch (e) { console.error('[RotaNPC] diagnóstico', e); }
  }
  function scrollPai(el) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const oy = getComputedStyle(p).overflowY;
      if (/(auto|scroll|overlay)/.test(oy) && p.scrollHeight > p.clientHeight + 5) return p;
    }
    return null;
  }

  // posição da lista onde o último NPC foi achado: a próxima busca começa dali
  // (os de cima já foram feitos/pulados), em vez de descer a lista inteira de novo
  let ultimoScroll = 0;
  let ultimoVistos = 0; // quantos NPCs a última varredura completa enxergou na lista
  // por que cada NPC NÃO vencido ainda está lá (pra mensagem final explicar o "Faltam")
  function motivoFalta(c) {
    if (/BLOQUEADO/.test(txt(c.el))) return 'bloqueados (pedem insígnia)';
    const m = puladas.get(c.chave);
    if (m === 'precisa de insígnia') return 'pedem insígnia';
    if (m === 'fechado' || m === 'sem ícone azul' || (!m && ehFechado(c))) return 'sem ícone azul (insígnia/Surf?)';
    if (m === 'derrota') return 'derrota(s)';
    if (m) return 'falharam (F8 tenta de novo)';
    if (c.local && locaisBloqueados.has(c.local)) return 'lugar pulado';
    return 'outros';
  }
  let ultimoDetalhe = new Map(); // motivo -> quantos (última olhada completa)
  let resumoFaltam = '';         // vai pro aviso do Windows
  let ultimosPendentes = 0; // quantos NÃO vencidos a última varredura viu (disponíveis, pulados, fechados, bloqueados)
  let varredurasCurtas = 0; // quantas vezes seguidas a varredura viu bem menos NPCs que o total do jogo
  // NPCs FECHADOS (lembrados entre rotas): NPC que dá pra teleportar mas não dá pra desafiar
  // (sem ícone azul / pede insígnia) nas duas passadas. Nas próximas rotas ele nem tenta esses;
  // só testa 1 por lugar ("sondagem") pra perceber quando a pessoa ganhar a insígnia.
  const fechados = () => new Set(cfg.fechados || []);
  const sondados = new Set(); // lugares cujo NPC fechado já foi testado nesta rota
  const ehFechado = (c) => fechados().has(c.chave);
  const serve = (c) => c.disponivel && !puladas.has(c.chave) && !(c.local && locaisBloqueados.has(c.local)) &&
    !(ehFechado(c) && sondados.has(c.local || c.chave));
  function marcarFechado(npc) {
    const f = fechados(); if (f.has(npc.chave)) return;
    f.add(npc.chave); cfg.fechados = [...f]; saveCfg();
    log(`🔒 ${npc.nome} anotado como fechado: nas próximas rotas ele não perde tempo com ele`);
  }
  function abrirLocal(local) { // ganhou a insígnia: libera todos os fechados daquele lugar
    const antes = (cfg.fechados || []).length;
    cfg.fechados = (cfg.fechados || []).filter(k => k.split('|')[1] !== local);
    if (cfg.fechados.length !== antes) { saveCfg(); log(`🔓 ${local}: liberou! Vou tentar todos de lá de novo.`); }
  }

  async function proximoNpc() {
    const retomar = ultimoScroll;
    const cards = lerCards();
    if (!cards.length) return null;
    // algum NPC disponível já carregado na lista? pega direto, sem rolar nada
    const direto = cards.find(serve);
    if (direto) return direto;
    // a barra de rolagem da lista: o card de detalhe (embaixo) também tem "Nv." e não fica dentro dela
    const conta = new Map();
    for (const c of cards) { const p = scrollPai(c.el); if (p) conta.set(p, (conta.get(p) || 0) + 1); }
    const sc = [...conta].sort((a, b) => b[1] - a[1]).map(([p]) => p)[0] || null;

    // última passada (lenta = true) desce a lista inteira devagar, pra não "acabar" antes da hora
    const partidas = sc && ultimoScroll > 0 ? [[ultimoScroll, false], [0, false], [0, true]] : [[0, false], [0, true]];
    for (const [inicio, lenta] of partidas) {
      if (sc) { sc.scrollTop = inicio; sc.dispatchEvent(new Event('scroll')); await (lenta ? sleep(800) : pausa(0.6)); }
      const vistos = new Set(); let pendentes = 0; const detalhe = new Map();
      for (let i = 0; i < 600; i++) {
        for (const c of lerCards()) {
          if (vistos.has(c.chave)) continue;
          vistos.add(c.chave);
          if (!/VENCIDO/.test(txt(c.el))) { pendentes++; const mf = motivoFalta(c); detalhe.set(mf, (detalhe.get(mf) || 0) + 1); }
          if (serve(c)) {
            if (sc) ultimoScroll = Math.max(0, sc.scrollTop - sc.clientHeight / 2);
            return c;
          }
        }
        if (!sc) break;
        const antes = sc.scrollTop;
        sc.scrollTop += Math.max(60, sc.clientHeight * (lenta ? 0.5 : 0.8));
        sc.dispatchEvent(new Event('scroll')); // minimizado o navegador não avisa a lista que ela rolou
        await (lenta ? sleep(350) : pausa(0.5));
        if (Math.abs(sc.scrollTop - antes) < 2) {
          // parece o fim: a lista pode estar carregando mais NPCs. Espera um pouco antes de desistir.
          const altura = sc.scrollHeight, qtd = vistos.size;
          let cresceu = false;
          for (let k = 0; k < (lenta ? 6 : 3) && !cresceu; k++) {
            await sleep(400);
            cresceu = sc.scrollHeight > altura + 2 || lerCards().some(c => !vistos.has(c.chave));
          }
          if (!cresceu) break; // agora sim: fim da lista
        }
      }
      ultimoVistos = vistos.size; ultimosPendentes = pendentes; ultimoDetalhe = detalhe;
    }
    ultimoScroll = retomar; // se a lista estava incompleta, a próxima olhada recomeça perto do último NPC
    return null;
  }

  async function teleportar(card) {
    card.el.scrollIntoView({ block: 'center' });
    await pausa(0.4);
    await clicar(card.el);
    const btn = await waitFor(() => {
      const b = porTexto(/^TELEPORTAR ATE LA$/)[0];
      if (!b) return null;
      let p = b;
      for (let i = 0; i < 8 && p; i++, p = p.parentElement) if (txt(p).includes(card.nome)) return b;
      return null;
    }, cfg.timeoutLista);
    if (!btn) return 'detalhe não abriu';
    await pausa(0.6);
    if (desabilitado(btn)) return 'bloqueado';
    await clicar(btn);
    const ok = await waitFor(() => !mapaAberto() || porTexto(/VOCE ESTA DIANTE DE/).length, cfg.timeoutTeleporte);
    if (!ok) return 'teleporte não aconteceu';
    await pausa(2); // garantia: o jogo termina de trocar de mapa (o desafiar() ainda espera o ícone parar)
    return null;
  }

  /* -------- ícone azul de espadas (só pra saber se o NPC está liberado) -------- */
  const sinaisBatalha = () => porTexto(exato(cfg.sinaisBatalha)).length > 0;
  const COR_ICONE = [40, 124, 224]; // azul do ícone, medido no jogo

  /** Lê pixels do canvas do jogo numa cópia reduzida (1 pixel a cada 2 px da tela, sem borrar as cores).
   *  Numa tela 2560x1216 isso é 4x menos dado que a cópia inteira. null = não deu pra ler (ex.: WebGL). */
  let offCv = null;
  function pixelsCanvas(cv) {
    try {
      const r = cv.getBoundingClientRect();
      const w = Math.max(1, Math.round(r.width / 2)), h = Math.max(1, Math.round(r.height / 2));
      offCv = offCv || document.createElement('canvas');
      if (offCv.width !== w || offCv.height !== h) { offCv.width = w; offCv.height = h; }
      const ctx = offCv.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(cv, 0, 0, w, h);
      const d = ctx.getImageData(0, 0, w, h);
      // tudo preto/transparente = não legível
      let algo = false;
      for (let i = 0; i < d.data.length; i += 4 * 997) if (d.data[i + 3] && (d.data[i] || d.data[i + 1] || d.data[i + 2])) { algo = true; break; }
      return algo ? d : null;
    } catch { return null; }
  }
  /** Procura manchas da cor do ícone; devolve o centro (em px de tela) da mais perto do centro. */
  function iconeCanvas(cv, cor, d) {
    d = d || pixelsCanvas(cv); if (!d) return null;
    const r = cv.getBoundingClientRect(), s = r.width / d.width;
    const passo = Math.max(1, Math.round(2 / s)), celula = Math.round(40 / s), tol = 28;
    const grupos = new Map();
    for (let y = 0; y < d.height; y += passo) for (let x = 0; x < d.width; x += passo) {
      const i = (y * d.width + x) * 4;
      if (Math.abs(d.data[i] - cor[0]) < tol && Math.abs(d.data[i + 1] - cor[1]) < tol && Math.abs(d.data[i + 2] - cor[2]) < tol) {
        const k = ((x / celula) | 0) + ',' + ((y / celula) | 0);
        const g = grupos.get(k) || { n: 0, sx: 0, sy: 0, minY: 1e9, maxY: 0 };
        g.n++; g.sx += x; g.sy += y; g.minY = Math.min(g.minY, y); g.maxY = Math.max(g.maxY, y);
        grupos.set(k, g);
      }
    }
    const cx = innerWidth / 2, cy = innerHeight / 2;
    let melhor = null;
    for (const g of grupos.values()) {
      if (g.n < 15) continue;
      const x = r.left + (g.sx / g.n) * s, y = r.top + (g.sy / g.n) * s;
      const dist = Math.hypot(x - cx, y - cy);
      if (!melhor || dist < melhor.dist) melhor = { x, y, h: Math.max(16, (g.maxY - g.minY) * s), dist };
    }
    return melhor;
  }

  /** {x,y,h} do ícone azul mais perto do centro · null = não tem · {ilegivel} = não deu pra ler a tela */
  function localizarIcone() {
    const cv = document.querySelector('canvas');
    const d = cv && pixelsCanvas(cv);
    if (!d) return { ilegivel: true };
    return iconeCanvas(cv, COR_ICONE, d);
  }

  const janelaDesafio = () => porTexto(cfg.tituloDesafio).length > 0;
  const janelaResultado = () => porTexto(cfg.tituloResultado).length > 0;
  const emBatalha = () => sinaisBatalha() || janelaResultado();

  /** Na janela "Desafio de Batalha", clica em LUTAR (nunca em "Agora não"). */
  async function clicarLutar() {
    const btn = await waitFor(() => porTexto(exato(cfg.botaoLutar)).filter(e => !desabilitado(e))[0], 4000);
    if (!btn) return false;
    await pausa(0.6);
    await clicar(btn);
    return !!(await waitFor(emBatalha, 10000));
  }

  // NPC que exige insígnia: "FULANO: Volte quando tiver a insígnia 6!"
  // (só conta se a mensagem for DESTE NPC — a barra guarda a última mensagem)
  let npcAtual = '';
  const pedeInsignia = () => porTexto(/VOLTE QUANDO TIVER/)
    .some(e => !npcAtual || txt(e).includes(npcAtual) || txt(e.parentElement || e).includes(npcAtual));

  /* NPC que anda: o Z só pega o NPC colado no personagem. Clicando no NPC, o jogo anda até ele e
   * abre o desafio. Onde fica o corpo dele em relação ao ícone azul a pessoa mostra UMA vez
   * (calibração: clica no NPC com a faixa amarela) e vale pra todas as contas. */
  const CHAVE_CALIB = 'NPC@calibragem';
  const calibNpc = () => { const c = gin.pos[CHAVE_CALIB]; return c && !c.apagado && typeof c.dx === 'number' ? c : null; };
  async function calibrarNpc(abriu) {
    const msg = 'Calibrar: clique em cima do NPC (no corpo dele, não no ícone azul) — só desta vez';
    log('👆 ' + msg); aviso(msg);
    let clique = null, pulou = false;
    ensino = { alvo: 'canvas', comIcone: true, resolve: (p) => { if (!clique) clique = p; } };
    pularEnsino = () => { pulou = true; };
    try {
      const ini = Date.now();
      while (!pulou && !clique && Date.now() - ini < 120000) await sleep(100);
    } finally { ensino = null; pularEnsino = null; aviso(''); }
    if (!clique || !clique.icone || clique.icone.ilegivel) { log('calibração pulada'); return false; }
    // só vale se o clique abriu o desafio (prova que acertou o NPC)
    if (!(await waitFor(abriu, 8000))) { log('o clique não abriu o desafio → calibração não guardada'); return false; }
    const ic = clique.icone;
    gin.pos[CHAVE_CALIB] = { dx: (clique.x - ic.x) / ic.h, dy: (clique.y - ic.y) / ic.h, quando: Date.now() };
    saveGin(); salvarCompartilhado();
    log('✔ clique no NPC calibrado (vale pra todas as contas)');
    return true;
  }
  async function perseguirNpc(abriu) {
    const c = calibNpc();
    if (!c) return calibrarNpc(abriu);
    for (let t = 0; t < 3 && running; t++) {
      const loc = localizarIcone();
      if (!loc || loc.ilegivel) return false;
      const x = loc.x + c.dx * loc.h, y = loc.y + c.dy * loc.h;
      // só clica se o ponto for o jogo mesmo (sem janela/menu do jogo por cima)
      const sob = document.elementFromPoint(x, y);
      if (!sob || sob.tagName !== 'CANVAS') { log('NPC coberto por alguma janela → não cliquei nele'); return false; }
      log(`NPC longe/andando → clicando nele${t ? ' de novo' : ''}`);
      await clickAt(x, y);
      // espera abrir; se o ícone se mexer bastante (ele andou), clica de novo no lugar novo
      const ini = Date.now();
      while (Date.now() - ini < 3500) {
        await sleep(200);
        if (abriu()) return true;
        const ag = localizarIcone();
        if (ag && !ag.ilegivel && Math.hypot(ag.x - loc.x, ag.y - loc.y) > Math.max(30, loc.h * 1.5) && Date.now() - ini > 900) break;
      }
      await tecla(cfg.teclaInteragir); // chegou do lado: o Z pega
      if (await waitFor(abriu, 1200)) return true;
    }
    return false;
  }

  /** Retorna 'ok' | 'insignia' | 'sem-icone' | 'falhou'. */
  async function desafiar(nome = '') {
    npcAtual = nome;
    if (janelaDesafio()) return (await clicarLutar()) ? 'ok' : 'falhou';
    if (emBatalha()) return 'ok';
    if (pedeInsignia()) return 'insignia';
    // Z = interagir com o NPC da frente. O ícone azul só diz se ele está liberado.
    const temIcone = await waitFor(() => !mapaAberto() && localizarIcone(), 3000);
    const abriu = () => janelaDesafio() || emBatalha() || pedeInsignia() || popupJaBatalhou();
    let persegui = false;
    for (let i = 0; i < 3; i++) {
      checkRun();
      await fecharPopups();
      const jaAbriu = abriu();
      if (!jaAbriu) { log('tentando desafiar: tecla Z' + (i > 0 ? ' (de novo)' : '')); await tecla(cfg.teclaInteragir); }
      if (jaAbriu || await waitFor(abriu, !temIcone ? 1500 : i ? 2000 : cfg.timeoutInicioBatalha)) {
        if (popupJaBatalhou()) {
          const doProprio = npcAtual && porTexto(/JA BATALHAMOS HOJE/).some(e => txt(e.parentElement || e).includes(npcAtual)) ||
            npcAtual && porTexto(new RegExp('^' + npcAtual.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.?$')).length > 0;
          await fecharPopups();
          if (doProprio) return 'ja-vencido';
          log('o Z pegou o NPC do lado (já vencido)');
          await sleep(800);
          continue;
        }
        if (janelaDesafio()) { log('janela de desafio → LUTAR'); return (await clicarLutar()) ? 'ok' : 'falhou'; }
        if (emBatalha()) return 'ok';
        return 'insignia';
      }
      if (!temIcone) break; // sem ícone azul e o Z não abriu nada: NPC fechado
      // o Z só pega o NPC colado no personagem: se ele andou, clica nele (o jogo anda até ele)
      if (i === 0 && !persegui) {
        persegui = true;
        // só vai atrás se ele andou mesmo (ícone mudou de lugar) ou está longe do personagem (centro da tela);
        // NPC parado do lado e o Z sem efeito = é outra coisa (janela aberta etc.), clicar não ajuda
        const ag = localizarIcone();
        const andou = ag && !ag.ilegivel && temIcone && !temIcone.ilegivel &&
          Math.hypot(ag.x - temIcone.x, ag.y - temIcone.y) > Math.max(12, ag.h * 0.6);
        const longe = ag && !ag.ilegivel && ag.dist > ag.h * 4;
        const r = (andou || longe) && await perseguirNpc(abriu);
        if (r) { i = -1; continue; } // abriu algo: o começo do laço trata (popup/desafio/batalha)
      }
      await sleep(700);
    }
    await fecharPopups();
    return temIcone ? 'falhou' : 'sem-icone';
  }

  /** Lê a janela "Resultado da Batalha": 'vitoria' | 'derrota' | '?' */
  function lerResultado() {
    if (porTexto(/^DERROTA!?$/).length || porTexto(/VOCE PERDEU PARA/).length) return 'derrota';
    if (porTexto(/^VITORIA!?$/).length) return 'vitoria';
    return '?';
  }

  /** Batalha é automática: espera a janela "Resultado da Batalha", lê o resultado e clica em CONTINUAR.
   *  Retorna 'vitoria' | 'derrota' | '?' */
  async function esperarFimBatalha() {
    const fim = Date.now() + cfg.batalhaMax;
    let semSinal = 0;
    while (Date.now() < fim) {
      checkRun();
      if (janelaResultado()) {
        const b = porTexto(exato(cfg.botoesFimBatalha)).filter(e => !desabilitado(e))[0];
        if (b) {
          const res = lerResultado();
          log('resultado: ' + ({ vitoria: 'VITÓRIA', derrota: 'DERROTA', '?': '?' })[res] + ' → CONTINUAR');
          await pausa(0.6);
          await clicar(b);
          await waitFor(() => !janelaResultado(), 5000);
          return res;
        }
      }
      // segurança: se a batalha sumiu sem tela de resultado por um tempo, segue em frente
      const passo = Math.max(150, vel().poll);
      semSinal = sinaisBatalha() ? 0 : semSinal + passo;
      if (semSinal >= 8000) return '?';
      await sleep(passo);
    }
    return '?';
  }

  /* ============================ GINÁSIOS ============================ */
  // Cada ginásio por dentro é diferente e o líder não tem ícone azul. Então, na 1ª vez em cada
  // ginásio, o macro grava os cliques da pessoa (porta, chão se precisar, líder) até abrir o desafio,
  // em relação à tela do jogo. Como o "Ir" sempre deixa o personagem no mesmo lugar, nas próximas
  // vezes os cliques caem nos mesmos pontos e o próprio jogo faz o caminho até o líder.
  // Os caminhos valem pra todas as contas (arquivo ginasios-caminhos.json, via rota_npc.py).
  const STORE_GIN = 'pokeafk_rota_ginasios_v1';
  const gin = (() => {
    const g = { fazerNpc: true, fazerGinasio: false, fazerLiga: false, icone: null, pos: {} };
    try { Object.assign(g, JSON.parse(localStorage.getItem(STORE_GIN) || '{}')); } catch {}
    if (!g.pos || typeof g.pos !== 'object') g.pos = {};
    return g;
  })();
  const saveGin = () => { try { localStorage.setItem(STORE_GIN, JSON.stringify(gin)); } catch {} };

  // CAMINHOS COMPARTILHADOS ENTRE AS CONTAS: o rota_npc.py guarda num arquivo da pasta
  // (ginasios-caminhos.json). Cada ginásio/ícone tem "quando" foi ensinado: vale o mais novo.
  // Apagar = deixar {apagado:true, quando} (pra o apagado também passar pras outras contas).
  const temArquivo = () => typeof window.__rotaGinLer === 'function' && typeof window.__rotaGinSalvar === 'function';
  const maisNovo = (a, b) => (b && (!a || (b.quando || 0) > (a.quando || 0))) ? b : a;
  async function lerCompartilhado() {
    if (!temArquivo()) return false;
    try {
      const s = await window.__rotaGinLer();
      if (!s) return false;
      const d = JSON.parse(s);
      let veio = 0;
      for (const [k, v] of Object.entries(d.pos || {})) {
        const novo = maisNovo(gin.pos[k], v);
        if (novo !== gin.pos[k]) { gin.pos[k] = novo; if (novo.passos) veio++; }
      }
      const ic = maisNovo(gin.icone, d.icone);
      if (ic !== gin.icone) gin.icone = ic;
      saveGin();
      if (veio) log(`📂 ${veio} caminho(s) de ginásio vindos das outras contas`);
      return true;
    } catch { return false; }
  }
  async function salvarCompartilhado() {
    if (!temArquivo()) return;
    await lerCompartilhado(); // junta antes, pra não apagar o que outra conta ensinou
    try { await window.__rotaGinSalvar(JSON.stringify({ icone: gin.icone, pos: gin.pos }, null, 1)); } catch {}
  }
  // ao abrir o jogo: manda os caminhos desta conta pro arquivo (e pega os das outras)
  setTimeout(() => { salvarCompartilhado(); }, 3000);
  const ginTentativas = new Map(); // líder -> tentativas nesta rodada
  const ginFim = new Map();        // líder -> como terminou nesta rodada
  const ginStats = { vencidos: 0, derrotas: 0 };

  const canvasJogo = () => document.querySelector('canvas');
  const painelGinasio = () => porTexto(/^ESTOJO DE /).length > 0 || porTexto(/^\d ?\/ ?\d+ INSIGNIAS$/).length > 0;
  const RE_STATUS = /^(REVANCHE|VENCIDO HOJE|DESAFIAR)( ?[›>»])?$/;
  const RE_IR = /^IR( ?[›>»])?$/;

  /** Cards dos líderes: { nome, status, ir, desafiar } na ordem da tela. */
  function lerGinasios() {
    const out = [];
    const liga = (lerLiga() || {}).card;
    for (const st of porTexto(RE_STATUS, { soNaTela: false })) {
      if (liga && liga.contains(st)) continue; // os membros da Liga não são ginásios
      let card = st;
      // sobe até o card do líder: para antes de juntar outro líder (outro status ou outro "Nv.")
      // — se só 1 líder tiver status (conta nova), sem isso subiria até a tela inteira
      const conta = (el) => porTexto(RE_STATUS, { root: el, soNaTela: false }).length;
      const nivs = (el) => (txt(el).match(/NV\. ?\d+/g) || []).length;
      while (card.parentElement && card.parentElement !== document.body &&
             nivs(card.parentElement) <= 1 && conta(card.parentElement) === 1) card = card.parentElement;
      if (nivs(card) !== 1) continue; // não é um card de líder
      // nome = 1ª linha com letra minúscula (os selos/tipos são em MAIÚSCULAS; ex.: "Brock", "Lt. Surge")
      const linhas = (card.innerText || '').split('\n').map(s => s.trim()).filter(Boolean);
      const nomeBonito = linhas.find(l => /[a-zà-ú]/.test(l) && !/^(ir|ás|as)\b/i.test(l) && !/nv\./i.test(l)) || '';
      if (!nomeBonito) continue;
      const status = txt(st).replace(/[ ›>»]+$/, '');
      const ir = porTexto(RE_IR, { root: card, soNaTela: false })[0] || null;
      out.push({ nome: norm(nomeBonito), nomeBonito, status, ir, desafiar: status === 'DESAFIAR' ? st : null, el: card });
    }
    return out;
  }

  /* ---- "ensinar": espera a pessoa clicar (o clique dela também vale no jogo) ---- */
  let ensino = null; // { resolve, alvo: 'canvas' | 'dom' }
  window.addEventListener('pointerdown', (e) => {
    if (!ensino || clicandoAgora || !e.isTrusted) return;
    if (e.composedPath().includes(host)) return; // clique no painel do macro não conta
    if (ensino.alvo === 'canvas') {
      // só cliques que caem NO JOGO (não na barra/janelas por cima dele)
      const cv = canvasJogo(); if (!cv || e.target !== cv) return;
      const r = cv.getBoundingClientRect();
      ensino.resolve({ fx: (e.clientX - r.left) / r.width, fy: (e.clientY - r.top) / r.height, w: Math.round(r.width), h: Math.round(r.height), t: Date.now(),
        x: e.clientX, y: e.clientY, icone: ensino.comIcone ? localizarIcone() : null });
    } else if (e.target.tagName !== 'CANVAS') {
      ensino.resolve({ el: e.target, x: e.clientX, y: e.clientY });
    }
  }, true);
  /** Mostra o pedido no painel e espera o clique num botão da tela (até 3 min). null = pulou/acabou o tempo. */
  async function ensinar(msg, alvo = 'dom') {
    log('👆 ' + msg);
    aviso(msg);
    let res; // undefined = ainda esperando
    ensino = { resolve: (v) => { if (res === undefined) res = v; }, alvo };
    pularEnsino = () => { if (res === undefined) res = null; };
    try {
      const fim = Date.now() + 180000;
      while (res === undefined && Date.now() < fim) await sleep(100);
      return res || null;
    } finally { ensino = null; pularEnsino = null; aviso(''); }
  }
  let pularEnsino = null;

  /** Grava TODOS os cliques da pessoa no jogo até abrir a janela de desafio (porta, caminho, líder).
   *  Devolve a lista de cliques ({fx,fy,w,h,dt}) ou null se pulou / acabou o tempo. */
  async function ensinarCaminho(msg, terminou) {
    log('👆 ' + msg);
    aviso(msg);
    const passos = [];
    let pulou = false, ultimo = Date.now();
    ensino = { alvo: 'canvas', resolve: (p) => { p.dt = passos.length ? p.t - passos[passos.length - 1].t : 0; passos.push(p); ultimo = Date.now(); } };
    pularEnsino = () => { pulou = true; };
    try {
      // espera até abrir o desafio (ou 3 min sem nenhum clique)
      while (!pulou && !terminou() && Date.now() - ultimo < 180000) await sleep(100);
      if (pulou || !terminou() || !passos.length) return null;
      return passos.map(({ fx, fy, w, h, dt }) => ({ fx, fy, w, h, dt }));
    } finally { ensino = null; pularEnsino = null; aviso(''); }
  }

  /* ---- abrir o menu de ginásios (ícone da barra de cima) ---- */
  function assinatura(el) {
    const b = clicavel(el);
    const img = el.tagName === 'IMG' ? el : b.querySelector('img');
    return {
      title: b.getAttribute('title') || '', aria: b.getAttribute('aria-label') || '',
      img: img ? (img.getAttribute('src') || '').split('/').pop().split('?')[0] : '',
      cls: String(b.className || '').slice(0, 80), tag: b.tagName,
    };
  }
  function acharIconeGinasio() {
    const s = gin.icone;
    if (s) {
      if (s.img) {
        const img = [...document.querySelectorAll('img')].find(i => naTela(i) && (i.getAttribute('src') || '').split('?')[0].endsWith(s.img));
        if (img) return clicavel(img);
      }
      if (s.title || s.aria) {
        const e = [...document.querySelectorAll('[title],[aria-label]')].find(e => naTela(e) &&
          (s.title && e.getAttribute('title') === s.title || s.aria && e.getAttribute('aria-label') === s.aria));
        if (e) return e;
      }
      if (s.cls) {
        const e = [...document.querySelectorAll(s.tag || '*')].find(e => naTela(e) && String(e.className || '').slice(0, 80) === s.cls);
        if (e) return e;
      }
    }
    // sem ensinar: o botão da barra tem o texto "GINÁSIOS" embaixo do ícone
    const rotulo = porTexto(/^GINASIOS$/).find(e => e.getBoundingClientRect().top < innerHeight * 0.25);
    if (rotulo) return clicavel(rotulo);
    // ou pelo nome do botão / da imagem
    const re = /gin[aá]sio|gym|ins[ií]gnia|badge|l[ií]der/i;
    for (const e of document.querySelectorAll('[title],[aria-label],img')) {
      if (e === host || !naTela(e)) continue;
      const t = (e.getAttribute('title') || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('alt') || '') + ' ' + (e.getAttribute('src') || '');
      if (re.test(t)) return clicavel(e);
    }
    return null;
  }
  async function abrirGinasios() {
    if (painelGinasio()) return true;
    for (let i = 0; i < 12; i++) {
      checkRun();
      await fecharPopups();
      if (mapaAberto()) { await tecla('Escape'); await pausa(); }
      const b = acharIconeGinasio();
      if (b) {
        await clicar(b);
        if (await waitFor(painelGinasio, 2500)) return true;
      } else if (!gin.icone || gin.icone.apagado) {
        const r = await ensinar('Clique no ícone de GINÁSIOS na barra de cima (só desta vez)', 'dom');
        if (!r) return false;
        gin.icone = assinatura(r.el); gin.icone.x = r.x; gin.icone.y = r.y; gin.icone.vw = innerWidth; gin.icone.vh = innerHeight;
        gin.icone.quando = Date.now(); saveGin(); salvarCompartilhado(); log('✔ ícone de ginásios guardado');
        if (await waitFor(painelGinasio, 3000)) return true;
        continue;
      } else if (gin.icone.vw === innerWidth && gin.icone.vh === innerHeight) {
        await clickAt(gin.icone.x, gin.icone.y); // último recurso: o mesmo ponto da tela
        if (await waitFor(painelGinasio, 2500)) return true;
      }
      log('o menu de ginásios não abriu: apertando ESC pra fechar alguma janela');
      await tecla('Escape');
      await sleep(800);
    }
    return false;
  }

  // janelas "iguais" podem diferir alguns px (borda, barra de rolagem: ex. 2548x1208 e 2560x1216).
  // Até 32 px o clique erra no máximo ~16 px (menos que meio quadradinho do mapa): usa o mesmo caminho.
  const TOL_TAMANHO = 32;
  const posValida = (p) => {
    const cv = canvasJogo(); if (!p || !cv) return false;
    const r = cv.getBoundingClientRect();
    return Math.abs(p.w - r.width) <= TOL_TAMANHO && Math.abs(p.h - r.height) <= TOL_TAMANHO;
  };
  // o caminho vale pra um tamanho de janela: 'BROCK@1400x900'
  const tamanhoAgora = () => { const r = canvasJogo().getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
  const tamanhosSalvos = (g) => Object.keys(gin.pos).filter(x => x.startsWith(g.nome + '@') && gin.pos[x].passos)
    .map(x => x.split('@')[1]);
  const chaveGin = (g) => {
    const [w, h] = tamanhoAgora();
    const dist = (t) => { const [a, b] = t.split('x').map(Number); return Math.max(Math.abs(a - w), Math.abs(b - h)); };
    const perto = tamanhosSalvos(g).filter(t => dist(t) <= TOL_TAMANHO).sort((a, b) => dist(a) - dist(b))[0];
    return g.nome + '@' + (perto || w + 'x' + h);
  };
  async function clicarPos(p) {
    const r = canvasJogo().getBoundingClientRect();
    await clickAt(r.left + p.fx * r.width, r.top + p.fy * r.height);
  }
  const ehLider = () => porTexto(/^LIDER$/).length > 0;

  /* ---- "a tela assentou?": compara miniaturas do jogo (64x36) a cada 150 ms ----
   * Andando com a câmera seguindo ou trocando de mapa, a tela inteira muda muito; parado, quase nada
   * (só neve/água/NPCs mexendo). Em sala fixa a câmera não anda, mas aí os pontos da tela também não
   * mudam, então dá pra clicar o próximo (o jogo só muda o destino). Tela escura = carregando mapa. */
  let miniCv = null;
  function miniatura() {
    const cv = canvasJogo(); if (!cv) return null;
    try {
      miniCv = miniCv || Object.assign(document.createElement('canvas'), { width: 64, height: 36 });
      const c = miniCv.getContext('2d', { willReadFrequently: true });
      c.drawImage(cv, 0, 0, 64, 36);
      return c.getImageData(0, 0, 64, 36).data;
    } catch { return null; }
  }
  const difMedia = (a, b) => { let s = 0; for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); return s / (a.length / 4) / 3; };
  // tela de carregamento: escura ou lisa (quase uma cor só, ex.: fundo cinza com "carregando")
  const escura = (a) => {
    const n = a.length / 4; let s = 0, s2 = 0;
    for (let i = 0; i < a.length; i += 4) { const v = (a[i] + a[i + 1] + a[i + 2]) / 3; s += v; s2 += v * v; }
    const m = s / n; return m < 14 || Math.sqrt(Math.max(0, s2 / n - m * m)) < 6;
  };
  /** Espera a tela ficar parada por ~0,6 s (no mínimo 0,9 s depois do clique). true = o desafio abriu antes. */
  async function esperarAssentar(maxMs, abriu) {
    const ini = Date.now();
    let ant = miniatura(), quietas = 0;
    if (!ant) return !!(await waitFor(abriu, maxMs)); // não dá pra ler a tela: espera o tempo todo
    while (Date.now() - ini < maxMs) {
      await sleep(150);
      if (abriu()) return true;
      const at = miniatura(); if (!at) continue;
      quietas = difMedia(at, ant) < 2.5 && !escura(at) ? quietas + 1 : 0;
      ant = at;
      if (quietas >= 4 && Date.now() - ini >= 900) return false;
    }
    return false;
  }

  /** Do lado de fora (depois do "Ir"): entra e desafia o líder. 'ok' | 'pulado' | 'falhou' | 'ja-vencido' */
  async function lutarNoGinasio(g, msgEnsino) {
    // O caminho = os cliques que a pessoa fez: porta, chão (se o líder estiver fora da tela ou
    // coberto pela barra) e o líder. Repete com o mesmo intervalo que ela usou (1,5 s a 8 s).
    const abriu = () => janelaDesafio() || emBatalha() || popupJaBatalhou();
    const k = chaveGin(g);
    const passos = (gin.pos[k] || {}).passos;
    const lento = !!(gin.pos[k] || {}).lento;
    if (passos && passos.length && passos.every(posValida)) {
      log(`indo até ${g.nomeBonito} (${passos.length} clique${passos.length > 1 ? 's' : ''}${lento ? ', modo cuidadoso' : ''})`);
      for (let i = 0; i < passos.length; i++) {
        if (i) {
          const dt = passos[i].dt || 0;
          // rápido: clica assim que a tela "assentar" (parou de andar/trocar de mapa), sem esperar o
          // tempo que a pessoa esperou. Cuidadoso (se o rápido já falhou aqui): espera igual à pessoa.
          const abriuAntes = lento ? await waitFor(abriu, Math.min(8000, Math.max(1500, dt)))
                                   : await esperarAssentar(Math.min(10000, Math.max(1500, dt) + 2500), abriu);
          if (abriuAntes) break;
        }
        await clicarPos(passos[i]);
      }
    } else {
      const outros = tamanhosSalvos(g);
      if (outros.length) log(`⚠ o jogo desta janela está com ${tamanhoAgora().join('x')} e o caminho foi ensinado com ` +
        `${outros.join(' / ')}. Deixe as janelas do mesmo tamanho (maximizadas no mesmo monitor) ou ensine pra esse tamanho também`);
      const seq = await ensinarCaminho(msgEnsino || (`Clique na PORTA e depois no LÍDER ${g.nomeBonito}. Se ele estiver escondido, ` +
        'clique no chão pra chegar perto e depois nele (só desta vez)'), abriu);
      if (!seq) return 'pulado';
      gin.pos[k] = { passos: seq, quando: Date.now() }; saveGin(); salvarCompartilhado();
      log(`✔ caminho até ${g.nomeBonito} guardado (${seq.length} clique${seq.length > 1 ? 's' : ''})`);
    }
    if (!(await waitFor(abriu, 25000))) {
      if (passos && !lento && gin.pos[k] && gin.pos[k].passos) {
        // o modo rápido pode ter clicado cedo demais: nesse caminho, passa a esperar igual à pessoa
        gin.pos[k].lento = true; saveGin();
        log(`${g.nomeBonito}: não chegou no modo rápido → nesse caminho vou esperar com calma`);
        return 'repetir';
      }
      return 'falhou';
    }
    if (popupJaBatalhou()) { await fecharPopups(); return 'ja-vencido'; }
    if (janelaDesafio()) {
      log('janela de desafio → LUTAR');
      if (!(await clicarLutar())) return 'falhou';
    }
    return 'ok';
  }

  /* ---- regiões (Kanto, Johto...): a pessoa escolhe no painel quais fazer ---- */
  const REGIOES = ['Kanto', 'Johto', 'Hoenn', 'Sinnoh', 'Unova', 'Kalos', 'Alola', 'Galar', 'Paldea',
    'Batalha da Fronteira', 'Outland', 'Orre'];
  if (!Array.isArray(gin.regioes) || !gin.regioes.length) gin.regioes = ['KANTO'];
  // região aberta no menu = "ESTOJO DE KANTO" -> "KANTO"
  const regiaoAtual = () => { const e = porTexto(/^ESTOJO DE /)[0]; return e ? txt(e).replace(/^ESTOJO DE /, '') : ''; };
  async function escolherRegiao(reg) {
    if (regiaoAtual() === reg) return true;
    const antes = regiaoAtual();
    // o nome aparece na lista da esquerda e no título: a da lista é a mais à esquerda
    const cands = porTexto(new RegExp('^' + reg + '$')).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    if (!cands.length) return false;
    await clicar(cands[0]);
    return !!(await waitFor(() => regiaoAtual() === reg || (regiaoAtual() && regiaoAtual() !== antes), 3000));
  }

  /* ---- LIGA POKÉMON (fica embaixo dos ginásios no menu) ----
   * O "Ir" da Liga leva pra frente do Centro Pokémon. Dali é uma sequência de salas: cada membro
   * (Elite 1..4, Campeão) é um "trecho" de caminho ensinado à parte, que termina na janela de desafio:
   *   trecho 0: porta do Centro → porta da sala → Lorelei     trecho 1..4: porta da próxima sala → membro
   * Depois de vencer, o personagem fica parado na sala, então o trecho seguinte sempre começa igual. */
  const ligaFeita = new Set(); // regiões cuja Liga já foi tentada nesta rodada
  const ligaRes = new Map(); // região -> resultado da Liga (pro aviso do Windows)
  // pro painel: região -> Map(líder -> 'v' vencido | 'x' derrota | 'p' falta) e região -> andamento da Liga
  const painelGin = new Map(), painelLiga = new Map();
  function marcarGin(reg, lista) {
    const m = painelGin.get(reg) || new Map();
    for (const x of lista) if (x.status === 'VENCIDO HOJE') m.set(x.nome, 'v'); else if (!m.has(x.nome)) m.set(x.nome, 'p');
    painelGin.set(reg, m); render();
  }
  function estadoGin(reg, nome, e) { const m = painelGin.get(reg); if (m) { m.set(nome, e); render(); } }
  const ligaRepetida = new Set(); // regiões cuja Liga já foi refeita (depois do modo rápido falhar)
  function lerLiga() {
    const t = porTexto(/^LIGA POKEMON$/, { soNaTela: false })[0];
    if (!t) return null;
    const temIr = (el) => porTexto(RE_IR, { root: el, soNaTela: false }).length > 0;
    const temMembro = (el) => /ELITE ?\d|CAMPEA/.test(txt(el));
    let card = t;
    while (!(temIr(card) && temMembro(card))) {
      card = card.parentElement;
      if (!card || card === document.body || /ESTOJO DE /.test(txt(card))) return null;
    }
    const linhas = (card.innerText || '').split('\n').map(s => s.trim()).filter(Boolean);
    const membros = [];
    linhas.forEach((l, i) => { if (i && /^(elite ?\d|campe[aã]o)/i.test(l)) membros.push(linhas[i - 1]); });
    return {
      card, membros, ir: porTexto(RE_IR, { root: card, soNaTela: false })[0] || null,
      feitos: porTexto(/^VENCIDO HOJE$/, { root: card, soNaTela: false }).length,
    };
  }

  async function fazerLiga(reg, nomeReg) {
    const lc = lerLiga();
    if (!lc || !lc.ir) { log(`🏆 ${nomeReg}: não achei a Liga Pokémon no menu`); await tecla('Escape'); return; }
    const n = lc.membros.length || 5;
    if (!modoCaminhos && lc.membros.length && lc.feitos >= lc.membros.length) {
      painelLiga.set(reg, { feitos: lc.membros.length, total: lc.membros.length, perdeu: null }); render();
      log(`🏆 Liga de ${nomeReg}: já feita hoje`); ligaRes.set(nomeReg, 'já feita'); await tecla('Escape'); return;
    }
    painelLiga.set(reg, { feitos: Math.min(lc.feitos, n), total: n, perdeu: null });
    log(`🏆 Liga de ${nomeReg}: indo (${lc.membros.join(' → ') || n + ' batalhas'})`);
    await clicar(lc.ir);
    if (!(await waitFor(() => !painelGinasio(), 6000))) { await tecla('Escape'); await waitFor(() => !painelGinasio(), 2000); }
    await pausa(2); await sleep(800); // teleporte
    for (let i = 0; i < n && running; i++) {
      const nome = lc.membros[i] || `membro ${i + 1}`;
      const alvo = { nome: `LIGA ${reg}#${i}`, nomeBonito: nome };
      const msg = i === 0
        ? `Liga: clique na PORTA do Centro Pokémon, depois na porta da sala e em ${nome} (quantos cliques precisar; só desta vez)`
        : `Liga: clique na porta da próxima sala e depois em ${nome} (quantos cliques precisar; só desta vez)`;
      await fecharPopups();
      const res = await lutarNoGinasio(alvo, msg);
      if (res === 'pulado') { log(`🏆 ${nome}: pulado (ninguém clicou) → fim da Liga por agora`); return; }
      if (res === 'repetir') return 'repetir';
      if (res === 'falhou') {
        log(`🏆 ${nome}: a batalha não abriu → na próxima vez vou pedir esse caminho de novo`);
        gin.pos[chaveGin(alvo)] = { apagado: true, quando: Date.now() }; saveGin(); salvarCompartilhado();
        return;
      }
      if (res === 'ja-vencido') { log(`✔ ${nome}: ${modoCaminhos ? 'caminho OK' : 'já vencido hoje'} → próximo`); await sleep(800); continue; }
      log('batalhando…');
      const r = await esperarFimBatalha();
      if (r === 'derrota') { ginStats.derrotas++; painelLiga.get(reg).perdeu = nome; render(); ligaRes.set(nomeReg, `perdeu p/ ${nome}`); log(`🏆 ${nome}: derrota → fim da Liga por hoje`); return; }
      if (r === 'vitoria') { ginStats.vencidos++; const pl = painelLiga.get(reg); pl.feitos = Math.min(pl.total, pl.feitos + 1); render(); }
      await pausa(1); await sleep(1000); // a sala libera a porta
    }
    if (running) { log(`🏆 Liga de ${nomeReg} concluída!`); ligaRes.set(nomeReg, '✓'); }
  }

  async function loopGinasio() {
    await lerCompartilhado();
    log((gin.fazerGinasio ? '🏟 Ginásios' : '') + (gin.fazerLiga ? (gin.fazerGinasio ? ' + 🏆 Liga' : '🏆 Liga') : '') + ': começando (' + gin.regioes.map(r => r[0] + r.slice(1).toLowerCase()).join(', ') + ')');
    for (const reg of REGIOES.map(norm).filter(r => gin.regioes.includes(r))) {
      if (!running) break;
      const r = await fazerRegiao(reg);
      if (r === false) return false;
    }
    return true;
  }

  async function fazerRegiao(reg) {
    const nomeReg = reg[0] + reg.slice(1).toLowerCase();
    for (let volta = 0; volta < 40 && running; volta++) {
      if (emBatalha()) { log('batalha em andamento, aguardando…'); await esperarFimBatalha(); await pausa(); }
      await fecharPopups();
      if (!(await abrirGinasios())) { log('não consegui abrir o menu de ginásios'); return false; }
      if (!(await escolherRegiao(reg))) { log(`🗺 ${nomeReg}: não consegui abrir essa região no menu (bloqueada?) → pulando`); await tecla('Escape'); return true; }
      if (!(await waitFor(() => lerGinasios().length > 0, 5000))) { log(`🗺 ${nomeReg}: nenhum líder disponível → pulando`); await tecla('Escape'); return true; }
      await pausa(0.3);
      if (porTexto(/NAO ACEITAM POKEMON DA MESMA ESPECIE/).length) {
        log('⛔ Ginásios: o jogo não aceita Pokémon repetidos na equipe. Troque a equipe e aperte F8.');
        await tecla('Escape');
        return false;
      }
      const lista = lerGinasios();
      marcarGin(reg, lista);
      // modo caminhos: passa também nos VENCIDO HOJE (o "Já batalhamos hoje" prova que o caminho chegou no líder)
      const fazGin = gin.fazerGinasio || (modoCaminhos && !gin.fazerLiga);
      const g = fazGin && lista.find(x => (modoCaminhos || x.status !== 'VENCIDO HOJE') && !ginFim.has(x.nome) && (ginTentativas.get(x.nome) || 0) < 2);
      if (!g) {
        if (fazGin && !ligaFeita.has(reg)) {
          const vh = lista.filter(x => x.status === 'VENCIDO HOJE').length;
          const daqui = new Set(lista.map(x => x.nome));
          const outros = [...ginFim].filter(([n, m]) => m !== 'vitória' && daqui.has(n)).map(([n, m]) => `${n}: ${m}`);
          log(`🏟 ${nomeReg} concluída: ${vh}/${lista.length} vencidos hoje` + (outros.length ? ' · ' + outros.join(', ') : ''));
        }
        // depois dos ginásios: a Liga da região (1 vez por rodada)
        if (gin.fazerLiga && !ligaFeita.has(reg)) {
          ligaFeita.add(reg);
          if ((await fazerLiga(reg, nomeReg)) === 'repetir' && !ligaRepetida.has(reg)) { ligaRepetida.add(reg); ligaFeita.delete(reg); }
          continue;
        }
        await tecla('Escape');
        return true;
      }
      ginTentativas.set(g.nome, (ginTentativas.get(g.nome) || 0) + 1);
      log(`🏟 → ${g.nomeBonito} (${g.status.toLowerCase()})`);
      const botao = g.ir || g.desafiar;
      if (!botao) { ginFim.set(g.nome, 'sem botão Ir'); log(g.nomeBonito + ': não achei o botão "Ir"'); continue; }
      if (!g.ir) log('sem botão "Ir": tentando pelo "Desafiar"');
      await clicar(botao);
      if (!(await waitFor(() => !painelGinasio(), 6000))) { await tecla('Escape'); await waitFor(() => !painelGinasio(), 2000); }
      if (janelaDesafio() || emBatalha()) { // o botão já abriu a batalha direto
        if (janelaDesafio()) await clicarLutar();
      } else {
        await pausa(2); await sleep(800); // teleporte
        const res = await lutarNoGinasio(g);
        if (res === 'pulado') { ginFim.set(g.nome, 'pulado'); log(g.nomeBonito + ': pulado (ninguém clicou)'); continue; }
        if (res === 'repetir') { ginTentativas.set(g.nome, 0); continue; }
        if (res === 'ja-vencido') {
          ginFim.set(g.nome, modoCaminhos ? 'caminho ok' : 'já vencido hoje');
          if (modoCaminhos) log(`✔ ${g.nomeBonito}: caminho OK (chegou no líder; já batalhou hoje)`);
          continue;
        }
        if (res === 'falhou') {
          log(`${g.nomeBonito}: a batalha não abriu → vou pedir pra você mostrar a porta e o líder de novo`);
          gin.pos[chaveGin(g)] = { apagado: true, quando: Date.now() }; saveGin(); salvarCompartilhado();
          continue;
        }
      }
      log('batalhando…');
      const resultado = await esperarFimBatalha();
      if (resultado === 'derrota') { ginStats.derrotas++; ginFim.set(g.nome, 'derrota'); estadoGin(reg, g.nome, 'x'); log(g.nomeBonito + ': derrota → próximo'); }
      else if (resultado === 'vitoria') { ginStats.vencidos++; ginFim.set(g.nome, 'vitória'); estadoGin(reg, g.nome, 'v'); }
      await pausa(1);
    }
    return true;
  }

  /* ============================ LOOP ============================ */
  async function loop() {
    log('iniciado');
    let concluiu = false;
    while (running) {
      // se iniciou no meio de uma batalha / resultado, termina ela primeiro
      if (emBatalha()) { log('batalha em andamento, aguardando…'); await esperarFimBatalha(); await pausa(); }
      await fecharPopups();
      if (!(await abrirMapa(cfg.batalhaMax))) { log('não consegui abrir o mapa'); break; }
      const aba = await abrirAbaNpc();
      if (aba !== 'ok') {
        log(aba);
        console.log('[RotaNPC] textos com "NPC":', porTexto(/NPC/).map(e => txt(e)).slice(0, 10),
          '| com "FALTAM":', porTexto(/FALTAM/, { soNaTela: false }).map(e => txt(e)).slice(0, 5));
        await sleep(2000); continue;
      }
      // espera os cards da lista aparecerem (em vez de pausa fixa). Lista vazia NÃO é "rota concluída".
      if (!(await waitFor(() => lerCards().length > 0, 4000))) { log('lista de NPCs vazia, tentando de novo…'); await sleep(1000); continue; }
      await pausa(0.3);

      const cont = lerContador();
      if (cont) {
        if (ultimoContador && cont.feitos > ultimoContador.feitos) stats.vencidos += cont.feitos - ultimoContador.feitos;
        ultimoContador = cont;
      }

      const npc = await proximoNpc();
      if (npc) varredurasCurtas = 0;
      // "acabou" mas enxergou bem menos NPCs do que o jogo diz que existem (ex.: 2 de 361)?
      // A lista não tinha carregado direito: fecha o mapa, abre de novo e confere (até 3 vezes).
      // Confere com o jogo: total ("361 NPCs" / "x de 361") e "Faltam N" (os não vencidos).
      const total = (lerContador() || ultimoContador || {}).total || 0;
      const faltam = lerFaltam();
      const poucosVistos = total && ultimoVistos < total * 0.9;
      const poucosPendentes = faltam !== null && ultimosPendentes < faltam - Math.max(2, faltam * 0.05);
      if (!npc && (poucosVistos || poucosPendentes) && varredurasCurtas < 3) {
        varredurasCurtas++;
        txtCache = new WeakMap(); // texto guardado pode estar velho: lê tudo de novo
        log('🔎 diagnóstico: ' + diagnosticoLista());
        if (varredurasCurtas === 1) salvarDiagnostico();
        log(poucosPendentes
          ? `⚠ o jogo diz que faltam ${faltam}, mas só enxerguei ${ultimosPendentes} na lista → abrindo o mapa de novo e continuando de onde parei (${varredurasCurtas}/3)`
          : `⚠ só enxerguei ${ultimoVistos} de ${total} NPCs na lista → abrindo o mapa de novo e continuando de onde parei (${varredurasCurtas}/3)`);
        await tecla('Escape');
        if (!(await waitFor(() => !mapaAberto(), 2000))) { const x = botaoFechar(); if (x) { await clicar(x); await waitFor(() => !mapaAberto(), 2000); } }
        await sleep(1200);
        continue;
      }
      if (!npc) {
        const t = tempoMs();
        const tb = stats.tempoBatalha || 0;
        const media = stats.vencidos ? ' · média ' + fmtTempo(t / stats.vencidos) + ' por NPC (' +
          Math.round(100 * tb / Math.max(1, t)) + '% do tempo é a batalha do jogo)' : '';
        const derr = stats.derrotas ? ` · ${stats.derrotas} derrota(s) (dá pra tentar de novo hoje)` : '';
        // REPESCAGEM (1 vez): tenta de novo, UM POR UM, os pulados por falhas que podem ter sido
        // passageiras e os NPCs dos lugares que foram pulados inteiros
        const certos = ['derrota', 'bloqueado', 'precisa de insígnia', 'fechado', 'já vencido hoje'];
        const tentarDeNovo = [...puladas].filter(([, m]) => !certos.includes(m)).map(([k]) => k);
        if (!repescagemFeita && (tentarDeNovo.length || locaisBloqueados.size)) {
          repescagemFeita = true;
          tentarDeNovo.forEach(k => puladas.delete(k));
          const nLocais = locaisBloqueados.size;
          locaisBloqueados.clear(); semIconePorLocal.clear(); tentativas.clear();
          ultimoScroll = 0; ultimoNpc = null;
          log(`🔁 Repescagem: tentando de novo ${tentarDeNovo.length} NPC(s) pulados e ${nLocais} lugar(es) pulados…`);
          continue;
        }
        log(`✅ Rota concluída em ${fmtTempo(t)} · ${stats.vencidos} vencidos${derr}${media}`);
        // explica o "Faltam N" do jogo: por que cada um que sobrou não foi feito
        const faltamAgora = lerFaltam();
        resumoFaltam = '';
        if (faltamAgora) {
          const partes = [...ultimoDetalhe].sort((a, b) => b[1] - a[1]).map(([m, n]) => `${n} ${m}`);
          const somados = [...ultimoDetalhe.values()].reduce((a, b) => a + b, 0);
          if (faltamAgora > somados) partes.push(`${faltamAgora - somados} que não apareceram na lista`);
          resumoFaltam = `faltam ${faltamAgora} no jogo: ${partes.join(', ')}`;
          log('📋 ' + resumoFaltam);
        } else if (faltamAgora === 0) log('📋 todos os NPCs do dia vencidos! 🎉');
        const motivos = {};
        for (const m of puladas.values()) motivos[m] = (motivos[m] || 0) + 1;
        const resumo = Object.entries(motivos).map(([m, n]) => `${n} ${m}`).join(', ');
        const nFech = (cfg.fechados || []).length;
        log(`ℹ NPCs vistos na lista: ${ultimoVistos}` + (resumo ? ` · pulados: ${resumo}` : '') +
            (nFech ? ` · ${nFech} NPC(s) anotados como fechados (♻ Limpar esquece)` : '') +
            (locaisBloqueados.size ? ` · lugares pulados: ${[...locaisBloqueados].join(', ')}` : '') +
            '. Apertar F8 de novo tenta os pulados outra vez.');
        concluiu = true;
        break;
      }

      if (ultimoNpc === npc.chave) {
        const n = (tentativas.get(npc.chave) || 0) + 1;
        tentativas.set(npc.chave, n);
        if (n >= cfg.maxTentativas) { puladas.set(npc.chave, 'não venceu após ' + n + ' tentativas'); log('pulando ' + npc.nome); continue; }
      }
      ultimoNpc = npc.chave;
      stats.tentados++;
      const sondagem = ehFechado(npc);
      if (sondagem) sondados.add(npc.local || npc.chave);
      log('→ ' + npc.nome + (sondagem ? ' (testando se já liberou)' : ''));

      const erro = await teleportar(npc);
      if (erro) { puladas.set(npc.chave, erro); log(npc.nome + ': ' + erro); continue; }

      const res = await desafiar(npc.nome);
      if ((res === 'insignia' || res === 'sem-icone') && (sondagem || repescagemFeita || res === 'insignia')) {
        // falhou de novo (ou o NPC disse que precisa de insígnia): anota como fechado
        marcarFechado(npc);
        sondados.add(npc.local || npc.chave); // os outros fechados dali: nem tenta nesta rota
      }
      if (sondagem && (res === 'insignia' || res === 'sem-icone')) {
        puladas.set(npc.chave, 'fechado');
        log(npc.nome + ': continua fechado → pulando os fechados de ' + (npc.local || 'lá'));
        await pausa();
        continue;
      }
      if (res === 'insignia') {
        puladas.set(npc.chave, 'precisa de insígnia');
        log(`${npc.nome}: precisa de insígnia → pulando`);
        falhaNoLocal(npc, 'NPCs pedem insígnia');
        await pausa();
        continue;
      }
      if (res === 'sem-icone') {
        puladas.set(npc.chave, 'sem ícone azul');
        log(npc.nome + ': sem ícone azul → pulando');
        falhaNoLocal(npc, 'NPCs sem ícone (provavelmente falta insígnia)');
        await pausa();
        continue;
      }
      if (res === 'ok' && npc.local) { locaisComSucesso.add(npc.local); if (sondagem) abrirLocal(npc.local); }
      if (res === 'ja-vencido') {
        puladas.set(npc.chave, 'já vencido hoje');
        log(npc.nome + ': o jogo diz que já batalhou hoje → pulando');
        continue;
      }
      if (res !== 'ok') {
        log('não consegui iniciar a batalha (o Z não abriu o desafio; tento de novo depois)');
        await sleep(1000);
        continue;
      }
      log('batalhando…');
      const tb = Date.now();
      const resultado = await esperarFimBatalha();
      stats.tempoBatalha = (stats.tempoBatalha || 0) + (Date.now() - tb);
      if (resultado === 'derrota') {
        stats.derrotas++; derrotasSeguidas++;
        // perder não gasta o dia, mas tentar de novo agora daria no mesmo: pula e segue
        puladas.set(npc.chave, 'derrota');
        log(`${npc.nome}: derrota → pulando (${derrotasSeguidas}/${cfg.maxDerrotasSeguidas} seguidas)`);
        if (derrotasSeguidas >= cfg.maxDerrotasSeguidas) {
          log(`⛔ ${derrotasSeguidas} derrotas seguidas: time fraco ou desmaiado. Parei — cure/fortaleça o time e aperte F8.`);
          derrotasSeguidas = 0;
          break;
        }
      } else if (resultado === 'vitoria') {
        derrotasSeguidas = 0;
      }
      await pausa(1);
    }
    return concluiu;
  }

  let modoCaminhos = false; // botão 🧭: só ginásios, inclusive os já vencidos hoje
  async function start(caminhos = false) {
    if (running) return;
    if (!caminhos && !gin.fazerNpc && !gin.fazerGinasio && !gin.fazerLiga) { log('ligue NPCs, Ginásios e/ou Liga no painel'); return; }
    modoCaminhos = caminhos;
    if (caminhos) { ginTentativas.clear(); ginFim.clear(); ligaFeita.clear(); ligaRepetida.clear(); log('🧭 Ensinar/testar caminhos: passando em todos os líderes das regiões marcadas'); }
    if (relogio.concluida) {
      // rota nova depois de uma concluída: cronômetro do zero e tenta de novo os que foram pulados
      zerarRelogio();
      puladas.clear(); tentativas.clear(); locaisBloqueados.clear(); semIconePorLocal.clear();
      repescagemFeita = false; sondados.clear(); varredurasCurtas = 0;
      resumoFaltam = ''; ginTentativas.clear(); ginFim.clear(); ligaFeita.clear(); ligaRepetida.clear(); ginStats.vencidos = 0; ginStats.derrotas = 0; painelGin.clear(); painelLiga.clear();
    }
    if ($('bv') && $('bv').classList.contains('vis')) $('bvOk').onclick();
    running = true; ultimoNpc = null; relogio.desde = Date.now(); paradoPeloUsuario = false; ligaRes.clear(); render();
    let ok = true, erro = null;
    try {
      if (caminhos) { await loopGinasio(); ginTentativas.clear(); ginFim.clear(); ligaFeita.clear(); ligaRepetida.clear(); }
      else {
        if (gin.fazerNpc) ok = await loop();
        if (ok && running && (gin.fazerGinasio || gin.fazerLiga)) ok = await loopGinasio();
        if (ok && running) relogio.concluida = true;
      }
    }
    catch (e) { if (!(e instanceof Parado)) { console.error('[RotaNPC]', e); log('erro: ' + e.message); erro = e.message; } }
    finally {
      if (relogio.desde) { relogio.acumulado += Date.now() - relogio.desde; relogio.desde = null; }
      const eraCaminhos = modoCaminhos;
      running = false; modoCaminhos = false; render();
      if (!paradoPeloUsuario) avisarFim(eraCaminhos, ok && !erro, erro);
    }
  }
  let paradoPeloUsuario = false;
  const stop = () => { paradoPeloUsuario = true; running = false; log('parado'); render(); };

  /** Notificação do Windows no fim (o launcher mostra o balão). Parar com F8 não avisa. */
  function avisarFim(caminhos, terminou, erro) {
    if (cfg.avisar === false || typeof window.__rotaAviso !== 'function') return;
    const titulo = `Rota NPC · Conta ${window.__rotaConta || 1}`;
    let texto;
    if (caminhos) texto = '🧭 Terminei de testar os caminhos';
    else if (terminou) {
      const p = [`✅ Terminou em ${fmtTempo(tempoMs())}`];
      if (gin.fazerNpc) p.push(`${stats.vencidos} NPCs` + (resumoFaltam ? ` (${resumoFaltam})` : ''));
      if (gin.fazerGinasio || gin.fazerLiga) p.push(`ginásios/liga ${ginStats.vencidos}✓ ${ginStats.derrotas}✗`);
      for (const [r, v] of ligaRes) p.push(`Liga ${r} ${v}`);
      texto = p.join(' · ');
    } else texto = '⚠ Parou sozinho: ' + (erro || (logs[0] || '').slice(9) || 'veja o painel');
    try { window.__rotaAviso(titulo, texto); } catch {}
  }

  /* ============================ PAINEL ============================ */
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;z-index:2147483647;right:14px;bottom:14px;';
  const shadow = host.attachShadow({ mode: 'open' });
  // fonte do próprio jogo (se der pra pegar), pra o painel parecer parte dele
  const fonteJogo = (() => {
    try {
      const el = porTexto(/^GINASIOS$|^MAPA$|^BOLSA$/, { soNaTela: false })[0] || document.body;
      const f = getComputedStyle(el).fontFamily || '';
      return /^\s*("?Times|serif)/i.test(f) ? '' : f;
    } catch { return ''; }
  })();
  shadow.innerHTML = `
    <style>
      :host{all:initial}
      .w{--bg1:#17264a;--bg2:#0c152b;--bd:#2f6fe0;--bd2:#7fb0ff40;--tx:#eef3ff;--mu:#93a3c4;--ac:#2f7bff;
         --ok:#34d399;--no:#f87171;--au:#fbbf24;
         font:12px/1.4 ${fonteJogo ? fonteJogo + ',' : ''}system-ui,'Segoe UI',sans-serif;color:var(--tx)}
      .p{background:linear-gradient(180deg,var(--bg1),var(--bg2));border:2px solid var(--bd);border-radius:12px;
         padding:0 10px 10px;width:min(256px,80vw);max-height:calc(100vh - 28px);overflow:auto;scrollbar-width:thin;box-shadow:inset 0 0 0 1px var(--bd2),0 12px 32px #000a}
      .h{display:flex;align-items:center;gap:6px;cursor:move;user-select:none;margin:0 -10px;padding:7px 10px;
         border-bottom:1px solid var(--bd2);background:linear-gradient(180deg,#2f6fe033,#0000)}
      .h b{flex:1;font-size:12px;letter-spacing:.8px;text-transform:uppercase} .h b small{color:var(--mu);font-weight:500;text-transform:none;letter-spacing:0}
      .dot{width:8px;height:8px;border-radius:50%;background:var(--mu);flex:none}
      .dot.on{background:var(--ok);box-shadow:0 0 8px var(--ok);animation:pul 1.4s infinite}
      @keyframes pul{50%{opacity:.45}}
      button{font:inherit;color:var(--tx);background:#ffffff0f;border:1px solid var(--bd2);border-radius:8px;
             padding:5px 8px;cursor:pointer;transition:background .15s,border-color .15s}
      button:hover{background:#ffffff1f;border-color:#7fb0ff80}
      .ic{padding:2px 7px;border:0;background:transparent;color:var(--mu)} .ic:hover{color:var(--tx);background:transparent}
      .go{width:100%;margin-top:9px;padding:8px 10px;border:1px solid #9cc4ff66;border-radius:10px;font-weight:700;
          letter-spacing:.4px;background:linear-gradient(180deg,#4a8dff,#2563eb);display:flex;justify-content:space-between;align-items:center;
          box-shadow:inset 0 1px 0 #ffffff40}
      .go:hover{background:linear-gradient(180deg,#5c9bff,#2f6ff5)}
      .go.s{background:linear-gradient(180deg,#f87171,#dc2626);border-color:#fecaca66}
      .go kbd{font:inherit;opacity:.75;font-size:10px;padding:1px 5px;border-radius:5px;background:#0003}
      .tm{display:flex;align-items:baseline;gap:8px;margin-top:8px}
      .tm b{font-size:21px;font-variant-numeric:tabular-nums;font-weight:700} .tm span{color:var(--mu)}
      .agora{margin-top:4px;padding:5px 8px;border-radius:8px;background:#0006;border-left:3px solid var(--bd);
             white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px}
      .agora.on{border-left-color:var(--ok)}
      .chips{display:flex;gap:5px;margin-top:8px}
      .chip{flex:1;border-radius:999px;color:var(--mu);padding:4px 4px;font-size:11px}
      .chip.on{color:#fff;background:#2f7bff40;border-color:#7fb0ffb0}
      .prog{margin-top:8px;display:flex;flex-direction:column;gap:5px}
      .row{display:flex;align-items:center;gap:7px;font-size:11px} .row>span{width:46px;color:var(--mu);flex:none;overflow:hidden;text-overflow:ellipsis}
      .row>b{font-variant-numeric:tabular-nums;font-weight:600;min-width:50px;text-align:right}
      .bar{flex:1;height:7px;border-radius:9px;background:#ffffff14;overflow:hidden;border:1px solid #ffffff10}
      .bar i{display:block;height:100%;border-radius:9px;background:linear-gradient(90deg,#2f7bff,#34d399);transition:width .4s}
      .dots{flex:1;display:flex;gap:4px;flex-wrap:wrap}
      .dots i{width:10px;height:10px;border-radius:50%;background:#ffffff18;border:1px solid #ffffff30}
      .dots i.v{background:var(--ok);border-color:#a7f3d0;box-shadow:0 0 5px #34d39999}
      .dots i.x{background:var(--no);border-color:#fecaca}
      .tro{font-size:11px;padding:0 5px;border-radius:999px;border:1px solid #ffffff30;color:var(--mu);white-space:nowrap}
      .tro.v{color:#1a1a1a;background:var(--au);border-color:#fde68a} .tro.x{color:#fff;background:#f8717166;border-color:var(--no)}
      .st{margin-top:6px;color:var(--mu);font-size:10.5px}
      .av{display:none;margin-top:8px;padding:8px;border-radius:10px;background:#f5c542;color:#1a1a1a;font-weight:600;gap:6px;align-items:center}
      .av.vis{display:flex} .av span{flex:1} .av button{color:#1a1a1a;background:#0000001a;border:0}
      .lgb{margin-top:8px;width:100%;text-align:left;font-size:10.5px;color:var(--mu);background:transparent;border:0;border-top:1px solid var(--bd2);border-radius:0;padding:6px 0 0}
      .lgb:hover{background:transparent;color:var(--tx)}
      .log{display:none;max-height:150px;overflow:auto;font-size:10.5px;color:var(--mu);white-space:pre-wrap;margin-top:4px}
      .log.ab{display:block}
      .cfg{display:none;margin-top:8px;padding-top:6px;border-top:1px solid var(--bd2)} .cfg.vis{display:block}
      .lb{color:var(--mu);font-size:10px;text-transform:uppercase;letter-spacing:.8px;margin:6px 0 4px}
      .seg{display:flex;gap:4px} .seg button{flex:1;padding:4px} .seg button.on{background:var(--ac);border-color:#9cc4ff}
      .regs{display:flex;flex-wrap:wrap;gap:4px} .regs button{padding:3px 7px;border-radius:999px;font-size:11px;color:var(--mu)}
      .regs button.on{color:#fff;background:#2f7bff40;border-color:#7fb0ffb0}
      .acts{display:flex;flex-direction:column;gap:4px;margin-top:8px} .acts button{text-align:left}
      .pill{display:none;align-items:center;gap:8px;padding:7px 12px;border-radius:999px;cursor:pointer;user-select:none;
            background:linear-gradient(180deg,var(--bg1),var(--bg2));border:2px solid var(--bd);box-shadow:0 8px 22px #000a;
            font-variant-numeric:tabular-nums;white-space:nowrap}
      .pill b{font-size:13px} .pill span{color:var(--mu);font-size:11px}
      .w.min .p{display:none} .w.min .pill{display:flex}
      .bv{display:none;position:fixed;inset:0;background:#000a;align-items:center;justify-content:center;z-index:5}
      .bv.vis{display:flex}
      .bvc{width:min(460px,92vw);max-height:88vh;overflow:auto;background:linear-gradient(180deg,var(--bg1),var(--bg2));
           border:2px solid var(--bd);border-radius:14px;box-shadow:inset 0 0 0 1px var(--bd2),0 20px 60px #000c;padding:16px 18px;font-size:13px}
      .bvc h2{margin:0 0 2px;font-size:16px;letter-spacing:.6px;text-transform:uppercase}
      .bvc .sub{color:var(--mu);margin-bottom:10px}
      .bvc h3{margin:12px 0 6px;font-size:11px;color:var(--mu);text-transform:uppercase;letter-spacing:.8px}
      .bvc ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:7px}
      .bvc li{display:flex;gap:9px;align-items:flex-start;line-height:1.4}
      .bvc li>i{font-style:normal;flex:none;width:22px;text-align:center}
      .bvc li b{color:#fff}
      .bvc kbd{font:inherit;font-size:11px;padding:0 5px;border-radius:4px;background:#ffffff1f;border:1px solid var(--bd2)}
      .bvc .ok{width:100%;margin-top:14px;padding:9px;border:1px solid #9cc4ff66;border-radius:10px;font-weight:700;
               background:linear-gradient(180deg,#4a8dff,#2563eb)}
    </style>
    <div class="w">
    <div class="bv" id="bv"><div class="bvc">
      <h2>Bem-vindo ao Rota NPC</h2>
      <div class="sub">Leia rapidinho: são as coisas do jogo que mais fazem o macro "pular" NPCs.</div>
      <h3>Regras do jogo</h3>
      <ul>
        <li><i>🚫</i><span><b>Sem Pokémon repetidos na equipe.</b> O jogo não deixa batalhar com NPCs nem ginásios com 2 da mesma espécie.</span></li>
        <li><i>🏅</i><span><b>Algumas áreas pedem insígnias.</b> Os NPCs de lá só liberam depois de vencer os ginásios. O macro pula esses e tenta de novo quando você tiver a insígnia.</span></li>
        <li><i>🌊</i><span><b>NPCs na água precisam de Surf.</b> Tenha na equipe um Pokémon que saiba Surf, senão ele não chega neles.</span></li>
        <li><i>📅</i><span><b>Cada NPC, ginásio e a Liga: 1 vez por dia.</b> Renova à meia-noite.</span></li>
        <li><i>💪</i><span><b>Equipe forte e curada.</b> Se perder várias seguidas ele para e pede pra curar.</span></li>
      </ul>
      <h3>Como usar o macro</h3>
      <ul>
        <li><i>▶</i><span>Escolha <b>NPCs / Ginásios / Liga</b> no painel e aperte <kbd>F8</kbd> (de novo pra parar).</span></li>
        <li><i>👆</i><span><b>Faixa amarela = ele precisa de você</b> (ensinar caminho do ginásio, calibrar o clique no NPC). É só na 1ª vez e vale pra todas as contas. Chega um aviso do Windows também.</span></li>
        <li><i>🖥</i><span>Deixe o jogo <b>maximizado</b> (contas no mesmo tamanho de janela) e evite clicar no jogo enquanto ele roda.</span></li>
        <li><i>⚙</i><span>Velocidade, regiões e mais opções ficam na engrenagem. Esta tela fica em <b>⚙ → ❓ Dicas</b>.</span></li>
      </ul>
      <button class="ok" id="bvOk">Entendi, vamos lá!</button>
    </div></div>
    <div class="pill" id="pill" title="Clique pra abrir o painel (dá pra arrastar)"><span class="dot" id="pdot"></span><b id="ptm"></b><span id="pinfo"></span></div>
    <div class="p">
      <div class="h"><span class="dot" id="dot"></span><b>Rota NPC${window.__rotaConta ? ' <small>· Conta ' + window.__rotaConta + '</small>' : ''}</b>
        <button class="ic" id="eng" title="Configurações">⚙</button><button class="ic" id="min" title="Minimizar">–</button></div>
      <div class="body">
        <button class="go" id="go"></button>
        <div class="tm"><b id="tm"></b><span id="est"></span></div>
        <div class="agora" id="agora"></div>
        <div class="chips">
          <button class="chip" id="tNpc" title="Fazer a rota de NPCs"></button>
          <button class="chip" id="tGin" title="Fazer os ginásios (depois dos NPCs)"></button>
          <button class="chip" id="tLiga" title="Fazer a Liga Pokémon (depois dos ginásios)"></button>
        </div>
        <div class="prog" id="prog"></div>
        <div class="st" id="st"></div>
        <div class="av" id="av"><span id="avt"></span><button id="pular">Pular</button></div>
        <div class="cfg" id="cfg">
          <div class="lb">Velocidade</div><div class="seg" id="vel"></div>
          <div class="lb">Regiões (ginásios e Liga)</div><div class="regs" id="regs"></div>
          <div class="acts">
            <button id="cam" title="Passa em TODOS os líderes, até os já vencidos hoje (o 'Já batalhamos hoje' mostra que o caminho chegou)">🧭 Ensinar / testar caminhos</button>
            <button id="esq" title="Apaga os caminhos ensinados (em todas as contas)">📍 Esquecer caminhos</button>
            <button id="calib" title="Na próxima vez que um NPC andar pra longe, ele pede pra você clicar no NPC de novo">🎯 Recalibrar clique no NPC</button>
            <button id="reset" title="Esquece os NPCs pulados/fechados e zera o cronômetro">♻ Limpar pulados e cronômetro</button>
            <button id="dicas" title="Regras do jogo e como usar o macro">❓ Dicas</button>
            <button id="avisar" title="Notificação do Windows quando a rota termina, para sozinha ou precisa de você (calibrar/ensinar)"></button>
          </div>
        </div>
        <button class="lgb" id="lgb">Registro ▸</button>
        <div class="log" id="log"></div>
      </div>
    </div>
    </div>`;
  const $ = (id) => shadow.getElementById(id);
  const logs = [];
  function log(m) {
    const t = new Date().toLocaleTimeString().slice(0, 8);
    logs.unshift(t + ' ' + m); logs.length = Math.min(logs.length, 60);
    console.log('[RotaNPC]', m);
    render();
  }
  const nomeRegiao = (r) => r.split(' ').map(w => w.length > 2 ? w[0] + w.slice(1).toLowerCase() : w.toLowerCase()).join(' ');
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function htmlProgresso() {
    const h = [];
    if (gin.fazerNpc && ultimoContador && ultimoContador.total) {
      const pc = Math.min(100, Math.round(100 * ultimoContador.feitos / ultimoContador.total));
      h.push(`<div class="row" title="NPCs vencidos hoje (contador do jogo)"><span>NPCs</span><div class="bar"><i style="width:${pc}%"></i></div><b>${ultimoContador.feitos}/${ultimoContador.total}</b></div>`);
    }
    for (const reg of REGIOES.map(norm)) {
      const m = painelGin.get(reg), l = painelLiga.get(reg);
      if (!(m && m.size && gin.fazerGinasio) && !(l && gin.fazerLiga)) continue;
      const nomes = { v: 'vencido', x: 'derrota', p: 'falta' };
      const dots = m && gin.fazerGinasio ? [...m].map(([n, e]) => `<i class="${e}" title="${esc(n)}: ${nomes[e]}"></i>`).join('') : '';
      const nv = m ? [...m.values()].filter(e => e === 'v').length : 0;
      let tro = '';
      if (l && gin.fazerLiga) {
        const cls = l.feitos >= l.total ? 'v' : l.perdeu ? 'x' : '';
        const tt = l.feitos >= l.total ? 'Liga concluída' : l.perdeu ? `Liga: perdeu p/ ${l.perdeu}` : `Liga: ${l.feitos}/${l.total}`;
        tro = `<span class="tro ${cls}" title="${esc(tt)}">🏆 ${l.feitos}/${l.total}</span>`;
      }
      h.push(`<div class="row"><span title="${esc(nomeRegiao(reg))}">${esc(nomeRegiao(reg))}</span><div class="dots">${dots}</div>${tro}${dots ? `<b style="min-width:26px">${nv}/${m.size}</b>` : ''}</div>`);
    }
    return h.join('');
  }
  function render() {
    if (!$('go')) return;
    $('go').innerHTML = (running ? (modoCaminhos ? '■ Parar caminhos' : '■ Parar') : '▶ Iniciar') + ' <kbd>F8</kbd>';
    $('go').className = 'go' + (running ? ' s' : '');
    $('avisar').textContent = cfg.avisar === false ? '🔕 Avisos do Windows: desligados' : '🔔 Avisos do Windows: ligados';
    $('dot').className = $('pdot').className = 'dot' + (running ? ' on' : '');
    const f = (cfg.fechados || []).length;
    const partes = [];
    if (gin.fazerNpc || stats.vencidos) partes.push(`${stats.vencidos} NPCs vencidos`);
    if (stats.derrotas) partes.push(`${stats.derrotas} derrota(s)`);
    if (puladas.size) partes.push(`${puladas.size} pulado(s)`);
    if (f) partes.push(`${f} fechado(s)`);
    if (ginStats.vencidos || ginStats.derrotas) partes.push(`ginásios/liga ${ginStats.vencidos}✓ ${ginStats.derrotas}✗`);
    $('st').textContent = partes.join(' · ');
    $('tNpc').textContent = 'NPCs'; $('tNpc').className = 'chip' + (gin.fazerNpc ? ' on' : '');
    $('tGin').textContent = 'Ginásios'; $('tGin').className = 'chip' + (gin.fazerGinasio ? ' on' : '');
    $('tLiga').textContent = 'Liga'; $('tLiga').className = 'chip' + (gin.fazerLiga ? ' on' : '');
    for (const b of $('vel').children) b.className = b.dataset.v === cfg.velocidade ? 'on' : '';
    for (const b of $('regs').children) b.className = gin.regioes.includes(b.dataset.reg) ? 'on' : '';
    const ph = htmlProgresso(); if ($('prog').innerHTML !== ph) $('prog').innerHTML = ph;
    // "fazendo agora": a última coisa do registro, em destaque
    const ult = (logs[0] || '').slice(9);
    $('agora').textContent = running ? '→ ' + (ult || 'começando…') : (ult || 'Escolha o que fazer e aperte Iniciar');
    $('agora').className = 'agora' + (running ? ' on' : '');
    $('agora').title = ult;
    $('log').textContent = logs.join('\n');
    // pílula (modo mini)
    const pi = [];
    if (gin.fazerNpc && ultimoContador) pi.push(`${ultimoContador.feitos}/${ultimoContador.total}`);
    if (ginStats.vencidos || ginStats.derrotas) pi.push(`gin ${ginStats.vencidos}✓`);
    $('pinfo').textContent = pi.join(' · ') || (running ? 'rodando' : 'parado');
    renderRelogio();
  }
  function renderRelogio() {
    const el = $('tm'); if (!el) return;
    el.textContent = $('ptm').textContent = fmtTempo(tempoMs());
    $('est').textContent = running ? (modoCaminhos ? 'testando caminhos' : 'rodando') :
      relogio.concluida ? '✅ concluída' : tempoMs() ? 'pausado' : 'pronto';
  }
  setInterval(() => { if (running) renderRelogio(); }, 1000);
  $('go').onclick = () => (running ? stop() : start());
  for (const [k, v] of Object.entries(VELOCIDADES)) {
    const b = document.createElement('button'); b.dataset.v = k; b.textContent = v.nome; b.title = 'Velocidade ' + v.nome;
    b.onclick = () => { cfg.velocidade = k; saveCfg(); log('velocidade: ' + vel().nome); };
    $('vel').appendChild(b);
  }
  for (const r of REGIOES) {
    const b = document.createElement('button'); b.dataset.reg = norm(r); b.textContent = r;
    b.onclick = () => {
      const s = new Set(gin.regioes);
      s.has(b.dataset.reg) ? s.delete(b.dataset.reg) : s.add(b.dataset.reg);
      gin.regioes = [...s]; saveGin(); render();
    };
    $('regs').appendChild(b);
  }
  $('reset').onclick = () => {
    puladas.clear(); tentativas.clear(); locaisBloqueados.clear(); semIconePorLocal.clear(); locaisComSucesso.clear();
    repescagemFeita = false; sondados.clear(); cfg.fechados = []; saveCfg();
    if (!running) zerarRelogio();
    log('pulados, fechados e cronômetro limpos');
  };
  $('min').onclick = () => setMin(true);
  $('eng').onclick = () => $('cfg').classList.toggle('vis');
  $('lgb').onclick = () => { const ab = $('log').classList.toggle('ab'); $('lgb').textContent = ab ? 'Registro ▾' : 'Registro ▸'; prenderNaTela(); };
  $('tNpc').onclick = () => { gin.fazerNpc = !gin.fazerNpc; saveGin(); render(); };
  $('tGin').onclick = () => { gin.fazerGinasio = !gin.fazerGinasio; saveGin(); render(); };
  $('tLiga').onclick = () => { gin.fazerLiga = !gin.fazerLiga; saveGin(); render(); };
  $('cam').onclick = () => { if (!running) start(true); };
  const STORE_BV = 'pokeafk_rota_boasvindas_v1';
  const boasVindas = (vis) => $('bv').classList.toggle('vis', vis);
  $('dicas').onclick = () => boasVindas(true);
  $('bvOk').onclick = () => { boasVindas(false); try { localStorage.setItem(STORE_BV, '1'); } catch {} };
  $('bv').onclick = (e) => { if (e.target === $('bv')) $('bvOk').onclick(); };
  $('calib').onclick = () => { gin.pos[CHAVE_CALIB] = { apagado: true, quando: Date.now() }; saveGin(); salvarCompartilhado(); log('🎯 na próxima vez que um NPC andar, ele vai pedir pra você clicar nele'); };
  $('avisar').onclick = () => { cfg.avisar = cfg.avisar === false; saveCfg(); render(); };
  $('esq').onclick = () => {
    if (!confirm('Esquecer os caminhos dos ginásios em TODAS as contas? Ele vai pedir pra ensinar de novo.')) return;
    const agora = Date.now();
    for (const k of Object.keys(gin.pos)) if (k !== CHAVE_CALIB) gin.pos[k] = { apagado: true, quando: agora };
    gin.icone = { apagado: true, quando: agora }; saveGin(); salvarCompartilhado();
    log('caminhos dos ginásios esquecidos em todas as contas (vai pedir de novo)');
  };
  $('pular').onclick = () => { if (pularEnsino) pularEnsino(); };
  function aviso(msg) {
    if (!$('av')) return;
    $('avt').textContent = msg ? '👆 ' + msg : '';
    $('av').classList.toggle('vis', !!msg);
    if (msg) { setMin(false); avisarPedido(msg); }
  }
  // faixa amarela = o macro está esperando a pessoa (calibrar, ensinar caminho...): avisa no Windows
  // também, pra quem está com o jogo minimizado. A mesma mensagem não repete antes de 2 min.
  const pedidosAvisados = new Map();
  function avisarPedido(msg) {
    if (cfg.avisar === false || typeof window.__rotaAviso !== 'function') return;
    if (Date.now() - (pedidosAvisados.get(msg) || 0) < 120000) return;
    pedidosAvisados.set(msg, Date.now());
    try { window.__rotaAviso(`Rota NPC · Conta ${window.__rotaConta || 1} · precisa de você`, '👆 ' + msg); } catch {}
  }

  // arrastar o painel (pela barra de cima ou pela pílula) e lembrar onde ficou
  const STORE_POS = 'pokeafk_rota_painel_v1';
  const posSalva = (() => { try { return JSON.parse(localStorage.getItem(STORE_POS)) || {}; } catch { return {}; } })();
  function prenderNaTela() {
    if (host.style.left === '' || host.style.left === 'auto') return; // ainda no canto padrão
    const r = host.getBoundingClientRect();
    host.style.left = Math.max(0, Math.min(innerWidth - r.width, r.left)) + 'px';
    host.style.top = Math.max(0, Math.min(innerHeight - r.height, r.top)) + 'px';
  }
  function setMin(m) {
    shadow.querySelector('.w').classList.toggle('min', m);
    if (!!posSalva.min !== m) { posSalva.min = m; try { localStorage.setItem(STORE_POS, JSON.stringify(posSalva)); } catch {} }
    prenderNaTela();
  }
  (() => {
    let dx, dy, drag = false, mexeu = false, x0, y0;
    const comecar = (e) => {
      if (e.target.closest('button')) return;
      drag = true; mexeu = false; x0 = e.clientX; y0 = e.clientY;
      const r = host.getBoundingClientRect(); dx = e.clientX - r.left; dy = e.clientY - r.top;
    };
    shadow.querySelector('.h').addEventListener('pointerdown', comecar);
    $('pill').addEventListener('pointerdown', comecar);
    window.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (!mexeu && Math.hypot(e.clientX - x0, e.clientY - y0) < 4) return;
      mexeu = true;
      const r = host.getBoundingClientRect();
      host.style.left = Math.max(0, Math.min(innerWidth - r.width, e.clientX - dx)) + 'px';
      host.style.top = Math.max(0, Math.min(innerHeight - r.height, e.clientY - dy)) + 'px';
      host.style.right = host.style.bottom = 'auto';
    });
    window.addEventListener('pointerup', () => {
      if (drag && mexeu) {
        const r = host.getBoundingClientRect();
        posSalva.x = r.left / innerWidth; posSalva.y = r.top / innerHeight; // em fração: vale mesmo se a janela mudar
        try { localStorage.setItem(STORE_POS, JSON.stringify(posSalva)); } catch {}
      }
      drag = false;
    });
    $('pill').addEventListener('click', () => { if (!mexeu) setMin(false); });
    window.addEventListener('resize', prenderNaTela);
  })();

  window.addEventListener('keydown', (e) => {
    if (e.code === 'F8' && e.isTrusted) { e.preventDefault(); running ? stop() : start(); }
  }, true);

  document.body.appendChild(host);
  render();
  if (typeof posSalva.x === 'number') {
    host.style.right = host.style.bottom = 'auto';
    host.style.left = posSalva.x * innerWidth + 'px'; host.style.top = posSalva.y * innerHeight + 'px';
  }
  setMin(!!posSalva.min);
  try { if (!localStorage.getItem(STORE_BV)) boasVindas(true); } catch {}
  if (typeof window.__rotaClick !== 'function') log('⚠ Abra pelo 3-INICIAR.bat: sem ele os cliques não funcionam.');
  window.RotaNPC = { start, stop, cfg, saveCfg, puladas, stats, lerResultado, localizarIcone, gin, lerGinasios };
})();
