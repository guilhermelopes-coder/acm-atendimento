// Horários de atendimento por unidade (segunda a domingo + feriados), no fuso de São Paulo.
//
// Formato guardado em configuracoes.horarios:
// {
//   ativo: true,                 // usa os horários
//   responderFora: true,         // manda a mensagem automática fora do horário
//   mensagemFora: '... {unidade} ... {horarios}',
//   feriadosNacionais: true,     // inclui os feriados nacionais (e Carnaval, Sexta-feira Santa, Corpus Christi)
//   feriadosExtras: ['20/01', '23/04', '25/12/2027'],  // DD/MM (todo ano) ou DD/MM/AAAA
//   unidades: { Lapa: { seg: { aberto: true, inicio: '08:00', fim: '22:00' }, ..., feriado: {...} } }
// }
const FUSO = 'America/Sao_Paulo';
const DIAS = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom', 'feriado'];
const NOMES = { seg: 'Segunda', ter: 'Terça', qua: 'Quarta', qui: 'Quinta', sex: 'Sexta', sab: 'Sábado', dom: 'Domingo', feriado: 'Feriados' };

const h = (aberto, inicio, fim) => ({ aberto, inicio: inicio || '08:00', fim: fim || '18:00' });
const semana = (util, sab, dom, fer) => ({
  seg: util, ter: util, qua: util, qui: util, sex: util, sab, dom, feriado: fer
});

const PADRAO = {
  ativo: true,
  responderFora: true,
  mensagemFora: 'Olá! 👋 No momento a ACM {unidade} está fora do horário de atendimento.\n\nNosso horário:\n{horarios}\n\nSua mensagem ficou registrada e responderemos assim que possível.',
  feriadosNacionais: true,
  feriadosExtras: ['20/01', '23/04'], // São Sebastião (Rio) e São Jorge (RJ)
  unidades: {
    Lapa: semana(h(true, '08:00', '22:00'), h(true, '09:00', '13:00'), h(false, '09:00', '13:00'), h(false, '09:00', '13:00')),
    Ilha: semana(h(true, '06:00', '22:00'), h(true, '07:00', '16:00'), h(true, '07:00', '16:00'), h(true, '07:00', '16:00'))
  }
};
// Unidade nova, sem horário salvo: segunda a sexta, 8h às 18h.
const PADRAO_NOVA = semana(h(true, '08:00', '18:00'), h(false), h(false), h(false));

function normalizar(cfgH, unidades) {
  const base = { ...PADRAO, ...(cfgH || {}) };
  const us = {};
  for (const u of unidades || Object.keys(base.unidades || {})) {
    const salvo = (base.unidades || {})[u] || PADRAO.unidades[u] || PADRAO_NOVA;
    us[u] = {};
    for (const d of DIAS) {
      const x = salvo[d] || PADRAO_NOVA[d];
      us[u][d] = { aberto: !!x.aberto, inicio: hora(x.inicio) || '08:00', fim: hora(x.fim) || '18:00' };
    }
  }
  base.unidades = us;
  base.feriadosExtras = (Array.isArray(base.feriadosExtras) ? base.feriadosExtras : String(base.feriadosExtras || '').split(/[\n,;]+/))
    .map(s => String(s).trim()).filter(s => /^\d{1,2}\/\d{1,2}(\/\d{4})?$/.test(s));
  return base;
}
function hora(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim());
  if (!m || +m[1] > 24 || +m[2] > 59 || (+m[1] === 24 && +m[2] > 0)) return null;
  return m[1].padStart(2, '0') + ':' + m[2];
}
const minutos = t => { const [a, b] = t.split(':').map(Number); return a * 60 + b; };

// Data/hora atual em São Paulo.
function agoraSP(data) {
  const p = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false })
    .formatToParts(data || new Date()).forEach(x => { p[x.type] = x.value; });
  const dias = { Mon: 'seg', Tue: 'ter', Wed: 'qua', Thu: 'qui', Fri: 'sex', Sat: 'sab', Sun: 'dom' };
  return { ano: +p.year, mes: +p.month, dia: +p.day, min: (+p.hour % 24) * 60 + +p.minute, semana: dias[p.weekday] };
}

// Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher).
function pascoa(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), hh = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - hh - k) % 7, m = Math.floor((a + 11 * hh + 22 * l) / 451);
  const mes = Math.floor((hh + l - 7 * m + 114) / 31), dia = ((hh + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(ano, mes - 1, dia);
}
const ddmm = t => { const x = new Date(t); return String(x.getUTCDate()).padStart(2, '0') + '/' + String(x.getUTCMonth() + 1).padStart(2, '0'); };
function feriadosNacionais(ano) {
  const p = pascoa(ano), dia = 86400000;
  return ['01/01', '21/04', '01/05', '07/09', '12/10', '02/11', '15/11', '20/11', '25/12',
    ddmm(p - 48 * dia), ddmm(p - 47 * dia), // Carnaval (segunda e terça)
    ddmm(p - 2 * dia),                      // Sexta-feira Santa
    ddmm(p + 60 * dia)];                    // Corpus Christi
}
function ehFeriado(cfgH, a) {
  const hoje = String(a.dia).padStart(2, '0') + '/' + String(a.mes).padStart(2, '0');
  if (cfgH.feriadosNacionais && feriadosNacionais(a.ano).includes(hoje)) return true;
  return cfgH.feriadosExtras.some(f => {
    const [d, m, y] = f.split('/');
    return +d === a.dia && +m === a.mes && (!y || +y === a.ano);
  });
}

// A unidade está aberta agora?
function situacao(cfgH, unidade, data) {
  const H = normalizar(cfgH, [unidade]);
  const a = agoraSP(data), feriado = ehFeriado(H, a);
  const regra = H.unidades[unidade][feriado ? 'feriado' : a.semana];
  const aberta = !H.ativo || (regra.aberto && a.min >= minutos(regra.inicio) && a.min < minutos(regra.fim));
  return { unidade, aberta, feriado, dia: feriado ? 'feriado' : a.semana, regra };
}

// Texto dos horários, juntando dias seguidos iguais: "Segunda a Sexta: 8h às 22h".
const fmt = t => { const [a, b] = t.split(':'); return +a + 'h' + (b !== '00' ? b : ''); };
function textoHorarios(cfgH, unidade) {
  const u = normalizar(cfgH, [unidade]).unidades[unidade];
  const desc = d => u[d].aberto ? fmt(u[d].inicio) + ' às ' + fmt(u[d].fim) : 'fechado';
  const linhas = [], semanaDias = DIAS.slice(0, 7);
  for (let i = 0; i < semanaDias.length;) {
    let j = i;
    while (j + 1 < semanaDias.length && desc(semanaDias[j + 1]) === desc(semanaDias[i])) j++;
    const nome = i === j ? NOMES[semanaDias[i]] : NOMES[semanaDias[i]] + (j === i + 1 ? ' e ' : ' a ') + NOMES[semanaDias[j]];
    linhas.push(nome + ': ' + desc(semanaDias[i]));
    i = j + 1;
  }
  linhas.push('Feriados: ' + desc('feriado'));
  return linhas.join('\n');
}

module.exports = { PADRAO, DIAS, normalizar, situacao, textoHorarios, feriadosNacionais, agoraSP };
