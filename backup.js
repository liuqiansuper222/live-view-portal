// Receives authenticated AVCC chunks or still frames. No autoplay or WebRTC required.
(()=>{
 'use strict';
 window.mobileReceiver=({send,paint})=>{
  let decoder,description,stopped=false,frames=0,latest=0,rendered=0,lastSent=0;
  let canDecode=typeof VideoDecoder==='function'&&typeof EncodedVideoChunk==='function';
  let needKey=true,lastRequest=-1000,active=false,origin,delay=Infinity,start=0,lastPaint=0;
  let image,url,busy=false;
  const acknowledge=(force=false)=>{
   const now=performance.now();
   if(!stopped&&latest&&(force||now-lastSent>=70)){
    lastSent=now;send({type:'feedback',n:latest,painted:frames});
   }
  };
  function display(pic,w,h,format){
   if(stopped)return;
   frames++;lastPaint=performance.now();paint(pic,w,h,format);
   if(frames===1)acknowledge(true);
  }
  function close(){try{decoder?.close()}catch{}decoder=null}
  function fallback(){
   if(!canDecode||stopped)return;
   canDecode=false;close();send({type:'fallback'});
  }
  function resync(){
   if(stopped||!canDecode)return;
   needKey=true;
   if(performance.now()-lastRequest>=700){send({type:'keyframe'});lastRequest=performance.now()}
  }
  function init(desc){
   close();
   if(desc.length<7||desc[0]!==1)return fallback();
   const codec='avc1.'+Array.from(desc.subarray(1,4),b=>b.toString(16).padStart(2,'0')).join('');
   const d=new VideoDecoder({
    output(f){
     try{
      if(stopped||d!==decoder)return;
      if((d.decodeQueueSize<2||performance.now()-lastPaint>115)&&f.timestamp>rendered){
       rendered=f.timestamp;display(f,f.displayWidth,f.displayHeight,'H264');
      }
     }finally{f.close()}
    },
    error(){if(d===decoder)fallback()}
   });
   decoder=d;description=desc.slice();
   d.configure({codec,description,optimizeForLatency:true});
  }
  function jpeg(bytes){
   if(busy)return;
   canDecode=false;close();busy=true;
   image=new Image();url=URL.createObjectURL(new Blob([bytes],{type:'image/jpeg'}));
   image.onload=image.onerror=e=>{
    if(!stopped&&e.type==='load')display(image,image.naturalWidth,image.naturalHeight,'JPEG');
    URL.revokeObjectURL(url);url=null;busy=false;
   };
   image.src=url;
  }
  function receive(msg){
   if(stopped||msg.length<12)return;
   const header=new DataView(msg.buffer,msg.byteOffset,msg.byteLength);
   latest=header.getUint32(1);
   const stamp=header.getUint32(5),size=header.getUint16(9);
   const now=performance.now();
   if(!active){active=true;start=now;origin=stamp}
   // Compare sender time deltas, avoiding dependence on the visitor's wall clock.
   const age=(stamp-origin)>>>0;
   delay=Math.min(delay+.12,now-age);
   acknowledge();
   if(msg[0]===4)return jpeg(msg.subarray(11));
   if(!canDecode)return;
   const key=msg[0]===2;
   if(!key&&(needKey||decoder?.decodeQueueSize>5))return resync();
   try{
    if(key){
     const desc=msg.subarray(11,11+size);
     if(!decoder||!description||description.length!==desc.length||desc.some((v,i)=>description[i]!==v))init(desc);
     if(!decoder)return;
     needKey=false;
    }
    if(!key&&now-age-delay>430&&decoder.decodeQueueSize>1)return resync();
    decoder.decode(new EncodedVideoChunk({type:key?'key':'delta',timestamp:age*1000+latest,data:msg.subarray(11+size)}));
   }catch{fallback()}
  }
  const watch=setInterval(()=>{
   if(stopped||!active||!canDecode||document.hidden)return;
   const gap=performance.now()-(lastPaint||start);
   if(gap>4800)fallback();else if(gap>1800)resync();
  },800);
  const wake=()=>{if(!document.hidden){start=performance.now();lastPaint=0;delay=Infinity;resync()}};
  document.addEventListener('visibilitychange',wake);
  return {
   avc:canDecode,receive,
   stop(){stopped=true;clearInterval(watch);document.removeEventListener('visibilitychange',wake);close();
    if(image){image.onload=image.onerror=null;image.removeAttribute('src')}if(url)URL.revokeObjectURL(url);
   }
  };
 };
})();;
async function openBackupStream(endpoint){
 'use strict';
 const match=/^#([a-f0-9]{32})\.([a-f0-9]{48})$/.exec(location.hash);
 if(!match)return;
 const [,host,secret]=match,$=q=>document.querySelector(q),btn=$('button'),main=$('main'),panel=$('iframe');
 const frame=document.createElement('canvas'),ctx=frame.getContext('2d',{alpha:false});
 frame.setAttribute('aria-label','实时画面');frame.width=864;frame.height=486;
 frame.style.cssText='position:fixed;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none';
 const video=$('video');video.hidden=true;video.after(frame);
 function tell(title,body,button=false){
  $('h1').textContent=title;$('p').textContent=body;main.hidden=false;
  btn.hidden=!button;btn.textContent='重新连接';btn.onclick=()=>location.reload();
 }
 if(!window.WebSocket||!window.crypto?.subtle||!window.TextEncoder)return tell('浏览器缺少安全连接功能','请在系统浏览器中打开完整的兼容邀请。',true);
 const enc=new TextEncoder(),dec=new TextDecoder(),bytes=s=>enc.encode(s);
 const key=await crypto.subtle.importKey('raw',bytes(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const sign=async text=>Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,bytes(text))),v=>v.toString(16).padStart(2,'0')).join('');
 const baseKey=await crypto.subtle.importKey('raw',bytes(secret),'HKDF',false,['deriveKey']);
 const derive=(salt,info)=>crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(salt),info:bytes(info)},baseKey,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 let active,leaving=false,retryTimer;
 function start(retry=0){
  if(leaving)return;
  tell(retry?'正在重新连接':window.mobileReceiver?'正在连接备用线路':'正在连接兼容入口','正在验证邀请，画面会自动显示。');
  let ws;
  try{ws=new WebSocket(endpoint||((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/live'))}
  catch{return tell('备用线路暂时未连通','请点重新连接，或切换网络后再试。',true)}
  ws.binaryType='arraybuffer';
  let ended=false,peer,challenge,rx,tx,first=false,ready=false,session,pending=false,lastState;
  const picture=new Image();
  let frames=0,lastPaint=Date.now(),url,authAt=0,sendQ=Promise.resolve(),receiveQ=Promise.resolve();
  const post=(type,detail)=>{if(ready)panel.contentWindow.postMessage({type,detail},'*')};
  const mobile=window.mobileReceiver?.({send,paint(pic,w,h,format){
   if(ended||!ready)return;
   if(frame.width!==w||frame.height!==h){frame.width=w;frame.height=h}
   ctx.drawImage(pic,0,0,w,h);frames++;lastPaint=Date.now();frame.dataset.frames=String(frames);
   frame.dataset.format=format;show();
  }});
  const motion=new Map();
  let moveTimer=0;
  function flushMotion(){
   clearTimeout(moveTimer);moveTimer=0;
   for(const m of motion.values())send(m);
   motion.clear();
  }
  function control(m){
   const msg={type:'ctl',action:m.action,x:m.x,y:m.y};
   if(!mobile||!['orbit','zoom','pan','hover','growthseek','seek','altitude','azimuth','power'].includes(m.action)){
    flushMotion();send(msg);return;
   }
   const old=motion.get(m.action);
   if(old&&['orbit','zoom','pan'].includes(m.action)){msg.x+=old.x;msg.y+=old.y}
   motion.set(m.action,msg);
   if(!moveTimer)moveTimer=setTimeout(flushMotion,22);
  }
  function send(m){
   if(ended||!tx||ws.readyState!==1)return;
   sendQ=sendQ.then(async()=>{
    if(ended||ws.readyState!==1)return;
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},tx,bytes(JSON.stringify(m)));
    const block=new Uint8Array(12+data.byteLength);block.set(iv);block.set(new Uint8Array(data),12);
    if(!ended&&ws.readyState===1)ws.send(block);
   }).catch(()=>fail());
  }
  function stop(){
   if(ended)return;
   ended=true;clearInterval(clock);clearInterval(beat);clearTimeout(moveTimer);mobile?.stop();ws.close();
   window.removeEventListener('message',onMessage);panel.hidden=true;panel.removeAttribute('srcdoc');
   picture.onload=picture.onerror=null;picture.removeAttribute('src');if(url)URL.revokeObjectURL(url);
   ctx.clearRect(0,0,frame.width,frame.height);delete frame.dataset.frames;
  }
  function fail(title='备用线路暂时未连通',body='请点重新连接，或切换 Wi-Fi 与移动网络后再试。',terminal=false){
   if(ended)return;
   stop();
   if(retry===0&&!terminal&&!leaving){
    tell('正在恢复画面','请保持页面打开。');retryTimer=setTimeout(()=>start(1),1300);
   }else tell(title,body,true);
  }
  active=stop;
  function show(){
   if(!frames||!ready||first||ended)return;
   first=true;main.hidden=true;panel.hidden=false;post('link','playing');post('welcome',{id:session});
   if(lastState)post('state',lastState);
  }
  function onMessage(e){
   if(ended||!pending||e.source!==panel.contentWindow)return;
   const m=e.data;
   if(m?.type==='ready'&&!ready){ready=true;authAt=lastPaint=Date.now();send({type:'media',avc:mobile?.avc});show()}
   if(m?.type==='box'&&Array.isArray(m.box)&&m.box.length===4&&m.box.every(Number.isFinite)){
    const [x,y,w,h]=m.box;Object.assign(frame.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'});
   }
   if(m?.type==='ctl'&&first)control(m);
   if(m?.type==='full'){
    if(document.fullscreenElement)document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(()=>{});
   }
  }
  window.addEventListener('message',onMessage);
  picture.onload=()=>{
   if(ended)return;
   if(frame.width!==picture.naturalWidth||frame.height!==picture.naturalHeight){frame.width=picture.naturalWidth;frame.height=picture.naturalHeight}
   ctx.drawImage(picture,0,0);URL.revokeObjectURL(url);url=null;
   frames++;lastPaint=Date.now();frame.dataset.frames=String(frames);
   send({type:'paint'});show();
  };
  picture.onerror=()=>fail();
  async function receive(data){
   if(ended)return;
   if(typeof data==='string'){
    const h=JSON.parse(data);
    if(h.type==='invalid')return fail('邀请未通过验证','请重新打开完整邀请。',true);
    if(h.type==='full')return fail('当前演示人数已满','请稍后再试。',true);
    if(peer||h.type!=='challenge'||!/^[a-f0-9]{32}$/.test(h.peer))return fail();
    peer=h.peer;
    const salt=host+'|'+peer+'|'+h.nonce;
    [rx,tx]=await Promise.all([derive(salt,'viewer-in'),derive(salt,'viewer-out')]);
    ws.send(JSON.stringify({proof:await sign('compat|'+salt),gzip:typeof DecompressionStream==='function'&&Blob.prototype.stream?1:0}));return;
   }
   if(!rx||data.byteLength<29)return fail();
   const msg=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(data,0,12)},rx,data.slice(12)));
   if(mobile&&msg[0]>=2&&msg[0]<=4&&ready)return mobile.receive(msg);
   if(msg[0]===1){
    if(!ready||ended)return;
    if(url){send({type:'paint'});return}
    url=URL.createObjectURL(new Blob([msg.subarray(1)],{type:'image/jpeg'}));picture.src=url;return;
   }
   let body=msg.subarray(1);
   if(msg[0]===5){
    if(!challenge||pending||body.length>256000)return fail();
    const reader=new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const parts=[];let total=0;
    while(true){
     const {value,done}=await reader.read();if(done)break;
     if((total+=value.byteLength)>1000000){reader.cancel();return fail()}
     parts.push(value);
    }
    body=await new Blob(parts).arrayBuffer();
   }
   const m=JSON.parse(dec.decode(body));
   if(m.type==='hello'&&!challenge){
    challenge=host+'|'+peer+'|'+m.nonce;
    send({type:'accept',proof:await sign('join|'+challenge)});
   }else if(m.type==='full')return fail('当前演示人数已满','请稍后再试。',true);
   else if(m.type==='invalid')return fail('邀请未通过验证','请向演示者获取完整邀请。',true);
   else if(m.type==='panel'&&challenge&&!pending){
    if(typeof m.html!=='string'||m.proof!==await sign('panel|'+challenge+'|'+m.html))return fail('面板验证失败','请重新打开完整邀请。',true);
    if(ended)return;
    pending=true;session=m.id;panel.hidden=false;panel.srcdoc=m.html;lastPaint=Date.now();
    tell(mobile?'正在接收实时画面':'正在接收兼容画面',mobile?'已通过邀请验证，正在适配设备和网络。':'已通过邀请验证。兼容模式会降低帧率以保持操作。');
   }else if(m.type==='state'&&pending){if(!m.planReply)lastState=m;post('state',m)}
  }
  ws.onmessage=e=>{receiveQ=receiveQ.then(()=>receive(e.data)).catch(()=>fail())};
  ws.onerror=ws.onclose=()=>fail();
  const beat=setInterval(()=>{if(pending)send({type:'alive'})},4500);
  let sample=0,t0=Date.now();
  const clock=setInterval(()=>{
   const now=Date.now();
   if(first&&now-authAt>15000)retry=0;
   if(!document.hidden&&now-lastPaint>(ready?16000:peer?30000:12000))return fail();
   if(first)post('quality',{w:frame.width,h:frame.height,fps:Math.round((frames-sample)*1000/Math.max(1,now-t0))});
   sample=frames;t0=now;
  },1500);
 }
 window.addEventListener('pagehide',()=>{leaving=true;clearTimeout(retryTimer);active?.()});
 window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
 start();
}
if(!document.currentScript?.hasAttribute('data-backup'))openBackupStream();
