(async()=>{
 'use strict';
 const ticket=/^#([a-f0-9]{32})\.([a-f0-9]{48})$/.exec(location.hash);
 if(!ticket)return;
 const [,host,secret]=ticket,$=n=>document.querySelector(n),main=$('main'),video=$('video'),panel=$('iframe'),btn=$('button');
 const canvas=document.createElement('canvas');
 canvas.hidden=true;canvas.oncontextmenu=e=>e.preventDefault();
 canvas.style.cssText='position:fixed;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none';
 video.after(canvas);
 const tell=(title,body,action=null,label='重新连接')=>{
  $('h1').textContent=title;$('p').textContent=body;main.hidden=false;
  btn.hidden=!action;btn.textContent=label;btn.onclick=action;
 };
 const restart=()=>location.reload();
 tell('正在连接演示主机','连接和邀请验证将自动完成，无需主机手动同意。');
 if(!window.crypto?.subtle||!window.TextEncoder)return tell('浏览器不支持安全连接','请复制完整链接，在新版 Chrome、Edge 或 Safari 中打开。',restart);
 const enc=new TextEncoder();
 const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const sign=async data=>Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(data))),n=>n.toString(16).padStart(2,'0')).join('');
 const mobile=matchMedia('(pointer:coarse)').matches||navigator.userAgentData?.mobile===true||(/iPhone|iPad|Android/i.test(navigator.userAgent)&&navigator.maxTouchPoints>0);
 let current,retryTimer,leaving=false,switched=false,routeTask,playerTask;
 // Try independent encrypted routes. No part of the invitation is sent to the site.
 const readRoute=async name=>{
  const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),9000);
  try{
   const response=await fetch('./'+name+'?t='+Math.floor(Date.now()/15000),{cache:'no-store',credentials:'omit',signal:abort.signal,redirect:'error'});
   if(!response.ok)return;
   const data=await response.json();
   if(data.version!==1||typeof data.box!=='string'||data.box.length>300)return;
   const packet=Uint8Array.from(atob(data.box),s=>s.charCodeAt(0));
   const master=await crypto.subtle.importKey('raw',enc.encode(secret),'HKDF',false,['deriveKey']);
   const k=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:enc.encode(host),info:enc.encode('live-view-route-v1')},master,{name:'AES-GCM',length:256},false,['decrypt']);
   const addr=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.slice(0,12)},k,packet.slice(12)));
   if(/^wss:\/\/[a-z0-9-]+\.trycloudflare\.com\/live$/.test(addr))return addr;
  }catch{}finally{clearTimeout(timer)}
 };
 const getRoute=()=>new Promise(resolve=>{
  const names=['route.json','route-2.json'];
  let left=names.length;
  for(const name of names)readRoute(name).then(addr=>{
   left--;
   if(addr||left===0)resolve(addr);
  });
 });
 function loadBackup(){
  if(routeTask)return routeTask;
  return routeTask=getRoute().then(async addr=>{
   if(!addr)return;
   if(!playerTask)playerTask=new Promise(resolve=>{
    const tag=document.createElement('script'),timer=setTimeout(()=>{tag.remove();resolve(false)},11000);
    tag.dataset.backup='';tag.src='./backup.js?v=20261224-3';
    tag.onload=()=>{clearTimeout(timer);resolve(typeof window.openBackupStream==='function')};
    tag.onerror=()=>{clearTimeout(timer);resolve(false)};
    document.head.appendChild(tag);
   });
   if(await playerTask)return addr;
   playerTask=null;
  }).catch(()=>{});
 }
 function useBackup(addr){
  if(leaving||switched||!addr)return;
  switched=true;clearTimeout(retryTimer);current?.stop();
  canvas.remove();video.hidden=true;
  tell('正在切换备用线路','主线路未连通，正在使用同一邀请重新连接。');
  window.openBackupStream(addr).catch(()=>tell('备用线路暂时未连通','请点重新连接，或切换网络后再试。',restart));
 }
 async function backupOnly(){
  tell('正在检查备用线路','请保持页面打开。');
  const addr=await loadBackup();
  if(addr)return useBackup(addr);
  return tell('无法打开备用线路','请核对邀请是否完整，或切换网络后重新连接。',restart);
 }
 if(new URLSearchParams(location.search).get('backup')==='1'||!window.Peer||!window.RTCPeerConnection||!window.peerjs?.util?.defaultConfig?.iceServers)return backupOnly();
 const options={secure:true,debug:0,config:{bundlePolicy:'max-bundle',
  iceServers:[{urls:'stun:stun.cloudflare.com:3478'},...peerjs.util.defaultConfig.iceServers]}};
 function connect(attempt=0){
  if(leaving||switched)return;
  clearTimeout(retryTimer);
  let peer;
  try{peer=new Peer(crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join(''),options)}
  catch{return backupOnly()}
  let pipe,call,ready=false,visible=false,lastState,pending=false,session,ended=false,challenge='',guard;
  let shared=false,gotOffer=false,wantPreview=false,previewShown=false,videoShown=false,manual=false,tapped=false;
  let phase='signal',since=0,paint=0,lastPreview=0,videoCount=0,previewCount=0,callback,qualityAt=0,lastCount=0,stableAt=0;
  let lastVideoTime=0,backupTimer,choiceTimer;
  const send=data=>{if(!ended&&pipe?.open)pipe.send(data)};
  const push=(type,detail)=>{if(!ended&&ready)panel.contentWindow.postMessage({type,detail},'*')};
  function stop(){
   if(ended)return;
   ended=true;clearTimeout(guard);clearTimeout(backupTimer);clearTimeout(choiceTimer);clearInterval(beat);clearInterval(watch);
   window.removeEventListener('message',onMessage);
   document.removeEventListener('visibilitychange',wake);
   if(callback!==undefined)video.cancelVideoFrameCallback?.(callback);
   video.onplaying=video.onerror=video.onloadeddata=null;video.srcObject=null;
   panel.hidden=true;panel.removeAttribute('srcdoc');canvas.hidden=true;video.style.opacity='';
   peer.destroy();
  }
  async function fail(title,detail,permanent=false){
   if(ended)return;
   stop();
   if(!permanent&&!leaving&&!switched){
    tell('正在检查备用线路','请保持页面打开。');
    const addr=await loadBackup();
    if(leaving||switched)return;
    if(addr)return useBackup(addr);
    routeTask=null;
   }
   if(!permanent&&attempt<1&&!leaving){
    tell(title,'正在自动重连，请保持页面打开。');
    retryTimer=setTimeout(()=>connect(attempt+1),1300);
   }else tell(title,detail,restart);
  }
  function problem(){
   if(phase==='signal')return fail('连接服务暂时不可用','未连上连接服务。请确认手机能访问当前网站，再点重新连接。');
   if(phase==='network')return fail('当前网络未能连通主机','主线路未连通，备用线路也暂不可用。请重新打开完整邀请，或切换网络再试。');
   if(phase==='verify')return fail('邀请验证未完成','实时通道已建立，但未收到完整的验证结果。请重新打开原始邀请链接。');
   if(!ready)return fail('互动面板未加载','请在系统浏览器中重新打开完整链接。');
   fail('实时画面传输中断','邀请已通过验证，但画面没有更新。请重新连接或切换网络。');
  }
  function wait(next,ms){phase=next;clearTimeout(guard);guard=setTimeout(problem,ms)}
  function show(){
   if(ended||!ready||!pending||(!videoShown&&!previewShown))return;
   main.hidden=true;
   if(visible)return;
   visible=true;clearTimeout(guard);panel.hidden=false;stableAt=qualityAt=performance.now();
   push('link','playing');push('welcome',{id:session});if(lastState)push('state',lastState);
   panel.focus();
  }
  function preview(on){
   if(!shared||ended||wantPreview===on)return;
   wantPreview=on;send({type:'previewMode',on});
   if(on){
    lastPreview=performance.now();
    if(!visible&&!manual)tell('正在切换到省流画面','已通过邀请验证，正在使用现有连接接收画面。');
   }
  }
  async function draw(m){
   if(!shared||ended||!Number.isSafeInteger(m.n)||!m.bytes?.byteLength||m.bytes.byteLength>512000)return;
   if(!wantPreview){send({type:'previewMode',on:false});return}
   const url=URL.createObjectURL(new Blob([m.bytes],{type:'image/jpeg'}));
   try{
    const img=new Image();
    await new Promise((ok,bad)=>{img.onload=ok;img.onerror=bad;img.src=url});
    if(ended||!wantPreview)return;
    if(canvas.width!==img.width||canvas.height!==img.height){canvas.width=img.width;canvas.height=img.height}
    canvas.getContext('2d').drawImage(img,0,0);
    if(!previewShown){qualityAt=performance.now();lastCount=previewCount}
    lastPreview=performance.now();previewCount++;canvas.hidden=false;previewShown=true;videoShown=false;
    send({type:'paint',n:m.n});show();
   }catch{}finally{URL.revokeObjectURL(url)}
  }
  function painted(){
   if(ended||!pending||!video.videoWidth||video.readyState<2||video.paused)return;
   paint=performance.now();videoCount++;
   if(!videoShown){
    videoShown=true;previewShown=false;manual=false;canvas.hidden=true;
    preview(false);send({type:'paint',video:true});qualityAt=paint;lastCount=videoCount;
   }
   show();
  }
  function play(){
   if(ended||!video.srcObject)return;
   video.play().catch(e=>{
    if(ended||visible||e.name==='AbortError')return;
    if(e.name==='NotAllowedError'&&(!shared||!tapped)){
     manual=true;clearTimeout(guard);
     tell('轻触播放实时画面','浏览器需要一次触屏操作才能开始播放。',()=>{
      manual=false;tapped=true;wait('video',20000);
      tell('正在启动实时画面',shared?'已请求视频和备用画面，先连上的画面会自动显示。':'正在接收主机画面。');
      play();preview(true);
     },'点击播放');
     return;
    }
    preview(true);
   });
  }
  function attach(stream){
   if(ended||!pending||!stream||video.srcObject===stream)return;
   video.muted=true;video.playsInline=true;video.srcObject=stream;
   video.onplaying=painted;
   video.onerror=()=>shared?preview(true):problem();
   if(video.requestVideoFrameCallback){
    if(callback!==undefined)video.cancelVideoFrameCallback(callback);
    const tick=()=>{if(!ended){painted();callback=video.requestVideoFrameCallback(tick)}};
    callback=video.requestVideoFrameCallback(tick);
   }
   play();
  }
  function wake(){
   if(document.hidden||ended)return;
   const now=performance.now();
   if(pending)since=now;
   if(videoShown)paint=now;
   if(wantPreview)lastPreview=now;
   if(video.srcObject)play();
  }
  function onMessage(e){
   if(e.source!==panel.contentWindow||ended||!pending)return;
   const m=e.data;
   if(m?.type==='ready'){ready=true;panel.hidden=false;show()}
   if(m?.type==='box'&&Array.isArray(m.box)&&m.box.length===4&&m.box.every(Number.isFinite)){
    const [x,y,w,h]=m.box;
    for(const surface of [video,canvas])Object.assign(surface.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'});
   }
   if(m?.type==='ctl'&&visible)send({type:'ctl',action:m.action,x:m.x,y:m.y});
   if(m?.type==='full'){
    if(document.fullscreenElement)document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(()=>{});
   }
  }
  window.addEventListener('message',onMessage);
  document.addEventListener('visibilitychange',wake);
  const beat=setInterval(()=>{if(pending)send({type:'alive'})},5000);
  const watch=setInterval(()=>{
   if(ended||!pending||document.hidden)return;
   const now=performance.now();
   if(stableAt&&now-stableAt>12000)attempt=0;
   if(video.srcObject){
    if(video.paused&&!manual)play();
    if(!video.requestVideoFrameCallback){
     const n=video.getVideoPlaybackQuality?.().totalVideoFrames||video.webkitDecodedFrameCount||video.currentTime;
     if(n>lastVideoTime){lastVideoTime=n;painted()}
    }
   }
   if(shared&&!wantPreview&&now-(paint||since)>4200)preview(true);
   if(wantPreview&&now-lastPreview>12500&&(!manual||visible))return problem();
   if(visible&&!shared&&now-paint>12500)return problem();
   if(!visible||now-qualityAt<1100)return;
   const n=previewShown?previewCount:videoCount;
   const fps=Math.round((n-lastCount)*1000/(now-qualityAt));
   push('quality',{fps,w:previewShown?canvas.width:video.videoWidth,h:previewShown?canvas.height:video.videoHeight});
   qualityAt=now;lastCount=n;
  },500);
  current={stop};
  tell(attempt?'正在重新连接':'正在连接演示主机','连接和邀请验证将自动完成，无需主机手动同意。');
  wait('signal',mobile?8500:12500);
  const waiting=()=>!ended&&!leaving&&!switched&&(phase==='signal'||phase==='network')&&!pipe?.open;
  function offerBackup(){
   clearTimeout(choiceTimer);
   choiceTimer=setTimeout(async()=>{
    if(!waiting())return;
    const addr=await loadBackup();
    if(!waiting()||!addr)return;
    tell(phase==='signal'?'正在连接演示主机':'正在建立实时通道','若仍未连通，将自动切换。也可以点下方按钮立即切换。',()=>{if(waiting())useBackup(addr)},'切换备用线路');
   },mobile?2200:3400);
  }
  offerBackup();
  peer.on('open',()=>{
   if(pipe||ended)return;
   tell('正在建立实时通道','正在尝试直连和中继，请保持页面打开。');
   wait('network',attempt?30000:22000);
   offerBackup();
   backupTimer=setTimeout(async()=>{
    if(!waiting())return;
    const addr=await loadBackup();
    if(waiting()&&addr)useBackup(addr);
   },mobile?8200:17000);
   try{pipe=peer.connect(host,{reliable:true,serialization:'binary'})}catch{return problem()}
   if(!pipe)return problem();
   pipe.on('close',problem);pipe.on('error',problem);
   pipe.on('open',()=>{
    if(ended)return;
    clearTimeout(backupTimer);clearTimeout(choiceTimer);
    wait('verify',mobile?16500:28000);tell('正在自动验证邀请','已连接主机，正在获取互动面板。');
   });
   pipe.on('data',async m=>{
    if(ended)return;
    if(m?.type==='hello'&&!challenge&&typeof m.nonce==='string'){
     challenge=host+'|'+peer.id+'|'+m.nonce;
     send({type:'accept',proof:await sign('join|'+challenge),gzip:typeof DecompressionStream==='function'&&Blob.prototype.stream?1:0});
    }else if(m?.type==='panel'&&!pending&&challenge){
     let html=m.html;
     if((m.compressed instanceof ArrayBuffer||ArrayBuffer.isView(m.compressed))&&m.compressed.byteLength<256000){
      try{
       const reader=new Blob([m.compressed]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
       const chunks=[];let total=0;
       while(true){
        const {value,done}=await reader.read();if(done)break;
        if((total+=value.byteLength)>1000000){reader.cancel();return problem()}
        chunks.push(value);
       }
       html=new TextDecoder('utf-8',{ignoreBOM:true}).decode(await new Blob(chunks).arrayBuffer());
      }catch{return problem()}
     }
     if(typeof html!=='string'||m.proof!==await sign('panel|'+challenge+'|'+html))return fail('邀请验证失败','请向演示者重新获取完整链接。',true);
     if(ended)return;
     pending=true;session=m.id;panel.srcdoc=html;shared=m.sharedVideo===1;
     tell('正在接收实时画面','邀请已自动验证，正在加载画面。');
     if(shared)pipe.peerConnection.addEventListener('track',e=>{if(e.track.kind==='video')attach(new MediaStream([e.track]))});
     since=performance.now();wait('video',20000);
     send({type:'media',sharedVideo:shared?1:0,mobile});
    }else if(m?.type==='videoOffer'&&shared&&!gotOffer&&typeof m.sdp==='string'&&m.sdp.length<65536){
     gotOffer=true;
     try{
      const pc=pipe.peerConnection;
      await pc.setRemoteDescription({type:'offer',sdp:m.sdp});
      await pc.setLocalDescription(await pc.createAnswer());
      send({type:'videoAnswer',sdp:pc.localDescription.sdp});
     }catch{preview(true)}
    }else if(m?.type==='preview'&&pending)draw(m);
    else if(m?.type==='invalid')fail('邀请未通过验证','请使用演示者发来的完整邀请链接。',true);
    else if(m?.type==='full')fail('当前演示人数已满','请稍后再试。',true);
    else if(m?.type==='state'&&pending){lastState=m;push('state',m)}
   });
  });
  peer.on('connection',c=>c.close());
  peer.on('call',c=>{
   if(ended||shared||c.peer!==host||!pending||call)return c.close();
   call=c;c.on('close',problem);c.on('error',problem);c.on('stream',attach);c.answer();
  });
  peer.on('error',e=>{
   if(ended||pending)return;
   if(e.type==='peer-unavailable')return fail('演示主机暂未上线','请确认主机程序正在运行，且使用的是当前邀请。');
   if(!pipe||['network','server-error','socket-error','socket-closed','browser-incompatible'].includes(e.type))problem();
  });
  peer.on('disconnected',()=>{if(!pending&&!ended)problem()});
 }
 video.oncontextmenu=e=>e.preventDefault();
 window.addEventListener('pagehide',()=>{leaving=true;clearTimeout(retryTimer);current?.stop()});
 window.addEventListener('pageshow',e=>{if(e.persisted)restart()});
 connect();
})()
