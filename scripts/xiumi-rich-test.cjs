'use strict';
const assert=require('node:assert/strict');
const {compile,component}=require('./xiumi-rich.cjs');
const path=require('node:path');
const {chromium}=require(process.env.XIUMI_PW || require.resolve('playwright-core',{paths:[__dirname,path.resolve(__dirname,'../../../lib')]}));
async function test(){
  const b=await chromium.connectOverCDP('http://127.0.0.1:9334');
  const ctx=b.contexts()[0];
  const {native,matches}=require('./xiumi-rich.cjs');
  const img='<img src="//img.xiumi.us/example.jpg">',txt='<p>one</p>';
  for(const [kind,body] of Object.entries({overlay:img+txt+txt,double:img.repeat(2),triple:img.repeat(3),'image-text':img+txt,'text-image':txt+img,chapter:txt,divider:'',card:txt,'svg-fade':img.repeat(4)})){
    const input=`<section data-xiumi="${kind}">${body}</section>`;
    const c=native((await compile(ctx,input,true)).slots[0]);
    const d=structuredClone(c);
    assert.ok(matches(c,d));
    if(kind==='svg-fade')d.col1.items[1].col1.svgAnim[0].animationItems=[];
    else if(kind==='divider')delete d.line1;
    else d.col1.items=[];
    assert.ok(!matches(c,d));
  }
  await assert.rejects(compile(ctx,'<section data-xiumi="double"></section>',true),/Invalid native/);
  await assert.rejects(compile(ctx,`<section data-xiumi="overlay" data-x="99">${img+txt}</section>`,true),/offset/);
  const slot=(await compile(ctx,`<section data-xiumi="template" data-id="10">${txt+img}</section>`,true)).slots[0];
  const matrix=native({kind:'text-image',cells:[{text:'<p>old</p>'},{src:'//img.xiumi.us/old.jpg'}]});
  const matrices=new Map([[10,[matrix]]]);
  const {fill}=require('./xiumi-rich.cjs');
  const [copy]=fill(slot,matrices);
  assert.equal(copy.col1.items[0].txt1.text,txt);
  assert.equal(copy.col2.items[0].img1.src,'//img.xiumi.us/example.jpg');
  assert.equal(matrix.col1.items[0].txt1.text,'<p>old</p>');
  assert.throws(()=>fill({...slot,cells:slot.cells.concat(slot.cells)},matrices),/Too many/);
  await assert.rejects(compile(ctx,'<section data-xiumi="divider"></section>',false),/top-level/);
  const sample='<style>@keyframes move{from{transform:translateX(0px)}to{transform:translateX(80px)}}p{animation:move 2s linear infinite}</style><p>motion</p><svg><defs><linearGradient id="a"/></defs><rect fill="url(#a)"/></svg><img src="//img.xiumi.us/example.jpg" style="width:100%">';
  const r=await compile(ctx,sample,true);
  assert.equal(r.parts.length,3);assert.equal(r.converted,1);assert.match(r.parts[1],/url\(#a\)/);assert.equal(component(r.parts[2]).img1.type,'image');
  const p=await ctx.newPage();
  try{await p.setContent(r.parts[0]);const dx=await p.evaluate(()=>{const svg=document.querySelector('svg'),g=svg.querySelector('g');svg.pauseAnimations();svg.setCurrentTime(0);const x=g.getBoundingClientRect().x;svg.setCurrentTime(1);return g.getBoundingClientRect().x-x});assert.ok(Math.abs(dx-40)<1,'translation '+dx)}finally{await p.close()}
  await assert.rejects(compile(ctx,'<script>throw 1</script>',true),/Unsupported active/);
  await assert.rejects(compile(ctx,'<p style="animation:missing 1s infinite">bad</p>',true),/Missing/);
  assert.equal((await compile(ctx,'<p>a</p><p>b</p>',false)).parts.length,1);
  const combo=await compile(ctx,'<style>@keyframes spin{from{transform:rotate(0deg) scale(1)}to{transform:rotate(180deg) scale(2)}}p{animation:spin 2s linear infinite}</style><p>spin</p>',true);
  const page=await ctx.newPage();
  try {
    await page.setContent(combo.parts[0]);
    const matrix=await page.evaluate(()=>{
      const svg=document.querySelector('svg');svg.pauseAnimations();svg.setCurrentTime(1);
      const {a,b,c,d}=svg.querySelector('g').getCTM();return [a,b,c,d];
    });
    assert.ok(matrix.every((v,i)=>Math.abs(v-[0,1.5,-1.5,0][i])<0.01),String(matrix));
  } finally {await page.close()}
  assert.equal(component('<p><img src="https://example.org/a.jpg" style="width:100%"></p>').img1.type,'image');
  console.log('PASS: rotation + scale, translation, SVG gradient, native images, script refusal, missing keyframes, no-split');
}
test().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
