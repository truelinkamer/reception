/* True Link sound engine, shared by the customer page and the reception dashboard.
   A sound slot can be: a spoken VOICE announcement (the device's built-in text-to-speech),
   a built-in TONE, the company's own uploaded sound FILE, or OFF. */
window.TLSound=(function(){
  const SLOTS=["incoming","sent","customer"];
  const vd=(text,textAr,ding)=>({text,textAr,lang:"en",rate:1,pitch:1,ding});
  const DEFAULTS={
    incoming:{mode:"voice",preset:"ding",volume:1,voice:vd("Token requested","تم طلب رقم دور",true)},
    sent:{mode:"off",preset:"pop",volume:.8,voice:vd("Token sent","تم إرسال رقم الدور",false)},
    customer:{mode:"voice",preset:"chime",volume:1,voice:vd("Token arrived","وصل رقم الدور",true)}
  };

  /* ---------- built-in tones (synthesised, no files needed) ---------- */
  function tone(c,out,type,freq,t,len,peak,hold){
    const o=c.createOscillator(),g=c.createGain();o.type=type;o.frequency.value=freq;o.connect(g);g.connect(out);
    g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(peak,t+.02);
    g.gain.setValueAtTime(peak,t+len*hold);g.gain.exponentialRampToValueAtTime(.0001,t+len);
    o.start(t);o.stop(t+len+.03);
  }
  const PRESETS={
    alert:{label:"Urgent alert (loud, 4 beeps)",dur:1.2,play:(c,t,o)=>[[880,0],[1320,.3],[880,.6],[1320,.9]].forEach(([f,d])=>tone(c,o,"square",f,t+d,.26,1,.75))},
    chime:{label:"Rising chime (3 notes)",dur:1,play:(c,t,o)=>[[880,0],[1175,.22],[1568,.44]].forEach(([f,d])=>tone(c,o,"sine",f,t+d,.5,.6,.05))},
    bell:{label:"Ding-dong",dur:1.4,play:(c,t,o)=>{tone(c,o,"sine",784,t,.9,.7,.03);tone(c,o,"sine",622,t+.45,1,.7,.03)}},
    ding:{label:"Single ding",dur:1,play:(c,t,o)=>{tone(c,o,"sine",1318,t,1,.7,.03);tone(c,o,"sine",2636,t,.6,.2,.03)}},
    fanfare:{label:"Happy fanfare (4 notes)",dur:1.1,play:(c,t,o)=>{[[523,0],[659,.16],[784,.32]].forEach(([f,d])=>tone(c,o,"triangle",f,t+d,.22,.6,.6));tone(c,o,"triangle",1047,t+.5,.6,.7,.3)}},
    pop:{label:"Soft pop",dur:.2,play:(c,t,o)=>tone(c,o,"sine",700,t,.14,.7,.3)},
    ring:{label:"Phone ring",dur:1.3,play:(c,t,o)=>[0,.6].forEach(d=>{tone(c,o,"sine",440,t+d,.4,.5,.8);tone(c,o,"sine",480,t+d,.4,.5,.8)})}
  };

  /* ---------- audio context (phones and browsers only allow sound after a tap/click) ---------- */
  let ctx=null,primed=false;
  function audio(){if(!ctx){const A=window.AudioContext||window.webkitAudioContext;if(A)try{ctx=new A()}catch(e){}}return ctx}
  function unlock(){
    const c=audio();let p=Promise.resolve();
    if(c&&c.state==="suspended")p=c.resume();
    if(!primed&&hasTTS()){primed=true;try{const u=new SpeechSynthesisUtterance(" ");u.volume=0;speechSynthesis.speak(u)}catch(e){}} // lets iPhones speak later
    return p;
  }
  ["pointerdown","touchstart","keydown"].forEach(ev=>addEventListener(ev,unlock,{passive:true}));

  /* ---------- spoken voice ---------- */
  const hasTTS=()=>!!(window.speechSynthesis&&typeof window.SpeechSynthesisUtterance==="function");
  let voices=[];
  function refreshVoices(){if(hasTTS())try{voices=speechSynthesis.getVoices()||[]}catch(e){}}
  if(hasTTS()){refreshVoices();try{speechSynthesis.addEventListener("voiceschanged",refreshVoices)}catch(e){}}
  function pickVoice(lang){
    const m=voices.filter(v=>String(v.lang||"").toLowerCase().replace("_","-").startsWith(lang));
    if(!m.length)return null;
    const score=v=>/natural|neural|online|premium|enhanced/i.test(v.name)?2:/google|microsoft|apple|siri|samantha|karen/i.test(v.name)?1:0; // best-sounding voice first
    return m.slice().sort((a,b)=>score(b)-score(a))[0];
  }
  /* fb = what to do if the browser refuses to speak (for example before the first tap): play the tone instead of staying silent */
  function speak(text,voice,tag,rate,pitch,vol,fb){
    try{
      const u=new SpeechSynthesisUtterance(text);u.lang=voice?voice.lang:tag;if(voice)u.voice=voice;
      u.rate=rate;u.pitch=pitch;u.volume=vol;
      u.onerror=ev=>{if(ev&&(ev.error==="canceled"||ev.error==="interrupted"))return;if(fb)fb()};
      if(speechSynthesis.speaking||speechSynthesis.pending)speechSynthesis.cancel();
      speechSynthesis.speak(u);return true;
    }catch(e){if(fb)fb();return false}
  }
  /* Arabic on a device with no Arabic voice would be read badly, so it says the English words instead. */
  function voicePlan(v,lang){
    if(!hasTTS())return null;
    let want=lang==="ar"?"ar":"en",voice=pickVoice(want),text=want==="ar"?v.textAr:v.text;
    if(!voice&&want==="ar"&&voices.length){want="en";voice=pickVoice("en");text=v.text}
    if(!text)return null;
    return {text,voice,tag:want==="ar"?"ar-SA":"en-US"};
  }

  /* ---------- settings from the server ---------- */
  let cfg=null;const bufs={};
  const slotCfg=s=>{const d=DEFAULTS[s],c=(cfg&&cfg.slots&&cfg.slots[s])||{};return Object.assign({},d,c,{voice:Object.assign({},d.voice,c.voice||{})})};
  async function loadConfig(){
    try{const r=await fetch("/api/sounds/config",{cache:"no-store"});if(r.ok)cfg=await r.json()}catch(e){}
    return cfg;
  }
  async function decode(ab){const c=audio();if(!c)throw new Error("no audio");return c.decodeAudioData(ab)}
  async function preload(slots){
    for(const s of slots){
      const sc=slotCfg(s);
      if(sc.mode!=="custom"||!sc.hasFile){bufs[s]=null;continue}
      if(bufs[s]&&bufs[s].v===sc.v)continue;
      try{const r=await fetch("/api/sounds/file?slot="+s+"&v="+sc.v);bufs[s]={v:sc.v,buf:await decode(await r.arrayBuffer())}}catch(e){bufs[s]=null}
    }
  }

  /* ---------- playing ---------- */
  function out(vol){const c=audio();if(!c)return null;if(c.state==="suspended")c.resume();const g=c.createGain();g.gain.value=vol;g.connect(c.destination);return {c,g}}
  function playPreset(id,vol){const o=out(vol==null?1:vol),P=PRESETS[id];if(o&&P)P.play(o.c,o.c.currentTime+.02,o.g);return P?P.dur:0}
  function playBuffer(buf,vol){const o=out(vol==null?1:vol);if(!o)return;const s=o.c.createBufferSource();s.buffer=buf;s.connect(o.g);s.start()}
  /* play(slot, {lang, volume, override}) : override lets the settings screen preview unsaved changes */
  function play(slot,opts){
    opts=opts||{};
    const sc=Object.assign({},slotCfg(slot),opts.override||{}),vol=opts.volume!=null?opts.volume:sc.volume;
    if(sc.mode==="off")return;
    if(sc.mode==="voice"){
      const v=sc.voice,lang=opts.lang||(slot==="customer"?"en":v.lang),plan=voicePlan(v,lang);
      if(plan){
        let delay=0;
        if(v.ding)delay=playPreset(sc.preset,vol)*700;           // short tone first, then the voice
        const go=()=>speak(plan.text,plan.voice,plan.tag,v.rate||1,v.pitch||1,vol,v.ding?null:()=>playPreset(sc.preset,vol));
        if(delay)setTimeout(go,delay);else go();
        return;
      }
      playPreset(sc.preset,vol);return;                           // no voice on this device: fall back to the tone
    }
    if(sc.mode==="custom"){
      const b=opts.buffer||(bufs[slot]&&bufs[slot].buf);
      if(b){playBuffer(b,vol);return}
      playPreset(sc.preset,vol);return;                           // file could not be loaded: fall back to the tone
    }
    playPreset(sc.preset,vol);
  }
  function voiceInfo(){refreshVoices();return {tts:hasTTS(),count:voices.length,en:!!pickVoice("en"),ar:!!pickVoice("ar")}}

  return {SLOTS,DEFAULTS,PRESETS,loadConfig,preload,play,playPreset,playBuffer,decode,unlock,voiceInfo,slotCfg,
    config:()=>cfg,state:()=>ctx?ctx.state:"none"};
})();
