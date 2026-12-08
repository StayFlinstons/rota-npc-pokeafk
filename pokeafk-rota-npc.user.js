// ==UserScript==
// @name         PokeAFK – Rota de NPC automática
// @namespace    pokeafk-rota-npc
// @version      1.0.0
// @description  Abre o mapa, percorre a lista de NPCs, teleporta até os disponíveis e desafia sozinho.
// @match        *://pokeafk.io/*
// @match        *://*.pokeafk.io/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

/*
 * Como funciona (independente de resolução/zoom/navegador):
 *  - NÃO usa coordenadas fixas de tela. Encontra os elementos pelo TEXTO
 *    ("NPCs", "Desafiar", "Teleportar até lá", "Nv. 34"...) e clica no centro
 *    real de cada um, calculado na hora com getBoundingClientRect().
 *  - O único ponto que pode depender do jogo é o ícone azul de espadas em
 *    cima do NPC. Para ele o script tenta, em ordem:
 *      1) o alvo que você "ensinou" (botão 🎯 no painel);
 *      2) qualquer ícone na página com nome/classe de espada/batalha;
 *      3) botões de texto tipo "Batalhar/Desafiar/Lutar";
 *      4) teclas de interação (Espaço, Enter, E).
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
    timeoutInicioBatalha: 3000,  // por estratégia de clique
    esperaMinBatalha: 4000,
    batalhaMax: 300000,          // 5 min no máximo por batalha
    maxTentativas: 2,            // tentativas por NPC antes de pular
    maxDerrotasSeguidas: 3,      // para o macro depois de X derrotas seguidas (time fraco/desmaiado)
    teclaMapa: 'KeyM',
    // teclas NÃO são usadas pra desafiar: o Espaço abre o painel "Combate" dos golpes e confundia o macro
    teclasInteragir: [],
    // textos que só aparecem DURANTE a batalha (HUD: botão "Desistir", painel "Combate")
    // (o painel "Combate" dos golpes aparece fora de batalha também, então não serve de sinal)
    sinaisBatalha: ['DESISTIR'],
    // janela "Desafio de Batalha" -> botão "Lutar"
    tituloDesafio: /DESAFIO DE BATALHA/,
    botaoLutar: ['LUTAR'],
    // janela "Resultado da Batalha" -> botão "Continuar"
    tituloResultado: /RESULTADO DA BATALHA/,
    botoesFimBatalha: ['CONTINUAR'],
    botoesDesafio: ['BATALHAR', 'DESAFIAR', 'ENFRENTAR', 'INICIAR BATALHA'],
    alvoEnsinado: null,
  };

  // velocidade: f = multiplicador das pausas, poll = de quanto em quanto tempo olha a tela (ms)
  const VELOCIDADES = {
    normal: { nome: '🐢 Normal', f: 1, poll: 250 },
    rapida: { nome: '🐇 Rápida', f: 0.5, poll: 150 },
    turbo: { nome: '⚡ Turbo', f: 0.25, poll: 100 },
  };

  // salvos: alvo ensinado, velocidade, "sem ícone = sem insígnia" e NPCs fechados; o resto vem dos DEFAULTS
  const loadCfg = () => {
    const c = { ...DEFAULTS, velocidade: 'rapida' };
    try {
      const s = JSON.parse(localStorage.getItem(STORE) || '{}');
      c.alvoEnsinado = s.alvoEnsinado || null;
      if (VELOCIDADES[s.velocidade]) c.velocidade = s.velocidade;
      c.semIconeEhInsignia = !!s.semIconeEhInsignia;
      c.fechados = Array.isArray(s.fechados) ? s.fechados : [];
    } catch {}
    return c;
  };
  const saveCfg = () => {
    try { localStorage.setItem(STORE, JSON.stringify({ alvoEnsinado: cfg.alvoEnsinado, velocidade: cfg.velocidade,
      semIconeEhInsignia: !!cfg.semIconeEhInsignia, fechados: cfg.fechados || [] })); } catch {}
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
  const lugaresSemIcone = new Set();  // lugares seguidos onde não achou o ícone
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
  const txt = (el) => norm(el.textContent);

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
  function porTexto(re, { root = document.body, soNaTela = true } = {}) {
    const out = [];
    for (const el of root.querySelectorAll('*')) {
      if (el === host || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
      const t = txt(el);
      if (!t || !re.test(t)) continue;
      let filhoBate = false;
      for (const c of el.children) { if (re.test(txt(c))) { filhoBate = true; break; } }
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
   * Clique REAL: quando o script roda pelo lançador em Python (rota_npc.py), ele expõe
   * window.__rotaClick / window.__rotaKey, que mandam o clique pelo próprio navegador
   * (evento confiável, igual a um clique de verdade, sem mexer no seu mouse).
   * Sem o lançador, cai no clique simulado (que o jogo pode ignorar).
   */
  const temReal = () => typeof window.__rotaClick === 'function';
  async function clickAt(x, y, alvo) {
    if (temReal()) {
      host.style.pointerEvents = 'none';           // painel não pode "roubar" o clique
      try { await window.__rotaClick(Math.round(x), Math.round(y)); }
      finally { host.style.pointerEvents = ''; }
      return;
    }
    const t = alvo || document.elementFromPoint(x, y);
    if (!t) return;
    const base = { bubbles: true, cancelable: true, composed: true, view: window,
      clientX: x, clientY: y, screenX: x + screenX, screenY: y + screenY };
    const p = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    t.dispatchEvent(new PointerEvent('pointerover', p));
    t.dispatchEvent(new PointerEvent('pointermove', p));
    t.dispatchEvent(new PointerEvent('pointerdown', { ...p, button: 0, buttons: 1 }));
    t.dispatchEvent(new MouseEvent('mousedown', { ...base, button: 0, buttons: 1 }));
    t.dispatchEvent(new PointerEvent('pointerup', { ...p, button: 0, buttons: 0 }));
    t.dispatchEvent(new MouseEvent('mouseup', { ...base, button: 0, buttons: 0 }));
    t.dispatchEvent(new MouseEvent('click', { ...base, button: 0, buttons: 0 }));
  }
  async function clicar(el) {
    const b = clicavel(el);
    b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = b.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    // clica no que realmente está por cima naquele ponto (se for parte do mesmo botão)
    const topo = document.elementFromPoint(x, y);
    await clickAt(x, y, topo && (b.contains(topo) || topo.contains(b)) ? topo : b);
  }

  const KEYS = { KeyZ: ['z', 90], KeyM: ['m', 77], Space: [' ', 32], Enter: ['Enter', 13], KeyE: ['e', 69], Escape: ['Escape', 27] };
  async function tecla(code) {
    if (typeof window.__rotaKey === 'function') { await window.__rotaKey(code); return; }
    const [key, kc] = KEYS[code] || [code, 0];
    const alvo = document.querySelector('canvas') || document.body;
    for (const tipo of ['keydown', 'keyup']) {
      const ev = new KeyboardEvent(tipo, { key, code, bubbles: true, cancelable: true, composed: true });
      Object.defineProperty(ev, 'keyCode', { get: () => kc });
      Object.defineProperty(ev, 'which', { get: () => kc });
      alvo.dispatchEvent(ev);
    }
  }

  /* ============================ JOGO ============================ */
  const mapaAberto = () => porTexto(/^MAPA/).length > 0 && porTexto(/^HUNTS ?\d*$/).length > 0;
  // textos podem vir "colados" (ex.: "Faltam" e "361" em elementos separados -> "FALTAM361")
  const listaNpcAberta = () =>
    porTexto(/^FALTAM ?\d+/).length > 0 || porTexto(/VENCIDOS HOJE/).length > 0 ||
    (porTexto(/^NPCS?$/).length > 0 && porTexto(/^DESAFIAR$/).length > 0);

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
      const b = clicavel(aba);
      if (!temReal() && b.click) b.click(); // 2ª forma de clicar (só no modo simulado)
      if (await waitFor(listaNpcAberta, 1500)) return 'ok';
    }
    return 'cliquei em NPCs mas a lista não foi reconhecida';
  }

  /** Lê os cards da lista (cada card tem um "Nv. XX"). */
  function lerCards() {
    const cards = [];
    for (const nv of porTexto(/^NV\. ?\d+$/, { soNaTela: false })) {
      let card = nv;
      while (card.parentElement && (txt(card.parentElement).match(/NV\. ?\d+/g) || []).length === 1) {
        card = card.parentElement;
      }
      const linhas = (card.innerText || '').split('\n').map(s => s.trim()).filter(Boolean)
        .filter(l => !/^(nv\.?\s*\d+|desafiar|bloqueado|vencido|dispon[ií]vel)/i.test(l));
      const nome = norm(linhas[0] || '');
      if (!nome) continue;
      const t = txt(card);
      const local = norm(linhas[1] || '');
      cards.push({ el: card, nome, local, chave: nome + '|' + local, disponivel: /DESAFIAR/.test(t) && !/BLOQUEADO/.test(t) });
    }
    return cards;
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
    const cards = lerCards();
    if (!cards.length) return null;
    // algum NPC disponível já carregado na lista? pega direto, sem rolar nada
    const direto = cards.find(serve);
    if (direto) return direto;
    const sc = scrollPai(cards[0].el);

    // última passada (lenta = true) desce a lista inteira devagar, pra não "acabar" antes da hora
    const partidas = sc && ultimoScroll > 0 ? [[ultimoScroll, false], [0, false], [0, true]] : [[0, false], [0, true]];
    for (const [inicio, lenta] of partidas) {
      if (sc) { sc.scrollTop = inicio; await (lenta ? sleep(800) : pausa(0.6)); }
      const vistos = new Set();
      for (let i = 0; i < 600; i++) {
        for (const c of lerCards()) {
          if (vistos.has(c.chave)) continue;
          vistos.add(c.chave);
          if (serve(c)) {
            if (sc) ultimoScroll = Math.max(0, sc.scrollTop - sc.clientHeight / 2);
            return c;
          }
        }
        if (!sc) break;
        const antes = sc.scrollTop;
        sc.scrollTop += Math.max(60, sc.clientHeight * (lenta ? 0.5 : 0.8));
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
      ultimoVistos = vistos.size;
    }
    ultimoScroll = 0;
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

  /* -------- desafio (ícone azul de espadas) -------- */
  const barraMsg = () => { const e = porTexto(/VOCE (ESTA DIANTE DE|FOI AO)/)[0]; return e ? txt(e) : ''; };
  const sinaisBatalha = () => porTexto(exato(cfg.sinaisBatalha)).length > 0;

  function assinatura(el) {
    return {
      tag: el.tagName,
      cls: [...el.classList].filter(c => !/(active|hover|focus|\d{4,})/i.test(c)).slice(0, 4),
      src: (el.getAttribute('src') || '').split('/').pop().split('?')[0],
      title: el.getAttribute('title'), alt: el.getAttribute('alt'), aria: el.getAttribute('aria-label'),
    };
  }
  function bateAssinatura(el, s) {
    if (el.tagName !== s.tag) return false;
    if (!s.cls.every(c => el.classList.contains(c))) return false;
    if (s.src && !(el.getAttribute('src') || '').includes(s.src)) return false;
    for (const k of ['title', 'alt']) if (s[k] && el.getAttribute(k) !== s[k]) return false;
    if (s.aria && el.getAttribute('aria-label') !== s.aria) return false;
    return true;
  }
  const maisPertoDoCentro = (els) => {
    const cx = innerWidth / 2, cy = innerHeight / 2;
    return els.sort((a, b) => {
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return Math.hypot(ra.x + ra.width / 2 - cx, ra.y + ra.height / 2 - cy) -
             Math.hypot(rb.x + rb.width / 2 - cx, rb.y + rb.height / 2 - cy);
    })[0];
  };

  /* ---- localizar o ícone azul (em HTML ou desenhado no canvas) ---- */
  const DY_PADRAO = 1.6; // NPC fica ~1,6x a altura do ícone abaixo do centro do ícone
  // Ensinar PADRÃO (medido no jogo): ícone azul cor 40,124,224 desenhado no canvas e o NPC
  // ~3,4 alturas do ícone abaixo dele. É igual em qualquer conta/tela, então contas novas já
  // funcionam sem o 🎯 Ensinar. Se a pessoa ensinar, o ensinado dela vale no lugar deste.
  const ALVO_PADRAO = { v: 2, icone: { tipo: 'canvas', cor: [40, 124, 224], h: 16, rx: -48, ry: -68 }, npc: { dx: 0, dy: 3.4 } };
  const ensinado = () => cfg.alvoEnsinado && cfg.alvoEnsinado.v === 2;
  const alvo = () => (ensinado() ? cfg.alvoEnsinado : ALVO_PADRAO);

  function iconeHeuristico() {
    const re = /sword|espad|battle|batalh|fight|desafi|duel/i;
    const els = [...document.querySelectorAll('img,svg,div,span,i')].filter(e => {
      if (e === host || e.closest('canvas')) return false;
      const c = e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className;
      const s = [c, e.getAttribute('src'), e.getAttribute('alt'), e.getAttribute('title'), e.getAttribute('aria-label')].join(' ');
      return re.test(s) && naTela(e);
    });
    return maisPertoDoCentro(els) || null;
  }

  function iconeDom(sig) {
    const els = [...document.getElementsByTagName(sig.tag)].filter(e => bateAssinatura(e, sig) && naTela(e));
    return maisPertoDoCentro(els) || null;
  }

  /** Lê pixels do canvas do jogo (null se o navegador não deixar, ex.: WebGL). */
  function pixelsCanvas(cv) {
    try {
      const off = document.createElement('canvas');
      off.width = cv.width; off.height = cv.height;
      const ctx = off.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(cv, 0, 0);
      const d = ctx.getImageData(0, 0, off.width, off.height);
      // tudo preto/transparente = não legível
      let algo = false;
      for (let i = 0; i < d.data.length; i += 4 * 997) if (d.data[i + 3] && (d.data[i] || d.data[i + 1] || d.data[i + 2])) { algo = true; break; }
      return algo ? d : null;
    } catch { return null; }
  }
  function corEm(cv, x, y) {
    const d = pixelsCanvas(cv); if (!d) return null;
    const r = cv.getBoundingClientRect(), s = cv.width / r.width;
    const px = Math.round((x - r.left) * s), py = Math.round((y - r.top) * s);
    const i = (py * d.width + px) * 4;
    return [d.data[i], d.data[i + 1], d.data[i + 2]];
  }
  /** Procura no canvas manchas da cor do ícone; devolve o centro (em px de tela) da mais perto do centro. */
  function iconeCanvas(cv, cor) {
    const d = pixelsCanvas(cv); if (!d) return null;
    const r = cv.getBoundingClientRect(), s = r.width / cv.width;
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

  /** Clica no NPC: acha o ícone e clica abaixo dele (escala pelo tamanho do ícone = responsivo). */
  async function clicarNpcAbaixoDoIcone(icone, fatorDy = 1, ladoDx = 0) {
    const a = alvo();
    const dx = (a ? a.npc.dx : 0) + ladoDx, dy = (a ? a.npc.dy : DY_PADRAO) * fatorDy;
    const x = icone.x + dx * icone.h, y = icone.y + dy * icone.h;
    await clickAt(x, y);
    return true;
  }

  function localizarIcone() {
    const a = alvo();
    let el = null;
    if (a && a.icone.tipo === 'dom') el = iconeDom(a.icone.sig);
    if (!el && !(a && a.icone.tipo === 'canvas')) el = iconeHeuristico();
    if (el) { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; }
    if (a && a.icone.tipo === 'canvas') {
      const cv = document.querySelector('canvas');
      if (cv && a.icone.cor) {
        const m = iconeCanvas(cv, a.icone.cor); if (m) return m;
        if (pixelsCanvas(cv)) return null; // dá pra ler a tela e NÃO tem ícone azul
      }
      // último recurso (tela ilegível): posição relativa ao centro gravada no ensino
      return { x: innerWidth / 2 + a.icone.rx, y: innerHeight / 2 + a.icone.ry, h: a.icone.h };
    }
    return null;
  }

  function estrategiasDesafio() {
    const est = [];
    // NPCs colados: além de mais pra cima/baixo, tenta um pouco mais pra cima "dentro" do NPC certo
    // Pontos do NPC pra clicar. Se um pokémon/jogador estiver em cima dele, os pontos dos lados
    // e da cabeça (logo abaixo do ícone) costumam ficar livres.
    const pontos = [[1, 0], [0.75, 0], [1.3, 0], [0.55, 0], [0.75, -0.6], [0.75, 0.6], [1, -0.6], [1, 0.6]];
    const pontoClique = (f, lado, espera) => ['clicar no NPC (abaixo do ícone' + (f === 1 ? '' : ' ×' + f) + (lado ? (lado < 0 ? ', esquerda' : ', direita') : '') + ')', async () => {
      if (mapaAberto()) return false;
      await fecharPopups();
      if (espera) { log('algo parece estar em cima do NPC: esperando sair…'); await sleep(espera); }
      const ic = localizarIcone(); if (!ic) return false;
      return clicarNpcAbaixoDoIcone(ic, f, lado);
    }];
    pontos.forEach(([f, lado], i) => {
      est.push(pontoClique(f, lado));
      // Z = interagir com o NPC da frente (o jogo não exige clicar nele). Vem logo depois do 1º clique:
      // resolve quando algo está em cima do NPC. Se pegar o NPC vizinho, cai no "Já batalhamos hoje".
      if (i === 0) est.push(['tecla Z (interagir)', async () => {
        if (mapaAberto()) return false;
        await fecharPopups();
        await tecla('KeyZ'); return true;
      }]);
    });
    // 2ª rodada depois de esperar: pokémon e jogadores andam, o NPC pode ficar livre
    est.push(pontoClique(1, 0, 3000), pontoClique(0.75, 0), pontoClique(0.55, 0));
    est.push(['botão de texto', async () => {
      const el = porTexto(exato(cfg.botoesDesafio)).filter(e => !desabilitado(e))[0];
      if (!el) return false; await clicar(el); return true;
    }]);
    for (const k of cfg.teclasInteragir) est.push(['tecla ' + k, async () => { await tecla(k); return true; }]);
    return est;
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

  /** Retorna 'ok' | 'insignia' | 'sem-icone' | 'falhou'. */
  async function desafiar(nome = '') {
    npcAtual = nome;
    if (janelaDesafio()) return (await clicarLutar()) ? 'ok' : 'falhou';
    if (emBatalha()) return 'ok';
    if (pedeInsignia()) return 'insignia';
    // espera o ícone azul aparecer (até 3 s); se não aparecer, o NPC não está desafiável
    const temIcone = await waitFor(() => !mapaAberto() && localizarIcone(), 3000);
    if (!temIcone) return pedeInsignia() ? 'insignia' : 'sem-icone';
    // espera o ícone ficar parado (câmera terminou de mexer) antes de clicar: no máx. 1,5 s
    let ant = temIcone;
    await sleep(120); // compara com uma leitura de outro frame
    await waitFor(() => {
      const ic = localizarIcone(); if (!ic) return false;
      const parado = Math.hypot(ic.x - ant.x, ic.y - ant.y) < 3; ant = ic; return parado;
    }, 1500, 120);
    const abriu = () => janelaDesafio() || emBatalha() || pedeInsignia() || popupJaBatalhou();
    let n = 0;
    for (const [nome, fn] of estrategiasDesafio()) {
      checkRun();
      if (!(await fn())) continue;
      log('tentando desafiar: ' + nome);
      // o 1º clique espera mais; nos outros a janela, se for abrir, abre rápido
      if (await waitFor(abriu, n++ ? 2000 : cfg.timeoutInicioBatalha)) {
        if (popupJaBatalhou()) {
          // clicou num NPC já vencido: se for o próprio NPC, ele já foi; se for o vizinho, tenta outro ponto
          const doProprio = npcAtual && porTexto(/JA BATALHAMOS HOJE/).some(e => txt(e.parentElement || e).includes(npcAtual)) ||
            npcAtual && porTexto(new RegExp('^' + npcAtual.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.?$')).length > 0;
          await fecharPopups();
          if (doProprio) return 'ja-vencido';
          log('cliquei no NPC do lado (já vencido) → tentando outro ponto');
          continue;
        }
        if (janelaDesafio()) { log('janela de desafio → LUTAR'); return (await clicarLutar()) ? 'ok' : 'falhou'; }
        if (emBatalha()) return 'ok';
        return 'insignia';
      }
    }
    await fecharPopups();
    return 'falhou';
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

  /* ============================ LOOP ============================ */
  async function loop() {
    log('iniciado');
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
          locaisBloqueados.clear(); semIconePorLocal.clear(); tentativas.clear(); lugaresSemIcone.clear();
          ultimoScroll = 0; ultimoNpc = null;
          log(`🔁 Repescagem: tentando de novo ${tentarDeNovo.length} NPC(s) pulados e ${nLocais} lugar(es) pulados…`);
          continue;
        }
        log(`✅ Rota concluída em ${fmtTempo(t)} · ${stats.vencidos} vencidos${derr}${media}`);
        const motivos = {};
        for (const m of puladas.values()) motivos[m] = (motivos[m] || 0) + 1;
        const resumo = Object.entries(motivos).map(([m, n]) => `${n} ${m}`).join(', ');
        const nFech = (cfg.fechados || []).length;
        log(`ℹ NPCs vistos na lista: ${ultimoVistos}` + (resumo ? ` · pulados: ${resumo}` : '') +
            (nFech ? ` · ${nFech} NPC(s) anotados como fechados (♻ Limpar esquece)` : '') +
            (locaisBloqueados.size ? ` · lugares pulados: ${[...locaisBloqueados].join(', ')}` : '') +
            '. Apertar F8 de novo tenta os pulados outra vez.');
        relogio.concluida = true;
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
        // sem ícone em 5 LUGARES DIFERENTES seguidos = o macro é que não está enxergando o ícone
        if (!repescagemFeita) lugaresSemIcone.add(npc.local || npc.chave);
        // (se o usuário já disse que é falta de insígnia, não para: só vai pulando os lugares)
        if (lugaresSemIcone.size >= 5 && !cfg.semIconeEhInsignia) {
          log('❓ Não achei o ícone azul em 5 lugares diferentes seguidos. Está bugado ou falta insígnia? Responda no painel.');
          perguntar();
          break;
        }
        await pausa();
        continue;
      }
      lugaresSemIcone.clear(); // achou o ícone: o macro está enxergando normalmente
      if (res === 'ok' && npc.local) { locaisComSucesso.add(npc.local); if (sondagem) abrirLocal(npc.local); }
      if (res === 'ja-vencido') {
        puladas.set(npc.chave, 'já vencido hoje');
        log(npc.nome + ': o jogo diz que já batalhou hoje → pulando');
        continue;
      }
      if (res !== 'ok') {
        log('não consegui iniciar a batalha (se repetir, use ♻ Limpar e 🎯 Ensinar)');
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
    running = false;
    render();
  }

  async function start() {
    if (running) return;
    if ($('ask').style.display !== 'none') { fecharPergunta(); desfazerSemIcone(); } // ignorou a pergunta: tenta tudo de novo
    if (relogio.concluida) {
      // rota nova depois de uma concluída: cronômetro do zero e tenta de novo os que foram pulados
      zerarRelogio();
      puladas.clear(); tentativas.clear(); locaisBloqueados.clear(); lugaresSemIcone.clear(); semIconePorLocal.clear();
      repescagemFeita = false; sondados.clear();
    }
    running = true; ultimoNpc = null; relogio.desde = Date.now(); render();
    try { await loop(); }
    catch (e) { if (!(e instanceof Parado)) { console.error('[RotaNPC]', e); log('erro: ' + e.message); } }
    finally {
      if (relogio.desde) { relogio.acumulado += Date.now() - relogio.desde; relogio.desde = null; }
      running = false; render();
    }
  }
  const stop = () => { running = false; log('parado'); render(); };

  /* ---- pergunta: "sem ícone" em vários lugares = bug ou falta de insígnia? ---- */
  const perguntar = () => { $('ask').style.display = 'block'; };
  const fecharPergunta = () => { $('ask').style.display = 'none'; };
  const desfazerSemIcone = () => { // volta a tentar os NPCs/lugares pulados por "sem ícone"
    for (const [k, motivo] of [...puladas]) if (motivo === 'sem ícone azul') puladas.delete(k);
    for (const l of lugaresSemIcone) locaisBloqueados.delete(l);
    lugaresSemIcone.clear(); semIconePorLocal.clear();
  };
  function respostaInsignia() {
    fecharPergunta();
    for (const l of lugaresSemIcone) if (!locaisComSucesso.has(l)) locaisBloqueados.add(l); // pula esses lugares inteiros
    lugaresSemIcone.clear();
    cfg.semIconeEhInsignia = true; saveCfg();
    log('🔒 ok: lugares sem ícone azul = falta insígnia. Vou só pulando eles (♻ Limpar desfaz).');
    start();
  }
  function respostaBug() {
    fecharPergunta();
    desfazerSemIcone();
    cfg.semIconeEhInsignia = false; cfg.fechados = []; saveCfg();
    log('🐞 vamos ensinar de novo: vá até um NPC COM o ícone azul e siga os passos.');
    ensinar();
  }

  /* ============================ ENSINAR ============================ */
  /**
   * Ensino em 2 cliques (os cliques NÃO chegam ao jogo):
   *   1) no ícone azul de espadas  -> aprende como achar o ícone
   *   2) no corpo do NPC           -> aprende onde o NPC fica em relação ao ícone
   * A distância é guardada em "alturas do ícone", então vale para qualquer tamanho de tela/zoom.
   */
  function ensinar() {
    log('1/2: clique no ÍCONE azul de espadas');
    let icone = null;
    const bloquear = (ev) => {
      if (ev.composedPath().includes(host)) return;
      ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
    };
    const tipos = ['pointerup', 'mousedown', 'mouseup', 'click', 'touchstart', 'touchend'];
    const handler = (ev) => {
      if (ev.composedPath().includes(host)) return;
      bloquear(ev);
      if (!icone) {
        let el = ev.target;
        if (el.tagName === 'CANVAS') {
          const cor = corEm(el, ev.clientX, ev.clientY);
          icone = { tipo: 'canvas', cor, x: ev.clientX, y: ev.clientY, h: 32,
            rx: ev.clientX - innerWidth / 2, ry: ev.clientY - innerHeight / 2 };
          if (cor) {
            const m = iconeCanvas(el, cor);
            if (m && Math.hypot(m.x - ev.clientX, m.y - ev.clientY) < 40) { icone.x = m.x; icone.y = m.y; icone.h = m.h; }
          }
          log(cor ? 'ícone no canvas (cor ' + cor.join(',') + ')' : 'ícone no canvas (sem leitura de cor)');
        } else {
          while (el.parentElement && el.getBoundingClientRect().height < 14) el = el.parentElement;
          const r = el.getBoundingClientRect();
          icone = { tipo: 'dom', sig: assinatura(el), x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height };
          console.log('[RotaNPC] ícone:', el, el.outerHTML.slice(0, 400));
          log('ícone: <' + el.tagName.toLowerCase() + '>');
        }
        log('2/2: agora clique no CORPO do NPC');
        return;
      }
      window.removeEventListener('pointerdown', handler, true);
      setTimeout(() => tipos.forEach(t => window.removeEventListener(t, bloquear, true)), 400);
      const npc = { dx: (ev.clientX - icone.x) / icone.h, dy: (ev.clientY - icone.y) / icone.h };
      const { x, y, ...iconeSalvo } = icone;
      cfg.alvoEnsinado = { v: 2, icone: iconeSalvo, npc };
      saveCfg();
      log(`aprendido! NPC a ${npc.dy.toFixed(2)}× a altura do ícone abaixo dele. Pode iniciar (F8).`);
    };
    window.addEventListener('pointerdown', handler, true);
    tipos.forEach(t => window.addEventListener(t, bloquear, true));
  }

  /* ============================ PAINEL ============================ */
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;z-index:2147483647;right:12px;bottom:12px;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      .p{font:clamp(11px,0.75vw,13px)/1.35 system-ui,sans-serif;color:#e8eefc;background:#141c2ecc;
         border:1px solid #3a5a9a;border-radius:10px;padding:8px;width:min(260px,80vw);backdrop-filter:blur(4px);
         box-shadow:0 4px 18px #0008}
      .h{display:flex;justify-content:space-between;align-items:center;font-weight:700;margin-bottom:6px;cursor:move;user-select:none}
      .row{display:flex;gap:4px;flex-wrap:wrap}
      button{flex:1;font:inherit;color:#fff;background:#2d5bd6;border:0;border-radius:6px;padding:5px 6px;cursor:pointer}
      button.s{background:#c2364a} button.g{background:#334}
      .tm{margin-top:6px;font-weight:700;font-size:1.15em;font-variant-numeric:tabular-nums}
      .st{margin-top:4px;opacity:.85}
      .log{margin-top:6px;max-height:110px;overflow:auto;font-size:.9em;opacity:.8;white-space:pre-wrap}
      .min .body{display:none}
      .ask{margin-top:6px;padding:6px;border:1px solid #d6a42d;border-radius:8px;background:#3a2f12cc}
      .ask b{display:block;margin-bottom:4px}
      .ask button{margin-top:4px;width:100%}
    </style>
    <div class="p">
      <div class="h"><span>⚔ Rota NPC${window.__rotaConta ? ' · Conta ' + window.__rotaConta : ''}</span><button class="g" id="min" style="flex:0">–</button></div>
      <div class="body">
        <div class="row"><button id="go">▶ Iniciar (F8)</button></div>
        <div class="row" style="margin-top:4px">
          <button class="g" id="teach">🎯 Ensinar</button>
          <button class="g" id="reset">♻ Limpar</button>
        </div>
        <div class="row" style="margin-top:4px">
          <button class="g" id="vel" title="Clique para trocar a velocidade"></button>
        </div>
        <div class="ask" id="ask" style="display:none">
          <b>❓ Não achei o ícone azul de espadas em 5 lugares seguidos.</b>
          Os NPCs desses lugares estão SEM o ícone azul no jogo?
          <button id="askIns">🔒 Sim, falta insígnia — pular e continuar</button>
          <button id="askBug" class="g">🐞 Não, tem ícone — está bugado (Ensinar)</button>
        </div>
        <div class="tm" id="tm"></div>
        <div class="st" id="st"></div>
        <div class="log" id="log"></div>
      </div>
    </div>`;
  const $ = (id) => shadow.getElementById(id);
  const logs = [];
  function log(m) {
    const t = new Date().toLocaleTimeString().slice(0, 8);
    logs.unshift(t + ' ' + m); logs.length = Math.min(logs.length, 40);
    console.log('[RotaNPC]', m);
    render();
  }
  function render() {
    if (!$('go')) return;
    $('go').textContent = running ? '■ Parar (F8)' : '▶ Iniciar (F8)';
    $('go').className = running ? 's' : '';
    $('vel').textContent = 'Velocidade: ' + vel().nome;
    const c = ultimoContador ? ` · ${ultimoContador.feitos}/${ultimoContador.total}` : '';
    const a = (ensinado() ? 'NPC ensinado ✔' : 'ícone: padrão ✔') + (cfg.semIconeEhInsignia ? ' · 🔒 sem ícone = sem insígnia' : '');
    $('st').textContent = `Vencidos: ${stats.vencidos}${c} · derrotas: ${stats.derrotas} · pulados: ${puladas.size} · ${a}`;
    $('log').textContent = logs.join('\n');
    renderRelogio();
  }
  function renderRelogio() {
    const el = $('tm'); if (!el) return;
    const estado = running ? '' : relogio.concluida ? ' ✅ concluída' : tempoMs() ? ' ⏸ pausado' : '';
    el.textContent = '⏱ ' + fmtTempo(tempoMs()) + estado;
  }
  setInterval(() => { if (running) renderRelogio(); }, 1000);
  $('go').onclick = () => (running ? stop() : start());
  $('teach').onclick = ensinar;
  $('askIns').onclick = respostaInsignia;
  $('askBug').onclick = respostaBug;
  $('vel').onclick = () => {
    const ordem = Object.keys(VELOCIDADES);
    cfg.velocidade = ordem[(ordem.indexOf(cfg.velocidade) + 1) % ordem.length];
    saveCfg(); log('velocidade: ' + vel().nome);
  };
  $('reset').onclick = () => {
    puladas.clear(); tentativas.clear(); locaisBloqueados.clear(); lugaresSemIcone.clear(); semIconePorLocal.clear(); locaisComSucesso.clear(); repescagemFeita = false; sondados.clear(); cfg.fechados = []; cfg.alvoEnsinado = null; cfg.semIconeEhInsignia = false; saveCfg(); fecharPergunta();
    if (!running) zerarRelogio();
    log('lista de pulados, ícone e cronômetro limpos');
  };
  $('min').onclick = () => shadow.querySelector('.p').classList.toggle('min');

  // arrastar o painel
  (() => {
    let dx, dy, drag = false;
    shadow.querySelector('.h').addEventListener('pointerdown', (e) => {
      if (e.target.id === 'min') return;
      drag = true; const r = host.getBoundingClientRect(); dx = e.clientX - r.left; dy = e.clientY - r.top;
    });
    window.addEventListener('pointermove', (e) => {
      if (!drag) return;
      host.style.left = Math.max(0, Math.min(innerWidth - 60, e.clientX - dx)) + 'px';
      host.style.top = Math.max(0, Math.min(innerHeight - 30, e.clientY - dy)) + 'px';
      host.style.right = host.style.bottom = 'auto';
    });
    window.addEventListener('pointerup', () => { drag = false; });
  })();

  window.addEventListener('keydown', (e) => {
    if (e.code === 'F8' && e.isTrusted) { e.preventDefault(); running ? stop() : start(); }
  }, true);

  document.body.appendChild(host);
  render();
  window.RotaNPC = { start, stop, cfg, saveCfg, puladas, stats, lerResultado, localizarIcone, perguntar };
})();
