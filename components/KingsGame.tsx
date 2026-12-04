'use client';
import {lazy,useEffect,useRef,useState,type PointerEvent} from 'react';
import type {KingsView} from '@/lib/contract';
import {randomId,useRaceTap,type Room,type useRoom} from '@/lib/controller/room';
import {cupSips,kingsRules} from '@/lib/kings/rules';
import {finishCoverage,laneWidth,maxTraceValues,scoreTrace,sPathD} from '@/lib/kings/trace';
import Stage from './drinks/Stage';
import {Card,Drink,list,nameOf,People,Seats,seatColor,sips} from './drinks/parts';
import './drinks/drinks.css';
const KingsScene=lazy(()=>import('./drinks/KingsScene'));
type Props={room:Room,board:KingsView,busy:boolean,command:ReturnType<typeof useRoom>['command']};
const ruleOf=(board:KingsView)=>{
 if(!board.card)return null;
 if(board.card[0]==='K'&&board.kings===4)return {title:'The king’s cup!',rule:'Fourth king. Drink everything in the cup.',phone:(mine:boolean,drawer:string)=>mine?'Fourth king: drink everything in the cup.':drawer+' drew the fourth king and drinks the whole cup.'};
 return kingsRules[board.card[0]];
};
function drinkers(board:KingsView,room:Room){
 const e=board.event;if(!e?.drinkers.length)return '';
 const all=e.drinkers.length>1&&e.drinkers.length===room.players.length;
 return (e.caught?'Caught! ':'')+(all?'Everyone drinks ':list(e.drinkers.map(id=>nameOf(room,id)))+(e.drinkers.length>1?' drink ':' drinks '))+sips(e.amount)+'.';
}
// What a player has drawn of the S. Far-apart points start a new stroke.
function ink(points:number[]){let d='';for(let i=0;i+1<points.length;i+=2){const far=i<2||Math.hypot(points[i]-points[i-2],points[i+1]-points[i-1])>15;d+=(far?'M':'L')+points[i]+' '+points[i+1]}return d}
function STrack({points,color,big=false}:{points:number[],color:string,big?:boolean}){
 const d=ink(points);
 return <svg viewBox="0 0 100 100" className={'dr-s'+(big?' big':'')} aria-hidden="true"><path d={sPathD} className="lane" strokeWidth={laneWidth*2}/><path d={sPathD} className="mid"/>{d&&<path d={d} className="ink" stroke={color}/>}</svg>;
}
const raceCall=(rank?:string)=>rank==='4'?'Everyone, tap your phone 5 times!':rank==='7'?'Everyone, trace the S on your phone!':'Everyone, hit your phone!';
function matesOf(board:KingsView,id:string){return [...new Set(board.mates.flatMap(pair=>pair.includes(id)?pair.filter(p=>p!==id):[]))]}
export function KingsTV({room,board,busy,command}:Props){
 const who=room.players.find(p=>p.id===board.turn),rule=ruleOf(board),drank=drinkers(board,room);
 return <div className="dr-table kings">
  <Stage flat={<div className="dr-flat">{board.card?<Card card={board.card}/>:<Card/>}</div>}>{fail=><KingsScene board={board} players={room.players} onFail={fail}/>}</Stage>
  <div className="dr-banner" style={seatColor(who)} role="status"><span className="dr-chip">{who?.avatar}</span><div><strong>{who?.name}</strong><span>{board.phase==='draw'?'Pull a card from the vortex':board.phase==='race'?raceCall(board.card?.[0]):'Follow the card'}</span></div></div>
  <div className="dr-kings" aria-label={board.kings+' of 4 kings drawn'}>{[1,2,3,4].map(n=><span key={n} className={n<=board.kings?'on':''}>♛</span>)}</div>
  {rule&&<section className="dr-rule" key={board.seq}><h2>{rule.title}</h2><p>{rule.rule}</p>{board.phase==='race'&&<p className="dr-race">{board.racers.map(id=>{const p=room.players.find(p=>p.id===id);return <span key={id} className={board.tapped.includes(id)?'done':''}>{p?.avatar}</span>})}</p>}{drank&&<p className="dr-poured" key={drank}>🍻 {drank}</p>}</section>}
  {!rule&&drank&&<section className="dr-rule"><p className="dr-poured">🍻 {drank}</p></section>}
  {board.card?.[0]==='7'&&(board.phase==='race'||Object.keys(board.accuracy).length>0)&&<section className="dr-traces" aria-label="Everyone’s S">{board.order.map(id=>{const p=room.players.find(p=>p.id===id);if(!p||!board.racers.includes(id)&&!board.traces[id])return null;const acc=board.accuracy[id];return <figure key={id} style={seatColor(p)} className={acc!==undefined?'done':''}><STrack points={board.traces[id]??[]} color={p.color}/><figcaption><span>{p.avatar}</span>{acc!==undefined?acc+'% neat':board.tapped.includes(id)?'Done':board.phase==='race'?'Drawing…':'Too slow'}</figcaption></figure>})}</section>}
  {who&&<div className="dr-turn" key={who.id} style={seatColor(who)} aria-hidden="true"><span className="dr-turn-face">{who.avatar}<i>👋</i></span><b>{who.name}’s turn</b></div>}
  {board.rules.length>0&&<section className="dr-laws"><h3>House rules</h3>{board.rules.map((r,i)=><p key={i}>{r.text}<small> {nameOf(room,r.by)}</small></p>)}</section>}
  <Seats room={room} turn={board.turn} badge={p=><small>{board.master===p.id&&<em>❓ Question master</em>}{matesOf(board,p.id).map(m=><em key={m}>🤝 {nameOf(room,m)}</em>)}</small>}/>
  {board.phase!=='draw'&&<button className="dr-next quiet" disabled={busy||room.phase!=='playing'} onClick={()=>command({action:'kingsNext',seq:board.seq})}>Skip to next player</button>}
  {board.phase==='draw'&&<button className="dr-next quiet" disabled={busy||room.phase!=='playing'} onClick={()=>command({action:'kingsNext',seq:board.seq})}>Skip {who?.name}</button>}
 </div>;
}
export function KingsPhone({room,board,busy,command,id}:Props&{id:string}){
 const [text,setText]=useState(''),[catching,setCatching]=useState(false);
 const mine=board.turn===id,rule=ruleOf(board),rank=board.card?.[0];
 const send=(move:string,more:Record<string,unknown>={})=>command({action:'kings',move,seq:board.seq,...more});
 const others=room.players.filter(p=>p.id!==id);
 const left=board.left.flatMap((on,i)=>on?[i]:[]);
 const inRace=board.phase==='race'&&board.racers.includes(id);
 const race=useRaceTap(inRace&&!board.tapped.includes(id)?board.seq:null,command);
 const slam=()=>{navigator.vibrate?.(40);race.tap()};
 const drawer=nameOf(room,board.turn),waiting=inRace&&!board.tapped.includes(id);
 // Repeats carry the same press, so a lost reply never costs a second sip.
 async function catchPlayer(target:string){const press=randomId();for(let tries=0;tries<4&&!await send('catch',{target,press});tries++)await new Promise(done=>setTimeout(done,500))}
 return <div className="dr-controller kings">
  {!mine&&!waiting&&<p className="dr-look">📺 Look at the TV</p>}
  {rule&&<div className="dr-now"><Card card={board.card}/><div role="status"><b>{rule.title}</b><span>{rule.phone(mine,drawer)}</span></div></div>}
  {board.event?.drinkers.includes(id)&&<Drink amount={board.event.amount} why={board.event.caught?'The question master got you':rank==='K'?'The whole cup, '+cupSips+' pours':rule?.title??''}/>}
  {board.phase==='draw'&&(mine?<><h2>Your turn. Pull a card.</h2><div className="dr-fan" role="group" aria-label="Pick any card">{left.map((slot,i)=><button key={slot} aria-label={'Card '+(i+1)} disabled={busy} onClick={()=>{navigator.vibrate?.(25);void send('draw',{slot})}}><Card/></button>)}</div></>:<h2>{nameOf(room,board.turn)} is drawing…</h2>)}
  {inRace&&(board.tapped.includes(id)?<h2>{rank==='7'?'Done! The slowest or messiest drinks.':'Done! The slowest drinks.'}</h2>:rank==='7'?<TraceS key={board.seq} seq={board.seq} color={room.players.find(p=>p.id===id)?.color??'#ffd166'} sending={race.sending} command={command} finish={points=>{navigator.vibrate?.(40);race.tap({points})}}/>:rank==='4'?<FloorTaps key={board.seq} sending={race.sending} finish={slam}/>:<button className="dr-slam" disabled={race.sending} onPointerDown={slam} onClick={e=>{if(e.detail===0)slam()}}>HIT IT</button>)}
  {board.phase==='pick'&&(mine?<><h3>{rank==='8'?'Choose your mate':rank==='2'?'Who drinks?':'Who failed?'}</h3><People label="Choose a player" players={rank==='9'||rank==='T'?room.players:others} disabled={busy} choose={target=>void send('pick',{target})}/></>:<p>{nameOf(room,board.turn)} is choosing.</p>)}
  {board.phase==='honor'&&(board.tapped.includes(id)?null:<button className="dr-slam calm" disabled={busy} onClick={()=>void send('drank')}>🍺 That’s me, I drink</button>)}
  {board.phase==='rule'&&(mine?<form onSubmit={e=>{e.preventDefault();void send('rule',{text:text.trim()})}}><h3>Pour into the cup, then make a rule</h3><input aria-label="House rule" placeholder="No saying names" maxLength={60} value={text} onChange={e=>setText(e.target.value)}/><button className="pt-primary" disabled={busy||!text.trim()}>Make it law</button></form>:<p>{nameOf(room,board.turn)} is writing a house rule.</p>)}
  {mine&&(board.phase==='open'||board.phase==='honor')&&<button className="pt-primary" disabled={busy} onClick={()=>void send('done')}>{board.kings===4?'Cup finished!':'Done, next player'}</button>}
  {board.master===id&&<div className="dr-master">{catching?<><h3>Who answered your question?</h3><People label="Choose who answered" players={others} disabled={busy} choose={target=>{setCatching(false);void catchPlayer(target)}}/><button onClick={()=>setCatching(false)}>Cancel</button></>:<button onClick={()=>setCatching(true)}>❓ Someone answered my question</button>}</div>}
  {(board.rules.length>0||matesOf(board,id).length>0)&&<div className="dr-notes">{matesOf(board,id).map(m=><p key={m}>🤝 {nameOf(room,m)} drinks when you do</p>)}{board.rules.map((r,i)=><p key={i}>📜 {r.text}</p>)}</div>}
 </div>;
}
const floorTaps=5;
// Floor: five taps, counted on the phone; the fifth one is the time that counts.
function FloorTaps({sending,finish}:{sending:boolean,finish:()=>void}){
 const [count,setCount]=useState(0);
 const hit=()=>{if(count>=floorTaps)return;navigator.vibrate?.(20);const next=count+1;setCount(next);if(next===floorTaps)finish()};
 return <button className="dr-slam" disabled={sending||count>=floorTaps} onPointerDown={hit} onClick={e=>{if(e.detail===0)hit()}}>👇 TAP<small>{floorTaps-count} to go</small></button>;
}
// Heaven: trace the S with a finger. The drawing goes to the TV as it grows; once it covers the S it is sent as the tap.
function TraceS({seq,color,sending,command,finish}:{seq:number,color:string,sending:boolean,command:Props['command'],finish:(points:number[])=>void}){
 const [points,setPoints]=useState<number[]>([]),drawn=useRef<number[]>([]),sent=useRef(0),down=useRef(false),over=useRef(false),pad=useRef<HTMLDivElement>(null);
 // Shares the drawing a few times a second while it changes; the finished S goes with the tap instead.
 useEffect(()=>{const timer=setInterval(()=>{if(over.current||drawn.current.length===sent.current)return;sent.current=drawn.current.length;void command({action:'kings',move:'trace',seq,points:drawn.current})},450);return ()=>clearInterval(timer)},[seq,command]);
 const add=(e:PointerEvent)=>{
  const box=pad.current?.querySelector('svg')?.getBoundingClientRect();if(over.current||!box)return;
  const x=Math.round(Math.min(100,Math.max(0,(e.clientX-box.left)/box.width*100))),y=Math.round(Math.min(100,Math.max(0,(e.clientY-box.top)/box.height*100)));
  const all=drawn.current,n=all.length;
  if(n&&Math.hypot(x-all[n-2],y-all[n-1])<2.5||n>=maxTraceValues)return;
  drawn.current=[...all,x,y];setPoints(drawn.current);
  if(scoreTrace(drawn.current).coverage>=finishCoverage){over.current=true;finish(drawn.current)}
 };
 return <div className="dr-trace">
  <div ref={pad} className="dr-trace-pad" aria-label="Trace the S with your finger" onPointerDown={e=>{down.current=true;try{e.currentTarget.setPointerCapture(e.pointerId)}catch{}add(e)}} onPointerMove={e=>{if(down.current)add(e)}} onPointerUp={()=>{down.current=false}} onPointerCancel={()=>{down.current=false}}><STrack points={points} color={color} big/></div>
  {sending?<p>Sent! Look at the TV.</p>:<button className="dr-restart" disabled={!points.length} onClick={()=>{drawn.current=[];sent.current=-1;setPoints([])}}>Start over</button>}
 </div>;
}

