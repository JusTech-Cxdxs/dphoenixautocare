/**
 * What a person types before the page is live is told to the page once it is (Phase 4, round 6).
 *
 * The page is drawn by the server first and becomes live when its scripts have loaded. On a slow phone a person can
 * start typing before that. The browser keeps the letters in the box, but the page never heard them: a part that
 * follows a field (the staff form's "send the welcome email" button follows the work email; the WhatsApp tick follows
 * the phone; a picker follows its search text) still shows its starting state, and what is on screen and what is
 * saved could disagree.
 *
 * This script runs in <head>, before anything else. It notes each form field that gets typed into, ticked or changed
 * while that field is not yet live. Once the field is live (the page has taken it over and kept it for a moment), it
 * tells the page the field's current value, the same way a keystroke would (with the value last typed there:
 * telling one field can redraw its neighbours, and a redraw puts a field the page holds back to the page's own value): the page's own change handler runs, so
 * the screen and the saved value agree. Nothing typed after the page is live is touched, and nothing runs if nobody
 * typed early.
 *
 * How "live" is seen: the page library marks a field it has taken over with its own properties (`__reactProps$…`).
 * The script only reads that mark; it changes nothing in the library. A field that never becomes live (the page went
 * elsewhere) is dropped after 20 seconds.
 *
 * Plain ES5 in a string: it is put in each app's boot <script>, whose hash the Content-Security-Policy allows.
 */
export const EARLY_TYPING_SCRIPT = `(function(){try{
var w=window,d=document,early=[],seen=[],vals=[],timer=0,started=Date.now();
function live(el){var ks=Object.keys(el);for(var i=0;i<ks.length;i++){if(ks[i].indexOf('__reactProps$')===0)return true;}return false;}
function field(t){return t&&(t.tagName==='INPUT'||t.tagName==='TEXTAREA'||t.tagName==='SELECT');}
function now(t){return (t.type==='checkbox'||t.type==='radio')?t.checked:t.value;}
function note(e){var t=e.target;if(!field(t)||live(t))return;var i=early.indexOf(t);if(i<0){early.push(t);seen.push(0);vals.push(now(t));}else vals[i]=now(t);if(t.type==='radio'){for(var j=0;j<early.length;j++){if(early[j]!==t&&early[j].type==='radio'&&early[j].name===t.name)vals[j]=early[j].checked;}}if(!timer)timer=setInterval(tick,200);}
function tell(el,was){
 if(el.type==='radio'&&!was)return;
 if(el.type==='checkbox'||el.type==='radio'){var on=was;el.checked=!on;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'checked').set.call(el,on);el.dispatchEvent(new Event('click',{bubbles:true}));return;}
 var P=el.tagName==='TEXTAREA'?HTMLTextAreaElement:el.tagName==='SELECT'?HTMLSelectElement:HTMLInputElement;
 var v=was,other=v===''?' ':'';el.value=other;Object.getOwnPropertyDescriptor(P.prototype,'value').set.call(el,v);
 el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
}
function tick(){
 var keep=[],keepSeen=[],keepVals=[],due=[];
 for(var i=0;i<early.length;i++){var el=early[i];
  if(!el.isConnected)continue;
  if(live(el)){if(seen[i]>=1){due.push([el,vals[i]]);continue;}keep.push(el);keepSeen.push(seen[i]+1);keepVals.push(vals[i]);continue;}
  keep.push(el);keepSeen.push(0);keepVals.push(vals[i]);
 }
 early=keep;seen=keepSeen;vals=keepVals;
 for(var j=0;j<due.length;j++){try{tell(due[j][0],due[j][1]);}catch(x){}}
 if(!early.length||Date.now()-started>20000){clearInterval(timer);timer=0;early=[];seen=[];vals=[];}
}
d.addEventListener('input',note,true);d.addEventListener('change',note,true);
w.__ejoEarlyTyping=function(){return early.length;};
}catch(e){}})();`;
