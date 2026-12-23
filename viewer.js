(async()=>{
 'use strict';
 const ticket=/^#([a-f0-9]{32})\.([a-f0-9]{48})$/.exec(location.hash);
 if(!ticket)return;
 const [,host,secret]=ticket,$=n=>document.querySelector(n),main=$('main'),video=$('video'),panel=$('iframe'),btn=$('button');
 const tell=(title,body,retry=false)=>{
  $('h1').textContent=title;$('p').textContent=body;main.hidden=false;btn.hidden=!retry;
 };
 btn.onclick=()=>location.reload();
 tell('正在连接演示主机','请保持页面打开，等待主机确认邀请。');
 if(!window.Peer||!crypto.subtle||!window.RTCPeerConnection)return tell('浏览器不支持实时连接','请复制完整链接，在新版 Chrome、Edge 或 Safari 中打开。',true);
 const enc=new TextEncoder();
 const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
 const sign=async data=>Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(data))),n=>n.toString(16).padStart(2,'0')).join('');
 const options={secure:true,debug:0};
 const peer=new Peer(crypto.randomUUID(),options);
 let pipe,call,ready=false,visible=false,lastState,pending=false,session,ended=false,challenge='',guard;
 let clock=performance.now(),frames=0,paint=clock,painted=0;
 setInterval(()=>{if(!ended&&pending&&pipe?.open)pipe.send({type:'alive'})},5000);
 function fail(title='连接已中断',detail='请确认演示主机在线，或切换 Wi-Fi 和手机流量后重试。'){
  if(ended)return;
  ended=true;clearTimeout(guard);panel.hidden=true;video.srcObject=null;peer.destroy();
  tell(title,detail,true);
 }
 function timeout(ms){clearTimeout(guard);guard=setTimeout(()=>fail('未能收到实时画面','请确认邀请仍有效。若主机在线，可切换网络或改用系统浏览器。'),ms)}
 function push(type,detail){if(ready)panel.contentWindow.postMessage({type,detail},'*')}
 function play(){
  if(visible||ended||!ready||!video.videoWidth||video.readyState<2)return;
  visible=true;clearTimeout(guard);main.hidden=true;panel.hidden=false;
  push('link','playing');push('welcome',{id:session});if(lastState)push('state',lastState);
  panel.focus();paint=performance.now();
 }
 window.addEventListener('message',e=>{
  if(e.source!==panel.contentWindow||ended||!pending)return;
  const m=e.data;
  if(m?.type==='ready'){ready=true;panel.hidden=false;play()}
  if(m?.type==='box'&&Array.isArray(m.box)&&m.box.length===4&&m.box.every(Number.isFinite)){
   const [x,y,w,h]=m.box;
   Object.assign(video.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'});
  }
  if(m?.type==='ctl'&&visible&&pipe?.open)pipe.send({type:'ctl',action:m.action,x:m.x,y:m.y});
  if(m?.type==='full'){
   if(document.fullscreenElement)document.exitFullscreen();
   else document.documentElement.requestFullscreen?.().catch(()=>{});
  }
 });
 timeout(30000);
 peer.on('open',()=>{
  if(pipe)return;
  pipe=peer.connect(host,{reliable:true,serialization:'binary'});
  pipe.on('close',()=>fail());pipe.on('error',()=>fail());
  pipe.on('data',async m=>{
   if(m?.type==='hello'&&!challenge&&typeof m.nonce==='string'){
    challenge=host+'|'+peer.id+'|'+m.nonce;
    pipe.send({type:'accept',proof:await sign('join|'+challenge)});
   }else if(m?.type==='panel'&&!pending&&challenge&&typeof m.html==='string'){
    if(m.proof!==await sign('panel|'+challenge+'|'+m.html))return fail('邀请验证失败','请向演示者重新获取完整链接。');
    pending=true;session=m.id;panel.srcdoc=m.html;
    tell('正在接收实时画面','已通过邀请验证，正在建立视频连接。');
    pipe.send({type:'media'});timeout(22000);
   }else if(m?.type==='full')fail('当前演示人数已满','请稍后再试。');
   else if(m?.type==='state'&&pending){lastState=m;push('state',m)}
  });
 });
 peer.on('connection',c=>c.close());
 peer.on('call',c=>{
  if(c.peer!==host||!pending||call)return c.close();
  call=c;c.on('close',()=>fail());c.on('error',()=>fail());
  c.on('stream',stream=>{
   video.srcObject=stream;
   video.play().catch(()=>{btn.onclick=()=>video.play().catch(()=>fail());btn.textContent='点击播放';tell('已收到视频','请点击下方按钮开始播放。',true)});
  });
  c.answer();
 });
 peer.on('error',e=>{
  if(!visible)fail(e.type==='peer-unavailable'?'演示主机未上线':'暂时无法建立实时连接','请确认演示仍在运行，或换一个网络重试。');
 });
 peer.on('disconnected',()=>{if(!visible&&!ended)fail()});
 video.onplaying=play;video.oncontextmenu=e=>e.preventDefault();
 document.addEventListener('visibilitychange',()=>{paint=performance.now();if(!document.hidden&&video.srcObject)video.play().catch(()=>{})});
 setInterval(()=>{
  if(ended||!visible||document.hidden)return;
  const now=performance.now(),n=video.getVideoPlaybackQuality?.().totalVideoFrames??video.webkitDecodedFrameCount;
  if(n==null||n>painted){paint=now;painted=n}
  if(now-paint>12500)return fail('视频暂停更新');
  push('quality',{fps:n==null?'—':Math.round((n-frames)*1000/(now-clock)),w:video.videoWidth,h:video.videoHeight});
  clock=now;frames=n||0;
 },1200);
 window.addEventListener('pagehide',()=>{ended=true;peer.destroy()});
 window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
})()
