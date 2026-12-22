// Envio para cada canal e tratamento de anexos (guardados no PostgreSQL).
//
// Variáveis de ambiente (todas opcionais; sem elas a mensagem é só registrada no painel):
//   WHATSAPP_TOKEN, WHATSAPP_PHONE_ID  -> WhatsApp Cloud API
//   META_PAGE_TOKEN                     -> Facebook Messenger e Instagram Direct
const crypto = require('crypto');
const { um } = require('./db');

const GRAPH = (process.env.META_GRAPH_URL || 'https://graph.facebook.com') + '/v21.0';
const LIMITE_ANEXO = 3 * 1024 * 1024; // 3 MB

function urlBase() {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN;
  return 'http://localhost:' + (process.env.PORT || 3000);
}

function tipoDoArquivo(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.startsWith('image/')) return 'imagem';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('video/')) return 'video';
  if (m === 'application/pdf') return 'pdf';
  return 'documento';
}

// Grava o arquivo no banco e devolve um link público (com token aleatório).
async function salvarAnexo(nome, mime, buffer) {
  if (buffer.length > LIMITE_ANEXO) throw new Error('Arquivo acima de 3 MB.');
  const token = crypto.randomBytes(18).toString('base64url');
  const tipo = tipoDoArquivo(mime);
  const nomeLimpo = String(nome || 'anexo').replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  await um('INSERT INTO anexos (token, nome, mime, tipo, tamanho, dados) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [token, nomeLimpo, mime || 'application/octet-stream', tipo, buffer.length, buffer]);
  return { url: urlBase() + '/anexos/' + token + '/' + encodeURIComponent(nomeLimpo), tipo, nome: nomeLimpo };
}

async function baixarMidiaWhatsApp(mediaId, nomeSugerido, tokenConexao) {
  const token = tokenConexao || process.env.WHATSAPP_TOKEN;
  if (!token) return null;
  const meta = await (await fetch(GRAPH + '/' + mediaId, { headers: { Authorization: 'Bearer ' + token } })).json();
  if (!meta.url) return null;
  const arq = await fetch(meta.url, { headers: { Authorization: 'Bearer ' + token } });
  const buffer = Buffer.from(await arq.arrayBuffer());
  if (buffer.length > LIMITE_ANEXO) return { url: '', tipo: tipoDoArquivo(meta.mime_type), nome: (nomeSugerido || 'anexo') + ' (acima de 3 MB, não salvo)' };
  return salvarAnexo(nomeSugerido || ('anexo-' + mediaId), meta.mime_type, buffer);
}

async function postJson(url, corpo, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(corpo) });
  const texto = await resp.text();
  if (!resp.ok) throw new Error('Falha no envio (' + resp.status + '): ' + texto.slice(0, 300));
  return texto;
}

// Cada número de WhatsApp (conexão) tem o seu Phone Number ID e, se quiser, o seu token.
async function enviarWhatsApp(destino, texto, anexo, cx) {
  const token = (cx && cx.token) || process.env.WHATSAPP_TOKEN, phoneId = (cx && cx.phoneId) || process.env.WHATSAPP_PHONE_ID;
  if (!token || !phoneId) return { pulado: 'WhatsApp não configurado' };
  const url = GRAPH + '/' + phoneId + '/messages';
  const base = { messaging_product: 'whatsapp', to: destino };
  if (anexo) {
    const mapa = { imagem: 'image', audio: 'audio', video: 'video', pdf: 'document', documento: 'document' };
    const tipo = mapa[anexo.tipo] || 'document';
    const midia = { link: anexo.url };
    if (tipo === 'document') midia.filename = anexo.nome;
    if (texto && tipo !== 'audio') midia.caption = texto;
    return postJson(url, { ...base, type: tipo, [tipo]: midia }, token);
  }
  return postJson(url, { ...base, type: 'text', text: { body: texto } }, token);
}

async function enviarMeta(destino, texto, anexo, tokenConexao) {
  const token = tokenConexao || process.env.META_PAGE_TOKEN;
  if (!token) return { pulado: 'Facebook/Instagram não configurado' };
  const url = GRAPH + '/me/messages?access_token=' + encodeURIComponent(token);
  if (anexo) {
    const mapa = { imagem: 'image', audio: 'audio', video: 'video', pdf: 'file', documento: 'file' };
    await postJson(url, { recipient: { id: destino }, messaging_type: 'RESPONSE',
      message: { attachment: { type: mapa[anexo.tipo] || 'file', payload: { url: anexo.url, is_reusable: true } } } });
    if (!texto) return {};
  }
  return postJson(url, { recipient: { id: destino }, messaging_type: 'RESPONSE', message: { text: texto } });
}

// canal: whatsapp | facebook | instagram
async function enviarParaCanal(canal, destino, texto, anexo, cx) {
  if (canal === 'whatsapp') return enviarWhatsApp(destino, texto, anexo, cx);
  if (canal === 'facebook' || canal === 'instagram') return enviarMeta(destino, texto, anexo, cx && cx.token);
  throw new Error('Canal desconhecido: ' + canal);
}

module.exports = { salvarAnexo, baixarMidiaWhatsApp, enviarParaCanal, tipoDoArquivo, LIMITE_ANEXO };
