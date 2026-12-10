const get = id => document.getElementById(id);
const make = (tag, content, css) => {
  const element = document.createElement(tag);
  if (content) element.textContent = content;
  if (css) element.className = css;
  return element;
};
let room = null;
let account = null;
let busy = false;
let pollError = false;
let live;
let serverOffset=0;
let refreshing=false;
let audioContext;
let sound=false;
let privateHandKey='';
let turnKey='';
let betDraft=0;
let chipDrag;
let pendingBet;
let selectedLeg='';
let muted=new Set();
const effectOptions={
  boom:['💣','💥','ระเบิดปุ้ง'], bonk:['🔨','⭐','โป๊กด้วยค้อนการ์ตูน'],
  egg:['🥚','🍳','โยนไข่'], hearts:['💌','💖','ส่งหัวใจ'],
  party:['🎉','✨','ฉลอง'], flower:['🌼','🌸','ส่งดอกไม้'],
};
const effectDialog=get('effect-dialog');
const summaryDialog=get('round-summary');
const seatingDialog=get('seating-dialog');
const isMine=(player,state=room)=>(player.owner||player.id)===state.me;
const ownLegs=(state=room)=>state.players.filter(player=>isMine(player,state)).sort((a,b)=>(a.leg||1)-(b.leg||1));
const chosenLeg=(state=room)=>ownLegs(state).find(player=>player.id===selectedLeg)||ownLegs(state)[0];
const legLabel=player=>'ขา '+(player.leg||1);
const seatLabel=player=>player.name+(player.leg>1?' · '+legLabel(player):'');
let summaryKey='';
let revealKey='';
let revealTimer;
const coinNumber=new Intl.NumberFormat('th-TH');
const seenEffects=new Map();
let sendingEffect=false;
function renderEffects(effects, state) {
  for(const [id,at] of seenEffects) if(Date.now()-at>12000) seenEffects.delete(id);
  for(const effect of effects || []) {
    const style=effectOptions[effect.kind];
    const target=state.players.find(player=>player.id===effect.to);
    const sender=state.players.find(player=>player.id===effect.from);
    if(!style || !target || !sender || seenEffects.has(effect.id) || muted.has(sender.id)) continue;
    seenEffects.set(effect.id,Date.now());
    const layer=make('div','','table-effect');
    layer.dataset.kind=effect.kind;
    layer.dataset.motion=state.rules.animation;
    const modal=[summaryDialog,privateHand,seatingDialog,effectDialog,get('details-modal')].find(dialog=>dialog.open);
    const seatRect=id=>[...document.querySelectorAll('.seat')].find(seat=>seat.dataset.player===id)?.getBoundingClientRect();
    const table=get('table-scroll').getBoundingClientRect();
    const clamp=(value,min,max)=>Math.max(min,Math.min(value,max));
    function point(id) {
      const seat=seatRect(id);
      if(!seat || modal) return [innerWidth/2,innerHeight*.23];
      return [clamp(seat.x+seat.width/2,Math.max(24,table.left+24),Math.min(innerWidth-24,table.right-24)),
        clamp(seat.y+seat.height/2,85,innerHeight-85)];
    }
    const [startX,startY]=point(sender.id);
    const [endX,endY]=point(target.id);
    for(const [key,value] of Object.entries({x:endX,y:endY,dx:startX-endX,dy:startY-endY})) layer.style.setProperty('--'+key,value+'px');
    const launch=make('span',style[0],'effect-launch');
    const burst=make('span',style[1],'effect-burst');
    launch.setAttribute('aria-hidden','true');
    burst.setAttribute('aria-hidden','true');
    layer.append(launch,burst,make('span',sender.name+' → '+target.name+' · '+style[2],'effect-caption'));
    (modal || document.body).append(layer);
    setTimeout(()=>layer.remove(),2000);
  }
}
function renderEffectTargets() {
  const targets=room.players.filter(player=>!isMine(player) && (!player.owner || player.owner===player.id));
  get('effect-open').hidden=!targets.length;
  const select=get('effect-target');
  const current=select.value;
  select.replaceChildren(...targets.map(player=>{
    const option=make('option',player.avatar+' '+player.name);
    option.value=player.id;
    return option;
  }));
  if(targets.some(player=>player.id===current)) select.value=current;
  if(!targets.length && effectDialog.open) effectDialog.close();
}
get('effect-open').onclick=()=>{
  renderEffectTargets();
  get('effect-error').textContent='';
  effectDialog.showModal();
};
get('effect-close').onclick=()=>effectDialog.close();
for(const [kind,[emoji,,label]] of Object.entries(effectOptions)) {
  const button=make('button','','secondary');
  button.type='button';
  button.append(make('span',emoji),make('span',label));
  button.onclick=async()=>{
    if(sendingEffect || !room) return;
    sendingEffect=true;
    get('effect-error').textContent='';
    const code=room.code;
    try {
      const effect=await api('/rooms/'+code+'/effect',{kind,target:get('effect-target').value});
      effectDialog.close();
      if(room?.code===code) renderEffects([effect],room);
    } catch(error) {
      get('effect-error').textContent=error.message;
    } finally {
      sendingEffect=false;
    }
  };
  get('effect-options').append(button);
}
const stageNames={WAITING:'รอผู้เล่น',READY:'พร้อมเล่น',BETTING:'เปิดรับเหรียญ',CARD_VIEWING:'แจกไพ่',PLAYER_TURN:'ตาผู้เล่น',DEALER_TURN:'ตาเจ้ามือ',ROUND_END:'เปิดไพ่แล้ว',PAUSED:'พักเกม'};
const outcomes={win:'ชนะ',lose:'แพ้',tie:'เสมอ'};
function soundNote(hz=400) {
  if(!sound || !audioContext) return;
  const tone=audioContext.createOscillator();
  const gain=audioContext.createGain();
  tone.connect(gain);
  gain.connect(audioContext.destination);
  tone.frequency.value=hz;
  gain.gain.setValueAtTime(Number(get('volume').value)/1000,audioContext.currentTime);
  gain.gain.exponentialRampToValueAtTime(.001,audioContext.currentTime+.12);
  tone.start();
  tone.stop(audioContext.currentTime+.12);
}
get('audio').addEventListener('click',async()=>{
  sound=!sound;
  if(sound){
    audioContext ||= new AudioContext();
    await audioContext.resume();
    soundNote();
  }
  get('audio').textContent=sound?'ปิดเสียง':'เปิดเสียง';
});
function actionId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),value=>value.toString(16).padStart(2,'0')).join('');
}
const invite = new URLSearchParams(location.search).get('room');
if (/^\d{6}$/.test(invite || '')) get('code').value = invite;
try { get('name').value = localStorage.getItem('pok-name') || ''; } catch { /* Private mode */ }

function notice(message = '') {
  get('notice').textContent = message;
  get('notice').hidden = !message;
}
async function api(path, data) {
  const response = await fetch('/api' + path, {
    cache: 'no-store',
    ...(data === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}
const portraitTiles={
  S:[0,1,2,3,4,5,6,7,8,9,10,12,13],
  H:[1,2,3,4,5,6,7,8,9,10,11,13,15],
  D:[0,1,2,3,4,5,6,7,8,9,10,11,12],
  C:[0,1,2,3,4,5,6,7,8,9,10,11,12],
};
const pipPairs=rows=>rows.flatMap(y=>[[0,y],[100,y]]);
const pipLayouts=[
  [[50,50]], [[50,0],[50,100]], [[50,0],[50,50],[50,100]],
  pipPairs([0,100]), [...pipPairs([0,100]),[50,50]], pipPairs([0,50,100]),
  [...pipPairs([0,50,100]),[50,25]], [...pipPairs([0,50,100]),[50,25],[50,75]],
  [...pipPairs([0,33,67,100]),[50,50]], [...pipPairs([0,33,67,100]),[50,17],[50,83]],
];
function cards(items) {
  const row = make('div', '', 'cards');
  for (const item of items) {
    const card = make('div', '', 'card');
    if (!item) {
      card.classList.add('hidden-card');
      card.setAttribute('aria-label', 'ไพ่คว่ำ');
    } else {
      const rank=['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'][item.rank - 1];
      const suit={ H: '♥', D: '♦', S: '♠', C: '♣' }[item.suit]+'\uFE0E';
      if ('HD'.includes(item.suit)) card.classList.add('red');
      card.dataset.suit=item.suit;
      card.classList.add('portrait-card');
      const portrait=make('div','','card-portrait');
      portrait.setAttribute('aria-hidden','true');
      const tile=portraitTiles[item.suit][item.rank-1];
      portrait.style.backgroundPosition=(tile%4)/3*100+'% '+Math.floor(tile/4)/3*100+'%';
      const art=make('div','','card-art');
      art.append(portrait);
      card.append(art);
      const pips=pipLayouts[item.rank-1];
      if(pips) {
        card.classList.add('number-card');
        if(item.rank===1) card.classList.add('ace-card');
        const layout=make('div','','card-pips');
        layout.setAttribute('aria-hidden','true');
        for(const [x,y] of pips) {
          const pip=make('div',suit,y>50?'card-pip inverted':'card-pip');
          pip.style.left=x+'%';
          pip.style.top=y+'%';
          layout.append(pip);
        }
        card.append(layout);
      } else card.classList.add('court-card');
      for(const inverted of [false,true]) {
        const corner=make('div','','card-index'+(inverted?' corner-opposite':''));
        if(inverted) corner.setAttribute('aria-hidden','true');
        corner.append(make('div',rank),make('div',suit,'index-suit'));
        card.append(corner);
      }
    }
    row.append(card);
  }
  return row;
}
const privateHand=get('private-hand');
privateHand.addEventListener('cancel',event=>event.preventDefault());
function peelMask(dx,dy,progress) {
  const corners=[[0,0],[100,0],[100,100],[0,100]];
  const projections=corners.map(([x,y])=>x*dx+y*dy);
  const min=Math.min(...projections), max=Math.max(...projections);
  const edge=min+(max-min)*progress;
  const polygon=[];
  corners.forEach(([x,y],index)=>{
    const next=(index+1)%corners.length;
    const from=projections[index]-edge, to=projections[next]-edge;
    if(from>=0) polygon.push([x,y]);
    if((from<0)!==(to<0)){
      const fraction=from/(from-to);
      const [nx,ny]=corners[next];
      polygon.push([x+(nx-x)*fraction,y+(ny-y)*fraction]);
    }
  });
  return 'polygon('+polygon.map(([x,y])=>x+'% '+y+'%').join(',')+')';
}
function openHand(me,interactive) {
  const key=room.code+':'+room.roundId+':'+me.id+':'+me.cards.length+':'+interactive;
  if(privateHand.open && privateHandKey===key) return;
  privateHandKey=key;
  privateHand.dataset.motion=room.rules.animation;
  const viewed = room.gao ? me.viewed : me.cards.length===3 ? 2 : 0;
  get('private-title').textContent=(interactive && viewed===2
    ? (room.gao?'ลุ้นไพ่ใบที่ 3':'ลุ้นไพ่ที่จั่ว') : 'ไพ่ของคุณ')+(ownLegs().length>1?' · '+legLabel(me):'');
  const row=cards(me.cards);
  get('private-cards').replaceChildren(row);
  const confirm=get('private-confirm');
  get('private-error').textContent='';
  confirm.textContent=interactive?'เปิดครบแล้ว · กลับโต๊ะ':'กลับไปที่โต๊ะ';
  const result=get('private-result');
  const covered=new Set();
  const showResult=()=>{
    confirm.disabled=covered.size>0;
    result.textContent=covered.size?'ลากแง้มได้ทุกทิศ หรือแตะเพื่อเปิด':handLabel(me.hand);
  };
  [...row.children].forEach((card,index)=>{
    if(!interactive || index<viewed) return;
    card.setAttribute('aria-hidden','false');
    for(const child of card.children) child.setAttribute('aria-hidden','true');
    const flap=make('button','','card-flap');
    flap.type='button';
    flap.setAttribute('aria-label','เปิดไพ่ใบที่ '+(index+1));
    const face=make('div','','private-face');
    face.append(...card.childNodes);
    face.setAttribute('aria-hidden','true');
    card.append(face,flap);
    covered.add(flap);
    let origin;
    let dragged=false;
    let progress=0;
    function flip(){
      if(!covered.delete(flap)) return;
      face.removeAttribute('aria-hidden');
      flap.remove();
      card.classList.add('just-opened');
      soundNote(300+index*70);
      showResult();
      (covered.values().next().value || confirm).focus();
    }
    flap.addEventListener('pointerdown',event=>{
      origin=[event.clientX,event.clientY];
      dragged=false;
      progress=0;
      flap.setPointerCapture(event.pointerId);
    });
    flap.addEventListener('pointermove',event=>{
      if(!origin) return;
      const x=event.clientX-origin[0], y=event.clientY-origin[1];
      dragged ||= Math.hypot(x,y)>7;
      if(!dragged) return;
      const dx=x/card.offsetWidth, dy=y/card.offsetHeight;
      progress=Math.min(1,Math.hypot(dx,dy)*1.45);
      flap.style.clipPath=peelMask(dx,dy,progress);
    });
    flap.addEventListener('pointerup',()=>{
      origin=null;
      if(progress>=.68) flip();
      else flap.style.clipPath='';
    });
    flap.addEventListener('pointercancel',()=>{origin=null;flap.style.clipPath='';});
    flap.addEventListener('click',event=>{if(!dragged || event.detail===0) flip();});
  });
  showResult();
  confirm.onclick=()=>{
    if(interactive) return run(async()=>{
      const {code,roundId,version}=room;
      confirm.disabled=true;
      try {
        show(await api('/rooms/'+code+'/viewed',{seatId:me.id,count:me.cards.length,roundId,version,actionId:actionId()}));
      } catch(error) {
        get('private-error').textContent=error.message;
        showResult();
        throw error;
      }
    });
    privateHand.close();
  };
  if(!privateHand.open) privateHand.showModal();
}
function handLabel(hand) {
  if (!hand) return '';
  if (!hand.type) return hand.label;
  return (hand.type==='normal' ? hand.points+' แต้ม' : hand.label+' · '+hand.points+' แต้ม')
    + (hand.multiplier > 1 ? ' · ' + hand.multiplier + ' เด้ง' : '');
}
function openSummary(state) {
  const key=state.code+':'+state.roundId;
  if(summaryKey!==key || !summaryDialog.open) {
    const priority=player=>player.id===state.dealer ? 0 : player.id===state.me ? 1 : 2;
    const players=state.players.filter(player=>player.hand && player.cards.length)
      .sort((a,b)=>priority(a)-priority(b));
    get('summary-title').textContent='สรุปรอบ '+state.round;
    get('summary-players').replaceChildren(...players.map(player=>{
      const row=make('li','','summary-player');
      const roles=[player.id===state.dealer?'เจ้ามือ':'',isMine(player,state)?'คุณ':''].filter(Boolean);
      const name=seatLabel(player)+(roles.length?' · '+roles.join(' · '):'');
      const identity=make('div','','summary-identity');
      identity.append(make('strong',name),make('span',handLabel(player.hand)+(player.outcome?' · '+outcomes[player.outcome]:'')));
      const change=player.change||0;
      const total=(change>0?'+':change<0?'−':'')+coinNumber.format(Math.abs(change));
      const delta=make('div','','summary-delta');
      delta.dataset.result=change>0?'gain':change<0?'loss':'even';
      delta.append(make('strong',total),make('small','เหรียญ'));
      row.append(identity,cards(player.cards),delta);
      return row;
    }));
  }
  summaryKey=key;
  if(!summaryDialog.open) summaryDialog.showModal();
}
get('summary-close').onclick=()=>summaryDialog.close();
function showDealerReveal(state,dealer) {
  const reveal=get('dealer-reveal');
  if(state.phase!=='result' || !dealer?.cards.length){
    clearTimeout(revealTimer);
    revealKey='';
    reveal.hidden=true;
    return false;
  }
  const key=state.code+':'+state.roundId;
  if(revealKey!==key) {
    clearTimeout(revealTimer);
    revealKey=key;
    get('dealer-reveal-name').textContent='ไพ่เจ้ามือ · '+dealer.name;
    get('dealer-reveal-hand').textContent=handLabel(dealer.hand);
    get('dealer-reveal-cards').replaceChildren(cards(dealer.cards));
    reveal.hidden=false;
    if(summaryKey!==key){
      const bounds=reveal.getBoundingClientRect();
      if(bounds.top<0 || bounds.bottom>innerHeight) reveal.scrollIntoView({block:'nearest',inline:'nearest'});
      const duration=state.rules.animation==='off' ? 1100 : state.rules.animation==='fast' ? 1550 : 2300;
      revealTimer=setTimeout(()=>{
        if(room?.phase==='result' && room.code+':'+room.roundId===key) openSummary(room);
        for(const button of get('actions').querySelectorAll('[data-after-reveal]')) button.disabled=false;
      },duration);
    }
  }
  return summaryKey!==key;
}
function submitMove(name, data = {}) {
  if(seatingDialog.open) get('seating-error').textContent='';
  return run(async () => {
    const { code, roundId, version } = room;
    show(await api('/rooms/' + code + '/' + name, { ...data, roundId, version, actionId:actionId() }));
  });
}
function action(label, name, secondary = false, disabled = false, data) {
  const button = make('button', label, secondary ? 'secondary' : '');
  button.type = 'button';
  button.disabled = disabled;
  button.addEventListener('click', () => submitMove(name,data));
  return button;
}
function seat(player, state) {
  const node = make('div', '', 'seat');
  node.dataset.player=player.id;
  const mine=isMine(player,state);
  const dealer=player.id===state.dealer;
  if (mine) node.classList.add('is-me');
  if (dealer) node.classList.add('is-dealer');
  const role=[dealer?(state.gao?'ผู้แจก':'เจ้ามือ'):'',mine?'คุณ':''].filter(Boolean).join(' · ');
  const portrait=make('span',player.avatar||'♠','seat-avatar');
  if (!mine) {
    const presence=make('span','','presence');
    presence.dataset.online=String(player.online);
    presence.title=player.online?'ออนไลน์':'ออฟไลน์';
    presence.setAttribute('aria-label',presence.title);
    portrait.append(presence);
  }
  const name=make('strong',seatLabel(player),'seat-name');
  name.title=seatLabel(player);
  const balance=make('small','◉ '+coinNumber.format(player.coins)+' เหรียญ','seat-balance');
  node.append(portrait,name,balance);
  if(role) node.append(make('small',role,'seat-role'));
  if(player.position) node.append(make('span',String(player.position),'seat-number'));
  if (state.turn===player.id) {
    node.classList.add('active-turn');
    node.prepend(make('span','','turn-ring'));
  }
  if (player.cards.length) {
    const shown=mine && player.viewing
      ? player.cards.map((card,index)=>index<player.viewed ? card : null)
      : player.cards;
    node.append(cards(shown));
  }
  if (!player.active && state.phase==='playing') node.append(make('small','รอรอบถัดไป'));
  if (player.outcome) {
    const value=player.change||0;
    const delta=(value>0?'+':value<0?'−':'')+coinNumber.format(Math.abs(value));
    node.append(make('small',outcomes[player.outcome]+' '+delta,player.outcome));
  }
  const detail = state.gao ? [player.folded?'หมอบ':'',player.bet?'ลง '+player.bet:'',!player.viewing?handLabel(player.hand):''].filter(Boolean).join(' · ')
    : (!player.viewing ? handLabel(player.hand) : '') || (state.phase === 'playing' && !player.bet && player.id !== state.dealer
    ? 'พักรอบนี้' : player.bet ? 'ลง ' + player.bet : '');
  if (detail) node.append(make('small', detail));
  if (state.requests.includes(player.id)) node.append(make('small', 'ขอเป็นเจ้ามือ'));
  return node;
}
function setInput(id, value, max) {
  const input = get(id);
  if (max !== undefined) input.max = max;
  if (input.dataset.saved !== String(value)) {
    input.value = value;
    input.dataset.saved = value;
  }
}
function renderBet() {
  const me=chosenLeg();
  const otherBets=ownLegs().filter(player=>player.id!==me.id).reduce((sum,player)=>sum+player.bet,0);
  const limit=Math.max(0,Math.min(room.limit,room.rules.mode==='practice'?cap(me):cap(me)-otherBets));
  betDraft=Math.min(betDraft,limit);
  get('bet-total').textContent=betDraft+' / '+limit+' เหรียญ';
  get('table-bet').textContent=betDraft+' เหรียญ';
  get('clear-bet').disabled=betDraft===0;
  for(const chip of get('chip-tray').children) chip.disabled=Number(chip.value)>limit-betDraft;
}
function addChip(value) {
  if(get('bet-form').hidden || !room) return;
  betDraft+=value;
  renderBet();
  saveBet();
}
async function saveBet() {
  if(pendingBet || !room || get('bet-form').hidden) return;
  const {code,roundId}=room;
  const seatId=chosenLeg().id;
  const job={};
  pendingBet=job;
  renderLegPicker();
  const current=()=>pendingBet===job && room?.code===code && room.roundId===roundId && room.phase==='waiting' && chosenLeg()?.id===seatId;
  const committed=()=>room.players.find(player=>player.id===seatId).bet;
  const status=get('bet-status');
  status.textContent='กำลังลงชิป…';
  try {
    while(current() && committed()!==betDraft) {
      const amount=betDraft;
      try {
        const next=await api('/rooms/'+code+'/bet',{seatId,amount,roundId,version:room.version,actionId:actionId()});
        if(current()) show(next);
      } catch(error) {
        if(error.status!==409 || !current()) throw error;
        const latest=await api('/rooms/'+code);
        if(!current()) return;
        show(latest);
        if(current() && committed()!==betDraft) {
          const next=await api('/rooms/'+code+'/bet',{seatId,amount:betDraft,roundId,version:room.version,actionId:actionId()});
          if(current()) show(next);
        }
      }
    }
    if(current()) status.textContent='ลงชิปแล้ว '+betDraft+' เหรียญ';
  } catch(error) {
    if(current()){
      betDraft=committed();
      renderBet();
      status.textContent=error.message || 'ลงชิปไม่สำเร็จ';
    }
  } finally {
    if(pendingBet===job) pendingBet=null;
    if(room?.code===code) renderLegPicker();
  }
}
for(const value of [1,2,5,10,20]) {
  const chip=make('button',String(value),'bet-chip chip-'+value);
  chip.type='button';
  chip.value=value;
  chip.setAttribute('aria-label','เพิ่ม '+value+' เหรียญ');
  chip.addEventListener('click',event=>{
    if(!event.detail || !chipDrag?.moved) addChip(value);
    chipDrag=null;
  });
  chip.addEventListener('pointerdown',event=>{
    if(event.button!==0) return;
    chipDrag={x:event.clientX,y:event.clientY,moved:false,ghost:null};
    chip.setPointerCapture(event.pointerId);
  });
  chip.addEventListener('pointermove',event=>{
    if(!chip.hasPointerCapture(event.pointerId) || !chipDrag) return;
    if(!chipDrag.moved && Math.hypot(event.clientX-chipDrag.x,event.clientY-chipDrag.y)<9) return;
    chipDrag.moved=true;
    if(!chipDrag.ghost) {
      chipDrag.ghost=make('span',String(value),'bet-chip chip-'+value+' chip-ghost');
      chipDrag.ghost.setAttribute('aria-hidden','true');
      document.body.append(chipDrag.ghost);
    }
    chipDrag.ghost.style.left=event.clientX+'px';
    chipDrag.ghost.style.top=event.clientY+'px';
    get('chip-drop').classList.toggle('chip-over',Boolean(document.elementFromPoint(event.clientX,event.clientY)?.closest('.felt-center')));
  });
  chip.addEventListener('pointerup',event=>{
    if(chipDrag?.moved && document.elementFromPoint(event.clientX,event.clientY)?.closest('.felt-center')) addChip(value);
  });
  chip.addEventListener('lostpointercapture',()=>{
    chipDrag?.ghost?.remove();
    get('chip-drop').classList.remove('chip-over');
  });
  get('chip-tray').append(chip);
}
get('clear-bet').onclick=()=>{
  betDraft=0;
  renderBet();
  saveBet();
};
function renderTurn(me) {
  const panel=get('turn-panel');
  if(!me) {
    panel.hidden=true;
    turnKey='';
    return;
  }
  const key=room.code+':'+room.roundId+':'+room.stage+':'+me.id;
  if(turnKey===key && !panel.hidden) return;
  turnKey=key;
  panel.dataset.motion=room.rules.animation;
  panel.querySelector('strong').textContent='ตาของคุณ'+(ownLegs().length>1?' · '+legLabel(me):'');
  get('turn-cards').replaceChildren(cards(me.cards));
  const choices=get('turn-choices');
  choices.replaceChildren();
  if(me.options.draw) choices.append(action('จั่ว 1 ใบ','draw',false,false,{seatId:me.id}));
  if(me.options.stand) choices.append(action('อยู่','stand',true,false,{seatId:me.id}));
  panel.hidden=false;
  if(!navigator.vibrate?.([110,65,110])) soundNote(740);
}
function renderPreselection(leg) {
  const panel=get('preselect-panel');
  const {draw,stand,choice}=leg.preselect||{};
  panel.hidden=!draw && !stand;
  if(panel.hidden) return;
  const actions=get('preselect-actions');
  actions.replaceChildren();
  for(const [value,label,allowed] of [['draw','จั่ว 1 ใบ',draw],['stand','อยู่',stand]]) {
    if(!allowed) continue;
    const button=make('button',label,'secondary');
    button.type='button';
    button.setAttribute('aria-pressed',String(choice===value));
    button.onclick=()=>submitMove('preselect',{seatId:leg.id,choice:choice===value?null:value});
    actions.append(button);
  }
  if(choice){
    const clear=make('button','ยกเลิก','text');
    clear.type='button';
    clear.onclick=()=>submitMove('preselect',{seatId:leg.id,choice:null});
    actions.append(clear);
  }
  get('preselect-status').textContent=choice
    ? (choice==='draw'?'จะจั่ว 1 ใบ':'จะอยู่')+'ให้อัตโนมัติเมื่อถึงตา'
    : 'เลือกตอนนี้ หรือรอกดเมื่อถึงตาคุณ';
}
function renderMine(leg) {
  const mine=get('mine');
  mine.replaceChildren(make('strong','กระเป๋ารวม '+coinNumber.format(leg.coins)+' เหรียญ'));
  if(leg.cards.length) {
    const view=make('button','ดูไพ่'+(ownLegs().length>1?' '+legLabel(leg):'ของฉัน'),'secondary');
    view.type='button';
    view.onclick=()=>openHand(leg,leg.viewing);
    mine.append(view);
  }
}
function renderLegPicker() {
  const picker=get('leg-picker');
  const current=chosenLeg();
  const own=ownLegs();
  picker.hidden=own.length<2;
  picker.replaceChildren(...own.map(player=>{
    const tab=make('button',legLabel(player)+(player.bet?' · '+player.bet+' ชิป':''),'secondary');
    tab.type='button';
    tab.disabled=Boolean(pendingBet);
    tab.setAttribute('aria-pressed',String(player.id===current.id));
    tab.onclick=()=>{
      selectedLeg=player.id;
      betDraft=player.bet;
      get('bet-status').textContent='';
      renderLegPicker();
      renderMine(player);
      renderPreselection(player);
      if(!get('bet-form').hidden) renderBet();
      const ready=get('ready-leg');
      if(ready) ready.textContent=readyLabel(player);
    };
    return tab;
  }));
}
function readyLabel(leg) {
  return (leg.ready?'ยกเลิกพร้อม':'พร้อมเล่น')+(ownLegs().length>1?' · '+legLabel(leg):'');
}
function renderSeating() {
  const own=ownLegs();
  const select=get('move-seat');
  const previous=select.value || chosenLeg().id;
  select.replaceChildren(...own.map(player=>{
    const option=make('option',legLabel(player)+' · ที่ '+player.position);
    option.value=player.id;
    return option;
  }));
  if(own.some(player=>player.id===previous)) select.value=previous;
  const chosen=select.value;
  get('leg-count').replaceChildren(...[1,2,3].map(count=>{
    const control=make('button',count+' ขา','secondary');
    control.type='button';
    control.setAttribute('aria-pressed',String(count===room.desiredLegs));
    control.onclick=()=>submitMove('legs',{count});
    return control;
  }));
  get('seating-note').textContent=room.desiredLegs!==own.length ? 'รอบถัดไปจะเล่น '+room.desiredLegs+' ขา'
    : room.phase==='waiting'?(room.dealer===room.me?'ระหว่างเป็นเจ้ามือ ขาอื่นจะพักรอบนี้':'แต่ละขาลงชิปแยกกัน ใช้กระเป๋าเดียวกัน')
    : 'ย้ายที่นั่งได้ทันที เพิ่มหรือลดขามีผลรอบถัดไป';
  const seats=new Map(room.players.map(player=>[player.position,player]));
  get('seat-map').replaceChildren(...Array.from({length:room.rules.seats},(_,index)=>{
    const position=index+1;
    const occupant=seats.get(position);
    const button=make('button','','secondary');
    button.type='button';
    button.append(make('strong',String(position)),make('small',occupant?isMine(occupant)?legLabel(occupant):seatLabel(occupant):'ว่าง'));
    button.disabled=occupant?.id===chosen || Boolean(occupant && !isMine(occupant));
    button.setAttribute('aria-pressed',String(occupant?.id===chosen));
    button.onclick=()=>submitMove('seat',{seatId:chosen,position});
    return button;
  }));
}
get('seating-open').onclick=()=>{
  get('seating-error').textContent='';
  renderSeating();
  seatingDialog.showModal();
};
get('seating-close').onclick=()=>seatingDialog.close();
get('move-seat').onchange=renderSeating;
function renderTableSeats() {
  const byPosition=new Map(room.players.map((player,index)=>[player.position||index+1,player]));
  const last=Math.max(2,...byPosition.keys());
  get('felt').style.setProperty('--table-width',Math.max(295,Math.ceil(last/2)*96+36)+'px');
  get('table-scroll').classList.toggle('wide-table',last>6);
  const top=[], bottom=[];
  for(let position=1;position<=last;position++) {
    const occupant=byPosition.get(position);
    const node=occupant ? seat(occupant,room) : make('div',position+' · ว่าง','seat seat-vacant');
    (position%2===0?top:bottom).push(node);
  }
  get('seats-top').replaceChildren(...top);
  get('seats-bottom').replaceChildren(...bottom);
}
const gaoNames = {gao2:'เก้าเก 2 ใบ',gao3:'เก้าเก 3 ใบ'};
get('table-scroll').after(get('gao-table'));

function renderGao(previous) {
  const { gao, phase, players, me, turn } = room;
  const own = players.find(player => player.id === me);
  const current = players.find(player => player.id === turn);
  const winner = players.find(player => player.id === gao.winner);
  const street = room.stage === 'GAO_TWO' ? 'ช่วงไพ่ 2 ใบ' : 'ช่วงไพ่ 3 ใบ';
  const status = phase === 'playing' ? `${street} · ตา${turn === me ? 'ของคุณ' : current?.name || ''}`
    : winner ? `${winner.name} ชนะตานี้` : 'รอเจ้าของห้องเริ่มตา';
  get('status').textContent = status;
  get('table-info').replaceChildren(
    make('strong',`กองกลาง ${gao.pot} เหรียญ`,'gao-pot'),
    ...(phase === 'playing' ? [make('small',`เกได้อีก ${gao.raiseCount-gao.raises} ครั้ง · เหลือยอดเกเพิ่ม ${gao.raiseLimit-gao.raised}`)] : []));
  get('chip-drop').hidden = true;
  get('dealer-reveal').hidden = true;
  renderTableSeats();
  renderEffects(room.effects,room);
  const viewButton = button(own.viewing?'แง้มไพ่ของคุณ':'ดูไพ่ของคุณ',()=>openHand(own,own.viewing));
  get('gao-hand-actions').replaceChildren(...(own.cards.length ? [viewButton] : []));
  if (own.viewing && (!previous || previous.roundId !== room.roundId
      || previous.players.find(player => player.id === me)?.cards.length !== own.cards.length)) openHand(own,true);
  else if (privateHand.open && privateHandKey.endsWith(':true') && !own.viewing) privateHand.close();
  get('gao-config').hidden = phase === 'playing' || room.host !== me;
  const options = gao.options;
  get('gao-actions').hidden = !options;
  if (!options) return;
  get('gao-choices').replaceChildren(
    action(options.call ? `ตาม ${options.call} เหรียญ` : 'ผ่าน', 'gao-call', false, !options.canCall),
    ...(options.max >= options.min ? [action(`เก +${options.min}`,'gao-raise',false,false,{amount:options.min})] : []),
    action('หมอบ','gao-fold',true));
  get('gao-custom-raise').hidden = options.max <= options.min;
  const amount = get('gao-amount');
  amount.min = options.min;
  amount.max = options.max;
  get('gao-raise-label').textContent = `เกเพิ่ม ${options.min}–${options.max} เหรียญ`;
}
get('gao-config').addEventListener('submit',event => {
  event.preventDefault();
  submitMove('start',{ante:get('gao-ante').valueAsNumber,raiseLimit:get('gao-cap').valueAsNumber,raiseCount:get('gao-raises').valueAsNumber});
});
get('gao-raise').addEventListener('submit',event => {
  event.preventDefault();
  submitMove('gao-raise',{amount:get('gao-amount').valueAsNumber});
});

function show(next) {
  serverOffset=next.now-Date.now();
  if(room?.code===next.code && room.version>next.version) return;
  if(room?.code===next.code && room.version===next.version && room.players.every((p,i)=>
    p.coins===next.players[i]?.coins && p.name===next.players[i]?.name && p.online===next.players[i]?.online)) {
    renderEffects(next.effects,next);
    return;
  }
  if (room?.stage!==next.stage) soundNote(next.stage==='ROUND_END'?560:360);
  const previous = room;
  room = next;
  if(previous?.code!==room.code) selectedLeg='';
  account.coins = next.players.find(player => player.id === next.me).coins;
  get('lobby').hidden = true;
  get('game').hidden = false;
  get('room-code').textContent = room.code;
  get('room-name-title').textContent=room.rules.name;
  connect(room.code);
  get('game').classList.toggle('gao-mode',Boolean(next.gao));
  get('gao-table').hidden = !next.gao;
  if (next.gao) {
    if (previous?.code !== next.code) {
      get('gao-config').reset();
      if (next.gao.ante) {
        get('gao-ante').value = next.gao.ante;
        get('gao-cap').value = next.gao.raiseLimit;
        get('gao-raises').value = next.gao.raiseCount;
      }
    }
    if (previous?.turn !== next.turn || previous?.stage !== next.stage) get('gao-raise').reset();
    get('room-name-title').textContent = gaoNames[next.game] + ' · ' + next.rules.name;
    renderGao(previous);
    return;
  }
  const me = room.players.find(player => player.id === room.me);
  const leg=chosenLeg();
  const owned=ownLegs();
  const choiceSeat=owned.find(player=>player.id===room.turn && (player.options?.draw || player.options?.stand))
    || owned.find(player=>player.options?.draw || player.options?.stand);
  const viewingSeat=owned.find(player=>player.id===room.turn && player.viewing)
    || (!choiceSeat && owned.find(player=>player.viewing));
  const dealer = room.players.find(player => player.id === room.dealer);
  const isDealer = room.me === room.dealer;
  const host = room.host === room.me;
  const waiting = room.phase === 'waiting';
  const playing = room.phase === 'playing';
  if(playing && summaryDialog.open) summaryDialog.close();
  const status = (room.stage==='DRAW_VIEWING'?'กำลังดูไพ่ที่จั่ว':stageNames[room.stage]||room.stage)+(room.round?' · รอบ '+room.round:'')
    +(owned.some(player=>player.id===room.turn)?' · ตาของคุณ':'');
  get('status').textContent = status;
  const total = room.players.reduce((sum, player) => sum + player.bet, 0);
  const info=[['ที่นั่ง',room.players.length+'/'+room.rules.seats],['ลิมิต',room.limit],['ชิปบนโต๊ะ',total]];
  if(playing) info.push(['ไพ่เหลือ',room.remaining]);
  get('table-info').replaceChildren(...info.map(([label,value])=>{
    const tile=make('div','','table-metric');
    tile.append(make('strong',typeof value==='number'?coinNumber.format(value):value),make('small',label));
    return tile;
  }));
  get('felt').dataset.motion=room.rules.animation;
  get('felt').dataset.stage=room.stage;
  renderTableSeats();
  renderMine(leg);
  if(viewingSeat) openHand(viewingSeat,true);
  else if(privateHand.open && (choiceSeat || privateHandKey.endsWith(':true')
    || previous?.roundId!==room.roundId || previous?.code!==room.code)) privateHand.close();
  if(seatingDialog.open) renderSeating();

  get('bet-form').hidden = !waiting || isDealer;
  get('chip-drop').hidden = !waiting || isDealer;
  get('limit-form').hidden = !waiting || !isDealer;
  if (previous?.code !== room.code || previous.phase !== room.phase || previous.dealer !== room.dealer) {
    pendingBet=null;
    get('bet-status').textContent='';
    delete get('limit').dataset.saved;
  }
  if (waiting) {
    if(!previous || previous.code!==room.code || previous.phase!==room.phase || previous.dealer!==room.dealer
      || (!pendingBet && previous.players.find(player=>player.id===leg.id)?.bet!==leg.bet)) betDraft=leg.bet;
    if(!isDealer) renderBet();
    setInput('limit', room.limit, cap(me));
  }

  const actions = get('actions');
  actions.replaceChildren();
  renderLegPicker();
  renderTurn(choiceSeat);
  renderPreselection(leg);
  const revealing=showDealerReveal(room,dealer);
  if(room.phase==='result') {
    const summary=make('button','ดูสรุปรอบ','secondary');
    summary.type='button';
    summary.onclick=()=>openSummary(room);
    summary.dataset.afterReveal='';
    summary.disabled=revealing;
    actions.append(summary);
    if(!revealing && summaryKey!==room.code+':'+room.roundId) openSummary(room);
  }
  if (playing) {
    if (me.active && !viewingSeat && !choiceSeat && !room.paused) {
      const current=room.players.find(player=>player.id===room.turn);
      const wait=me.hand?.pok ? 'ได้ป๊อกแล้ว รอเปิดผล'
        : me.cards.length===3 ? 'จั่วแล้ว รอเปิดผล'
        : current && current.id!==me.id ? 'รอตาของ '+current.name
        : 'รอคนอื่นเปิดไพ่หรือเลือกให้ครบ';
      actions.append(make('p',wait,'turn-hint'));
    }
    if (host || isDealer) actions.append(action('ยกเลิกรอบนี้','reset',true));
  } else if (isDealer || host) {
    if (waiting) actions.append(action('แจกไพ่','start',false,!total||room.paused));
    else if(isDealer || room.practiceAI) {
      const prepare=action('เปิดรับเหรียญรอบใหม่','prepare',false,revealing);
      prepare.dataset.afterReveal='';
      actions.append(prepare);
    }
  }
  if(waiting && !isDealer) {
    const ready=make('button',readyLabel(leg),'secondary');
    ready.id='ready-leg';
    ready.type='button';
    ready.onclick=()=>submitMove('ready',{seatId:chosenLeg().id});
    actions.append(ready);
  }
  if(!isDealer && !playing && !room.practiceAI) actions.append(action(room.requests.includes(room.me)?'ยกเลิกคำขอเป็นเจ้า':'ขอเป็นเจ้ามือ','request',true));
  if(host || isDealer) actions.append(action(room.paused?'เล่นต่อ':'พักโต๊ะ','pause',true));
  renderChat();
  renderEffectTargets();
  renderEffects(next.effects,next);
  const choices = room.players.filter(player => player.id !== room.dealer && (!player.owner || player.owner===player.id) && (player.coins >= (room.rules.special?5:3) || room.rules.mode==='practice'))
    .sort((a, b) => Number(room.requests.includes(b.id)) - Number(room.requests.includes(a.id)));
  get('dealer-form').hidden = room.practiceAI || playing || (!host && !isDealer) || !choices.length;
  const select = get('dealer');
  const selected = select.value;
  select.replaceChildren(...choices.map(player => {
    const option = make('option', player.name + (room.requests.includes(player.id) ? ' · ขอเป็นเจ้ามือ' : ''));
    option.value = player.id;
    return option;
  }));
  if (choices.some(player => player.id === selected)) select.value = selected;
}
get('bet-form').addEventListener('submit', event => {
  event.preventDefault();
});
get('limit-form').addEventListener('submit', event => {
  event.preventDefault();
  submitMove('limit', { amount: get('limit').valueAsNumber });
});
get('dealer-form').addEventListener('submit', event => {
  event.preventDefault();
  submitMove('dealer', { playerId: get('dealer').value });
});
async function run(task) {
  if (busy) return;
  busy = true;
  notice();
  try { await task(); } catch (error) {
    const message=error.message || 'เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง';
    if(seatingDialog.open) get('seating-error').textContent=message;
    else notice(message);
  }
  finally { busy = false; }
}
get('entry').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    const joining = event.submitter?.value === 'join';
    const code = get('code').value.trim();
    if (joining && !/^\d{6}$/.test(code)) throw new Error('ใส่รหัสห้อง 6 หลัก');
    const password=get('room-password').value;
    show(await (joining ? api('/rooms/'+code+'/join',{password}) : api('/rooms',{password,game:get('room-game').value,rules:{name:get('room-name').value}})));
    get('room-password').value='';
    history.replaceState(null, '', '/?room=' + room.code);
  });
});
function lobby() {
  seatingDialog.close();
  clearTimeout(revealTimer);
  revealKey='';
  get('dealer-reveal').hidden=true;
  summaryDialog.close();
  pendingBet=null;
  get('turn-panel').hidden=true;
  turnKey='';
  privateHand.close();
  effectDialog.close();
  document.querySelectorAll('.table-effect').forEach(effect=>effect.remove());
  room=null; live?.close(); live=null; get('chat-panel').hidden=true;
  get('game').hidden = true;
  get('lobby').hidden = false;
  showAccount(account);
}
get('back').addEventListener('click', () => {
  if (busy) return;
  get('code').value = room.code;
  lobby();
  notice();
  history.replaceState(null, '', '/');
  run(async () => showAccount(await api('/profile')));
});
get('share').addEventListener('click', async () => {
  const url = location.origin + '/?room=' + room.code;
  if (navigator.share) {
    try { await navigator.share({ title: 'วงป๊อก', url }); return; }
    catch (error) { if (error.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); notice('คัดลอกลิงก์แล้ว'); }
  catch { notice(url); }
});

function cap(player) {
  return room.rules.mode==='practice' ? 10000 : Math.floor(player.coins/(room.rules.special?5:3));
}
function connect(code) {
  if(live?.code===code && live.readyState<2) return;
  const socket=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/live/'+code);
  socket.code=code;
  live=socket;
  socket.addEventListener('message',event=>{
    if(room?.code!==code) return;
    const {effect}=JSON.parse(event.data);
    if(effect) {
      if(!sendingEffect || effect.from!==room.me) renderEffects([effect],room);
    }
    else if(!busy) refresh();
  });
}
async function refresh() {
  if(!room || busy || refreshing) return;
  refreshing=true;
  const code=room.code;
  try {
    const next=await api('/rooms/'+code);
    if(room?.code===code && !busy){
      show(next);
      if(pollError) notice();
      pollError=false;
    }
  } catch(error) {
    if(room?.code===code && !busy){
      if(error.status===401) account=null;
      if([401,403,404].includes(error.status)) lobby();
      notice(error.status?error.message:'กำลังเชื่อมต่อใหม่…');
      pollError=true;
    }
  } finally { refreshing=false; }
}
function poll() {
  if(room){ connect(room.code); refresh(); }
  setTimeout(poll,live?.readyState===1?4500:1250);
}
setInterval(()=>{
  if(!room) return;
  const remaining = Math.max(0, room.deadline-Date.now()-serverOffset);
  if (room.gao) {
    get('timer').textContent = room.deadline ? 'เหลือ '+Math.ceil(remaining/1000)+' วินาที' : '';
    return;
  }
  get('timer').textContent=room.deadline?'เหลือ '+Math.ceil(remaining/1000)+' วินาที':'';
  get('turn-clock').textContent=get('timer').textContent;
  for(const ring of document.querySelectorAll('.turn-ring')) ring.style.setProperty('--turn-progress',Math.min(1,remaining/(room.rules.seconds*1000))*100+'%');
},200);
function showAccount(next) {
  account = next?.name ? next : null;
  get('account-form').hidden = Boolean(account);
  get('wallet').hidden = !account;
  get('entry').hidden = !account;
  if (!account) return;
  loadLobby();
  get('balance').textContent = account.display + ' · ' + account.coins + ' เหรียญ';
  get('name').value = account.name;
  try { localStorage.setItem('pok-name', account.name); } catch { /* Private mode */ }
}
const loansDialog = get('loans-dialog');
const loansForm = get('loans-form');
const loansStatus = get('loans-status');
let latestLoanRequest;
let loanBusy = false;

function showLoans(data) {
  get('loans-balance').textContent = `มี ${data.coins} เหรียญ · ค้าง ${data.debt} เหรียญ · กู้ได้อีก ${data.limit - data.debt}`;
  get('loans-history').replaceChildren(...(data.history.length ? data.history.map(entry =>
    make('li', `${new Date(entry.at).toLocaleString('th-TH')} · ${entry.action === 'borrow' ? 'กู้' : 'คืน'} ${entry.amount} เหรียญ · ค้าง ${entry.debt}`)
  ) : [make('li','ยังไม่มีรายการ')]));
}

async function openLoans() {
  if (loanBusy) return;
  loanBusy = true;
  try {
    const data = await api('/loans');
    loansStatus.textContent = '';
    showLoans(data);
    loansDialog.showModal();
  } catch (error) { notice(error.message); }
  finally { loanBusy = false; }
}
get('loans-open').addEventListener('click',openLoans);
get('table-loans-open').addEventListener('click',openLoans);
get('gao-loans-open').addEventListener('click',openLoans);
get('loans-close').addEventListener('click', () => loansDialog.close());
loansForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (loanBusy || !event.submitter) return;
  const action = event.submitter.value;
  const amount = get('loan-amount').valueAsNumber;
  if (latestLoanRequest?.action !== action || latestLoanRequest.amount !== amount) {
    latestLoanRequest = {action, amount, requestId:crypto.randomUUID()};
  }
  loanBusy = true;
  for (const button of loansForm.querySelectorAll('button')) button.disabled = true;
  try {
    const data = await api('/loans',latestLoanRequest);
    latestLoanRequest = null;
    showAccount({...account, coins:data.coins});
    showLoans(data);
    loansForm.reset();
    loansStatus.textContent = action === 'borrow' ? 'รับเหรียญแล้ว' : 'คืนเหรียญแล้ว';
    if (room) refresh();
  } catch (error) {
    if (error.status) latestLoanRequest = null;
    loansStatus.textContent = error.message;
  } finally {
    loanBusy = false;
    for (const button of loansForm.querySelectorAll('button')) button.disabled = false;
  }
});

async function restoreRoom() {
  const code = get('code').value;
  if (!account || !code) return;
  try { show(await api('/rooms/' + code)); }
  catch (error) { if (error.status !== 403) throw error; }
}
get('account-form').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    const path = event.submitter?.value === 'register' ? '/register' : '/login';
    const next = await api(path, { name: get('name').value, password: get('password').value });
    get('password').value = '';
    showAccount(next);
    await restoreRoom();
  });
});
get('logout').addEventListener('click', () => run(async () => {
  await api('/logout', {});
  showAccount(null);
}));
run(async () => {
  showAccount(await api('/profile'));
  await restoreRoom();
});
poll();
function modal(title,...content) {
  get('modal-content').replaceChildren(make('h2',title),...content);
  if(!get('details-modal').open) get('details-modal').showModal();
}
get('close-modal').addEventListener('click',()=>get('details-modal').close());
function button(label,callback) {
  const node=make('button',label,'secondary');
  node.type='button';
  node.addEventListener('click',callback);
  return node;
}
get('qr').addEventListener('click',()=>{
  const image=make('img');
  image.width=220;
  image.height=220;
  image.alt='คิวอาร์โค้ดสำหรับเข้าห้อง';
  image.src='/api/rooms/'+room.code+'/qr';
  modal('ชวนเพื่อนเข้าห้อง '+room.code,image);
});
function field(form,key,label,value,options) {
  const wrap=make('label',label);
  let input;
  if(options){
    input=make('select');
    for(const [option,name] of options){
      const node=make('option',name);
      node.value=option;
      input.append(node);
    }
    input.value=value;
  } else {
    input=make('input');
    input.type=typeof value==='boolean'?'checkbox':typeof value==='number'?'number':'text';
    if(input.type==='checkbox') input.checked=value;
    else input.value=value;
  }
  input.name=key;
  wrap.append(input);
  form.append(wrap);
  return input;
}
const settingFields=[
  ['name','ชื่อห้อง'],['seats','สมาชิกสูงสุด'],['active','ผู้ได้รับไพ่รวมเจ้ามือ'],
  ['dealerMode','รูปแบบเจ้ามือ',[['manual','ส่งต่อเอง'],['fixed','คนเดิม'],['rotate','หมุนตามที่นั่ง'],['random','สุ่ม'],['queue','ตามคิว']]],
  ['tenure','รอบต่อเจ้ามือ'],['seconds','เวลาตัดสินใจ',[5,10,15,20,30].map(n=>[n,n+' วินาที'])],
  ['minDraw','จั่วได้ตั้งแต่แต้ม'],['maxDraw','จั่วได้ถึงแต้ม'],['forceBelow','บังคับจั่วถ้าต่ำกว่า'],
  ['turnMode','รูปแบบตาผู้เล่น',[['sequential','ทีละคน'],['parallel','พร้อมกัน']]],
  ['special','เปิดใช้ไพ่พิเศษ'],['tie','เมื่อไพ่เท่ากัน',[['push','เสมอ'],['dealer','เจ้ามือชนะ']]],
  ['animation','ความเร็วภาพเคลื่อนไหว',[['normal','ปกติ'],['fast','เร็ว'],['off','ปิด']]],
  ['visibility','การมองเห็น',[['private','ผ่านรหัสห้อง'],['public','แสดงในหน้ารวมห้อง']]],
  ['spectators','ผู้ชมเข้ากลางรอบได้'],['squeeze','เปิดการบีบไพ่'],['chat','เปิดแชต'],['autoStart','เริ่มเมื่อทุกคนพร้อม'],
  ['mode','โหมดโต๊ะ',[['normal','ปกติ'],['fast','เล่นเร็ว'],['practice','ฝึกเล่น · ยอดเหรียญไม่เปลี่ยน']]],
];
get('room-settings').addEventListener('click',()=>{
  const form=make('form');
  const editable=room.me===room.host && room.phase!=='playing';
  const inputs=settingFields.map(([key,label,options])=>{
    const input=field(form,key,label,room.rules[key],options);
    input.disabled=!editable;
    return [key,input];
  });
  if(editable){
    form.append(make('button','บันทึกกติกา'));
    form.addEventListener('submit',event=>{
      event.preventDefault();
      const rules=Object.fromEntries(inputs.map(([key,input])=>[key,input.type==='checkbox'?input.checked:typeof room.rules[key]==='number'?Number(input.value):input.value]));
      submitMove('settings',{rules});
      get('details-modal').close();
    });
  }
  const extra=make('div','','actions');
  if(editable) for(const player of room.players.filter(p=>p.id!==room.me && (!p.owner || p.id===p.owner))){
    extra.append(button('ส่งต่อห้องให้ '+player.name,()=>{submitMove('host',{playerId:player.id});get('details-modal').close();}));
    if(player.id!==room.dealer) extra.append(button('นำ '+player.name+' ออกจากห้อง',()=>{submitMove('kick',{playerId:player.id});get('details-modal').close();}));
  }
  const inviteForm=make('form');
  const friend=field(inviteForm,'friend','ชื่อบัญชีเพื่อนที่เพิ่มไว้','');
  inviteForm.append(make('button','เชิญเพื่อนเข้าห้อง'));
  inviteForm.addEventListener('submit',event=>{
    event.preventDefault();
    run(async()=>{
      await api('/invite',{name:friend.value,code:room.code});
      get('details-modal').close();
      notice('ส่งคำเชิญในเกมแล้ว');
    });
  });
  modal('กติกาโต๊ะ',form,extra,inviteForm);
});
function renderChat(){
  get('chat-panel').hidden=!room?.rules.chat;
  if(!room?.rules.chat) return;
  get('messages').replaceChildren(...room.chat.filter(item=>!muted.has(item.user)).map(item=>make('p',item.sender+' · '+item.text)));
}
get('chat-form').addEventListener('submit',event=>{
  event.preventDefault();
  const text=get('message').value;
  submitMove('chat',{text});
  get('message').value='';
});
get('mute').addEventListener('click',()=>{
  modal('ซ่อนข้อความ',...room.players.filter(p=>!isMine(p) && (!p.owner || p.id===p.owner)).map(p=>button((muted.has(p.id)?'แสดง ':'ซ่อน ')+p.name,()=>{
    if(muted.has(p.id)) muted.delete(p.id); else muted.add(p.id);
    renderChat();
    get('details-modal').close();
  })));
});
async function loadLobby(){
  if(!account) return;
  try{
    const data=await api('/lobby');
    const box=get('lobby-list');
    if(!box || !account) return;
    box.replaceChildren();
    if(data.rooms.length){
      box.append(make('h2','ห้องสาธารณะ'));
      for(const item of data.rooms) box.append(button(item.name+' · '+item.count+'/'+item.capacity,()=>{
        get('code').value=item.code;
        if(item.locked) get('room-password').focus();
        else get('entry').requestSubmit(get('entry').querySelector('[value=join]'));
      }));
    }
    for(const friend of data.friends.filter(p=>p.invite)) box.append(button('เข้าห้องที่ '+friend.display+' เชิญ',()=>{
      get('code').value=friend.invite;
      get('entry').requestSubmit(get('entry').querySelector('[value=join]'));
    }));
  } catch { /* The lobby can be refreshed on return. */ }
}
get('profile-button').addEventListener('click',()=>run(async()=>{
  const [{history},lobbyData]=await Promise.all([api('/history'),api('/lobby')]);
  const form=make('form');
  const display=field(form,'display','ชื่อที่แสดง',account.display||account.name);
  const avatar=field(form,'avatar','รูปประจำตัว',account.avatar,['♠','♥','♦','♣','★','●'].map(v=>[v,v]));
  const current=field(form,'current','รหัสผ่านเดิม','');
  current.type='password';
  current.autocomplete='current-password';
  const password=field(form,'password','รหัสผ่านใหม่ (ถ้าต้องการเปลี่ยน)','');
  password.type='password';
  password.autocomplete='new-password';
  form.append(make('button','บันทึกโปรไฟล์'));
  form.addEventListener('submit',e=>{
    e.preventDefault();
    run(async()=>{
      showAccount(await api('/settings',{display:display.value,avatar:avatar.value,current:current.value,password:password.value}));
      get('details-modal').close();
    });
  });
  const friends=make('div');
  friends.append(make('h3','เพื่อน'));
  const friendForm=make('form');
  const name=field(friendForm,'friend','ชื่อบัญชีเพื่อน','');
  friendForm.append(make('button','เพิ่มหรือลบเพื่อน'));
  friendForm.addEventListener('submit',e=>{
    e.preventDefault();
    run(async()=>{
      await api('/friend',{name:name.value});
      get('details-modal').close();
    });
  });
  for(const friend of lobbyData.friends) friends.append(make('p',friend.display+' · '+(friend.online?'ออนไลน์':'ออฟไลน์')));
  friends.append(friendForm);
  const stats=make('div');
  stats.append(make('h3','ประวัติ '+history.length+' รอบล่าสุด'));
  const counts=history.reduce((a,item)=>{
    a[item.outcome]=(a[item.outcome]||0)+1;
    if(item.dealer) a.dealer=(a.dealer||0)+1;
    if(item.hand?.type) a[item.hand.type]=(a[item.hand.type]||0)+1;
    if(item.choice) a[item.choice]=(a[item.choice]||0)+1;
    return a;
  },{});
  stats.append(make('p',Object.entries({win:'ชนะ',lose:'แพ้',tie:'เสมอ',dealer:'เป็นเจ้า',draw:'จั่ว',stand:'อยู่',pok8:'ป๊อก 8',pok9:'ป๊อก 9',triple:'ตอง',straightFlush:'เรียงสี'}).map(([key,label])=>label+' '+(counts[key]||0)).join(' · ')));
  for(const item of history){
    const entry=make('details');
    entry.append(make('summary',new Date(item.at).toLocaleString('th-TH')+' · '+(outcomes[item.outcome]||'')+' · '+(item.change>0?'+':'')+item.change+' เหรียญ'));
    const hands=item.hands?.length ? item.hands : [item];
    for(const detail of hands) {
      const description=item.game ? `${gaoNames[item.game]} · ${detail.hand?.label || 'จบก่อนเปิดไพ่ครบ'}`
        : handLabel(detail.hand)+(hands.length>1?' · '+(detail.change>0?'+':'')+detail.change+' เหรียญ':'');
      entry.append(make('p',(hands.length>1?legLabel(detail)+' · ':'')+description),cards(detail.cards||[]));
    }
    entry.append(make('p','คงเหลือ '+item.coins+' เหรียญ'));
    stats.append(entry);
  }
  modal('โปรไฟล์และประวัติ',form,friends,stats);
}));
get('practice').addEventListener('click',()=>run(async()=>{
  show(await api('/rooms',{ai:true,rules:{name:'โต๊ะฝึกส่วนตัว',mode:'practice'}}));
  history.replaceState(null,'','/?room='+room.code);
}));
