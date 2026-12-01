const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeBarcode, parseCatalog, createCatalog } = require('../src/lib/retail-universal-catalog');
const row = { codigo: '7501055300075', nombre: 'Coca-Cola', marca: 'Coca-Cola', contenido: '355 ml', categoria: 'Bebidas', fuente: 'off' };
test('EAN/UPC: conserva ceros y verifica dígito de control', () => {
  assert.equal(normalizeBarcode('7501055300075'), '7501055300075');
  assert.equal(normalizeBarcode('036000291452'), '0036000291452');
  assert.equal(normalizeBarcode('96385074'), '96385074');
  assert.equal(normalizeBarcode('7501055300076'), null);
  assert.equal(normalizeBarcode('abc'), null);
});
test('Deduplica, descarta códigos inválidos y no importa precios/stock', () => {
  const data = [row, row, {...row, codigo:'7501055300076'}, {...row, codigo:'96385074', nombre:'123456'}].map(x => JSON.stringify(x)).join('\n');
  const index = parseCatalog(data);
  assert.equal(index.size, 1);
  assert.equal(index.get(row.codigo).content, '355 ml');
  assert.equal(index.get(row.codigo).price, undefined);
  assert.equal(index.get(row.codigo).stock, undefined);
});
test('Falla de la fuente no equivale a producto inexistente', async () => {
  const catalog = createCatalog({ localPath: '', fetcher: async () => { throw Error('offline'); } });
  assert.equal((await catalog.lookup(row.codigo)).status, 'unavailable');
});
test('Dos consultas concurrentes comparten descarga y usan última copia ante falla', async () => {
  let time = 1000, calls = 0;
  const rows = [row];
  for (let i = 0; i < 1001; i++) {
    const body = '7509999' + String(i).padStart(5,'0');
    const sum = [...body].reverse().reduce((s,n,j)=>s+Number(n)*(j%2===0?3:1),0);
    rows.push({...row,codigo:body + ((10-sum%10)%10)});
  }
  const data = rows.map(x=>JSON.stringify(x)).join('\n');
  const catalog = createCatalog({localPath:'',now:()=>time,fetcher:async()=>{calls++;if(calls>1)throw Error('offline');return new Response(data);}});
  const [a,b] = await Promise.all([catalog.lookup(row.codigo),catalog.lookup(row.codigo)]);
  assert.equal(a.status,'found'); assert.equal(b.status,'found'); assert.equal(calls,1);
  time += 86400001;
  const stale = await catalog.lookup(row.codigo);
  assert.equal(stale.status,'found'); assert.equal(stale.stale,true); assert.equal(calls,2);
});
