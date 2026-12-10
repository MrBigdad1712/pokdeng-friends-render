import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import WebSocket from 'ws';

async function testServer() {
  const directory = await mkdtemp(join(tmpdir(), 'pokdeng-'));
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const env = { ...process.env, PORT: String(port), SESSION_SECRET: 'integration-only', POK_DATA_FILE: join(directory,'state.json'), DATABASE_URL:'', RENDER:'' };
  const base = 'http://127.0.0.1:' + port;
  let child;
  async function start() {
    child=spawn(process.execPath,['server.js'],{env,stdio:'ignore'});
    for (let n=0;n<40;n++){
      try{ if((await fetch(base+'/health')).ok) return; }catch{}
      await setTimeout(100);
    }
    throw new Error('Test server did not start');
  }
  async function stop(){
    if(child?.exitCode===null) { child.kill(); await once(child,'exit'); }
  }
  await start();
  return { base, async restart(){await stop();await start();}, async close(){await stop();await rm(directory,{recursive:true,force:true});} };
}
test('both Gao Gae rooms manage private deals, calls, folds and street caps', { timeout:15000 }, async()=>{
  const server = await testServer();
  async function request(path, cookie, body, status = 200) {
    const headers = {'Content-Type':'application/json', ...(cookie ? {Cookie:cookie} : {})};
    const response = await fetch(server.base + '/api/' + path,{headers,
      ...(body === undefined ? {} : {method:'POST',body:JSON.stringify(body)})});
    const data = await response.json();
    assert.equal(response.status,status,JSON.stringify(data));
    return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  try {
    const a = (await request('register',null,{name:'Gao A',password:'integration-password'})).cookie;
    const b = (await request('register',null,{name:'Gao B',password:'integration-password'})).cookie;
    let state;
    let route;
    const move = async (player,action,data={},status=200) => {
      const result = await request(route+'/'+action,player,{roundId:state.roundId,version:state.version,actionId:randomUUID(),...data},status);
      if (status === 200) state = result.data;
    };
    for (const game of ['gao2','gao3']) {
      state = (await request('rooms',a,{game},201)).data;
      route = 'rooms/'+state.code;
      await move(b,'join');
      await move(a,'start',{ante:5,raiseLimit:15,raiseCount:1});
      assert.equal(state.players.find(player=>player.id===state.me).cards.filter(Boolean).length,game === 'gao2' ? 2 : 3);
      assert.ok(state.players.find(player=>player.id!==state.me).cards.every(card=>card===null));
      assert.equal(state.deadline,0);
      await move(b,'gao-call',{},409);
      const firstCount = game === 'gao2' ? 2 : 3;
      await move(a,'viewed',{count:firstCount});
      assert.equal(state.deadline,0);
      await move(b,'viewed',{count:firstCount});
      assert.ok(state.deadline > Date.now());
      await move(a,'gao-fold',{},409);
      await move(b,'gao-raise',{amount:16},409);
      await move(b,'gao-raise',{amount:10});
      await move(a,'gao-raise',{amount:5},409);
      await move(a,'gao-call');
      if (game === 'gao2') {
        assert.equal(state.gao.street,2);
        assert.equal(state.gao.pot,30);
        assert.equal(state.players[0].cards.length,3);
        await server.restart();
        state = (await request(route,b)).data;
        assert.equal(state.players.find(player=>player.id===state.me).viewed,2);
        assert.equal(state.deadline,0);
        await move(b,'viewed',{count:3});
        assert.equal(state.gao.options.max,15);
        await move(b,'gao-raise',{amount:15});
        assert.equal(state.deadline,0);
        await move(a,'viewed',{count:3});
        await move(a,'gao-fold');
        assert.equal(state.players[0].folded,true);
        assert.equal(state.players[0].change,-15);
      }
      assert.equal(state.phase,'result');
      assert.equal(state.players.reduce((sum,player)=>sum+player.coins,0),1000);
    }
    const {data} = await request('history',a);
    assert.deepEqual(data.history.map(item=>item.game),['gao3','gao2']);
  } finally { await server.close(); }
});
test('coin loans are private, retry-safe and survive restart', { timeout:15000 }, async()=>{
  const server = await testServer();
  async function request(path, cookie, body, status = 200) {
    const headers = {'Content-Type':'application/json', ...(cookie ? {Cookie:cookie} : {})};
    const response = await fetch(server.base + '/api/' + path,{headers,
      ...(body === undefined ? {} : {method:'POST',body:JSON.stringify(body)})});
    const data = await response.json();
    assert.equal(response.status,status,JSON.stringify(data));
    return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  try {
    const password = 'integration-password';
    const {cookie} = await request('register',null,{name:'Borrower',password});
    const friend = (await request('register',null,{name:'Friend',password})).cookie;
    await request('loans',null,undefined,401);
    const borrow = {action:'borrow',amount:400,requestId:randomUUID()};
    const attempts = await Promise.all([request('loans',cookie,borrow),request('loans',cookie,borrow)]);
    for (const {data} of attempts) {
      assert.equal(data.coins,900);
      assert.equal(data.debt,400);
      assert.equal(data.history.length,1);
    }
    await request('loans',cookie,{...borrow,amount:100},409);
    await request('loans',cookie,{...borrow,amount:101,requestId:randomUUID()},409);
    await request('loans',cookie,{action:'repay',amount:75,requestId:randomUUID()});
    await server.restart();
    const {data} = await request('loans',cookie);
    assert.equal(data.coins,825);
    assert.equal(data.debt,325);
    assert.deepEqual(data.history.map(({action,amount,debt})=>[action,amount,debt]),[
      ['repay',75,325],['borrow',400,400],
    ]);
    assert.deepEqual((await request('loans',friend)).data,{coins:500,debt:0,limit:500,history:[]});
  } finally { await server.close(); }
});
test('online room, private cards, timed turns, 17 active seats, idempotency and durable wallet', { timeout:45000 }, async()=>{
  const server=await testServer();
  async function req(endpoint,cookie,body,status=200){
    const headers=cookie?{Cookie:cookie}:{};
    if(body!==undefined) headers['Content-Type']='application/json';
    const response=await fetch(server.base+endpoint,{headers,...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
    const data=await response.json();
    assert.equal(response.status,status,endpoint+' '+JSON.stringify(data));
    return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  let ws, friend;
  try{
    const names=Array.from({length:21},(_,n)=>({name:'Player '+n,password:'test-only-password'}));
    const users=[];
    for(const name of names) users.push((await req('/api/register',null,name)).cookie);
    await req('/api/register',null,names[0],409);
    await req('/api/login',null,{...names[0],password:'wrong-password'},401);
    let state=(await req('/api/rooms',users[0],{password:'invite',rules:{seconds:5,animation:'off'}},201)).data;
    const path='/api/rooms/'+state.code;
    const status=async(i=0)=>(await req(path,users[i])).data;
    const change=async(i,action,data={},expected=200)=>{
      const result=await req(path+'/'+action,users[i],{roundId:state.roundId,version:state.version,actionId:randomUUID(),...data},expected);
      if(expected===200) state=result.data;
      return result.data;
    };
    await req(path,users[20],undefined,403);
    await change(1,'join',{password:'wrong'},403);
    for(let i=1;i<20;i++) await change(i,'join',{password:'invite'});
    await change(20,'join',{password:'invite'},409);
    ws=new WebSocket(server.base.replace('http','ws')+'/live/'+state.code,{headers:{Cookie:users[0],Origin:server.base}});
    await once(ws,'open');
    friend=new WebSocket(server.base.replace('http','ws')+'/live/'+state.code,{headers:{Cookie:users[1],Origin:server.base}});
    await once(friend,'message');
    const beforeEffect=await status();
    const effectMessage=once(friend,'message');
    const target=state.players[1].id;
    await req(path+'/effect',users[20],{kind:'egg',target},403);
    await req(path+'/effect',users[0],{kind:'unknown',target},400);
    const sent=(await req(path+'/effect',users[0],{kind:'egg',target})).data;
    const [effectFrame]=await effectMessage;
    assert.deepEqual(JSON.parse(effectFrame).effect,sent);
    const afterEffect=await status(1);
    assert.equal(afterEffect.version,beforeEffect.version);
    assert.deepEqual(afterEffect.effects,[sent]);
    assert.equal(afterEffect.players[1].coins,500);
    await req(path+'/effect',users[0],{kind:'party',target},429);
    const message=once(ws,'message');
    const actionId=randomUUID();
    await change(0,'chat',{text:'hello',actionId});
    const [frame]=await message;
    assert.equal(typeof JSON.parse(frame).version,'number');
    await change(0,'chat',{text:'another',actionId});
    assert.equal(state.chat.length,1);
    await change(0,'settings',{rules:{...state.rules,seconds:5,animation:'off',mode:'practice'}});
    for(let i=1;i<20;i++) await change(i,'bet',{amount:1});
    await change(0,'start');
    assert(['CARD_VIEWING','PLAYER_TURN'].includes(state.stage));
    assert.equal(Boolean(state.deadline),false);
    assert.equal(state.players.filter(p=>p.active).length,17);
    assert.equal(state.remaining,18);
    assert(state.players.slice(1).every(player=>player.cards.every(card=>card===null)));
    const guest=await status(1);
    assert(guest.players[0].cards.every(card=>card===null));
    const own=guest.players[1].cards;
    assert.equal(guest.players[1].viewing,true);
    await change(1,'viewed',{count:3});
    assert.equal(state.players[1].viewing,true);
    await change(1,'viewed',{count:2});
    assert.equal(state.players[1].viewing,false);
    if(state.stage==='PLAYER_TURN' && state.turn===state.players[1].id) {
      assert.equal(state.options.draw,true);
      assert.equal((await status(2)).players[2].viewing,true);
      assert(state.deadline>Date.now());
    }
    assert.equal((await status(0)).players[1].cards.some(Boolean),guest.players[1].hand.pok === true);
    for(let i=0;i<17;i++) {
      if(i!==1) await change(i,'viewed',{count:2});
    }
    state=await status();
    const dealerHasPok=state.players[0].hand.pok;
    if(state.stage==='PLAYER_TURN'){
      const current=state.players.findIndex(player=>player.id===state.turn);
      const personal=await status(current);
      assert.deepEqual(personal.players[0].cards,[null,null]);
      assert.equal(personal.players[0].hand,null);
      assert.equal(personal.options.draw,true);
    }
    let preselectedDealer=false;
    if(state.phase==='playing'){
      const notTurn=state.players.findIndex(p=>p.active && p.id!==state.turn);
      await change(notTurn,'draw',{},409);
      await change(0,'pause');
      assert.equal(state.stage,'PAUSED');
      await change(0,'pause');
      assert.equal(state.phase,'playing');
      if(state.stage==='PLAYER_TURN' && !dealerHasPok) {
        assert.equal(state.preselect.stand,true);
        await change(0,'preselect',{choice:'stand'});
        assert.equal(state.preselect.choice,'stand');
        assert.equal((await status(1)).preselect.choice ?? null,null);
        await change(0,'preselect',{choice:null});
        assert.equal(state.preselect.choice,null);
        await change(0,'preselect',{choice:'stand'});
        preselectedDealer=true;
      }
    }
    while(state.phase==='playing'){
      const current=state.players.findIndex(p=>p.id===state.turn);
      if(current<0) { await setTimeout(900); state=await status(); continue; }
      if(preselectedDealer || dealerHasPok) assert.notEqual(current,0);
      const personal=await status(current);
      if(personal.options.draw) {
        await change(current,'draw');
        assert.notEqual(state.stage,'DRAW_VIEWING');
        assert.notEqual(state.turn,state.players[current].id);
        assert.equal(state.players[current].viewing,true);
        assert.equal(state.players[current].cards.length,3);
        const observer=(current+1)%20;
        assert.deepEqual((await status(observer)).players[current].cards,[null,null,null]);
        const successor=state.players.findIndex(p=>p.id===state.turn);
        if(successor>=0) {
          assert.equal((await status(successor)).options.stand,true);
          await change(successor,'stand');
        }
        await change(current,'viewed',{count:3});
      }
      else await change(current,'stand');
    }
    const dealt=state.players.flatMap(p=>p.cards);
    assert.equal(dealt.length+state.remaining,52);
    assert.equal(new Set(dealt.map(card=>card.id)).size,dealt.length);
    assert.deepEqual(state.players[1].cards.slice(0,2),own);
    assert(state.players.every(p=>p.coins===500));
    if(preselectedDealer) assert.equal((await req('/api/history',users[0])).data.history[0].choice,'stand');
    await change(0,'prepare');
    await change(0,'settings',{rules:{...state.rules,squeeze:false,mode:'normal',seats:20,active:2}});
    for(let attempt=0;attempt<12;attempt++){
      if(state.phase==='result') await change(0,'prepare');
      await change(1,'bet',{amount:7});
      await change(0,'start');
      await setTimeout(850);
      state=await status();
      while(state.phase==='playing'){
        const index=state.players.findIndex(p=>p.id===state.turn);
        if(index<0){await setTimeout(750);state=await status();continue;}
        await change(index,'stand');
      }
      if(state.players[0].coins!==500) break;
    }
    const balance=state.players[0].coins;
    assert.notEqual(balance,500);
    assert.equal(state.players.reduce((sum,p)=>sum+p.coins,0),10000);
    const newRoom=(await req('/api/rooms',users[0],{},201)).data;
    assert.equal(newRoom.players[0].coins,balance);
    ws.close();
    await server.restart();
    const login=await req('/api/login',null,names[0]);
    assert.equal(login.data.coins,balance);
    assert.equal((await req('/api/profile',users[0])).data.name,'');
    const history=(await req('/api/history',login.cookie)).data.history;
    assert.equal(history[0].coins,balance);
    assert.equal(new Set(history.map(row=>row.roundId)).size,history.length);
    assert.equal((await fetch(server.base+path+'/qr',{headers:{Cookie:login.cookie}})).headers.get('content-type'),'image/png');

    let table=(await req('/api/rooms',login.cookie,{rules:{seats:6,active:6,seconds:10}},201)).data;
    const tablePath='/api/rooms/'+table.code;
    const move=async(cookie,action,payload={},expected=200)=>{
      const response=await req(tablePath+'/'+action,cookie,{
        roundId:table.roundId,version:table.version,actionId:randomUUID(),...payload,
      },expected);
      if(expected===200) table=response.data;
    };
    const guestCookie=users[2];
    await move(guestCookie,'join');
    const guestId=table.me;
    await move(guestCookie,'legs',{count:4},400);
    await move(guestCookie,'legs',{count:3});
    const legs=table.players.filter(player=>player.owner===guestId);
    assert.equal(legs.length,3);
    assert.equal(new Set(legs.map(player=>player.position)).size,3);
    await move(guestCookie,'seat',{seatId:legs[2].id,position:6});
    assert.equal(table.players.find(player=>player.id===legs[2].id).position,6);
    await move(guestCookie,'seat',{seatId:legs[2].id,position:1},409);
    await move(login.cookie,'seat',{seatId:legs[2].id,position:5},403);
    await move(login.cookie,'limit',{amount:80});
    await move(guestCookie,'bet',{seatId:legs[0].id,amount:60});
    await move(guestCookie,'bet',{seatId:legs[1].id,amount:60},400);
    for(const leg of legs) await move(guestCookie,'bet',{seatId:leg.id,amount:5});
    await move(login.cookie,'start');
    const hiddenHands=table.players.filter(player=>player.owner===guestId);
    assert(hiddenHands.every(player=>player.cards.length===2 && player.cards.every(card=>card===null)));
    await move(guestCookie,'legs',{count:1});
    assert.equal(table.desiredLegs,1);
    assert.equal(table.players.filter(player=>player.owner===guestId && player.active).length,3);
    await move(guestCookie,'seat',{seatId:legs[2].id,position:5});
    await move(login.cookie,'viewed',{count:2});
    for(const leg of legs) await move(guestCookie,'viewed',{seatId:leg.id,count:2});
    while(table.phase==='playing'){
      const current=table.players.find(player=>player.id===table.turn);
      assert(current,'a viewed hand should be able to finish its turn');
      await move(current.owner===guestId?guestCookie:login.cookie,'stand',{seatId:current.id});
    }
    const legDelta=table.players.filter(player=>player.owner===guestId).reduce((sum,player)=>sum+player.change,0);
    const guestHistory=(await req('/api/history',guestCookie)).data.history[0];
    assert.equal(guestHistory.hands.length,3);
    assert.equal(guestHistory.change,legDelta);
    assert.equal(guestHistory.coins,500+legDelta);
    await move(login.cookie,'prepare');
    assert.deepEqual(table.players.filter(player=>player.owner===guestId).map(player=>player.id),[guestId]);
  }finally{ws?.terminate();friend?.terminate();await server.close();}
});
