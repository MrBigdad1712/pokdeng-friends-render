import { createHash } from 'node:crypto';

const instant = value => new Date(value || Date.now());
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const digest = value => createHash('sha256').update(value).digest('hex');

export async function projectChanges(client, previous, state) {
  const accounts=Object.values(state.accounts).filter(a=>!equal(a,previous.accounts[a.id]));
  for(const a of accounts){
    await client.query(`INSERT INTO pok_users VALUES($1,$2,$3) ON CONFLICT(id)
      DO UPDATE SET password_hash=EXCLUDED.password_hash`,[a.id,a.name,a.bcrypt||null]);
    await client.query(`INSERT INTO pok_user_profiles VALUES($1,$2,$3) ON CONFLICT(user_id)
      DO UPDATE SET display_name=EXCLUDED.display_name,avatar=EXCLUDED.avatar`,[a.id,a.display||a.name,a.avatar||'♠']);
    await client.query(`INSERT INTO pok_wallets VALUES($1,$2) ON CONFLICT(user_id)
      DO UPDATE SET coins=EXCLUDED.coins`,[a.id,a.coins]);
    if(a.session){
      await client.query(`INSERT INTO pok_user_sessions VALUES($1,$2) ON CONFLICT(user_id)
        DO UPDATE SET session_digest=EXCLUDED.session_digest`,[a.id,digest(a.session)]);
    } else await client.query('DELETE FROM pok_user_sessions WHERE user_id=$1',[a.id]);
    await client.query(`INSERT INTO pok_user_settings VALUES($1,$2) ON CONFLICT(user_id)
      DO UPDATE SET settings=EXCLUDED.settings`,[a.id,a.settings||{}]);
    if(!previous.accounts[a.id]){
      await client.query(`INSERT INTO pok_wallet_transactions VALUES($1,'signup',NULL,500,500,'signup',now())
        ON CONFLICT DO NOTHING`,[a.id]);
    }
  }
  for(const a of accounts){
    if(!equal(a.friends,previous.accounts[a.id]?.friends)){
      await client.query('DELETE FROM pok_friendships WHERE user_id=$1',[a.id]);
      for(const id of a.friends||[]){
        await client.query('INSERT INTO pok_friendships VALUES($1,$2) ON CONFLICT DO NOTHING',[a.id,id]);
      }
    }
  }
  const rounds=new Set();
  for(const room of Object.values(state.rooms)){
    const old=previous.rooms[room.code];
    if(equal(old,room)) continue;
    const id=room.instanceId||room.code;
    await client.query(`INSERT INTO pok_rooms VALUES($1,$2,$3,$4,$5) ON CONFLICT(id)
      DO UPDATE SET host_id=EXCLUDED.host_id,rules=EXCLUDED.rules,touched_at=EXCLUDED.touched_at`,
    [id,room.code,room.host,room.rules||{},instant(room.touched)]);
    const seats=players=>players.map(p=>[p.id,p.position,p.owner]);
    if(!old || !equal(seats(old.players),seats(room.players))){
      await client.query('DELETE FROM pok_room_members WHERE room_id=$1',[id]);
      for(const [seat,player] of room.players.entries()){
        await client.query('INSERT INTO pok_room_members VALUES($1,$2,$3,$4)',[id,player.position ?? seat+1,player.id,player.ai?null:player.owner||player.id]);
      }
    }
    const hasRound=Boolean(room.round && room.roundId && room.players.some(p=>p.cards.length));
    if(hasRound){
      await client.query(`INSERT INTO pok_game_rounds VALUES($1,$2,$3,$4,$5) ON CONFLICT(id)
        DO UPDATE SET stage=EXCLUDED.stage`,[room.roundId,id,room.round,room.stage,room.rules]);
      rounds.add(room.roundId);
      for(const player of room.players.filter(p=>p.cards.length && !equal(p.cards,old?.players.find(x=>x.id===p.id)?.cards))){
        await client.query(`INSERT INTO pok_round_players VALUES($1,$2,$3,$4) ON CONFLICT(round_id,player_id)
          DO UPDATE SET cards=EXCLUDED.cards`,[room.roundId,player.id,JSON.stringify(player.cards),player.bet]);
      }
    } else if(old?.phase==='playing' && room.phase==='waiting'){
      await client.query("UPDATE pok_game_rounds SET stage='CANCELLED' WHERE id=$1",[old.roundId]);
    }
    for(const [key,action] of Object.entries(room.actions||{})){
      if(!action?.user || old?.actions?.[key]) continue;
      await client.query('INSERT INTO pok_audit_logs VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
        [id,key,action.user,action.type,instant(action.at)]);
      if(hasRound) await client.query('INSERT INTO pok_round_actions VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
        [room.roundId,key,action.user,action.type,instant(action.at)]);
    }
    const oldChat=new Set((old?.chat||[]).map(item=>item.id));
    for(const item of (room.chat||[]).filter(row=>!oldChat.has(row.id))){
      await client.query('INSERT INTO pok_chat_messages VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
        [id,item.id,item.user,item.text,instant(item.at)]);
    }
  }
  for(const account of accounts){
    const previousLoans=previous.accounts[account.id]?.loanHistory?.length || 0;
    for(const entry of (account.loanHistory || []).slice(previousLoans)){
      await client.query(`INSERT INTO pok_wallet_transactions VALUES($1,$2,NULL,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [account.id,'loan:'+entry.id,entry.action==='borrow'?entry.amount:-entry.amount,entry.coins,
          entry.action==='borrow'?'loan_borrow':'loan_repay',instant(entry.at)]);
    }
    const records=new Set((previous.accounts[account.id]?.history||[]).map(item=>item.roundId));
    for(const entry of (account.history||[]).filter(item=>!records.has(item.roundId) && rounds.has(item.roundId))){
      await client.query('INSERT INTO pok_match_results VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [entry.roundId,account.id,entry.outcome,entry]);
      await client.query('INSERT INTO pok_wallet_transactions VALUES($1,$2,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
        [account.id,entry.roundId,entry.change,entry.coins,entry.reason,instant(entry.at)]);
    }
  }
}
