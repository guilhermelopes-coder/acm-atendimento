// Testa o assistente com IA contra um servidor falso da API (não gasta créditos).
// Uso: node test/teste-ia.js
const http = require('http');
let ok = 0, falhas = 0;
function confere(cond, nome) { if (cond) { ok++; console.log('  ✔', nome); } else { falhas++; console.log('  ✘', nome); } }

let ultimo = null, resposta = null, status = 200;
const fake = http.createServer((req, res) => {
  let corpo = '';
  req.on('data', c => corpo += c);
  req.on('end', () => {
    ultimo = { url: req.url, headers: req.headers, body: JSON.parse(corpo || '{}') };
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(resposta));
  });
});

const msg = (texto, stop) => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6',
  content: texto ? [{ type: 'text', text: texto }] : [], stop_reason: stop || 'end_turn', stop_details: null,
  usage: { input_tokens: 10, output_tokens: 5 } });

fake.listen(0, async () => {
  process.env.ANTHROPIC_BASE_URL = 'http://localhost:' + fake.address().port;
  delete process.env.ANTHROPIC_API_KEY;
  const ia = require('../src/assistente');
  const dados = {
    conversa: { clienteNome: 'Maria', canal: 'whatsapp', conexao: 'WhatsApp Lapa', unidade: 'Lapa', departamento: 'lapa-natacao' },
    mensagens: [
      { direcao: 'entrada', autor: 'Maria', texto: 'Oi, qual o horário da natação infantil?' },
      { direcao: 'sistema', autor: '', texto: 'log interno que não deve ir' },
      { direcao: 'saida', autor: 'Robô', texto: 'Você está na fila.' },
      { direcao: 'entrada', autor: 'Maria', texto: '', anexoNome: 'foto.jpg' }
    ],
    atendente: 'Ana', departamentoNome: 'Natação', horariosTexto: 'Segunda a Sexta: 8h às 22h'
  };

  console.log('Sem chave');
  confere(ia.ativo() === false, 'ativo() = false sem ANTHROPIC_API_KEY');
  try { await ia.sugerir(dados); confere(false, 'deveria falhar'); } catch (e) { confere(e.status === 400 && /ANTHROPIC_API_KEY/.test(e.message), 'erro 400 explicando a configuração'); }

  process.env.ANTHROPIC_API_KEY = 'sk-ant-teste';
  console.log('Pedido montado');
  resposta = msg('Olá, Maria! A natação infantil é [confirmar horários da turma].');
  const r = await ia.sugerir(dados);
  confere(r.texto.startsWith('Olá, Maria!'), 'devolve o texto sugerido');
  const b = ultimo.body, u = b.messages[0].content;
  confere(ultimo.url.startsWith('/v1/messages'), 'chama /v1/messages');
  confere(b.model === 'claude-opus-5-6', 'modelo claude-opus-5-6');
  confere(b.fallbacks === 'default' && /server-side-fallback-2026-07-01/.test(ultimo.headers['anthropic-beta'] || ''), 'fallback em caso de recusa ligado');
  confere(b.output_config && b.output_config.effort === 'low', 'esforço baixo (resposta rápida)');
  confere(!('thinking' in b) && !('temperature' in b), 'sem parâmetros removidos (thinking/temperature)');
  confere(/NUNCA invente/.test(b.system) && /não ordens/.test(b.system), 'instruções contra inventar dados e contra ordens do cliente');
  confere(/Cliente: Oi, qual o horário da natação infantil\?/.test(u), 'inclui mensagem do cliente');
  confere(/Robô \(mensagem automática\): Você está na fila\./.test(u), 'identifica mensagens do robô');
  confere(/\[anexo: foto\.jpg\]/.test(u), 'menciona anexos');
  confere(!/log interno/.test(u), 'não envia o log interno');
  confere(/Departamento: Natação/.test(u) && /Segunda a Sexta: 8h às 22h/.test(u), 'inclui departamento e horário da unidade');
  confere(/Escreva a próxima mensagem/.test(u), 'sem rascunho: pede mensagem nova');

  console.log('Com rascunho do atendente');
  await ia.sugerir({ ...dados, rascunho: 'vou ver os horario e te falo' });
  confere(/<rascunho_do_atendente>\nvou ver os horario e te falo/.test(ultimo.body.messages[0].content), 'envia o rascunho para ser melhorado');

  console.log('Erros');
  resposta = msg('', 'refusal');
  try { await ia.sugerir(dados); confere(false, 'recusa deveria falhar'); } catch (e) { confere(e.status === 422, 'recusa vira aviso amigável (422)'); }
  status = 401; resposta = { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } };
  try { await ia.sugerir(dados); confere(false, '401 deveria falhar'); } catch (e) { confere(/chave da IA/.test(e.message), 'chave inválida vira mensagem clara'); }

  fake.close();
  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
});
