const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeBarcode, parseCatalog, searchCatalog, createCatalog } = require('../src/lib/retail-universal-catalog');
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

test('Búsqueda por nombre, marca y presentación sin distinguir acentos', () => {
  const index = parseCatalog(JSON.stringify({...row, nombre: 'Café molido', marca:'Marca México', contenido:'355 ml'}));
  assert.equal(searchCatalog(index, 'cafe mexico 355')[0].barcode, row.codigo);
  assert.equal(searchCatalog(index, 'inexistente').length, 0);
  assert.equal(searchCatalog(index, 'a').length, 0);
});
test('Snapshot completo sin inventario privado', async () => {
  const rows = [];
  for(let i=0;i<1000;i++) {
    const body = '7508888' + String(i).padStart(5,'0');
    const sum = [...body].reverse().reduce((s,n,j)=>s+Number(n)*(j%2===0?3:1),0);
    rows.push({...row,codigo:body + ((10-sum%10)%10),price:99,stock:8,restaurantId:'privado'});
  }
  const catalog = createCatalog({localPath:'',fetcher:async()=>new Response(rows.map(x=>JSON.stringify(x)).join('\n'))});
  const snapshot = await catalog.snapshot();
  assert.equal(snapshot.count,1000);
  assert.equal(snapshot.products.length,1000);
  assert.equal(snapshot.products[0].restaurantId,undefined);
  assert.equal(snapshot.products[0].stock,undefined);
  assert.equal((await catalog.search('coca')).products.length,30);
});
