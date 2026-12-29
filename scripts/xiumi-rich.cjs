'use strict';

async function compile(ctx, source, split) {
  const p = await ctx.newPage();
  try {
    await p.setViewportSize({ width: 375, height: 900 });
    await p.route('**/*', r => r.abort());
    await p.setContent(`<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none';form-action 'none'"><body style="margin:0">`);
    return await p.evaluate(({source, split}) => {
      const doc = new DOMParser().parseFromString(source, 'text/html');
      if (doc.querySelector('script,iframe,object,embed,base,link,meta[http-equiv],form,canvas,video,audio,template') || /@import/i.test(source)) throw Error('Unsupported active content or external stylesheet');
      for (const e of doc.querySelectorAll('*')) for (const a of e.attributes) {
        if (/^(on|ng-|data-ng-|srcdoc|srcset)/i.test(a.name) || /^(javascript|vbscript):/i.test(a.value.replace(/\s/g,'')) || /^(href|src|style|on.*)$/i.test(e.getAttribute('attributeName') || '')) throw Error('Unsupported attribute: '+a.name);
      }
      document.head.append(...doc.head.querySelectorAll('style'));
      document.body.replaceChildren(...doc.body.childNodes);
      for (const a of doc.body.attributes) document.body.setAttribute(a.name,a.value);
      const rules = [];
      function collect(list) {
        for (const r of list) {
          if (r instanceof CSSStyleRule) rules.push(r);
          else if (r instanceof CSSMediaRule && matchMedia(r.conditionText).matches) collect(r.cssRules);
        }
      }
      for (const s of document.styleSheets) collect(s.cssRules);
      const root = document.body, all = [root,...root.querySelectorAll('*:not(style)')];
      const animations = document.getAnimations().filter(a=>a instanceof CSSAnimation);
      const plans = [], styled = [];
      for (const e of all) {
        const cs = getComputedStyle(e);
        const props = new Set();
        for (const r of rules) if (e.matches(r.selectorText)) for (const k of r.style) if (!k.startsWith('animation')) props.add(k);
        if (cs.animationName !== 'none' && !animations.some(a=>a.effect.target===e)) throw Error('Missing or inactive keyframes: '+cs.animationName);
        styled.push([e,[...props].map(k=>[k,cs.getPropertyValue(k)])]);
      }
      for (const a of animations) {
        const fx=a.effect, e=fx.target, t=fx.getTiming(), keys=fx.getKeyframes();
        const attrs=[...new Set(keys.flatMap(k=>Object.keys(k)))].filter(k=>!['offset','computedOffset','easing','composite'].includes(k));
        const alternate=t.direction.startsWith('alternate');
        if (!attrs.length || attrs.some(k=>!['opacity','transform'].includes(k)) || e===root || fx.pseudoElement || !t.duration || t.delay<0 || a.playState==='paused' || (alternate && t.iterations!==Infinity) || animations.filter(b=>b.effect.target===e).length!==1) throw Error('Unsupported motion: '+a.animationName+' '+attrs);
        const box=[e.offsetWidth,e.offsetHeight];
        const values={};
        a.pause();
        const duration=t.duration*(alternate?2:1);
        const steps=Math.min(120,Math.max(30,Math.ceil(duration/32)));
        for(let i=0;i<=steps;i++) {
          a.currentTime=t.delay+Math.min(duration-0.001,duration*i/steps);
          const cs=getComputedStyle(e);
          for(const k of attrs) {
            let v=cs[k];
            if(k==='transform') {
              const m=new DOMMatrix(v==='none'?undefined:v);
              if(!m.is2D) throw Error('3D motion unsupported');
              const [x,y]=cs.transformOrigin.split(' ').map(parseFloat);
              const z=new DOMMatrix().translate(x,y).multiply(m).translate(-x,-y);
              v='matrix('+[z.a,z.b,z.c,z.d,z.e,z.f].map(n=>+n.toFixed(4)).join(' ')+')';
            }
            (values[k] ||= []).push(v);
          }
        }
        plans.push({e,box,values,t,duration,alternate});
      }
      root.querySelectorAll('style').forEach(e=>e.remove());
      document.head.querySelectorAll('style').forEach(e=>e.remove());
      for(const [e,props] of styled) {
        for(const [k,v] of props) if(v) e.style.setProperty(k,v);
        for(const k of [...e.style]) if(k.startsWith('animation')) e.style.removeProperty(k);
      }
      const svgEl = tag=>document.createElementNS('http://www.w3.org/2000/svg',tag);
      for(const {e,box:[w,h],values,t,duration,alternate} of plans.reverse()) {
        let target=e;
        if(!(e instanceof SVGElement)) {
          if(!w||!h||e.matches('img')||e.querySelector('img')||getComputedStyle(e).display!=='block') throw Error('Animated HTML needs a measurable block without images');
          const svg=svgEl('svg'), fo=svgEl('foreignObject'); target=svgEl('g');
          svg.setAttribute('viewBox',`0 0 ${w} ${h}`); svg.style.cssText=`display:block;width:${w}px;max-width:100%;overflow:visible;margin:${getComputedStyle(e).margin}`;
          fo.setAttribute('width',w);fo.setAttribute('height',h);fo.style.overflow='visible';
          e.replaceWith(svg);svg.append(target);target.append(fo);fo.append(e);e.style.margin='0';e.setAttribute('xmlns','http://www.w3.org/1999/xhtml');
        }
        for(const [k,vs] of Object.entries(values)) {
          const transform=k==='transform';
          const anim=svgEl(transform?'animateTransform':'animate');
          const attrs={attributeName:k,values:vs.join(';'),dur:duration+'ms',begin:t.delay+'ms',repeatCount:alternate||t.iterations===Infinity?'indefinite':String(t.iterations),fill:['both','forwards'].includes(t.fill)?'freeze':'remove'};
          target.append(anim);
          if(transform) {
            const matrices=vs.map(v=>v.slice(7,-1).split(' ').map(Number));
            attrs.type='translate';attrs.values=matrices.map(m=>m.slice(4).join(' ')).join(';');
            let angle=0;
            const rotations=[], scales=[];
            for(const [a,b,c,d] of matrices) {
              const sx=Math.hypot(a,b), sy=Math.hypot(c,d);
              if(Math.abs(a*c+b*d)>0.0002*(1+sx+sy)) throw Error('Skew transform unsupported');
              if(sx) {
                let deg=Math.atan2(b,a)*180/Math.PI;
                deg+=360*Math.round((angle-deg)/360);
                angle=deg;
              }
              rotations.push(+angle.toFixed(4));
              scales.push([+sx.toFixed(4),+(a*d-b*c<0?-sy:sy).toFixed(4)].join(' '));
            }
            for(const [type,seq,identity] of [['rotate',rotations,0],['scale',scales,'1 1']]) {
              if(seq.every(v=>v===identity)) continue;
              const extra=svgEl('animateTransform');
              for(const [key,value] of Object.entries({...attrs,type,values:seq.join(';'),additive:'sum'})) extra.setAttribute(key,value);
              target.append(extra);
            }
          }
          if(t.delay && ['both','backwards'].includes(t.fill)) target.setAttribute(k,vs[0]);
          for(const [key,value] of Object.entries(attrs))anim.setAttribute(key,value);
        }
      }
      let container=root;
      while(container.children.length===1 && !container.firstElementChild.hasAttribute('data-xiumi') && container.firstElementChild.matches('div:not([style]),section:not([style]),main:not([style]),article:not([style])') && ![...container.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()))container=container.firstElementChild;
      const nodes=[...container.childNodes].filter(n=>n.nodeType===1||n.nodeType===3&&n.textContent.trim());
      const parts=[];
      for(const n of nodes) {
        if(n.nodeType===3){const p=document.createElement('p');p.textContent=n.textContent;parts.push(p.outerHTML)}
        else parts.push(n.outerHTML);
      }
      if(!parts.length)throw Error('Empty article');
      const bodyStyle=root.style.cssText.replace(/^margin: 0px; ?/,'');
      if(bodyStyle){const wrap=document.createElement('section');wrap.style.cssText=bodyStyle;wrap.innerHTML=parts.join('');parts.splice(0,parts.length,wrap.outerHTML)}
      const marked = root.querySelectorAll('[data-xiumi]');
      if (marked.length && (!split || bodyStyle || nodes.filter(n=>n.hasAttribute?.('data-xiumi')).length!==marked.length)) throw Error('Native markers need separate top-level blocks');
      const slots = nodes.map(n=>{
        if(!n.hasAttribute?.('data-xiumi')) return null;
        const kind=n.dataset.xiumi;
        const cells=[...n.childNodes].filter(e=>e.nodeType===1 || e.nodeType===3 && e.textContent.trim());
        const shape=cells.map(e=>e.tagName==='IMG'?'i':e.tagName==='P' && !e.querySelector('img,svg')?'t':'?').join('');
        const forms=new Map(Object.entries({double:'ii',triple:'iii','image-text':'it','text-image':'ti',card:'t',chapter:'t',divider:'','svg-fade':'iiii'}));
        if(kind==='template'){
          if(!/^[1-9]\d{0,8}$/.test(n.dataset.id)||!/^t*i*$/.test(shape))throw Error('Invalid template id or slots');
          return {kind,id:Number(n.dataset.id),cells:cells.map(e=>e.tagName==='IMG'?{src:e.getAttribute('src')}:{text:e.outerHTML})};
        }
        if(kind==='overlay'){
          if(!/^it+$/.test(shape))throw Error('Invalid native slots: overlay');
          const offsets=['x','y'].map(k=>n.dataset[k]??'12');
          if(offsets.some(s=>!/^\d{1,2}(?:\.\d+)?$/.test(s)||Number(s)>80))throw Error('Invalid overlay offset');
          return {kind,x:+offsets[0],y:+offsets[1],cells:[{src:cells[0].getAttribute('src')},...cells.slice(1).map(e=>({text:e.outerHTML}))]};
        }
        if(forms.get(kind)!==shape) throw Error('Invalid native slots: '+kind+' '+shape);
        const {backgroundColor,borderRadius,padding}=n.style;
        return {kind,backgroundColor,borderRadius,padding,cells:cells.map(e=>e.tagName==='IMG'?{src:e.getAttribute('src')}:{text:e.outerHTML})};
      });
      return {slots,parts:split?parts:[parts.join('')],converted:plans.length,animations:root.querySelectorAll('animate,animateTransform,animateMotion').length};
    },{source,split});
  } finally {await p.close();}
}

function component(html) {
  const image=html.trim().replace(/^<(p|div|section)>\s*(<img\s+[^<>]*>)\s*<\/\1>$/i,'$2');
  const match=image.match(/^<img\s+([^<>]*)>$/i);
  if(!match)return html;
  const src=match[1].match(/(?:^|\s)src="((?:https?:)?\/\/[^"<>]+)"/i);
  const extra=match[1].replace(/\b(?:src|class|alt|style)="[^"]*"/gi,'').trim();
  const style=(match[1].match(/\bstyle="([^"]*)"/)||[])[1]||'';
  if(!src||extra||style.replace(/(?:width:\s*100%|display:\s*block|height:\s*auto|max-width:\s*100%)\s*;?/gi,'').trim())return html;
  return {_comp:{tplId:'paper-cp:image/img-autowidth',constraint:{opMenu:{'crop-image-merged':true},pose:{resize:'h'}},style:{textAlign:'center',marginTop:'0px',marginBottom:'0px',lineHeight:'0'},pose:{position:'static',width:null,height:null}},img1:{type:'image',src:src[1].replace(/&amp;/g,'&'),style:{width:'100%'}}};
}
// Modelled on editor level-1 matrices 601/604, 367, 4854, 88943 and 66357.
function native(slot, plan=[]) {
  const {kind,cells}=slot;
  const meta=(id,style={},opMenu={})=>({tplId:'paper-cp:'+id,style,pose:{position:'static'},constraint:{pose:{resize:'h'},opMenu}});
  const group=(items,style={})=>({type:'group',constraint:{childLayout:'static'},items,style});
  const row=items=>{
    const r={_comp:meta('layout/row1-r1c'+items.length,{display:'flex',flexDirection:'row',flexWrap:'nowrap',textAlign:'left',justifyContent:'flex-start',marginTop:'10px',marginBottom:'10px'},{'group-cell-merged':true})};
    r._comp.constraint.layout=true;
    items.forEach((it,i)=>r['col'+(i+1)]=group([it],{width:(100/items.length).toFixed(2)+'%',verticalAlign:'top',alignSelf:'flex-start',flex:'0 0 auto'}));
    return r;
  };
  const items=cells.map(({text,src})=>{
    if(text) return {_comp:meta('header/1-txt-normal',{}, {'text-merged':false}),txt1:{type:'text',text,style:{textAlign:'left'}}};
    const url=plan.find(p=>p.ref===src)?.url||src;
    if(!/^(https?:)?\/\/[^"<>\s]+$/.test(url)) throw Error('Native image requires mapped URL');
    return component(`<img src="${url.replace(/&/g,'&amp;')}">`);
  });
  const margin={marginTop:'10px',marginBottom:'10px'};
  if(kind==='overlay'){
    const src=items.shift().img1.src;
    if(/[()'\\]/.test(src))throw Error('Encode special characters in overlay URL');
    const panel=row([items[0]]);
    panel.col1.items=items;
    Object.assign(panel._comp.style,{marginLeft:slot.x+'%',marginTop:slot.y+'%',marginRight:'6%',marginBottom:'28%'});
    Object.assign(panel.col1.style,{backgroundColor:'rgba(255, 255, 255, 0.85)',padding:'12px',borderRadius:'8px',boxSizing:'border-box'});
    const r=row([panel]);
    Object.assign(r.col1.style,{backgroundImage:`url(${src})`,backgroundSize:'cover',backgroundPosition:'50% 50%',backgroundRepeat:'no-repeat',backgroundAttachment:'scroll'});
    return r;
  }
  if(kind==='card')return {_comp:{...meta('card/001-cd1-base',margin,{'group-cell-merged':true}),aux:{bdc1:{type:'color',value:'transparent'}}},col1:group(items,{backgroundColor:slot.backgroundColor||'rgb(235, 245, 255)',borderRadius:slot.borderRadius||'14px',padding:slot.padding||'16px',borderWidth:'0px',borderStyle:'solid'})};
  if(kind==='divider')return {_comp:{...meta('other/000-base-line',margin),aux:{bgc1:{type:'color',supportGradient:'true',value:'linear-gradient(90deg, transparent, #4289ef, transparent)'}}},line1:{type:'shape',style:{height:'2px'}}};
  if(kind==='chapter'){
    const r=row(items);
    Object.assign(r.col1.style,{borderLeftWidth:'4px',borderLeftColor:'#4289ef',borderLeftStyle:'solid',padding:'0px 0px 0px 8px'});
    Object.assign(items[0].txt1.style,{fontSize:'125%',fontWeight:'bold',color:'#18519e'});
    return r;
  }
  if(kind!=='svg-fade')return row(items);
  const cover=items.shift().img1.src;
  const content=row([items[0]]);
  content.col1.items=items;
  delete content._comp.style.marginTop;delete content._comp.style.marginBottom;
  Object.assign(content._comp.pose,{height:'0',overflow:'visible'});
  const overlay={_comp:meta('layout/overlap'),col1:group([],{width:'100.00%',verticalAlign:'top'})};
  Object.assign(overlay._comp.pose,{height:'',overflow:'visible'});
  overlay.col1.constraint.orientation='z-axis';
  overlay.col1.type='svg-layout';
  overlay.col1.svgAnim=[{usageMode:'plug in',begin:'click',order:'sequence',touchThrough:false,animationItems:['Fade','Expand'].map((type,i)=>({type,dur:i?4:0.5,delay:0,repeat:false,contractTo:0})),color:'rgb(254, 254, 254)',img:{pos:{left:50,top:50},preserveAspectRatio:'xMidYMid slice'},image:cover,text:{content:'',color:'#000000',bold:0,size:18,pos:{left:50,top:50}},heightWidthRatio:{width:900,height:900,auto:true}}];
  const col1=group([content,overlay],{width:'100%',overflow:'hidden',verticalAlign:'top',alignSelf:'flex-start'});
  Object.assign(col1.constraint,{_c:'tn-group-flow-canvas-for-svg-animation',supportSVGLayout:true,flowCanvas:true,flowCanvasAspectRatio:{x:900,y:900},frozen:true});
  return {_comp:meta('layout/flow-canvas',margin),col1};
}

function matches(a,b){
  if(!b || a._comp.tplId!==b._comp?.tplId)return false;
  const url=s=>s?.replace(/^https?:/,'');
  if(a.img1)return url(a.img1.src)===url(b.img1?.src);
  if(a.txt1)return a.txt1.text.replace(/<[^>]*>|\s/g,'')===b.txt1?.text?.replace(/<[^>]*>|\s/g,'');
  if(a.line1)return b.line1?.type==='shape' && b.line1.style.height===a.line1.style.height;
  return Object.keys(a).filter(k=>/^col\d+$/.test(k)).every(k=>{
    const x=a[k],y=b[k];
    if(x.type!==y?.type || x.items.length!==y.items?.length)return false;
    const bg=s=>s?.replace(/https?:|["'\s]/g,'');
    if(bg(x.style?.backgroundImage)!==bg(y.style?.backgroundImage))return false;
    for(const key of ['padding','borderRadius','backgroundColor','borderLeftWidth'])if(x.style[key] && x.style[key]!==y.style?.[key])return false;
    if(x.svgAnim){const u=x.svgAnim[0],v=y.svgAnim?.[0];if(url(u.image)!==url(v?.image)||u.begin!==v.begin||u.animationItems.some((t,i)=>t.type!==v.animationItems?.[i]?.type || t.dur!==v.animationItems[i].dur))return false;}
    return x.items.every((it,i)=>matches(it,y.items[i]));
  });
}
async function templates(ctx,slots){
  const ids=[...new Set(slots.filter(s=>s?.kind==='template').map(s=>s.id))];
  const result=new Map();
  if(!ids.length)return result;
  for(const page of ctx.pages()){
    if(!/^https:\/\/xiumi\.us\/studio\/v5#\/paper\//.test(page.url()))continue;
    const rows=await page.evaluate(ids=>{
      const out=[];
      for(const el of document.querySelectorAll('[ng-repeat*="tpl in tnDataList"]')){
        const t=window.angular?.element(el).scope()?.tpl;
        if(ids.includes(t?.template_id)&&t.level===1&&t.accessibility_text==='Public'&&t.matrix?.length){
          out.push([t.template_id,JSON.parse(JSON.stringify(t.matrix,(k,v)=>k.includes('$')?undefined:v))]);
        }
      }
      return out;
    },ids);
    for(const [id,matrix] of rows)result.set(id,matrix);
  }
  for(const id of ids)if(!result.has(id))throw Error('Open the editor sidebar and load Public level 1 template '+id);
  return result;
}
function fill(slot,matrices,plan=[]){
  const tree=structuredClone(matrices.get(slot.id));
  const texts=[],images=[];
  function visit(item){
    if(!/^paper-cp:(layout\/(row1-r1c[123]|wrapper-flex|fixed)|header\/1-txt-normal|image\/img-autowidth|other\/101-round|2018-2-28\/23)$/.test(item._comp?.tplId))throw Error('Unsupported template component '+item._comp?.tplId);
    if(item.txt1)texts.push(item.txt1);
    if(item.img1)images.push(item.img1);
    for(const [k,c] of Object.entries(item))if(/^col\d+$/.test(k))c.items.forEach(visit);
  }
  tree.forEach(visit);
  for(const c of slot.cells){
    if(c.text){if(!texts.length)throw Error('Too many template paragraphs');texts.shift().text=c.text;}
    else {if(!images.length)throw Error('Too many template images');images.shift().src=native({kind:'double',cells:[c,c]},plan).col1.items[0].img1.src;}
  }
  return tree;
}
module.exports={compile,component,native,matches,templates,fill};
